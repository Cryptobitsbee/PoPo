// gcp/relay.rs — dictations of any length on a Live API whose turns end
// by themselves after about 3 minutes 42 seconds.
//
// Measured against the real service on 2026-11-29 with `gcp/probe.rs`,
// streaming an 8 min 27 s recording:
//
//   * A turn ends on its own about 222 s after `activityStart`, measured
//     in wall-clock time, in both SMART and VERBATIM. The server sends the
//     text up to that point with `generationComplete` and silently ignores
//     the rest of the turn's audio. That is what cut a user's 8:26
//     dictation at 3:41. None of Google's documentation mentions it.
//   * Audio sent faster than about 4x real time overruns the server's
//     queue, and the connection is closed with "Client overran
//     StreamHandler internal queue size". 4x was accepted; 10x and 50x
//     were not.
//   * A socket with no client traffic is closed about 60 s later
//     ("session idle timeout reached").
//   * A normal 150 s turn completes about 2 s after `activityEnd`.
//
// So a long dictation is carried as a chain of segments, each with its
// own socket and its own single turn:
//
//   1. Audio streams live to the current segment's socket, held back by
//      one second so a cut can still be placed inside that second.
//   2. From 150 s into a segment the relay looks for a pause, and accepts
//      a quieter one at first and a less quiet one as time goes on. The
//      next socket is opened a few seconds before, so it is ready.
//   3. At a pause, the quiet stretch goes to BOTH segments: the end of one
//      and the start of the next. Only silence is duplicated, so no word
//      is lost or repeated. At 195 s, if no pause has come, it cuts at the
//      quietest point of the held-back second.
//   4. Every segment's audio is kept until its text is confirmed. If its
//      socket fails mid-segment (or the server ends its turn early), the
//      segment is sent again from its start on a fresh socket, catching
//      up at 3x real time. If its turn does not complete at the end, the
//      whole segment is replayed on a fresh socket at 3x.
//   5. On release, the last segment is finished and every segment's text
//      is joined in order.
//
// One socket per segment, rather than several turns on one socket, also
// keeps SMART mode's cross-turn voice editing out of it: with turns on
// one socket, SMART would treat each later turn as edits to the text so
// far and return the whole document every time.
//
// The same planning is used offline (`transcribe_recording`) for crash
// recovery and the Test page, which have the whole recording in hand.

use std::ops::Range;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, Result};
use futures::future::BoxFuture;
use futures::StreamExt;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use super::transcribe_live::{replay_finish_timeout, LiveSession, SAMPLE_RATE};

/// Opens a fresh socket with the dictation's setup, already past the
/// `setupComplete` gate.
pub type Opener = Arc<dyn Fn() -> BoxFuture<'static, Result<LiveSession>> + Send + Sync>;

/// 20 ms of 16 kHz mono PCM-16: the unit pauses are measured in.
pub const FRAME_BYTES: usize = 640;
const FRAME_MS: u64 = 20;
const BYTES_PER_SECOND: usize = SAMPLE_RATE as usize * 2;

/// A pause is judged over this many frames (300 ms). When a cut lands in
/// one, this is how much silence both segments share.
const PAUSE_FRAMES: usize = 15;

/// Below this RMS a stretch counts as quiet whatever the speech level.
const ABSOLUTE_QUIET: f32 = 0.002;

/// Largest single audio message, as on the live forwarder.
const MAX_MESSAGE_BYTES: usize = 25_600;

/// The cut reason used at release.
const RELEASE: &str = "release";

/// How a replayed burst may start before pacing applies.
const REPLAY_BURST: Duration = Duration::from_secs(2);

/// All the relay's timing in one place, so tests can run it in seconds.
#[derive(Clone, Debug)]
pub struct Timing {
    /// Start looking for a pause this far into a segment.
    pub seek_after: Duration,
    /// Cut here even without a pause. Well under the ~222 s at which the
    /// server ends a turn itself.
    pub hard_limit: Duration,
    /// Open the next socket this long before `seek_after`.
    pub standby_lead: Duration,
    /// Replace a waiting socket older than this, ahead of the server's
    /// ~60 s idle timeout.
    pub standby_max_idle: Duration,
    /// Audio held back from the socket so a cut can be placed inside it.
    pub holdback: Duration,
    /// How often the relay sends, plans and checks its sockets.
    pub tick: Duration,
    /// Most audio sent in one tick. Above one tick's worth only while
    /// catching up after a reconnect. 3x real time in production.
    pub send_per_tick: Duration,
    /// Multiple of real time for replaying a segment.
    pub replay_speed: u32,
    /// First wait after a failed open; doubles up to 8x.
    pub retry_backoff: Duration,
    /// Fresh-socket attempts for a segment whose live turn failed.
    pub replay_attempts: u32,
    /// Segments replayed at once by `transcribe_recording`.
    pub replay_concurrency: usize,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            seek_after: Duration::from_secs(150),
            hard_limit: Duration::from_secs(195),
            standby_lead: Duration::from_secs(5),
            standby_max_idle: Duration::from_secs(40),
            holdback: Duration::from_secs(1),
            tick: Duration::from_millis(100),
            send_per_tick: Duration::from_millis(300),
            replay_speed: 3,
            retry_backoff: Duration::from_secs(1),
            replay_attempts: 2,
            replay_concurrency: 2,
        }
    }
}

/// The joined result of every segment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelayTranscript {
    pub text: String,
    pub segments: usize,
    /// Each segment's own text, in order. For checking the seams; never
    /// logged (transcripts stay out of logs).
    pub parts: Vec<String>,
}

