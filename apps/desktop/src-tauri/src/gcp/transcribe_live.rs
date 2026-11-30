// gcp/transcribe_live.rs — Gemini 3.5 Transcribe Live over the Vertex AI
// Live API (`BidiGenerateContent`), PoPo's speech-to-text engine.
//
// Replaces the Chirp 3 / Speech-to-Text v2 tonic gRPC path. See
// `docs/GEMINI_TRANSCRIBE_LIVE.md` for the full migration spec; the
// load-bearing facts, repeated here so they can't be lost:
//
//   1. MODEL ID. Vertex serves `gemini-3.5-transcribe-live-preview`.
//      The unsuffixed `gemini-3.5-transcribe-live` is the AI Studio ID
//      and does NOT resolve here. Same class of bug as Session 59's
//      `us-central1` Vertex 404.
//
//   2. LOCATION IS `global` ONLY. Google's regional-availability table
//      lists one location for this model, with "single-region and
//      multi-region support coming soon". Do NOT reuse
//      `gemini::normalize_vertex_location` — that governs Flash-Lite,
//      which genuinely supports global/us/eu. Conflating them is a
//      live footgun.
//
//   3. `setupComplete` IS A HARD GATE. Google: "clients must wait to
//      receive the setup_complete message from the server before
//      streaming audio data. Sending audio requests before
//      setup_complete is received can cause the session to cancel
//      unexpectedly and may result in empty transcriptions,
//      particularly on short audio clips." PoPo dictations ARE short.
//      `open()` therefore does not return until the gate clears. This
//      inverts Session 27's design, which deliberately avoided awaiting
//      stream open because Chirp blocked ~12s on response headers.
//
//   4. SETUP PARAMETERS ARE IMMUTABLE once processed. `mode`,
//      `languageCodes`, and `customVocabulary` all live in `setup`, and
//      all three are things PoPo varies per dictation. One socket
//      therefore cannot switch tier mid-life — hence `SessionConfig`
//      and its fingerprint, which the caller uses to decide whether a
//      warm socket is reusable.
//
//   5. NO SESSION RESUMPTION. Google: "If you need to ensure zero data
//      retention in your application, don't enable session resumption."
//      It works by server-side caching audio and text. Incompatible
//      with PoPo's privacy posture. We reconnect fresh on `goAway`.
//
// Audio format is unchanged from the Chirp era and from what
// `audio/processor.rs` already produces: raw 16-bit PCM, 16 kHz, mono,
// little-endian, in ~100ms chunks. The only new work is base64.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use base64::Engine as _;
use futures::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

/// Vertex streaming model ID. The `-preview` suffix is required.
pub const MODEL_ID: &str = "gemini-3.5-transcribe-live-preview";

/// The only location this model is served from. Not user-configurable.
pub const STT_LOCATION: &str = "global";

/// Sample rate we advertise in the audio MIME type. Must match what
/// `audio/processor.rs` resamples to.
pub const SAMPLE_RATE: u32 = 16_000;

/// Google accepts up to 1000 `customVocabulary` terms but documents best
/// results under ~100, so the user Dictionary is capped rather than sent
/// unbounded.
pub const MAX_CUSTOM_VOCABULARY: usize = 1_000;

/// How long to wait for `setupComplete` before treating the socket as
/// unusable. Generous because it covers TLS + handshake + model
/// allocation, but bounded so a wedged socket can't hang a dictation.
const SETUP_TIMEOUT: Duration = Duration::from_secs(10);

/// After the server signals the turn is complete, keep listening this
/// long for a final that was sent just behind the signal.
const COMPLETION_GRACE: Duration = Duration::from_millis(300);

/// Upper bound on waiting for the writer task during `close()`. Short,
/// because `close()` runs on the interactive dictation path.
const CLOSE_TIMEOUT: Duration = Duration::from_millis(750);

/// Bytes per millisecond of 16 kHz mono PCM-16.
const BYTES_PER_MS: u64 = SAMPLE_RATE as u64 * 2 / 1000;

/// How long to wait for a streamed turn to complete after `activityEnd`.
///
/// These are failure detectors, not delays: the wait ends the moment the
/// server sends `turnComplete`. Streamed audio has mostly been processed
/// by the time the hotkey is released, but SMART mode formats the whole
/// utterance at the end, so a long turn gets more room.
pub fn live_finish_timeout(audio_ms: u64) -> Duration {
    (Duration::from_secs(20) + Duration::from_millis(audio_ms / 10)).min(Duration::from_secs(120))
}

/// How long to wait for a turn whose audio was sent in one burst
/// (recovery, the Test page, a relay segment being retried).
///
/// The server may process a burst no faster than real time, so the
/// allowance covers the whole audio length plus setup slack. Like
/// `live_finish_timeout`, it only matters when something is wrong.
pub fn replay_finish_timeout(audio_ms: u64) -> Duration {
    Duration::from_secs(30) + Duration::from_millis(audio_ms)
}

/// The result of one turn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Turn {
    /// Everything the server finalized for this turn.
    pub text: String,
    /// True when the server confirmed the turn finished (`turnComplete`
    /// or `generationComplete`). False means the wait timed out or the
    /// socket closed first, so `text` may be missing the end.
    pub complete: bool,
}

/// Transcription formatting mode, set in the `setup` message.
///
/// Maps onto PoPo's three-tier routing (spec §3):
///   - `Verbatim` — tier 1 (Auto-format off) and tier 3 (a real mode
///     prompt exists, so Flash-Lite owns all formatting and must
///     receive unedited speech; SEED_MODES v10 FORBIDDEN lists assume
///     raw input).
///   - `Smart` — tier 2 (Auto-format on, no mode prompt). Google does
///     disfluency removal, self-correction resolution, punctuation and
///     casing, and list/number/date formatting inline. No Gemini hop.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TranscribeMode {
    Verbatim,
    Smart,
}

impl TranscribeMode {
    /// Wire value for `inputAudioTranscription.mode`.
    pub fn as_wire(self) -> &'static str {
        match self {
            TranscribeMode::Verbatim => "VERBATIM",
            TranscribeMode::Smart => "SMART",
        }
    }
}

