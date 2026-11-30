// commands/test.rs — Phase E: Test page real dictation pipeline.
//
// Provides two commands that wire the Test page's "Hold to Dictate"
// button to the same cpal + transcription pipeline used by the global
// hotkey — but WITHOUT the paste step. The transcript is returned to
// the Test page for display only.
//
// Commands:
//   cmd_test_dictate_start(mic_id?)  — open mic, start waveform events
//   cmd_test_dictate_stop()          — close mic, transcribe, emit result
//
// Events emitted (same shape as pill events so existing React hooks work):
//   test:waveform  { bars: [f32; 16] }  — 25 Hz while recording
//   test:transcript { text: String, error: Option<String> }
//
// State is managed via TestRecordingState (separate from PopoState so
// we don't pollute the hotkey state machine with test-mode concerns).

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::audio::{self, capture::CaptureHandle, processor};
use crate::gcp::{self, auth::Authenticator, GcpConfig};
use crate::hotkey::PopoState;

// ── Shared state ────────────────────────────────────────────────────

/// In-flight test recording. Held in Tauri managed state so both
/// start + stop commands can access it.
struct TestSession {
    /// Owned handle — dropping this stops cpal.
    handle: CaptureHandle,
    /// Shared ring buffer (same Arc the waveform task reads from).
    samples: Arc<Mutex<VecDeque<f32>>>,
    /// Flipped to `false` to stop the waveform task and the collector.
    running: Arc<AtomicBool>,
    /// The whole test recording as 16 kHz PCM-16, filled by `collector`.
    /// The ring holds only the last three minutes, so reading it at stop
    /// (as this page did before Session 66) lost the start of anything
    /// longer.
    collected: Arc<Mutex<Vec<u8>>>,
    collector: Option<std::thread::JoinHandle<()>>,
}

/// Longest test recording kept: 15 minutes, ~29 MB. A microphone check
/// needs far less; this only bounds memory if Stop is never pressed.
const MAX_TEST_SECONDS: usize = 15 * 60;

/// Copy new audio out of the ring into `collected` every 250 ms, by
/// absolute position (the same reader the dictation journal uses), until
/// `running` goes false; then take what is left and exit.
fn spawn_collector(
    samples: Arc<Mutex<VecDeque<f32>>>,
    diag: Arc<audio::capture::CaptureDiagnostics>,
    input_rate: u32,
    running: Arc<AtomicBool>,
    collected: Arc<Mutex<Vec<u8>>>,
) -> Option<std::thread::JoinHandle<()>> {
    use audio::pcm::{aligned_input_len, f32_to_pcm16_bytes, resample_to_16k, TARGET_SR};
    let cap = MAX_TEST_SECONDS * TARGET_SR * 2;
    std::thread::Builder::new()
        .name("popo-test-collector".into())
        .spawn(move || {
            let mut consumed: u64 = 0;
            loop {
                std::thread::sleep(Duration::from_millis(250));
                let stopping = !running.load(Ordering::Relaxed);
                let chunk: Vec<f32> = {
                    let Ok(ring) = samples.lock() else { return };
                    // Read under the lock: the audio callback updates the
                    // ring and this counter while holding it.
                    let total = diag.samples_written.load(Ordering::Relaxed);
                    if total <= consumed {
                        Vec::new()
                    } else {
                        let (offset, lost) =
                            audio::capture::new_samples_offset(consumed, total, ring.len());
                        let mut take = ring.len().saturating_sub(offset);
                        if !stopping {
                            take = aligned_input_len(take, input_rate);
                        }
                        consumed += lost + take as u64;
                        ring.iter().skip(offset).take(take).copied().collect()
                    }
                };
                if !chunk.is_empty() {
                    let resampled = if input_rate as usize == TARGET_SR {
                        chunk
                    } else {
                        resample_to_16k(&chunk, input_rate as usize)
                    };
                    let bytes = f32_to_pcm16_bytes(&resampled);
                    if let Ok(mut out) = collected.lock() {
                        let room = cap.saturating_sub(out.len());
                        out.extend_from_slice(&bytes[..bytes.len().min(room)]);
                    }
                }
                if stopping {
                    return;
                }
            }
        })
        .map_err(|e| tracing::warn!("test page: could not start the collector: {e}"))
        .ok()
}

pub struct TestRecordingState {
    inner: Mutex<Option<TestSession>>,
}

impl Default for TestRecordingState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }
}

// ── Event payloads ──────────────────────────────────────────────────

#[derive(Serialize, Clone)]
struct TestWaveformPayload {
    bars: [f32; 16],
}

#[derive(Serialize, Clone)]
pub struct TestTranscriptPayload {
    pub text: String,
    pub error: Option<String>,
}

// ── Commands ────────────────────────────────────────────────────────