fn bytes_for(d: Duration) -> usize {
    ((d.as_millis() as usize * BYTES_PER_SECOND) / 1000) & !1
}

fn duration_of(bytes: usize) -> Duration {
    Duration::from_millis((bytes as u64 * 1000) / BYTES_PER_SECOND as u64)
}

/// RMS of one frame of PCM-16, in [0, 1].
fn frame_rms(frame: &[u8]) -> f32 {
    let mut sum = 0f64;
    let mut n = 0usize;
    for pair in frame.chunks_exact(2) {
        let s = i16::from_le_bytes([pair[0], pair[1]]) as f64 / 32768.0;
        sum += s * s;
        n += 1;
    }
    if n == 0 {
        0.0
    } else {
        (sum / n as f64).sqrt() as f32
    }
}

/// The value below which `fraction` of `values` fall.
fn percentile(values: &[f32], fraction: f32) -> f32 {
    if values.is_empty() {
        return 0.0;
    }
    let mut v = values.to_vec();
    let k = ((v.len() - 1) as f32 * fraction.clamp(0.0, 1.0)) as usize;
    let (_, value, _) = v.select_nth_unstable_by(k, |a, b| a.total_cmp(b));
    *value
}

/// The quietest `PAUSE_FRAMES` window starting in `from..=last_start`,
/// RMS at or below which a frame counts as quiet. `level` is the
/// segment's typical loud-frame RMS; `strictness` runs from 0 (only a
/// clear pause) to 1 (a modest dip will do).
fn quiet_threshold(level: f32, strictness: f32) -> f32 {
    (level * (0.05 + 0.20 * strictness.clamp(0.0, 1.0))).max(ABSOLUTE_QUIET)
}

/// Shortest run of quiet frames that counts as a pause: 240 ms when
/// strict, down to 100 ms at the limit.
fn min_pause_frames(strictness: f32) -> usize {
    (12.0 - 7.0 * strictness.clamp(0.0, 1.0)).round() as usize
}

/// The longest run of consecutive frames at or below `threshold` lying
/// within `lo..hi`, at least `min_len` long, as `(start, len)`. Every
/// frame of the run is quiet, so sharing it between two segments can
/// never share part of a word. Earliest wins a tie.
fn longest_quiet_run(
    energies: &[f32],
    lo: usize,
    hi: usize,
    threshold: f32,
    min_len: usize,
) -> Option<(usize, usize)> {
    let hi = hi.min(energies.len());
    let mut best: Option<(usize, usize)> = None;
    let mut run_start = None;
    for i in lo..=hi {
        let quiet = i < hi && energies[i] <= threshold;
        match (quiet, run_start) {
            (true, None) => run_start = Some(i),
            (false, Some(start)) => {
                let len = i - start;
                if len >= min_len.max(1) && best.is_none_or(|(_, l)| len > l) {
                    best = Some((start, len));
                }
                run_start = None;
            }
            _ => {}
        }
    }
    best
}

/// The quietest frame in `lo..hi`. Earliest wins a tie.
fn quietest_frame(energies: &[f32], lo: usize, hi: usize) -> usize {
    let hi = hi.min(energies.len());
    (lo..hi)
        .min_by(|&a, &b| energies[a].total_cmp(&energies[b]))
        .unwrap_or(lo)
}

/// Where to end one segment and start the next, in frames from the
/// segment's start.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CutPlan {
    /// A pause at `start..end`. The ending segment keeps all of it; the
    /// next starts with its last `PAUSE_FRAMES` (or all of a shorter one).
    Pause { start: usize, end: usize },
    /// No pause: end one segment and start the next at `at`, no overlap.
    Forced { at: usize },
}

impl CutPlan {
    /// `(end of this segment, start of the next)`, in frames.
    fn bounds(self) -> (usize, usize) {
        match self {
            CutPlan::Pause { start, end } => (end, start.max(end.saturating_sub(PAUSE_FRAMES))),
            CutPlan::Forced { at } => (at, at),
        }
    }
}

/// Choose a cut among frames `from..energies.len()`. With `force`, the
/// quietest frame is taken when there is no pause.
fn plan_cut(energies: &[f32], from: usize, strictness: f32, force: bool) -> Option<CutPlan> {
    let level = percentile(energies, 0.8);
    let threshold = quiet_threshold(level, strictness);
    if let Some((start, len)) = longest_quiet_run(
        energies,
        from,
        energies.len(),
        threshold,
        min_pause_frames(strictness),
    ) {
        return Some(CutPlan::Pause {
            start,
            end: start + len,
        });
    }
    force.then(|| CutPlan::Forced {
        at: quietest_frame(energies, from, energies.len()).max(from),
    })
}