/// Everything that lives in the immutable `setup` message.
///
/// Two sockets are interchangeable if and only if their
/// `SessionConfig`s are equal. `fingerprint()` exists so the warm-socket
/// manager can cheaply compare and log without deep-comparing vocab
/// lists.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionConfig {
    pub mode: TranscribeMode,
    /// Empty = automatic language identification with mid-utterance
    /// code-switching. This is why `Settings.multiLanguageCodes` could
    /// be deleted: Chirp needed an explicit array, this model does not.
    pub language_codes: Vec<String>,
    /// User Dictionary phrases. Up to 1000 accepted, best results under
    /// 100. Unlike Chirp's `PhraseSet` adaptation, this works fine
    /// alongside automatic language detection, so the Session 31
    /// "silently drop the Dictionary when language is auto" workaround
    /// is gone.
    pub custom_vocabulary: Vec<String>,
}

impl SessionConfig {
    /// Stable, cheap identity for warm-socket reuse decisions.
    pub fn fingerprint(&self) -> String {
        // Vocabulary is order-normalised so that a Dictionary reorder
        // (which changes nothing semantically) doesn't needlessly
        // invalidate a warm socket.
        let mut vocab: Vec<&str> = self.custom_vocabulary.iter().map(|s| s.as_str()).collect();
        vocab.sort_unstable();
        format!(
            "{}|{}|{}",
            self.mode.as_wire(),
            self.language_codes.join(","),
            vocab.join(",")
        )
    }
}

/// Fully-qualified publisher model resource for the `setup` message.
pub fn model_resource(project_id: &str, location: &str) -> String {
    format!("projects/{project_id}/locations/{location}/publishers/google/models/{MODEL_ID}")
}

/// WSS endpoint for the Live API bidi service.
///
/// `global` uses the bare host; regional locations are prefixed. Same
/// convention as `gemini::GeminiBackend::endpoint`, kept here rather
/// than shared because the two models have different location sets and
/// must not drift into each other.
pub fn ws_endpoint(location: &str) -> String {
    let host = if location == "global" {
        "aiplatform.googleapis.com".to_string()
    } else {
        format!("{location}-aiplatform.googleapis.com")
    };
    format!("wss://{host}/ws/google.cloud.aiplatform.v1.LlmBidiService/BidiGenerateContent")
}

/// Build the `setup` message. Split out from `open()` so its exact
/// shape is unit-testable without a network or credentials.
pub fn build_setup_message(project_id: &str, location: &str, cfg: &SessionConfig) -> Value {
    let mut transcription = json!({
        "languageCodes": cfg.language_codes,
        "mode": cfg.mode.as_wire(),
    });

    // Omit the key entirely when empty rather than sending [] — fewer
    // assumptions about how the preview API treats an empty list.
    if !cfg.custom_vocabulary.is_empty() {
        transcription["customVocabulary"] = json!(cfg.custom_vocabulary);
    }

    json!({
        "setup": {
            "model": model_resource(project_id, location),
            "generationConfig": { "responseModalities": ["TEXT"] },
            "inputAudioTranscription": transcription,
            // Manual VAD. Google documents this as the push-to-talk
            // case: we own turn boundaries via activityStart/activityEnd
            // rather than letting the server guess from silence.
            "realtimeInputConfig": {
                "automaticActivityDetection": { "disabled": true }
            }
        }
    })
}

/// Parsed server message, normalised so the read loop stays readable.
///
/// Interim hypotheses (`interimInputTranscription`) are deliberately not
/// modelled. PoPo never shows them, and they arrive several times a
/// second for as long as someone talks. Before Session 66 they were
/// queued into a bounded channel that nothing read until the turn ended;
/// on a long dictation the queue filled, the reader stopped reading the
/// socket, and the transcript came back cut short.
#[derive(Debug, Clone, PartialEq, Eq)]
enum ServerEvent {
    SetupComplete,
    /// `serverContent.inputTranscription`. VERBATIM: one segment, to be
    /// appended. SMART: the whole cleaned text so far, which replaces
    /// everything before it.
    Final(String),
    /// `turnComplete` or `generationComplete`: the server has finished
    /// with the turn, so every final it will send has been sent.
    TurnComplete,
    /// Connection will close within ~60s. Finish the current turn, then
    /// let the manager reopen.
    GoAway,
}

/// Classify one inbound JSON frame. A frame can carry more than one
/// event (a final together with `turnComplete`); they are returned in the
/// order they must be applied.
fn parse_server_events(raw: &str) -> Vec<ServerEvent> {
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };

    let mut events = Vec::new();
    if v.get("setupComplete").is_some() {
        events.push(ServerEvent::SetupComplete);
    }
    if let Some(sc) = v.get("serverContent") {
        // An empty final is ignored, not treated as "the text is now
        // empty". SMART voice editing documents an unset text after
        // "delete everything", but wiping minutes of dictation on an
        // ambiguous empty frame would be far worse than keeping it.
        if let Some(text) = sc
            .get("inputTranscription")
            .and_then(|t| t.get("text"))
            .and_then(|t| t.as_str())
        {
            if !text.is_empty() {
                events.push(ServerEvent::Final(text.to_string()));
            }
        }
        let flag = |key: &str| sc.get(key).and_then(Value::as_bool).unwrap_or(false);
        if flag("turnComplete") || flag("generationComplete") {
            events.push(ServerEvent::TurnComplete);
        }
    }
    if v.get("goAway").is_some() {
        events.push(ServerEvent::GoAway);
    }
    events
}

/// Fold one final into the turn's text according to the mode's contract.
fn apply_final(mode: TranscribeMode, text: &mut String, segment: String) {
    match mode {
        // SMART returns the cumulative cleaned text for the session.
        // Appending would repeat earlier parts of it.
        TranscribeMode::Smart => *text = segment,
        TranscribeMode::Verbatim => {
            let segment = segment.trim();
            if segment.is_empty() {
                return;
            }
            if !text.is_empty() {
                text.push(' ');
            }
            text.push_str(segment);
        }
    }
}

