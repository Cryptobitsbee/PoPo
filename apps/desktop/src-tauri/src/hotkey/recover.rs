// hotkey/recover.rs — transcribe a recording kept by the crash journal.
//
// ROADMAP #5. `audio::recovery` keeps the audio of any dictation that did
// not finish: the app crashed or was quit mid-recording, or transcription
// failed at release. This module turns one of those journals into a
// normal History session.
//
// It is a child of `hotkey` on purpose. Recovery must format a transcript
// exactly as a live dictation would, so it reuses the live path's private
// helpers (mode resolution, tier selection, Flash-Lite polish, snippet
// expansion, cost, the `session:created` payload) rather than copying
// them and drifting.
//
// What recovery does NOT do is paste. The window the user was typing into
// is long gone, so the result lands in History and is returned to the
// caller to show and copy.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::{
    apply_mode_polish, custom_vocabulary_snapshot, expand_snippets, format_error_chain,
    is_prompt_echo, plan_format, ExpansionInstance, Polish, PopoState, SessionPayload,
    SnippetEntry, MIN_SPEECH_AMPLITUDE,
};
use crate::audio::recovery::{self, JournalEntry, JournalStatus};
use crate::gcp::{self, auth::Authenticator, GcpConfig};

/// Why a journal is being offered for recovery.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RecoveryReason {
    /// The app stopped while the recording was in progress.
    Interrupted,
    /// The recording finished but transcription failed.
    Failed,
    /// The sidecar is missing or unreadable. Can only be discarded.
    Damaged,
}

/// One row of the History recovery banner. Mirrors `RecoveryItem` in
/// `@popo/shared-types`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryItem {
    pub id: String,
    /// When the recording started. `None` only for damaged entries.
    pub started_at_ms: Option<u64>,
    pub duration_ms: u64,
    pub app_name: Option<String>,
    pub reason: RecoveryReason,
}

/// Result of a successful recovery.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecoveredSession {
    pub session_id: String,
    pub transcript: String,
}

fn to_item(entry: &JournalEntry) -> RecoveryItem {
    match &entry.meta {
        Some(meta) => RecoveryItem {
            id: entry.id.clone(),
            started_at_ms: Some(meta.started_at_ms),
            duration_ms: entry.duration_ms(),
            app_name: meta.app_name.clone(),
            reason: match meta.status {
                JournalStatus::Recording => RecoveryReason::Interrupted,
                JournalStatus::Failed => RecoveryReason::Failed,
            },
        },
        None => RecoveryItem {
            id: entry.id.clone(),
            started_at_ms: None,
            duration_ms: entry.duration_ms(),
            app_name: None,
            reason: RecoveryReason::Damaged,
        },
    }
}

fn journal_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| recovery::recovery_dir(&d))
        .map_err(|e| format!("could not resolve the app data folder: {e}"))
}

// ── In-flight guard ──────────────────────────────────────────────────

/// Journals currently being recovered or discarded. A double click must
/// not transcribe (and bill) the same recording twice.
fn in_flight() -> &'static Mutex<HashSet<String>> {
    static IN_FLIGHT: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    IN_FLIGHT.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Releases the in-flight claim on every exit path.
struct InFlightClaim(String);

impl InFlightClaim {
    fn acquire(id: &str) -> Result<Self, String> {
        let mut set = in_flight()
            .lock()
            .map_err(|_| "recovery state is unavailable".to_string())?;
        if !set.insert(id.to_string()) {
            return Err("This recording is already being processed.".into());
        }
        Ok(Self(id.to_string()))
    }
}

impl Drop for InFlightClaim {
    fn drop(&mut self) {
        if let Ok(mut set) = in_flight().lock() {
            set.remove(&self.0);
        }
    }
}

/// Validate an id from the frontend and refuse journals that are still
/// being written by this process.
fn check_id(id: &str) -> Result<(), String> {
    if !recovery::is_valid_id(id) {
        return Err("Unknown recording.".into());
    }
    if recovery::active_ids().contains(id) {
        return Err("That recording is still in progress.".into());
    }
    Ok(())
}

// ── Public operations ────────────────────────────────────────────────