/// Split a whole recording into byte ranges no longer than `hard_limit`,
/// cut at pauses where there are any. Consecutive ranges overlap only by
/// a shared pause.
pub fn plan_segments(pcm: &[u8], timing: &Timing) -> Vec<Range<usize>> {
    let energies: Vec<f32> = pcm.chunks_exact(FRAME_BYTES).map(frame_rms).collect();
    let seek = ((timing.seek_after.as_millis() as u64 / FRAME_MS) as usize).max(1);
    let hard = ((timing.hard_limit.as_millis() as u64 / FRAME_MS) as usize).max(seek + 1);
    let hard_bytes = hard * FRAME_BYTES;

    let mut ranges = Vec::new();
    let mut start = 0usize;
    while pcm.len() - start * FRAME_BYTES > hard_bytes {
        let (lo, hi) = (start + seek, start + hard);
        let level = percentile(&energies[start..hi.min(energies.len())], 0.8);
        // Prefer the clearest pause in the window; relax only if needed.
        let pause = [0.0f32, 0.5, 1.0].iter().find_map(|&s| {
            longest_quiet_run(
                &energies,
                lo,
                hi,
                quiet_threshold(level, s),
                min_pause_frames(s),
            )
        });
        let plan = match pause {
            Some((run, len)) => CutPlan::Pause {
                start: run,
                end: run + len,
            },
            None => CutPlan::Forced {
                at: quietest_frame(&energies, lo, hi),
            },
        };
        let (end, next) = plan.bounds();
        ranges.push(start * FRAME_BYTES..end * FRAME_BYTES);
        start = next;
    }
    ranges.push(start * FRAME_BYTES..pcm.len());
    ranges
}