type WsSink = futures::stream::SplitSink<
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
    Message,
>;

/// One outbound frame, queued for the writer task.
///
/// All writes funnel through a single task that owns the sink. This
/// exists because the audio pump runs in its OWN tokio task (see
/// `hotkey::spawn_chunk_forwarder`) while `on_release` concurrently
/// holds the session to close the turn. Without a channel, `send_audio`
/// would need `&mut self` from two places at once, which does not
/// compile — the Chirp path got this for free because tonic handed it a
/// cloneable `mpsc::Sender`.
#[derive(Debug)]
enum Outbound {
    ActivityStart,
    Audio(Vec<u8>),
    ActivityEnd,
}

impl Outbound {
    fn to_frame(&self) -> Value {
        match self {
            Outbound::ActivityStart => json!({ "realtimeInput": { "activityStart": {} } }),
            Outbound::ActivityEnd => json!({ "realtimeInput": { "activityEnd": {} } }),
            Outbound::Audio(bytes) => {
                let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
                json!({
                    "realtimeInput": {
                        "audio": {
                            "data": encoded,
                            "mimeType": format!("audio/pcm;rate={SAMPLE_RATE}")
                        }
                    }
                })
            }
        }
    }
}

/// Cloneable audio handle for the chunk-forwarder task.
///
/// Deliberately cannot start or end a turn — only the session owner
/// does that, so a forwarder can never desynchronise turn boundaries.
#[derive(Clone)]
pub struct AudioSender {
    outbound: mpsc::Sender<Outbound>,
    turn_audio_bytes: Arc<AtomicU64>,
}

impl AudioSender {
    /// Queue one chunk of 16 kHz mono PCM-16 little-endian audio.
    ///
    /// Applies back-pressure when the queue is full rather than
    /// dropping audio, which would silently truncate a transcript.
    pub async fn send_audio(&self, pcm16_bytes: Vec<u8>) -> Result<()> {
        let len = pcm16_bytes.len() as u64;
        self.outbound
            .send(Outbound::Audio(pcm16_bytes))
            .await
            .map_err(|_| anyhow!("Live API socket closed while sending audio"))?;
        self.turn_audio_bytes.fetch_add(len, Ordering::Relaxed);
        Ok(())
    }
}

/// One open Live API socket, past the `setupComplete` gate and ready to
/// carry utterances.
///
/// Lifecycle per dictation: `begin_utterance()` → `send_audio()` × N →
/// `end_utterance()`. A connection lasts at most 10 minutes, so anything
/// longer goes through `gcp::relay`, which runs one socket per segment.
pub struct LiveSession {
    /// Queue feeding the writer task that owns the sink.
    outbound: mpsc::Sender<Outbound>,
    /// Unbounded on purpose: the reader must never wait on this queue,
    /// or it stops reading the socket (see `ServerEvent`). Only rare
    /// events reach it, a handful per turn, so it cannot grow large.
    events: mpsc::UnboundedReceiver<ServerEvent>,
    reader: tokio::task::JoinHandle<()>,
    /// `Option` so `close()` can await it without moving out of a type
    /// that implements `Drop`.
    writer: Option<tokio::task::JoinHandle<()>>,
    config: SessionConfig,
    go_away: Arc<AtomicBool>,
    /// Set when either direction of the socket has failed or closed.
    closed: Arc<AtomicBool>,
    /// When the connection was opened. The 10-minute limit counts from
    /// here, including any time the socket sat idle before its turn.
    opened_at: std::time::Instant,
    /// Audio queued in the current turn, for scaling the finish timeout.
    turn_audio_bytes: Arc<AtomicU64>,
    /// Shared with the reader: true between `activityStart` and
    /// `activityEnd`, so a completion seen meanwhile is known to be the
    /// server ending the turn on its own.
    turn_open: Arc<AtomicBool>,
    /// Set by the reader when that happens.
    server_ended: Arc<AtomicBool>,
    /// True between `begin_utterance` and `end_utterance`. Guards
    /// against a caller sending audio outside a turn, which the server
    /// treats as a protocol error.
    in_utterance: bool,
}

impl LiveSession {
    /// Open a socket and block until `setupComplete` arrives.
    ///
    /// The token is minted by the caller so this function stays free of
    /// PopoState locking concerns (Session 57 rule: never hold a
    /// MutexGuard across an await).
    pub async fn open(access_token: &str, project_id: &str, config: SessionConfig) -> Result<Self> {
        Self::open_at(&ws_endpoint(STT_LOCATION), access_token, project_id, config).await
    }