/// Every journal that can be shown, newest first.
pub async fn list(app: &AppHandle) -> Result<Vec<RecoveryItem>, String> {
    let dir = journal_dir(app)?;
    let mut exclude = recovery::active_ids();
    if let Ok(set) = in_flight().lock() {
        exclude.extend(set.iter().cloned());
    }
    tauri::async_runtime::spawn_blocking(move || {
        recovery::list(&dir, &exclude)
            .iter()
            // Too short to transcribe: startup purge deletes these, and
            // they are hidden here so a fresh one never shows a button
            // that is guaranteed to fail.
            .filter(|e| e.duration_ms() >= recovery::MIN_RECOVERABLE_MS || e.meta.is_none())
            .map(to_item)
            .collect()
    })
    .await
    .map_err(|e| format!("could not list recordings: {e}"))
}

/// Delete one journal.
pub async fn discard(app: &AppHandle, id: &str) -> Result<(), String> {
    check_id(id)?;
    let _claim = InFlightClaim::acquire(id)?;
    let dir = journal_dir(app)?;
    let id = id.to_string();
    tauri::async_runtime::spawn_blocking(move || recovery::delete(&dir, &id))
        .await
        .map_err(|e| format!("could not discard the recording: {e}"))?
        .map_err(|e| format!("could not discard the recording: {e}"))
}