/// Join segment texts in order.
fn join_texts(texts: Vec<String>) -> String {
    texts
        .iter()
        .map(|t| t.trim())
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Send `audio` into an open turn, no faster than `speed` x real time
/// after an initial `REPLAY_BURST`.
async fn send_paced(session: &mut LiveSession, audio: &[u8], speed: u32) -> Result<()> {
    let started = Instant::now();
    let burst = bytes_for(REPLAY_BURST);
    let step = bytes_for(Duration::from_millis(100));
    let mut sent = 0usize;
    while sent < audio.len() {
        let size = if sent < burst {
            MAX_MESSAGE_BYTES
        } else {
            step
        };
        let end = (sent + size).min(audio.len());
        session.send_audio(audio[sent..end].to_vec()).await?;
        sent = end;
        if sent > burst {
            let due = duration_of(sent - burst) / speed.max(1);
            if let Some(wait) = due.checked_sub(started.elapsed()) {
                tokio::time::sleep(wait).await;
            }
        }
    }
    Ok(())
}

/// Transcribe one segment's audio on a fresh socket.
async fn replay(opener: &Opener, audio: &[u8], speed: u32) -> Result<String> {
    let mut session = opener().await?;
    let result = async {
        session.begin_utterance().await?;
        send_paced(&mut session, audio, speed).await?;
        session
            .end_utterance_with(replay_finish_timeout(
                duration_of(audio.len()).as_millis() as u64
            ))
            .await
    }
    .await;
    session.close().await;
    let turn = result?;
    if !turn.complete {
        return Err(anyhow!("the turn did not complete"));
    }
    Ok(turn.text)
}

async fn replay_with_retries(
    index: usize,
    opener: &Opener,
    audio: &[u8],
    timing: &Timing,
) -> Result<String> {
    let mut last = anyhow!("no attempt made");
    for attempt in 0..timing.replay_attempts.max(1) {
        if attempt > 0 {
            tokio::time::sleep(timing.retry_backoff * 2u32.pow(attempt.min(3))).await;
        }
        match replay(opener, audio, timing.replay_speed).await {
            Ok(text) => {
                tracing::info!(
                    "relay: segment {index} transcribed by replay ({:.0}s of audio)",
                    duration_of(audio.len()).as_secs_f32()
                );
                return Ok(text);
            }
            Err(e) => {
                tracing::warn!(
                    "relay: segment {index} replay attempt {} failed: {e:#}",
                    attempt + 1
                );
                last = e;
            }
        }
    }
    Err(last.context(format!("segment {index} could not be transcribed")))
}

/// Finish a segment cut from the live stream: flush what its socket has
/// not had yet, close the turn, and fall back to a replay if the live
/// turn does not complete.
async fn finish_segment(
    index: usize,
    session: Option<LiveSession>,
    sent: usize,
    audio: Vec<u8>,
    opener: Opener,
    timing: Timing,
) -> Result<String> {
    // A socket that died, or whose turn the server already ended, will
    // not complete this segment; go straight to a replay.
    if let Some(mut session) = session.filter(|s| !s.server_ended_turn() && !s.is_closed()) {
        let outcome = async {
            send_paced(
                &mut session,
                &audio[sent.min(audio.len())..],
                timing.replay_speed,
            )
            .await?;
            session.end_utterance().await
        }
        .await;
        session.close().await;
        match outcome {
            Ok(turn) if turn.complete => {
                tracing::info!(
                    "relay: segment {index} complete ({:.0}s, {} words)",
                    duration_of(audio.len()).as_secs_f32(),
                    turn.text.split_whitespace().count()
                );
                return Ok(turn.text);
            }
            Ok(_) => tracing::warn!("relay: segment {index} turn incomplete; replaying"),
            Err(e) => tracing::warn!("relay: segment {index} turn failed ({e:#}); replaying"),
        }
    }
    replay_with_retries(index, &opener, &audio, &timing).await
}

/// Transcribe a whole recording that is already in hand (recovery, the
/// Test page): split at pauses, replay the segments in parallel at a
/// pace the server accepts, and join them in order.
pub async fn transcribe_recording(opener: Opener, pcm: &[u8], timing: Timing) -> Result<String> {
    let ranges = plan_segments(pcm, &timing);
    let count = ranges.len();
    tracing::info!(
        "relay: transcribing {:.0}s of audio in {count} segment(s)",
        duration_of(pcm.len()).as_secs_f32()
    );
    let texts: Vec<Result<String>> = futures::stream::iter(ranges.into_iter().enumerate())
        .map(|(index, range)| {
            let opener = opener.clone();
            let timing = timing.clone();
            let audio = pcm[range].to_vec();
            async move { replay_with_retries(index, &opener, &audio, &timing).await }
        })
        .buffered(timing.replay_concurrency.max(1))
        .collect()
        .await;
    Ok(join_texts(texts.into_iter().collect::<Result<Vec<_>>>()?))
}

// ── Live relay ───────────────────────────────────────────────────────

enum Command {
    Audio(Vec<u8>),
    Finish,
    Abort,
}

/// Cloneable audio input for the chunk forwarder.
#[derive(Clone)]
pub struct RelaySender {
    commands: mpsc::Sender<Command>,
}

impl RelaySender {
    /// Queue 16 kHz mono PCM-16 for the dictation. Back-pressure, never a
    /// drop.
    pub async fn send_audio(&self, pcm16: Vec<u8>) -> Result<()> {
        self.commands
            .send(Command::Audio(pcm16))
            .await
            .map_err(|_| anyhow!("the transcription relay has stopped"))
    }
}

/// A running dictation of any length. See the module comment.
pub struct Relay {
    commands: mpsc::Sender<Command>,
    task: JoinHandle<Result<RelayTranscript>>,
}

impl Relay {
    /// Start relaying on `first`, an open socket with no turn begun yet.
    pub fn start(first: LiveSession, opener: Opener, timing: Timing) -> Self {
        let (commands, receiver) = mpsc::channel(256);
        let task = tokio::spawn(run(first, opener, timing, receiver));
        Self { commands, task }
    }

    pub fn sender(&self) -> RelaySender {
        RelaySender {
            commands: self.commands.clone(),
        }
    }

    /// Queue audio from the release-time tail flush.
    pub async fn send_audio(&self, pcm16: Vec<u8>) -> Result<()> {
        self.sender().send_audio(pcm16).await
    }

    /// End the dictation and wait for every segment's text.
    pub async fn finish(self) -> Result<RelayTranscript> {
        let _ = self.commands.send(Command::Finish).await;
        self.task
            .await
            .map_err(|e| anyhow!("transcription relay task failed: {e}"))?
    }

    /// Abandon the dictation: close every socket without waiting.
    pub async fn abort(self) {
        let _ = self.commands.send(Command::Abort).await;
        let _ = tokio::time::timeout(Duration::from_secs(2), self.task).await;
    }
}

/// One stretch of the dictation, carried by at most one socket.
struct Segment {
    session: Option<LiveSession>,
    /// All of this segment's audio, kept until its text is confirmed.
    audio: Vec<u8>,
    /// How much of `audio` the socket has been sent.
    sent: usize,
    /// RMS of each complete frame of `audio`.
    energies: Vec<f32>,
}

impl Segment {
    fn new(session: Option<LiveSession>, audio: Vec<u8>) -> Self {
        let mut segment = Self {
            session,
            audio,
            sent: 0,
            energies: Vec::new(),
        };
        segment.analyze();
        segment
    }

    fn analyze(&mut self) {
        let frames = self.audio.len() / FRAME_BYTES;
        for i in self.energies.len()..frames {
            let frame = &self.audio[i * FRAME_BYTES..(i + 1) * FRAME_BYTES];
            self.energies.push(frame_rms(frame));
        }
    }

    /// How far into its life the segment is, for the cut limits. The
    /// longer of its audio and its socket's age, since the server's own
    /// limit is wall-clock and the socket may have waited before its turn.
    fn elapsed(&self) -> Duration {
        let audio = duration_of(self.audio.len());
        self.session.as_ref().map_or(audio, |s| audio.max(s.age()))
    }
}

enum Standby {
    Idle,
    Opening(JoinHandle<Result<LiveSession>>),
    Ready {
        session: LiveSession,
        since: Instant,
    },
    Backoff {
        until: Instant,
    },
}

struct State {
    timing: Timing,
    opener: Opener,
    current: Segment,
    standby: Standby,
    open_failures: u32,
    finished: Vec<JoinHandle<Result<String>>>,
    next_index: usize,
}

async fn run(
    first: LiveSession,
    opener: Opener,
    timing: Timing,
    mut commands: mpsc::Receiver<Command>,
) -> Result<RelayTranscript> {
    let mut state = State {
        timing: timing.clone(),
        opener,
        current: Segment::new(None, Vec::new()),
        standby: Standby::Idle,
        open_failures: 0,
        finished: Vec::new(),
        next_index: 0,
    };
    state.adopt(first).await;

    let mut ticker = tokio::time::interval(timing.tick);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            command = commands.recv() => match command {
                Some(Command::Audio(bytes)) => {
                    state.current.audio.extend_from_slice(&bytes);
                    state.current.analyze();
                }
                Some(Command::Finish) => return state.finish().await,
                Some(Command::Abort) | None => {
                    state.abort().await;
                    return Err(anyhow!("dictation abandoned"));
                }
            },
            _ = ticker.tick() => state.step().await,
        }
    }
}

impl State {
    /// Give the current segment a socket and begin its turn.
    async fn adopt(&mut self, mut session: LiveSession) {
        match session.begin_utterance().await {
            Ok(()) => {
                self.current.session = Some(session);
                self.current.sent = 0;
            }
            Err(e) => {
                tracing::warn!("relay: could not start a turn on a new socket: {e:#}");
                session.close().await;
            }
        }
    }

    fn take_ready_standby(&mut self) -> Option<LiveSession> {
        match std::mem::replace(&mut self.standby, Standby::Idle) {
            Standby::Ready { session, .. } => Some(session),
            other => {
                self.standby = other;
                None
            }
        }
    }