    /// `open` against an explicit endpoint. Tests point this at a local
    /// mock server; production always goes through `open`.
    pub(crate) async fn open_at(
        url: &str,
        access_token: &str,
        project_id: &str,
        config: SessionConfig,
    ) -> Result<Self> {
        let mut request = url
            .into_client_request()
            .context("failed to build Live API websocket request")?;
        request.headers_mut().insert(
            "authorization",
            HeaderValue::from_str(&format!("Bearer {access_token}"))
                .context("access token is not a valid header value")?,
        );

        let (stream, _response) = tokio_tungstenite::connect_async(request)
            .await
            .context("failed to connect to the Vertex AI Live API")?;

        let (mut sink, mut source) = stream.split();

        let setup = build_setup_message(project_id, STT_LOCATION, &config);
        sink.send(Message::Text(setup.to_string()))
            .await
            .context("failed to send Live API setup message")?;

        let opened_at = std::time::Instant::now();
        let go_away = Arc::new(AtomicBool::new(false));
        let closed = Arc::new(AtomicBool::new(false));
        let (tx, mut events) = mpsc::unbounded_channel::<ServerEvent>();

        let turn_open = Arc::new(AtomicBool::new(false));
        let server_ended = Arc::new(AtomicBool::new(false));
        let reader_go_away = Arc::clone(&go_away);
        let reader_closed = Arc::clone(&closed);
        let reader_turn_open = Arc::clone(&turn_open);
        let reader_server_ended = Arc::clone(&server_ended);
        let reader = tokio::spawn(async move {
            // Never awaits anything but the socket: `tx` is unbounded, so
            // the reader keeps draining the connection (and answering its
            // pings) however long a turn runs.
            while let Some(frame) = source.next().await {
                let parsed = match frame {
                    Ok(Message::Text(raw)) => parse_server_events(&raw),
                    Ok(Message::Binary(bytes)) => {
                        // Vertex sends JSON; some proxies deliver it as
                        // a binary frame. Treat both the same.
                        match std::str::from_utf8(&bytes) {
                            Ok(raw) => parse_server_events(raw),
                            Err(_) => Vec::new(),
                        }
                    }
                    Ok(Message::Close(frame)) => {
                        tracing::info!("transcribe_live: server closed the connection: {frame:?}");
                        break;
                    }
                    Ok(_) => Vec::new(),
                    Err(e) => {
                        tracing::warn!("transcribe_live: websocket read error: {e}");
                        break;
                    }
                };

                for event in parsed {
                    if event == ServerEvent::TurnComplete
                        && reader_turn_open.load(Ordering::Relaxed)
                    {
                        // The client has not ended the turn, so the server
                        // did: it does this ~222 s into a turn and ignores
                        // the rest of its audio (see gcp/relay.rs).
                        reader_server_ended.store(true, Ordering::Relaxed);
                        tracing::warn!(
                            "transcribe_live: server ended the turn itself after {}s",
                            opened_at.elapsed().as_secs()
                        );
                    }
                    if event == ServerEvent::GoAway {
                        reader_go_away.store(true, Ordering::Relaxed);
                        tracing::info!(
                            "transcribe_live: goAway after {}s; socket will be replaced",
                            opened_at.elapsed().as_secs()
                        );
                    }
                    if tx.send(event).is_err() {
                        // The session was dropped; nobody is listening.
                        reader_closed.store(true, Ordering::Relaxed);
                        return;
                    }
                }
            }
            reader_closed.store(true, Ordering::Relaxed);
        });

        // The gate. Nothing may be sent before this clears.
        let gate = tokio::time::timeout(SETUP_TIMEOUT, async {
            while let Some(event) = events.recv().await {
                if event == ServerEvent::SetupComplete {
                    return true;
                }
            }
            false
        })
        .await;

        match gate {
            Ok(true) => {}
            Ok(false) => {
                reader.abort();
                return Err(anyhow!(
                    "Live API closed before setup completed. Check that the Vertex AI API is enabled and the service account has roles/aiplatform.user."
                ));
            }
            Err(_) => {
                reader.abort();
                return Err(anyhow!(
                    "Live API setup timed out after {}s.",
                    SETUP_TIMEOUT.as_secs()
                ));
            }
        }

        tracing::info!(
            "transcribe_live: session ready (mode={}, langs={:?}, vocab={})",
            config.mode.as_wire(),
            config.language_codes,
            config.custom_vocabulary.len()
        );

        // Writer task owns the sink from here on. Serialising every
        // outbound frame through one task is what lets the chunk
        // forwarder and the session owner both "write" concurrently.
        let (outbound, mut outbound_rx) = mpsc::channel::<Outbound>(256);
        let writer_closed = Arc::clone(&closed);
        let writer = tokio::spawn(async move {
            while let Some(msg) = outbound_rx.recv().await {
                let frame = msg.to_frame();
                if let Err(e) = sink.send(Message::Text(frame.to_string())).await {
                    tracing::warn!("transcribe_live: websocket write failed: {e}");
                    writer_closed.store(true, Ordering::Relaxed);
                    // Returning drops `outbound_rx`, so every later send
                    // fails at once instead of queueing into a dead socket.
                    return;
                }
            }
            // Channel closed (session dropped): close politely.
            let _ = sink.send(Message::Close(None)).await;
        });

        Ok(Self {
            outbound,
            events,
            reader,
            writer: Some(writer),
            config,
            go_away,
            closed,
            opened_at,
            turn_audio_bytes: Arc::new(AtomicU64::new(0)),
            turn_open,
            server_ended,
            in_utterance: false,
        })
    }

    /// The config this socket was opened with. Compare fingerprints
    /// before reusing a warm session.
    pub fn config(&self) -> &SessionConfig {
        &self.config
    }

    /// True once the server has warned the connection is ending.
    pub fn is_expiring(&self) -> bool {
        self.go_away.load(Ordering::Relaxed)
    }

    /// Cloneable audio handle for the chunk-forwarder task.
    pub fn audio_sender(&self) -> AudioSender {
        AudioSender {
            outbound: self.outbound.clone(),
            turn_audio_bytes: Arc::clone(&self.turn_audio_bytes),
        }
    }

    /// Signal the start of a turn (hotkey down).
    pub async fn begin_utterance(&mut self) -> Result<()> {
        if self.in_utterance {
            return Err(anyhow!("begin_utterance called while already in a turn"));
        }
        self.server_ended.store(false, Ordering::Relaxed);
        self.turn_open.store(true, Ordering::Relaxed);
        if let Err(e) = self.send(Outbound::ActivityStart).await {
            self.turn_open.store(false, Ordering::Relaxed);
            return Err(e.context("failed to signal activityStart"));
        }
        self.in_utterance = true;
        Ok(())
    }

    /// Push one chunk of 16 kHz mono PCM-16 little-endian audio.
    ///
    /// The forwarder task normally does this via `audio_sender()`; this
    /// method exists for the final trailing chunk that `on_release`
    /// flushes after the forwarder has stopped.
    pub async fn send_audio(&mut self, pcm16_bytes: Vec<u8>) -> Result<()> {
        if !self.in_utterance {
            return Err(anyhow!("send_audio called outside an utterance"));
        }
        let len = pcm16_bytes.len() as u64;
        self.send(Outbound::Audio(pcm16_bytes)).await?;
        self.turn_audio_bytes.fetch_add(len, Ordering::Relaxed);
        Ok(())
    }