/// Transcribe one journal into a History session, then delete it.
///
/// On any failure the journal is kept so the user can try again or
/// discard it. Error strings are shown to the user as-is.
pub async fn recover(app: &AppHandle, id: &str) -> Result<RecoveredSession, String> {
    check_id(id)?;
    let _claim = InFlightClaim::acquire(id)?;
    let dir = journal_dir(app)?;

    // 1. Load. Up to ~240 MB for a two-hour dictation, so off the async
    //    runtime. Transcription needs it all for planning segments.
    let (meta, pcm) = {
        let dir = dir.clone();
        let id = id.to_string();
        tauri::async_runtime::spawn_blocking(move || {
            let meta = recovery::read_meta(&dir, &id);
            let pcm = recovery::read_pcm(&dir, &id);
            (meta, pcm)
        })
        .await
        .map_err(|e| format!("could not read the recording: {e}"))?
    };
    let meta = meta.map_err(|_| {
        "This recording's details are damaged, so it can't be transcribed. Discard it.".to_string()
    })?;
    let pcm = pcm
        .map_err(|_| "This recording's audio is missing or unreadable. Discard it.".to_string())?;

    // 2. Same pre-API guards as a live release, so a silent or
    //    accidental recording never reaches the paid API.
    let duration_ms = recovery::duration_ms(pcm.len() as u64);
    if duration_ms < recovery::MIN_RECOVERABLE_MS {
        return Err("Not enough audio was captured to transcribe.".into());
    }
    if peak_amplitude(&pcm) < MIN_SPEECH_AMPLITUDE {
        return Err("No speech was detected in this recording.".into());
    }

    // 3. Credentials. Snapshot and release the lock before any await.
    let (config, auth): (GcpConfig, Authenticator) = {
        let state = app.state::<PopoState>();
        let snapshot = state.inner().gcp.lock().ok().and_then(|g| g.clone());
        snapshot.filter(|(c, _)| c.is_configured()).ok_or_else(|| {
            "Connect Google Cloud in Settings to transcribe this recording.".to_string()
        })?
    };

    // 4. Resolve formatting with the live path's rules. The journal's
    //    mode is tried first; if it was deleted since, resolution falls
    //    through to the app binding and then the default mode.
    let (prompt, mode, provider, vocabulary) = {
        let state = app.state::<PopoState>();
        let plan = plan_format(
            state.inner(),
            meta.app_name.as_deref(),
            meta.mode_id.as_deref(),
        );
        if let Some((mode_id, mode_name)) = &plan.mode {
            tracing::info!("recovery: formatting with mode {mode_name:?} ({mode_id})");
        }
        (
            plan.prompt,
            plan.transcribe_mode,
            plan.provider,
            custom_vocabulary_snapshot(state.inner()),
        )
    };

    // 5. Transcribe.
    tracing::info!(
        "recovery: transcribing journal {id} ({duration_ms} ms, mode {})",
        mode.as_wire()
    );
    let transcript = match gcp::transcribe_pcm16(
        &auth,
        &config,
        &pcm,
        &meta.language_codes,
        &vocabulary,
        mode,
    )
    .await
    {
        Ok(t) => t,
        Err(e) => {
            let detail = format_error_chain(&e);
            tracing::warn!("recovery: transcription failed for {id}: {detail}");
            mark_failed(&dir, id, "Transcription failed again").await;
            return Err(format!(
                "Transcription failed. The recording is still saved, so you can try again. {detail}"
            ));
        }
    };

    if transcript.trim().is_empty() || is_prompt_echo(&transcript, &prompt) {
        return Err("No speech was recognised in this recording.".into());
    }

    // 6. Tier-3 polish and snippets, exactly as on release.
    let raw_stt_transcript = transcript.clone();
    let (transcript, polish) = apply_mode_polish(app, &prompt, &provider, transcript).await;
    let polish_applied = polish == Polish::Applied;
    let (transcript, expansions) = expand_with_snippets(app, transcript);

    let session_id = uuid::Uuid::new_v4().to_string();

    let cost = gcp::cost::session_cost_usd(
        duration_ms,
        &transcript,
        polish_applied.then_some(gcp::cost::PolishUsage {
            system_prompt: &prompt,
            raw_transcript: &raw_stt_transcript,
            polished: &transcript,
        }),
    );

    // 8. Hand it to the frontend exactly like a live dictation. The
    //    original start time keeps it in the right place in History.
    let _ = app.emit_to(
        "main",
        "session:created",
        SessionPayload {
            id: session_id.clone(),
            created_at: meta.started_at_ms,
            duration_ms,
            word_count: transcript.split_whitespace().count(),
            language: if meta.language.is_empty() {
                "en-US".into()
            } else {
                meta.language.clone()
            },
            raw_transcript: transcript.clone(),
            gcp_cost_estimate: (cost * 10000.0).round() / 10000.0,
            // Follows in `session:audio`, as for a live dictation.
            audio_storage_path: None,
            app_name: meta.app_name.clone(),
            // Icons are deduplicated by app name in the frontend store.
            app_icon: None,
            expanded_snippets: expansions,
        },
    );

    // 7. Optional audio retention, as for any dictation, in the
    //    background. The bytes are already in memory, so the journal can
    //    be deleted below without waiting for the encode.
    if store_audio_on(app) {
        spawn_store_pcm(app.clone(), session_id.clone(), pcm);
    }

    // 9. Done. Delete the journal. A failure here leaves a duplicate
    //    offer, not data loss, so it is logged rather than returned.
    {
        let dir = dir.clone();
        let id = id.to_string();
        match tauri::async_runtime::spawn_blocking(move || recovery::delete(&dir, &id)).await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => tracing::warn!("recovery: transcribed but could not delete journal: {e}"),
            Err(e) => tracing::warn!("recovery: journal delete task failed: {e}"),
        }
    }

    tracing::info!("recovery: journal {id} became session {session_id}");
    Ok(RecoveredSession {
        session_id,
        transcript,
    })
}

// ── Helpers ──────────────────────────────────────────────────────────

/// Peak absolute amplitude of PCM-16 audio, in [0, 1].
fn peak_amplitude(pcm16: &[u8]) -> f32 {
    pcm16
        .chunks_exact(2)
        .map(|b| (i16::from_le_bytes([b[0], b[1]]) as f32 / i16::MAX as f32).abs())
        .fold(0.0, f32::max)
}

fn store_audio_on(app: &AppHandle) -> bool {
    app.state::<PopoState>()
        .inner()
        .store_audio
        .lock()
        .map(|g| *g)
        .unwrap_or(false)
}

/// Encode the recovered recording and emit `session:audio` when done.
fn spawn_store_pcm(app: AppHandle, session_id: String, pcm16: Vec<u8>) {
    tauri::async_runtime::spawn(async move {
        let worker_app = app.clone();
        let id = session_id.clone();
        let stored = tauri::async_runtime::spawn_blocking(move || {
            crate::audio::storage::save_pcm16_bytes(&worker_app, &id, &pcm16)
        })
        .await;
        match stored {
            Ok(Ok(path)) => {
                let _ = app.emit_to(
                    "main",
                    "session:audio",
                    serde_json::json!({ "id": session_id, "audioStoragePath": path }),
                );
            }
            Ok(Err(e)) => tracing::warn!("recovery: storing audio failed: {e:#}"),
            Err(e) => tracing::warn!("recovery: audio task failed: {e}"),
        }
    });
}