    async fn maintain_standby(&mut self) {
        let expiring = self
            .current
            .session
            .as_ref()
            .is_some_and(|s| s.is_expiring());
        let wanted = self.current.session.is_none()
            || expiring
            || self.current.elapsed() + self.timing.standby_lead >= self.timing.seek_after;

        self.standby = match std::mem::replace(&mut self.standby, Standby::Idle) {
            Standby::Opening(handle) if handle.is_finished() => match handle.await {
                Ok(Ok(session)) => {
                    self.open_failures = 0;
                    Standby::Ready {
                        session,
                        since: Instant::now(),
                    }
                }
                outcome => {
                    let reason = match outcome {
                        Ok(Err(e)) => format!("{e:#}"),
                        Err(e) => e.to_string(),
                        Ok(Ok(_)) => unreachable!(),
                    };
                    self.open_failures += 1;
                    let wait = self.timing.retry_backoff * 2u32.pow(self.open_failures.min(4) - 1);
                    tracing::warn!(
                        "relay: opening the next socket failed ({reason}); retrying in {}ms",
                        wait.as_millis()
                    );
                    Standby::Backoff {
                        until: Instant::now() + wait,
                    }
                }
            },
            Standby::Ready { mut session, since }
                if since.elapsed() > self.timing.standby_max_idle =>
            {
                // Closed by the server soon if left idle; replace it.
                tokio::spawn(async move { session.close().await });
                Standby::Idle
            }
            Standby::Backoff { until } if Instant::now() >= until => Standby::Idle,
            other => other,
        };

        if wanted && matches!(self.standby, Standby::Idle) {
            let opener = self.opener.clone();
            self.standby = Standby::Opening(tokio::spawn(async move { opener().await }));
        }
    }

    /// End the current segment: frames before `keep_until` (bytes) are
    /// its audio, and the next segment starts at `next_from`.
    async fn cut(&mut self, keep_until: usize, next_from: usize, why: &str) {
        // At release there is no next segment to give the standby to.
        let next_session = if why == RELEASE {
            None
        } else {
            self.take_ready_standby()
        };
        let tail = self.current.audio[next_from.min(self.current.audio.len())..].to_vec();
        let mut old = std::mem::replace(&mut self.current, Segment::new(None, tail));
        old.audio.truncate(keep_until);
        if old.audio.is_empty() {
            // Nothing to transcribe (a socket failed before any audio, or
            // release came right after a cut). Don't pay for an empty turn.
            if let Some(mut session) = old.session.take() {
                tokio::spawn(async move {
                    session.abort_utterance().await;
                    session.close().await;
                });
            }
            if let Some(session) = next_session {
                self.adopt(session).await;
            }
            return;
        }
        let index = self.next_index;
        self.next_index += 1;
        let next = if why == RELEASE {
            "last segment"
        } else if next_session.is_some() {
            "next socket ready"
        } else {
            "next socket still opening"
        };
        tracing::info!(
            "relay: segment {index} ends at {:.1}s ({why}); {next}",
            duration_of(keep_until).as_secs_f32()
        );
        self.finished.push(tokio::spawn(finish_segment(
            index,
            old.session,
            old.sent,
            old.audio,
            self.opener.clone(),
            self.timing.clone(),
        )));
        if let Some(session) = next_session {
            self.adopt(session).await;
        }
    }

    async fn step(&mut self) {
        self.maintain_standby().await;

        if self.current.session.is_none() {
            if let Some(session) = self.take_ready_standby() {
                self.adopt(session).await;
            }
        }

        // A dead socket, or a turn the server ended by itself (it then
        // ignores the rest of the turn's audio): hand the whole segment
        // to a replay and carry on with a new one.
        let lost = self.current.session.as_ref().and_then(|s| {
            if s.is_closed() {
                Some("socket closed")
            } else if s.server_ended_turn() {
                Some("server ended the turn early")
            } else {
                None
            }
        });
        if let Some(why) = lost {
            // Not a cut: the buffer's end can fall mid-word, and both
            // halves would then report that word. Keep the segment whole
            // and send it again from its start on a fresh socket, which
            // the next step adopts (catching up at `send_per_tick`).
            tracing::warn!(
                "relay: segment {} lost its socket ({why}); re-sending it on a new one",
                self.next_index
            );
            if let Some(mut dead) = self.current.session.take() {
                tokio::spawn(async move {
                    dead.abort_utterance().await;
                    dead.close().await;
                });
            }
            self.current.sent = 0;
            return;
        }

        let elapsed = self.current.elapsed();
        let expiring = self
            .current
            .session
            .as_ref()
            .is_some_and(|s| s.is_expiring());
        let standby_ready = matches!(self.standby, Standby::Ready { .. });
        // `goAway` gives about 60 s; take the next socket as soon as it
        // is ready, pause or not.
        let hard = elapsed >= self.timing.hard_limit || (expiring && standby_ready);
        let seeking = elapsed >= self.timing.seek_after || expiring;
        if hard || (seeking && standby_ready) {
            let window = self
                .timing
                .hard_limit
                .saturating_sub(self.timing.seek_after);
            let strictness = if expiring || window.is_zero() {
                1.0
            } else {
                elapsed.saturating_sub(self.timing.seek_after).as_secs_f32() / window.as_secs_f32()
            };
            let from = self.current.sent.div_ceil(FRAME_BYTES);
            if let Some(plan) = plan_cut(&self.current.energies, from, strictness, hard) {
                let (end, next) = plan.bounds();
                let end = (end * FRAME_BYTES).max(self.current.sent);
                let next = next * FRAME_BYTES;
                let why = match plan {
                    CutPlan::Pause { .. } => "pause",
                    CutPlan::Forced { .. } => "no pause before the limit",
                };
                self.cut(end, next, why).await;
                return;
            }
        }

        self.send_due().await;
    }