/// Start a test dictation session. Opens the microphone and begins
/// emitting `test:waveform` events at 25 Hz.
///
/// `mic_id`: device name from `cmd_list_mics`. `None` / empty string
/// → system default.
///
/// No-ops silently if a test session is already running.
#[tauri::command]
pub fn cmd_test_dictate_start(
    app: AppHandle,
    test: State<'_, TestRecordingState>,
    mic_id: Option<String>,
) -> Result<(), String> {
    let mut guard = test
        .inner()
        .inner
        .lock()
        .map_err(|_| "TestRecordingState mutex poisoned".to_string())?;

    if guard.is_some() {
        tracing::warn!("cmd_test_dictate_start: already running, ignoring");
        return Ok(());
    }

    // Resolve mic name (None → system default).
    let mic_name: Option<String> = mic_id.and_then(|s| {
        let t = s.trim().to_string();
        if t.is_empty() {
            None
        } else {
            Some(t)
        }
    });

    let capture = audio::capture::start(mic_name.as_deref())
        .map_err(|error| error.user_message().to_string())?;

    let samples = capture.samples.clone();
    let sample_rate = capture.sample_rate;
    let running = Arc::new(AtomicBool::new(true));

    // Spawn the waveform task — mirrors hotkey waveform task but emits
    // `test:waveform` instead of `pill:waveform`.
    spawn_test_waveform_task(app.clone(), running.clone(), samples.clone(), sample_rate);

    let collected = Arc::new(Mutex::new(Vec::new()));
    let collector = spawn_collector(
        samples.clone(),
        capture.diag.clone(),
        sample_rate,
        running.clone(),
        collected.clone(),
    );

    *guard = Some(TestSession {
        handle: capture,
        samples,
        running,
        collected,
        collector,
    });

    tracing::info!("cmd_test_dictate_start: recording started");
    Ok(())
}

/// Stop the test dictation session, transcribe via GCP, and emit
/// `test:transcript` with the result (or error message).
///
/// No-ops if no session is running.
#[tauri::command]
pub async fn cmd_test_dictate_stop(
    app: AppHandle,
    test: State<'_, TestRecordingState>,
    popo: State<'_, PopoState>,
) -> Result<(), String> {
    // Take the session out of the mutex.
    let session = {
        let mut guard = test
            .inner()
            .inner
            .lock()
            .map_err(|_| "TestRecordingState mutex poisoned".to_string())?;
        match guard.take() {
            Some(s) => s,
            None => {
                tracing::warn!("cmd_test_dictate_stop: no active test session");
                return Ok(());
            }
        }
    };

    // Stop the waveform task and the collector, wait for the collector's
    // final read (while the stream is still alive), then stop capture.
    let mut session = session;
    session.running.store(false, Ordering::Relaxed);
    let samples = session.samples.clone();
    if let Some(collector) = session.collector.take() {
        let _ = tauri::async_runtime::spawn_blocking(move || collector.join()).await;
    }
    let pcm16: Vec<u8> = session
        .collected
        .lock()
        .map(|mut g| std::mem::take(&mut *g))
        .unwrap_or_default();
    // `session.handle` (stream) drops here → audio capture stops.
    drop(session);

    tracing::info!(
        "cmd_test_dictate_stop: captured {:.1}s of audio",
        pcm16.len() as f64 / 32_000.0
    );

    // Emit zero bars so the waveform resets visually.
    let _ = app.emit_to(
        "main",
        "test:waveform",
        TestWaveformPayload { bars: [0.0; 16] },
    );

    // Transcribe via the Live API (or fake_transcribe fallback).
    let gcp_snapshot: Option<(GcpConfig, Authenticator)> = {
        let guard = popo
            .inner()
            .gcp
            .lock()
            .expect("PopoState gcp mutex poisoned");
        guard.as_ref().cloned()
    };

    let transcript_result = match gcp_snapshot {
        Some((ref config, ref auth)) => {
            // Resolve the language list from current state. Empty means
            // automatic language identification.
            let language_codes: Vec<String> = {
                let single = config.language_code.trim();
                if single.is_empty() || single.eq_ignore_ascii_case("auto") {
                    Vec::new()
                } else {
                    vec![single.to_string()]
                }
            };
            gcp::transcribe(
                auth,
                config,
                &pcm16,
                &language_codes,
                &popo
                    .inner()
                    .dictionary
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default(),
            )
            .await
            .map_err(|e| {
                let mut out = format!("{e}");
                let mut src = e.source();
                while let Some(c) = src {
                    out.push_str(": ");
                    out.push_str(&c.to_string());
                    src = c.source();
                }
                out
            })
        }
        None => Ok(gcp::fake_transcribe(&samples).await),
    };

    let (text, error) = match transcript_result {
        Ok(t) => (t, None),
        Err(e) => (String::new(), Some(e)),
    };

    let _ = app.emit_to(
        "main",
        "test:transcript",
        TestTranscriptPayload { text, error },
    );

    tracing::info!("cmd_test_dictate_stop: transcript emitted");
    Ok(())
}

// ── Waveform task ────────────────────────────────────────────────────

fn spawn_test_waveform_task(
    app: AppHandle,
    running: Arc<AtomicBool>,
    samples: Arc<Mutex<VecDeque<f32>>>,
    sample_rate: u32,
) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(40)).await;

        let mut ticker = tokio::time::interval(Duration::from_millis(40));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        // EMA smoothing — same alpha as the pill waveform task.
        const SMOOTH_ALPHA: f32 = 0.3;
        let mut smoothed = [0.0f32; 16];

        while running.load(Ordering::Relaxed) {
            ticker.tick().await;
            let raw = processor::compute_bars(&samples, sample_rate);
            for i in 0..16 {
                smoothed[i] = SMOOTH_ALPHA * raw[i] + (1.0 - SMOOTH_ALPHA) * smoothed[i];
            }
            let _ = app.emit_to(
                "main",
                "test:waveform",
                TestWaveformPayload { bars: smoothed },
            );
        }
    });
}