    /// Close the turn (hotkey up) and collect the final transcript, for
    /// audio that was streamed as it was spoken.
    ///
    /// Returns `text: ""` when the model heard nothing — the caller's
    /// existing too-quiet / no-speech classification in
    /// `audio/mic_error.rs` owns that case and must not be second-guessed
    /// here.
    pub async fn end_utterance(&mut self) -> Result<Turn> {
        let audio_ms = self.turn_audio_ms();
        self.end_utterance_with(live_finish_timeout(audio_ms)).await
    }

    /// Close the turn and wait up to `finish_timeout` for the server to
    /// confirm it is complete.
    ///
    /// The turn ends when the server says so (`turnComplete` or
    /// `generationComplete`), never on a guess. The pre-Session 66 code
    /// returned 300 ms after the first final, which on a long dictation
    /// could be long before the server had finished.
    pub async fn end_utterance_with(&mut self, finish_timeout: Duration) -> Result<Turn> {
        if !self.in_utterance {
            return Err(anyhow!("end_utterance called outside an utterance"));
        }
        let mode = self.config.mode;
        let mut text = String::new();

        // Finals that arrived during the turn are already queued. Apply
        // them now. A completion signal seen before `activityEnd` cannot
        // be the end of this turn, so it is logged and ignored rather
        // than allowed to end the wait early.
        while let Ok(event) = self.events.try_recv() {
            match event {
                ServerEvent::Final(segment) => apply_final(mode, &mut text, segment),
                ServerEvent::TurnComplete => {
                    tracing::warn!("transcribe_live: turn completion before activityEnd; ignored")
                }
                _ => {}
            }
        }

        // Cleared before activityEnd is queued, so the completion that
        // answers it is never mistaken for the server ending the turn.
        self.turn_open.store(false, Ordering::Relaxed);
        self.send(Outbound::ActivityEnd)
            .await
            .context("failed to signal activityEnd")?;
        self.in_utterance = false;
        self.turn_audio_bytes.store(0, Ordering::Relaxed);

        let deadline = tokio::time::Instant::now() + finish_timeout;
        let mut complete = false;
        while !complete {
            let wait = deadline.saturating_duration_since(tokio::time::Instant::now());
            if wait.is_zero() {
                break;
            }
            match tokio::time::timeout(wait, self.events.recv()).await {
                Ok(Some(ServerEvent::Final(segment))) => apply_final(mode, &mut text, segment),
                Ok(Some(ServerEvent::TurnComplete)) => complete = true,
                Ok(Some(_)) => {}
                // Reader ended: the socket closed before the turn did.
                Ok(None) => break,
                // Deadline passed without a completion.
                Err(_) => break,
            }
        }
        // Anything the reader queued in the same instant as the
        // completion. Frames arrive in order, so this is normally empty.
        while let Ok(event) = self.events.try_recv() {
            if let ServerEvent::Final(segment) = event {
                apply_final(mode, &mut text, segment);
            }
        }

        if !complete {
            tracing::warn!(
                "transcribe_live: turn not confirmed complete within {}s (socket closed: {})",
                finish_timeout.as_secs(),
                self.is_closed()
            );
        }
        Ok(Turn {
            text: text.trim().to_string(),
            complete,
        })
    }

    /// Abandon the turn without waiting for a transcript. Used when we
    /// already know the result is unwanted (too short / too quiet), so
    /// we stop billing without paying for a guaranteed-bad result.
    pub async fn abort_utterance(&mut self) {
        if self.in_utterance {
            self.turn_open.store(false, Ordering::Relaxed);
            let _ = self.send(Outbound::ActivityEnd).await;
            self.in_utterance = false;
        }
        self.turn_audio_bytes.store(0, Ordering::Relaxed);
        // Drain whatever is buffered so a stale final from this turn
        // can't leak into the next one.
        while self.events.try_recv().is_ok() {}
    }

    /// True when the server completed the current turn before the client
    /// ended it. Audio sent after that point is ignored by the server.
    pub fn server_ended_turn(&self) -> bool {
        self.server_ended.load(Ordering::Relaxed)
    }

    /// Milliseconds of audio queued in the current turn.
    pub fn turn_audio_ms(&self) -> u64 {
        self.turn_audio_bytes.load(Ordering::Relaxed) / BYTES_PER_MS
    }

    /// True once the socket can no longer carry a turn: a read or write
    /// failed, or the server closed it.
    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Relaxed)
    }

    /// Time since the connection was opened.
    pub fn age(&self) -> Duration {
        self.opened_at.elapsed()
    }

    /// Close the socket politely.
    ///
    /// Replaces the outbound sender with a dead one so the writer task's
    /// `recv()` returns `None`, which makes it emit a Close frame and
    /// exit, then waits for it. Takes `&mut self` rather than `self`
    /// because moving fields out of a `Drop` type is not allowed.
    ///
    /// The wait is BOUNDED. A writer parked on a TCP write to a
    /// half-dead socket may never return, and `close()` is called from
    /// `on_release` and `on_cancel` — both on the interactive path — so
    /// an unbounded await there would hang dictation and, because the
    /// caller holds the recording slot, freeze the app.
    pub async fn close(&mut self) {
        let (dead_tx, _dead_rx) = mpsc::channel::<Outbound>(1);
        let live = std::mem::replace(&mut self.outbound, dead_tx);
        drop(live);
        if let Some(writer) = self.writer.take() {
            match tokio::time::timeout(CLOSE_TIMEOUT, writer).await {
                Ok(_) => {}
                Err(_) => {
                    tracing::warn!(
                        "transcribe_live: writer did not finish within {}ms; abandoning socket",
                        CLOSE_TIMEOUT.as_millis()
                    );
                }
            }
        }
        self.reader.abort();
    }

    async fn send(&mut self, msg: Outbound) -> Result<()> {
        self.outbound
            .send(msg)
            .await
            .map_err(|_| anyhow!("Live API socket closed"))
    }
}