    /// Send what is due to the current socket: everything, or once a cut
    /// may be near everything older than the holdback, at most one
    /// tick's budget. At release, `finish_segment` sends the rest.
    async fn send_due(&mut self) {
        // The holdback only matters once a cut may be near. Before that,
        // stream everything, so a short dictation behaves exactly as it
        // did on a single socket.
        let near_cut = self.current.elapsed() + self.timing.holdback >= self.timing.seek_after
            || self
                .current
                .session
                .as_ref()
                .is_some_and(|s| s.is_expiring());
        let Some(session) = self.current.session.as_mut() else {
            return;
        };
        let audio = &self.current.audio;
        let limit = if !near_cut {
            audio.len()
        } else {
            audio.len().saturating_sub(bytes_for(self.timing.holdback))
        };
        let end = limit.min(self.current.sent + bytes_for(self.timing.send_per_tick)) & !1;
        if end <= self.current.sent {
            return;
        }
        for chunk in audio[self.current.sent..end].chunks(MAX_MESSAGE_BYTES) {
            if session.send_audio(chunk.to_vec()).await.is_err() {
                // The socket is gone; the next step replays this segment.
                return;
            }
        }
        self.current.sent = end;
    }

    async fn finish(mut self) -> Result<RelayTranscript> {
        if self.current.session.is_none() {
            if let Some(session) = self.take_ready_standby() {
                self.adopt(session).await;
            }
        }
        let len = self.current.audio.len();
        self.cut(len, len, RELEASE).await;
        self.drop_standby();

        let segments = self.finished.len();
        let mut texts = Vec::with_capacity(segments);
        for handle in std::mem::take(&mut self.finished) {
            texts.push(
                handle
                    .await
                    .map_err(|e| anyhow!("segment task failed: {e}"))??,
            );
        }
        Ok(RelayTranscript {
            parts: texts.clone(),
            text: join_texts(texts),
            segments,
        })
    }

    fn drop_standby(&mut self) {
        match std::mem::replace(&mut self.standby, Standby::Idle) {
            Standby::Ready { mut session, .. } => {
                tokio::spawn(async move { session.close().await });
            }
            Standby::Opening(handle) => {
                // Close it when it finishes opening, so it isn't left
                // idle until the server times it out.
                tokio::spawn(async move {
                    if let Ok(Ok(mut session)) = handle.await {
                        session.close().await;
                    }
                });
            }
            _ => {}
        }
    }