async fn mark_failed(dir: &std::path::Path, id: &str, failure: &str) {
    let dir = dir.to_path_buf();
    let id = id.to_string();
    let failure = failure.to_string();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        if let Ok(mut meta) = recovery::read_meta(&dir, &id) {
            meta.status = JournalStatus::Failed;
            meta.failure = Some(failure);
            let _ = recovery::write_meta(&dir, &meta);
        }
    })
    .await;
}

fn expand_with_snippets(app: &AppHandle, transcript: String) -> (String, Vec<ExpansionInstance>) {
    let snippets: Vec<SnippetEntry> = app
        .state::<PopoState>()
        .inner()
        .snippets
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    if snippets.is_empty() {
        return (transcript, Vec::new());
    }
    let expansion = expand_snippets(&transcript, &snippets);
    if !expansion.matched_ids.is_empty() {
        let _ = app.emit_to("main", "snippets:expanded", &expansion.matched_ids);
    }
    (expansion.text, expansion.instances)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::recovery::JournalMeta;

    fn entry(meta: Option<JournalMeta>, pcm_bytes: u64) -> JournalEntry {
        JournalEntry {
            id: "id".into(),
            meta,
            pcm_bytes,
        }
    }

    fn meta(status: JournalStatus) -> JournalMeta {
        let mut m = JournalMeta::new(
            "id".into(),
            1_234,
            Some("Zed".into()),
            None,
            "en-US".into(),
            vec![],
        );
        m.status = status;
        m
    }

    #[test]
    fn items_describe_why_a_recording_is_offered() {
        let interrupted = to_item(&entry(Some(meta(JournalStatus::Recording)), 64_000));
        assert_eq!(interrupted.reason, RecoveryReason::Interrupted);
        assert_eq!(interrupted.duration_ms, 2_000);
        assert_eq!(interrupted.started_at_ms, Some(1_234));
        assert_eq!(interrupted.app_name.as_deref(), Some("Zed"));

        let failed = to_item(&entry(Some(meta(JournalStatus::Failed)), 64_000));
        assert_eq!(failed.reason, RecoveryReason::Failed);

        let damaged = to_item(&entry(None, 64_000));
        assert_eq!(damaged.reason, RecoveryReason::Damaged);
        assert_eq!(damaged.started_at_ms, None);
    }

    #[test]
    fn item_serializes_in_the_shape_the_frontend_expects() {
        let json = serde_json::to_value(to_item(&entry(Some(meta(JournalStatus::Failed)), 32_000)))
            .unwrap();
        assert_eq!(json["startedAtMs"], 1_234);
        assert_eq!(json["durationMs"], 1_000);
        assert_eq!(json["appName"], "Zed");
        assert_eq!(json["reason"], "failed");
    }

    #[test]
    fn peak_amplitude_reads_little_endian_pcm16() {
        let mut pcm = Vec::new();
        for s in [0i16, 1_000, -16_384, 200] {
            pcm.extend_from_slice(&s.to_le_bytes());
        }
        let peak = peak_amplitude(&pcm);
        assert!((peak - 16_384.0 / 32_767.0).abs() < 1e-6);
        assert_eq!(peak_amplitude(&[]), 0.0);
    }

    #[test]
    fn a_second_claim_on_the_same_recording_is_refused() {
        let id = uuid::Uuid::new_v4().to_string();
        let first = InFlightClaim::acquire(&id).unwrap();
        assert!(InFlightClaim::acquire(&id).is_err());
        drop(first);
        assert!(InFlightClaim::acquire(&id).is_ok(), "released on drop");
    }

    #[test]
    fn ids_from_the_frontend_are_validated() {
        assert!(check_id("../../gcp.json").is_err());
        assert!(check_id(&uuid::Uuid::new_v4().to_string()).is_ok());
    }
}