impl Drop for LiveSession {
    fn drop(&mut self) {
        // The reader is parked on `source.next()` and will never wake on
        // its own, so it must be aborted. The writer is left alone: when
        // `outbound` drops, its `recv()` returns `None` and it sends a
        // Close frame before exiting on its own.
        self.reader.abort();
    }
}

/// Opt-in measurement against the real service. Ignored by default.
#[cfg(test)]
#[path = "probe.rs"]
mod probe;

/// A local WebSocket server that speaks just enough of the Live API to
/// exercise `LiveSession` and `gcp::relay` end to end, without
/// credentials or network.
#[cfg(test)]
pub(crate) mod mock {
    use super::*;
    use tokio::net::{TcpListener, TcpStream};
    use tokio_tungstenite::WebSocketStream;

    pub type ServerWs = WebSocketStream<TcpStream>;

    /// Accept one connection, answer `setup` with `setupComplete`, then
    /// hand the socket to `script`. Returns the URL to dial.
    pub async fn serve<F, Fut>(script: F) -> String
    where
        F: FnOnce(ServerWs) -> Fut + Send + 'static,
        Fut: std::future::Future<Output = ()> + Send + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
            let setup = ws.next().await.unwrap().unwrap();
            assert!(setup.to_text().unwrap().contains("\"setup\""));
            send(&mut ws, json!({ "setupComplete": {} })).await;
            script(ws).await;
        });
        format!("ws://{addr}")
    }

    /// Dial a mock server the way production dials Vertex.
    pub async fn connect(url: &str, mode: TranscribeMode) -> Result<LiveSession> {
        let config = SessionConfig {
            mode,
            language_codes: vec![],
            custom_vocabulary: vec![],
        };
        LiveSession::open_at(url, "token", "proj", config).await
    }

    pub async fn send(ws: &mut ServerWs, v: Value) {
        let _ = ws.send(Message::Text(v.to_string())).await;
    }

    pub fn final_frame(text: &str) -> Value {
        json!({ "serverContent": { "inputTranscription": { "text": text } } })
    }

    pub fn complete_frame() -> Value {
        json!({ "serverContent": { "turnComplete": true } })
    }

    /// What one client frame was.
    pub enum Client {
        Audio(Vec<u8>),
        ActivityStart,
        ActivityEnd,
        Gone,
    }

    pub async fn next(ws: &mut ServerWs) -> Client {
        loop {
            let Some(Ok(msg)) = ws.next().await else {
                return Client::Gone;
            };
            if msg.is_close() {
                return Client::Gone;
            }
            let Ok(raw) = msg.to_text() else { continue };
            let Ok(v) = serde_json::from_str::<Value>(raw) else {
                continue;
            };
            let input = &v["realtimeInput"];
            if input.get("activityStart").is_some() {
                return Client::ActivityStart;
            }
            if input.get("activityEnd").is_some() {
                return Client::ActivityEnd;
            }
            if let Some(data) = input["audio"]["data"].as_str() {
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(data)
                    .unwrap_or_default();
                return Client::Audio(bytes);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(mode: TranscribeMode) -> SessionConfig {
        SessionConfig {
            mode,
            language_codes: vec![],
            custom_vocabulary: vec![],
        }
    }

    #[test]
    fn model_id_carries_the_vertex_preview_suffix() {
        // Regression guard: the unsuffixed AI Studio ID does not resolve
        // on Vertex.
        assert_eq!(MODEL_ID, "gemini-3.5-transcribe-live-preview");
        assert!(MODEL_ID.ends_with("-preview"));
    }

    #[test]
    fn location_is_global_only() {
        assert_eq!(STT_LOCATION, "global");
    }

    #[test]
    fn global_location_uses_the_bare_host() {
        assert_eq!(
            ws_endpoint("global"),
            "wss://aiplatform.googleapis.com/ws/google.cloud.aiplatform.v1.LlmBidiService/BidiGenerateContent"
        );
    }

    #[test]
    fn regional_location_is_host_prefixed() {
        assert!(ws_endpoint("us-central1")
            .starts_with("wss://us-central1-aiplatform.googleapis.com/ws/"));
    }

    #[test]
    fn model_resource_is_fully_qualified() {
        assert_eq!(
            model_resource("my-proj", "global"),
            "projects/my-proj/locations/global/publishers/google/models/gemini-3.5-transcribe-live-preview"
        );
    }

    #[test]
    fn setup_message_shape_matches_the_live_api_contract() {
        let c = SessionConfig {
            mode: TranscribeMode::Smart,
            language_codes: vec!["en-IN".into()],
            custom_vocabulary: vec!["PoPo".into(), "Tauri".into()],
        };
        let msg = build_setup_message("proj", "global", &c);
        let setup = &msg["setup"];

        assert_eq!(
            setup["model"],
            "projects/proj/locations/global/publishers/google/models/gemini-3.5-transcribe-live-preview"
        );
        assert_eq!(setup["generationConfig"]["responseModalities"][0], "TEXT");
        assert_eq!(setup["inputAudioTranscription"]["mode"], "SMART");
        assert_eq!(
            setup["inputAudioTranscription"]["languageCodes"][0],
            "en-IN"
        );
        assert_eq!(
            setup["inputAudioTranscription"]["customVocabulary"][0],
            "PoPo"
        );
        // Manual VAD is what makes push-to-talk deterministic.
        assert_eq!(
            setup["realtimeInputConfig"]["automaticActivityDetection"]["disabled"],
            true
        );
    }

    #[test]
    fn empty_vocabulary_is_omitted_not_sent_as_empty_list() {
        let msg = build_setup_message("proj", "global", &cfg(TranscribeMode::Verbatim));
        assert!(msg["setup"]["inputAudioTranscription"]
            .get("customVocabulary")
            .is_none());
    }

    #[test]
    fn empty_language_codes_request_auto_detection() {
        let msg = build_setup_message("proj", "global", &cfg(TranscribeMode::Verbatim));
        let langs = &msg["setup"]["inputAudioTranscription"]["languageCodes"];
        assert!(langs.is_array());
        assert_eq!(langs.as_array().unwrap().len(), 0);
    }

    #[test]
    fn finish_timeouts_scale_with_turn_length() {
        assert_eq!(live_finish_timeout(0), Duration::from_secs(20));
        assert_eq!(live_finish_timeout(300_000), Duration::from_secs(50));
        assert_eq!(live_finish_timeout(3_600_000), Duration::from_secs(120));
        // A burst may be processed no faster than real time.
        assert_eq!(replay_finish_timeout(240_000), Duration::from_secs(270));
    }

    #[test]
    fn mode_wire_values_are_exact() {
        assert_eq!(TranscribeMode::Verbatim.as_wire(), "VERBATIM");
        assert_eq!(TranscribeMode::Smart.as_wire(), "SMART");
    }

    #[test]
    fn fingerprint_separates_modes() {
        assert_ne!(
            cfg(TranscribeMode::Smart).fingerprint(),
            cfg(TranscribeMode::Verbatim).fingerprint()
        );
    }

    #[test]
    fn fingerprint_ignores_vocabulary_order() {
        let a = SessionConfig {
            mode: TranscribeMode::Smart,
            language_codes: vec!["en-US".into()],
            custom_vocabulary: vec!["beta".into(), "alpha".into()],
        };
        let b = SessionConfig {
            mode: TranscribeMode::Smart,
            language_codes: vec!["en-US".into()],
            custom_vocabulary: vec!["alpha".into(), "beta".into()],
        };
        assert_eq!(a.fingerprint(), b.fingerprint());
    }

    #[test]
    fn fingerprint_tracks_vocabulary_content() {
        let mut a = cfg(TranscribeMode::Smart);
        a.custom_vocabulary = vec!["Kubernetes".into()];
        assert_ne!(a.fingerprint(), cfg(TranscribeMode::Smart).fingerprint());
    }

    #[test]
    fn fingerprint_tracks_language_selection() {
        let mut a = cfg(TranscribeMode::Smart);
        a.language_codes = vec!["hi-IN".into()];
        assert_ne!(a.fingerprint(), cfg(TranscribeMode::Smart).fingerprint());
    }

    #[test]
    fn parses_setup_complete() {
        assert_eq!(
            parse_server_events(r#"{"setupComplete":{}}"#),
            vec![ServerEvent::SetupComplete]
        );
    }

    #[test]
    fn parses_final_transcript() {
        let raw = r#"{"serverContent":{"inputTranscription":{"text":"hello there"}}}"#;
        assert_eq!(
            parse_server_events(raw),
            vec![ServerEvent::Final("hello there".to_string())]
        );
    }

    #[test]
    fn interim_transcripts_are_not_queued() {
        // PoPo never shows them, and queueing them is what stalled the
        // reader on long dictations.
        let raw = r#"{"serverContent":{"interimInputTranscription":{"text":"hel"}}}"#;
        assert!(parse_server_events(raw).is_empty());
    }

    #[test]
    fn final_is_kept_when_an_interim_shares_the_frame() {
        let raw = r#"{"serverContent":{"interimInputTranscription":{"text":"partial"},
                       "inputTranscription":{"text":"complete"}}}"#;
        assert_eq!(
            parse_server_events(raw),
            vec![ServerEvent::Final("complete".to_string())]
        );
    }

    #[test]
    fn parses_turn_and_generation_completion() {
        assert_eq!(
            parse_server_events(r#"{"serverContent":{"turnComplete":true}}"#),
            vec![ServerEvent::TurnComplete]
        );
        assert_eq!(
            parse_server_events(r#"{"serverContent":{"generationComplete":true}}"#),
            vec![ServerEvent::TurnComplete]
        );
        assert_eq!(
            parse_server_events(
                r#"{"serverContent":{"generationComplete":true,"turnComplete":true}}"#
            ),
            vec![ServerEvent::TurnComplete],
            "one frame, one completion"
        );
        assert!(parse_server_events(r#"{"serverContent":{"turnComplete":false}}"#).is_empty());
    }

    #[test]
    fn a_final_and_its_completion_in_one_frame_keep_their_order() {
        let raw =
            r#"{"serverContent":{"inputTranscription":{"text":"last words"},"turnComplete":true}}"#;
        assert_eq!(
            parse_server_events(raw),
            vec![
                ServerEvent::Final("last words".to_string()),
                ServerEvent::TurnComplete
            ]
        );
    }

    #[test]
    fn parses_go_away() {
        assert_eq!(
            parse_server_events(r#"{"goAway":{"timeLeft":"60s"}}"#),
            vec![ServerEvent::GoAway]
        );
    }

    #[test]
    fn empty_transcript_text_is_not_a_segment() {
        let raw = r#"{"serverContent":{"inputTranscription":{"text":""}}}"#;
        assert!(parse_server_events(raw).is_empty());
        let unset = r#"{"serverContent":{"inputTranscription":{}}}"#;
        assert!(parse_server_events(unset).is_empty());
    }

    #[test]
    fn malformed_json_is_tolerated() {
        assert!(parse_server_events("not json at all").is_empty());
        assert!(parse_server_events("").is_empty());
    }

    #[test]
    fn smart_finals_replace_and_verbatim_finals_append() {
        let mut smart = String::new();
        apply_final(TranscribeMode::Smart, &mut smart, "Hello.".into());
        apply_final(
            TranscribeMode::Smart,
            &mut smart,
            "Hello. How are you?".into(),
        );
        assert_eq!(smart, "Hello. How are you?");

        let mut verbatim = String::new();
        apply_final(TranscribeMode::Verbatim, &mut verbatim, " hello ".into());
        apply_final(TranscribeMode::Verbatim, &mut verbatim, "  ".into());
        apply_final(
            TranscribeMode::Verbatim,
            &mut verbatim,
            "how are you".into(),
        );
        assert_eq!(verbatim, "hello how are you");
    }

    #[test]
    fn activity_frames_have_the_documented_shape() {
        let start = Outbound::ActivityStart.to_frame();
        assert!(start["realtimeInput"]["activityStart"].is_object());
        let end = Outbound::ActivityEnd.to_frame();
        assert!(end["realtimeInput"]["activityEnd"].is_object());
    }

    #[test]
    fn audio_frames_are_base64_with_the_rate_bearing_mime_type() {
        // Two PCM-16 samples: 0x0001, 0x0002 little-endian.
        let frame = Outbound::Audio(vec![0x01, 0x00, 0x02, 0x00]).to_frame();
        let audio = &frame["realtimeInput"]["audio"];
        assert_eq!(audio["mimeType"], "audio/pcm;rate=16000");
        let data = audio["data"].as_str().unwrap();
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(data)
            .unwrap();
        assert_eq!(decoded, vec![0x01, 0x00, 0x02, 0x00]);
    }

    #[test]
    fn audio_sender_is_cloneable_for_the_forwarder_task() {
        // The forwarder runs in its own task, so the audio handle must
        // be Clone + Send. This is a compile-time assertion.
        fn assert_clone_send<T: Clone + Send + 'static>() {}
        assert_clone_send::<AudioSender>();
    }

    use super::mock;

    fn verbatim() -> SessionConfig {
        cfg(TranscribeMode::Verbatim)
    }

    /// 100 ms of 16 kHz PCM-16.
    fn chunk() -> Vec<u8> {
        vec![0u8; 3_200]
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_long_turn_under_an_interim_flood_is_transcribed_in_full() {
        // The Session 66 failure: the server streams interim hypotheses
        // for the whole turn. The old reader queued them into a 64-slot
        // channel nobody drained until release, stopped reading the
        // socket, and the transcript came back cut short. Here 300
        // chunks draw 6,000 interims (~12 MB), and the last two finals
        // arrive 700 ms apart after activityEnd, which the old 300 ms
        // settle window also cut off.
        let url = mock::serve(|mut ws| async move {
            let filler = "x".repeat(2_000);
            let mut audio = 0;
            loop {
                match mock::next(&mut ws).await {
                    mock::Client::Audio(_) => {
                        audio += 1;
                        for _ in 0..20 {
                            let interim = json!({ "serverContent": {
                                "interimInputTranscription": { "text": filler } } });
                            mock::send(&mut ws, interim).await;
                        }
                        if audio % 50 == 0 {
                            let part = format!("part{}", audio / 50);
                            mock::send(&mut ws, mock::final_frame(&part)).await;
                        }
                    }
                    mock::Client::ActivityEnd => {
                        tokio::time::sleep(Duration::from_millis(700)).await;
                        mock::send(&mut ws, mock::final_frame("almost")).await;
                        tokio::time::sleep(Duration::from_millis(700)).await;
                        mock::send(&mut ws, mock::final_frame("done")).await;
                        mock::send(&mut ws, mock::complete_frame()).await;
                    }
                    mock::Client::ActivityStart => {}
                    mock::Client::Gone => return,
                }
            }
        })
        .await;

        let mut session = LiveSession::open_at(&url, "token", "proj", verbatim())
            .await
            .unwrap();
        session.begin_utterance().await.unwrap();
        let sender = session.audio_sender();
        for _ in 0..300 {
            sender.send_audio(chunk()).await.unwrap();
        }
        assert_eq!(session.turn_audio_ms(), 30_000);

        let turn = tokio::time::timeout(Duration::from_secs(30), session.end_utterance())
            .await
            .expect("end_utterance hung")
            .unwrap();
        assert!(turn.complete);
        assert_eq!(turn.text, "part1 part2 part3 part4 part5 part6 almost done");
        session.close().await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn smart_mode_returns_only_the_latest_cumulative_text() {
        let url = mock::serve(|mut ws| async move {
            loop {
                match mock::next(&mut ws).await {
                    mock::Client::ActivityEnd => {
                        mock::send(&mut ws, mock::final_frame("First point.")).await;
                        mock::send(&mut ws, mock::final_frame("First point. Second point.")).await;
                        mock::send(&mut ws, mock::complete_frame()).await;
                    }
                    mock::Client::Gone => return,
                    _ => {}
                }
            }
        })
        .await;

        let mut session = LiveSession::open_at(&url, "t", "p", cfg(TranscribeMode::Smart))
            .await
            .unwrap();
        session.begin_utterance().await.unwrap();
        session.send_audio(chunk()).await.unwrap();
        let turn = session.end_utterance().await.unwrap();
        assert_eq!(
            turn,
            Turn {
                text: "First point. Second point.".into(),
                complete: true
            }
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_turn_the_server_never_completes_is_reported_incomplete() {
        let url = mock::serve(|mut ws| async move {
            loop {
                match mock::next(&mut ws).await {
                    mock::Client::ActivityEnd => {
                        mock::send(&mut ws, mock::final_frame("only half")).await;
                    }
                    mock::Client::Gone => return,
                    _ => {}
                }
            }
        })
        .await;

        let mut session = LiveSession::open_at(&url, "t", "p", verbatim())
            .await
            .unwrap();
        session.begin_utterance().await.unwrap();
        session.send_audio(chunk()).await.unwrap();
        let turn = session
            .end_utterance_with(Duration::from_millis(800))
            .await
            .unwrap();
        assert_eq!(turn.text, "only half");
        assert!(
            !turn.complete,
            "a missing turnComplete must not look finished"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_connection_dropped_mid_turn_is_detected() {
        let url = mock::serve(|mut ws| async move {
            for _ in 0..3 {
                let _ = mock::next(&mut ws).await;
            }
            let _ = ws.close(None).await;
        })
        .await;

        let mut session = LiveSession::open_at(&url, "t", "p", verbatim())
            .await
            .unwrap();
        session.begin_utterance().await.unwrap();
        let sender = session.audio_sender();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !session.is_closed() && std::time::Instant::now() < deadline {
            let _ = sender.send_audio(chunk()).await;
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(session.is_closed());
        match session.end_utterance_with(Duration::from_secs(1)).await {
            Ok(turn) => assert!(!turn.complete),
            Err(_) => {} // activityEnd could not even be sent
        }
    }
}