    async fn abort(mut self) {
        if let Some(mut session) = self.current.session.take() {
            session.abort_utterance().await;
            session.close().await;
        }
        self.drop_standby();
        for handle in self.finished.drain(..) {
            handle.abort();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gcp::transcribe_live::mock;
    use crate::gcp::transcribe_live::TranscribeMode;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// Marker carried by the first sample of every frame of word `id`.
    const MARK: i16 = 20_000;

    /// A synthetic recording: words of 400 ms separated by gaps, each
    /// word's frames tagged with its id so the mock server can say which
    /// words it heard. `gap_ms` 0 means continuous speech.
    fn speech(words: usize, gap_ms: usize) -> Vec<u8> {
        let mut pcm = Vec::new();
        let frame_samples = FRAME_BYTES / 2;
        for id in 0..words {
            for _ in 0..20 {
                for i in 0..frame_samples {
                    let s = if i == 0 {
                        MARK + id as i16
                    } else if i % 2 == 0 {
                        9_000
                    } else {
                        -9_000
                    };
                    pcm.extend_from_slice(&s.to_le_bytes());
                }
            }
            for _ in 0..gap_ms / FRAME_MS as usize {
                for i in 0..frame_samples {
                    let s: i16 = if i % 2 == 0 { 20 } else { -20 };
                    pcm.extend_from_slice(&s.to_le_bytes());
                }
            }
        }
        pcm
    }

    /// The words a stretch of audio contains, as the mock "transcribes".
    fn words_in(audio: &[u8]) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for frame in audio.chunks_exact(FRAME_BYTES) {
            let first = i16::from_le_bytes([frame[0], frame[1]]);
            if first >= MARK {
                let word = format!("w{}", first - MARK);
                if out.last() != Some(&word) {
                    out.push(word);
                }
            }
        }
        out
    }

    fn expected(words: usize) -> String {
        (0..words)
            .map(|i| format!("w{i}"))
            .collect::<Vec<_>>()
            .join(" ")
    }

    #[derive(Default)]
    struct Behaviour {
        /// Connection numbers (0-based) to drop after a few audio frames.
        drop_mid_turn: Vec<usize>,
        /// Connection numbers that never answer setup.
        refuse: Vec<usize>,
        /// Connection numbers whose turn the server ends by itself after a
        /// few frames, as Vertex does ~222 s in: it sends what it heard
        /// with `generationComplete`, then ignores the rest and never
        /// answers `activityEnd`.
        end_turn_early: Vec<usize>,
    }

    /// A mock Live API accepting any number of connections. Each turn is
    /// answered with the words its audio contained, then
    /// `generationComplete`. Returns the opener and a connection counter.
    async fn server(behaviour: Behaviour) -> (Opener, Arc<AtomicUsize>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let count = Arc::new(AtomicUsize::new(0));
        let accepted = count.clone();
        let behaviour = Arc::new(behaviour);
        tokio::spawn(async move {
            loop {
                let Ok((tcp, _)) = listener.accept().await else {
                    return;
                };
                let n = accepted.fetch_add(1, Ordering::SeqCst);
                let behaviour = behaviour.clone();
                tokio::spawn(async move {
                    let Ok(mut ws) = tokio_tungstenite::accept_async(tcp).await else {
                        return;
                    };
                    let _setup = futures::StreamExt::next(&mut ws).await;
                    if behaviour.refuse.contains(&n) {
                        let _ = futures::SinkExt::close(&mut ws).await;
                        return;
                    }
                    mock::send(&mut ws, serde_json::json!({ "setupComplete": {} })).await;
                    let mut audio = Vec::new();
                    let mut frames = 0;
                    let mut ended_by_server = false;
                    loop {
                        match mock::next(&mut ws).await {
                            mock::Client::Audio(_) if ended_by_server => {}
                            mock::Client::Audio(bytes) => {
                                audio.extend_from_slice(&bytes);
                                frames += 1;
                                if frames == 5 && behaviour.drop_mid_turn.contains(&n) {
                                    let _ = futures::SinkExt::close(&mut ws).await;
                                    return;
                                }
                                if frames == 5 && behaviour.end_turn_early.contains(&n) {
                                    ended_by_server = true;
                                    let text = words_in(&audio).join(" ");
                                    mock::send(&mut ws, mock::final_frame(&text)).await;
                                    mock::send(
                                        &mut ws,
                                        serde_json::json!({ "serverContent": { "generationComplete": true } }),
                                    )
                                    .await;
                                }
                            }
                            mock::Client::ActivityEnd if ended_by_server => {}
                            mock::Client::ActivityEnd => {
                                let text = words_in(&audio).join(" ");
                                if !text.is_empty() {
                                    mock::send(&mut ws, mock::final_frame(&text)).await;
                                }
                                mock::send(
                                    &mut ws,
                                    serde_json::json!({ "serverContent": { "generationComplete": true } }),
                                )
                                .await;
                            }
                            mock::Client::ActivityStart => {}
                            mock::Client::Gone => return,
                        }
                    }
                });
            }
        });
        let opener: Opener = Arc::new(move || {
            let url = url.clone();
            Box::pin(async move { mock::connect(&url, TranscribeMode::Verbatim).await })
        });
        (opener, count)
    }

    /// Fast timing: segments of 3–5 s of audio, sent as fast as the
    /// test feeds it.
    fn fast() -> Timing {
        Timing {
            seek_after: Duration::from_secs(3),
            hard_limit: Duration::from_secs(5),
            standby_lead: Duration::from_secs(1),
            standby_max_idle: Duration::from_secs(30),
            holdback: Duration::from_secs(1),
            tick: Duration::from_millis(5),
            send_per_tick: Duration::from_secs(5),
            replay_speed: 1_000,
            retry_backoff: Duration::from_millis(20),
            replay_attempts: 3,
            replay_concurrency: 3,
        }
    }

    /// Stream `pcm` through a relay in 100 ms chunks, waiting for each
    /// chunk to be planned before the next, as real time would.
    async fn dictate(opener: Opener, pcm: &[u8], timing: Timing) -> Result<RelayTranscript> {
        let first = opener().await.unwrap();
        let relay = Relay::start(first, opener, timing);
        let sender = relay.sender();
        for chunk in pcm.chunks(3_200) {
            sender.send_audio(chunk.to_vec()).await.unwrap();
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
        relay.finish().await
    }

    #[test]
    fn quiet_frames_are_found_and_loud_ones_are_not() {
        let mut energies = vec![0.3f32; 100];
        for e in &mut energies[40..60] {
            *e = 0.001;
        }
        let plan = plan_cut(&energies, 0, 0.0, false).unwrap();
        assert_eq!(plan, CutPlan::Pause { start: 40, end: 60 });
        // This segment keeps the whole pause; the next starts with its
        // last 300 ms. Both sides of the cut are inside the pause.
        assert_eq!(plan.bounds(), (60, 45));

        let loud = vec![0.3f32; 100];
        assert_eq!(plan_cut(&loud, 0, 1.0, false), None);
        assert!(matches!(
            plan_cut(&loud, 10, 1.0, true),
            Some(CutPlan::Forced { at }) if at >= 10
        ));
    }

    #[test]
    fn a_short_pause_is_shared_whole_and_a_blip_is_not_a_pause() {
        let mut energies = vec![0.3f32; 100];
        for e in &mut energies[50..58] {
            *e = 0.001; // 160 ms
        }
        energies[20] = 0.0; // one 20 ms dip
        assert_eq!(
            plan_cut(&energies, 0, 0.0, false),
            None,
            "160 ms is too short when strict"
        );
        let plan = plan_cut(&energies, 0, 1.0, false).unwrap();
        assert_eq!(plan, CutPlan::Pause { start: 50, end: 58 });
        assert_eq!(plan.bounds(), (58, 50));
    }

    #[test]
    fn a_cut_never_lands_before_what_was_already_sent() {
        let mut energies = vec![0.3f32; 100];
        for e in &mut energies[5..25] {
            *e = 0.0;
        }
        // The pause at 5..25 is behind `from`, so it must not be chosen.
        assert!(!matches!(
            plan_cut(&energies, 30, 0.0, false),
            Some(CutPlan::Pause { start, .. }) if start < 30
        ));
    }

    #[test]
    fn plans_cover_the_recording_with_only_pauses_shared() {
        let timing = fast();
        let pcm = speech(60, 300); // 42 s
        let ranges = plan_segments(&pcm, &timing);
        assert!(ranges.len() >= 8, "got {} segments", ranges.len());
        assert_eq!(ranges.first().unwrap().start, 0);
        assert_eq!(ranges.last().unwrap().end, pcm.len());
        for pair in ranges.windows(2) {
            assert!(pair[1].start <= pair[0].end, "a gap between segments");
            let shared = &pcm[pair[1].start..pair[0].end];
            assert!(words_in(shared).is_empty(), "segments share speech");
        }
        for r in &ranges {
            assert!(duration_of(r.len()) <= timing.hard_limit);
        }
        let joined: Vec<String> = ranges
            .iter()
            .flat_map(|r| words_in(&pcm[r.clone()]))
            .collect();
        assert_eq!(joined.join(" "), expected(60));
    }

    #[test]
    fn continuous_speech_is_still_split_within_the_limit() {
        let timing = fast();
        let pcm = speech(40, 0);
        let ranges = plan_segments(&pcm, &timing);
        assert!(ranges.len() >= 4);
        for r in &ranges {
            assert!(duration_of(r.len()) <= timing.hard_limit);
        }
        assert_eq!(ranges.last().unwrap().end, pcm.len());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_long_dictation_is_relayed_without_losing_or_repeating_words() {
        let (opener, connections) = server(Behaviour::default()).await;
        let pcm = speech(60, 300); // 42 s → about ten 3–5 s segments
        let result = dictate(opener, &pcm, fast()).await.unwrap();
        assert_eq!(result.text, expected(60));
        assert!(result.segments >= 8, "only {} segments", result.segments);
        // One socket per segment, plus at most one standby left unused.
        assert!(connections.load(Ordering::SeqCst) <= result.segments + 1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_socket_dropped_mid_segment_is_replayed() {
        let (opener, _) = server(Behaviour {
            drop_mid_turn: vec![2],
            ..Default::default()
        })
        .await;
        let pcm = speech(40, 300);
        let result = dictate(opener, &pcm, fast()).await.unwrap();
        assert_eq!(result.text, expected(40));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_turn_the_server_ends_early_is_replayed_in_full() {
        // The failure that cut a real 8:26 dictation at 3:41.
        let (opener, _) = server(Behaviour {
            end_turn_early: vec![0, 3],
            ..Default::default()
        })
        .await;
        let pcm = speech(40, 300);
        let result = tokio::time::timeout(Duration::from_secs(20), dictate(opener, &pcm, fast()))
            .await
            .expect("relay hung on a turn the server ended")
            .unwrap();
        assert_eq!(result.text, expected(40));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_failed_open_is_retried() {
        let (opener, _) = server(Behaviour {
            refuse: vec![1, 2],
            ..Default::default()
        })
        .await;
        let pcm = speech(30, 300);
        let result = dictate(opener, &pcm, fast()).await.unwrap();
        assert_eq!(result.text, expected(30));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn continuous_speech_is_relayed_with_nothing_missing() {
        let (opener, _) = server(Behaviour::default()).await;
        let pcm = speech(30, 0);
        let result = dictate(opener, &pcm, fast()).await.unwrap();
        // A forced cut may split one word between two segments; nothing
        // may be missing and nothing else may repeat.
        let mut words: Vec<&str> = result.text.split(' ').collect();
        words.dedup();
        assert_eq!(words.join(" "), expected(30));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_short_dictation_is_one_segment() {
        let (opener, connections) = server(Behaviour::default()).await;
        let pcm = speech(3, 200);
        let result = dictate(opener, &pcm, fast()).await.unwrap();
        assert_eq!(result.text, expected(3));
        assert_eq!(result.segments, 1);
        assert_eq!(
            connections.load(Ordering::SeqCst),
            1,
            "no standby for a short one"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_whole_recording_is_transcribed_offline() {
        let (opener, _) = server(Behaviour {
            drop_mid_turn: vec![1],
            ..Default::default()
        })
        .await;
        let pcm = speech(50, 250);
        let text = transcribe_recording(opener, &pcm, fast()).await.unwrap();
        assert_eq!(text, expected(50));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn abort_closes_without_a_result() {
        let (opener, _) = server(Behaviour::default()).await;
        let first = opener().await.unwrap();
        let relay = Relay::start(first, opener, fast());
        relay.send_audio(speech(2, 100)).await.unwrap();
        tokio::time::timeout(Duration::from_secs(3), relay.abort())
            .await
            .expect("abort hung");
    }

    #[test]
    fn production_timing_stays_inside_the_measured_server_limits() {
        let t = Timing::default();
        // The server ends a turn at ~222 s of wall time.
        assert!(t.hard_limit <= Duration::from_secs(200));
        assert!(t.seek_after < t.hard_limit);
        // A waiting socket is closed after ~60 s idle.
        assert!(t.standby_max_idle <= Duration::from_secs(45));
        // 4x was accepted, 10x overran the server's queue.
        assert!(t.replay_speed <= 3);
        assert!(bytes_for(t.send_per_tick) <= 3 * bytes_for(t.tick));
        // A replayed segment fits comfortably inside one turn.
        let replay_wall = t.hard_limit / t.replay_speed + REPLAY_BURST;
        assert!(replay_wall < Duration::from_secs(120));
    }
}
