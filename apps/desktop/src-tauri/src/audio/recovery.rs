// audio/recovery.rs — crash-safe journal of the audio being dictated.
//
// ROADMAP #5. While the hotkey is held, a writer thread appends the
// captured audio to `%APPDATA%\ai.popo.desktop\recovery\<id>.pcm` about
// once a second, next to a `<id>.json` sidecar describing the recording.
// When a dictation completes normally the pair is deleted. When it does
// not — the app crashed or was quit mid-recording, or transcription
// failed at release — the pair survives and History offers to transcribe
// it later.
//
// Design decisions
// ────────────────
// * **Raw PCM, not WAV.** A WAV header stores the data length, so a file
//   that is appended to and then interrupted has a header that disagrees
//   with its body. Raw little-endian PCM-16 has no header to go stale:
//   every complete sample that reached the disk is valid. A trailing odd
//   byte from a torn write is dropped on read.
// * **16 kHz mono PCM-16.** Exactly what the transcription engine
//   receives, so recovery replays the same signal the live path would
//   have sent. 32 KB/s, about 5.6 MB for three minutes.
// * **Absolute sample positions.** The capture ring buffer drops its
//   oldest samples once it holds three minutes, so an index into it
//   drifts. The writer tracks how many samples it has consumed against
//   `CaptureDiagnostics::samples_written`, which the audio callback
//   updates while holding the same lock as the buffer, so the two are
//   always consistent.
// * **A plain thread.** The writer does blocking file I/O and `fsync`
//   on a 250 ms cadence. A dedicated thread keeps that off the async
//   runtime entirely and cannot stall dictation.
// * **Fails open.** Any I/O error disables the journal for that
//   recording and is logged. A broken journal must never break the
//   dictation it exists to protect.
//
// Privacy: this writes audio to disk even when Settings → Store audio is
// off. Files exist only while recording, or after a failure until the
// user transcribes or discards them, and are purged after
// `RETENTION_DAYS`. Disclosed in PRIVACY.md and removed by
// `cmd_clear_local_user_data`.

use std::collections::{HashSet, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::capture::{new_samples_offset, CaptureDiagnostics};
use super::pcm::{aligned_input_len, f32_to_pcm16_bytes, resample_to_16k, TARGET_SR};

/// Sample rate of every journal file.
pub const JOURNAL_SAMPLE_RATE: u32 = TARGET_SR as u32;

/// Bytes per second of journal audio (16 kHz × 2 bytes, mono).
const BYTES_PER_SECOND: u64 = JOURNAL_SAMPLE_RATE as u64 * 2;

/// How often the writer wakes to check for new audio and for a stop.
/// Bounds how long `finish` waits after release.
const POLL_INTERVAL: Duration = Duration::from_millis(250);

/// Minimum new input before a mid-recording flush. One second bounds the
/// audio a crash can lose while keeping `fsync` to about once a second.
const FLUSH_EVERY_SECONDS: u32 = 1;

/// Longest recording a journal keeps. Past this the writer stops
/// appending. A little over `hotkey::MAX_DICTATION` (2 hours), so every
/// dictation fits; bounds the file at ~240 MB. Journals are deleted as
/// soon as their dictation is transcribed.
pub const MAX_JOURNAL_SECONDS: u64 = 2 * 60 * 60 + 5 * 60;

/// Journals older than this are deleted at startup.
pub const RETENTION_DAYS: u64 = 7;

/// Shorter than this cannot be transcribed meaningfully. Matches the
/// live path's `MIN_DURATION_MS` guard in `on_release`.
pub const MIN_RECOVERABLE_MS: u64 = 400;

/// Current sidecar schema version.
const META_VERSION: u32 = 1;

/// Why a journal still exists.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum JournalStatus {
    /// Written at the start of every recording. A journal still in this
    /// state on a later launch means the app stopped mid-recording.
    Recording,
    /// The recording finished but transcription failed.
    Failed,
}

/// The `<id>.json` sidecar.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JournalMeta {
    pub version: u32,
    pub id: String,
    pub started_at_ms: u64,
    pub sample_rate: u32,
    /// Friendly name of the app being dictated into, for display and so
    /// recovery can resolve that app's mode binding.
    #[serde(default)]
    pub app_name: Option<String>,
    /// The mode that won resolution at press time. Recovery prefers it
    /// and falls back to normal resolution if it no longer exists.
    #[serde(default)]
    pub mode_id: Option<String>,
    /// The language hinted at press time (the mode's own, else the
    /// Settings one; "" for auto-detect), recorded on the session.
    #[serde(default)]
    pub language: String,
    /// Exact `languageCodes` sent to the engine. Empty means auto-detect.
    #[serde(default)]
    pub language_codes: Vec<String>,
    pub status: JournalStatus,
    /// Short human-readable reason when `status == Failed`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<String>,
}

impl JournalMeta {
    pub fn new(
        id: String,
        started_at_ms: u64,
        app_name: Option<String>,
        mode_id: Option<String>,
        language: String,
        language_codes: Vec<String>,
    ) -> Self {
        Self {
            version: META_VERSION,
            id,
            started_at_ms,
            sample_rate: JOURNAL_SAMPLE_RATE,
            app_name,
            mode_id,
            language,
            language_codes,
            status: JournalStatus::Recording,
            failure: None,
        }
    }
}

// ── Paths and validation ─────────────────────────────────────────────

/// `<app_data_dir>/recovery`.
pub fn recovery_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("recovery")
}

/// Journal ids are lowercase hyphenated UUIDs, which this checks
/// strictly. Every command that turns an id from the frontend into a
/// path goes through here, so no id can contain a separator or `..`.
pub fn is_valid_id(id: &str) -> bool {
    match uuid::Uuid::parse_str(id) {
        Ok(parsed) => parsed.hyphenated().to_string() == id,
        Err(_) => false,
    }
}

fn pcm_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.pcm"))
}

fn meta_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.json"))
}

fn meta_tmp_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.json.tmp"))
}

/// Duration of `bytes` of journal audio.
pub fn duration_ms(bytes: u64) -> u64 {
    bytes.saturating_mul(1000) / BYTES_PER_SECOND
}

// ── Sidecar I/O ──────────────────────────────────────────────────────

/// Write the sidecar atomically: a temp file, then rename over the
/// target. A crash mid-write leaves either the old sidecar or the new
/// one, never a truncated JSON document. `std::fs::rename` replaces an
/// existing file on Windows.
pub fn write_meta(dir: &Path, meta: &JournalMeta) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let json = serde_json::to_vec_pretty(meta).map_err(io::Error::other)?;
    let tmp = meta_tmp_path(dir, &meta.id);
    {
        let mut file = File::create(&tmp)?;
        file.write_all(&json)?;
        file.sync_all()?;
    }
    fs::rename(&tmp, meta_path(dir, &meta.id))
}

pub fn read_meta(dir: &Path, id: &str) -> io::Result<JournalMeta> {
    let bytes = fs::read(meta_path(dir, id))?;
    let meta: JournalMeta = serde_json::from_slice(&bytes)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    if meta.id != id {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "sidecar id does not match its file name",
        ));
    }
    Ok(meta)
}

/// Read a journal's audio, capped at `MAX_JOURNAL_SECONDS` and trimmed
/// to a whole number of samples.
pub fn read_pcm(dir: &Path, id: &str) -> io::Result<Vec<u8>> {
    let mut bytes = fs::read(pcm_path(dir, id))?;
    let cap = (MAX_JOURNAL_SECONDS * BYTES_PER_SECOND) as usize;
    bytes.truncate(cap);
    if bytes.len() % 2 == 1 {
        // A torn final write. Dropping the half sample is the only
        // lossless-for-the-rest choice.
        bytes.pop();
    }
    Ok(bytes)
}

/// Delete a journal. Missing files count as already deleted.
pub fn delete(dir: &Path, id: &str) -> io::Result<()> {
    for path in [
        pcm_path(dir, id),
        meta_path(dir, id),
        meta_tmp_path(dir, id),
    ] {
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

// ── Listing and retention ────────────────────────────────────────────

/// One journal found on disk.
#[derive(Debug, Clone)]
pub struct JournalEntry {
    pub id: String,
    /// `None` when the sidecar is missing or unreadable. The audio may
    /// still be usable, but without metadata the entry is shown as
    /// damaged and can only be discarded.
    pub meta: Option<JournalMeta>,
    pub pcm_bytes: u64,
}

impl JournalEntry {
    pub fn duration_ms(&self) -> u64 {
        duration_ms(self.pcm_bytes)
    }
}

/// Every journal in `dir`, newest first, excluding `exclude` (journals
/// still being written by this process).
pub fn list(dir: &Path, exclude: &HashSet<String>) -> Vec<JournalEntry> {
    let Ok(read) = fs::read_dir(dir) else {
        return Vec::new();
    };

    let mut ids: HashSet<String> = HashSet::new();
    for entry in read.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let stem = name
            .strip_suffix(".pcm")
            .or_else(|| name.strip_suffix(".json"));
        if let Some(stem) = stem {
            if is_valid_id(stem) && !exclude.contains(stem) {
                ids.insert(stem.to_string());
            }
        }
    }

    let mut out: Vec<JournalEntry> = ids
        .into_iter()
        .map(|id| {
            let meta = read_meta(dir, &id).ok();
            let pcm_bytes = fs::metadata(pcm_path(dir, &id))
                .map(|m| m.len())
                .unwrap_or(0);
            JournalEntry {
                id,
                meta,
                pcm_bytes,
            }
        })
        .collect();

    out.sort_by(|a, b| {
        let ta = a.meta.as_ref().map(|m| m.started_at_ms).unwrap_or(0);
        let tb = b.meta.as_ref().map(|m| m.started_at_ms).unwrap_or(0);
        tb.cmp(&ta).then_with(|| a.id.cmp(&b.id))
    });
    out
}

/// What `purge` would do with one entry. Split out so the policy is
/// unit-testable without touching the filesystem.
fn should_purge(entry: &JournalEntry, now_ms: u64, file_age_ms: Option<u64>) -> bool {
    let retention_ms = RETENTION_DAYS * 24 * 60 * 60 * 1000;
    let age_ms = match &entry.meta {
        Some(meta) => now_ms.saturating_sub(meta.started_at_ms),
        // No readable sidecar: fall back to the file's own age.
        None => file_age_ms.unwrap_or(0),
    };
    if age_ms > retention_ms {
        return true;
    }
    // Too short to ever be transcribed. Showing it would only offer a
    // button that always fails.
    entry.duration_ms() < MIN_RECOVERABLE_MS
}

/// Startup housekeeping. Deletes journals past retention, journals too
/// short to recover, and stray temp files. Returns how many were removed.
pub fn purge(dir: &Path, now_ms: u64, exclude: &HashSet<String>) -> usize {
    let mut removed = 0;

    // Orphaned temp sidecars from a crash during `write_meta`.
    if let Ok(read) = fs::read_dir(dir) {
        for entry in read.flatten() {
            if entry
                .file_name()
                .to_str()
                .is_some_and(|n| n.ends_with(".json.tmp"))
            {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    for entry in list(dir, exclude) {
        let file_age_ms = fs::metadata(pcm_path(dir, &entry.id))
            .or_else(|_| fs::metadata(meta_path(dir, &entry.id)))
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .map(|d| d.as_millis() as u64);
        if should_purge(&entry, now_ms, file_age_ms) {
            match delete(dir, &entry.id) {
                Ok(()) => removed += 1,
                Err(e) => tracing::warn!("recovery: could not purge {}: {e}", entry.id),
            }
        }
    }
    removed
}

// ── Active-journal registry ──────────────────────────────────────────

/// Ids whose writer is still running or finishing in this process.
/// Listing and recovery skip these, so a journal being written or
/// deleted can never be offered for recovery.
fn active() -> &'static Mutex<HashSet<String>> {
    static ACTIVE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn active_ids() -> HashSet<String> {
    active().lock().map(|g| g.clone()).unwrap_or_default()
}

fn mark_active(id: &str) {
    if let Ok(mut g) = active().lock() {
        g.insert(id.to_string());
    }
}

fn clear_active(id: &str) {
    if let Ok(mut g) = active().lock() {
        g.remove(id);
    }
}

// ── Writer ───────────────────────────────────────────────────────────

/// Handle to a running journal. Owned by the `RecordingSession`.
pub struct JournalHandle {
    id: String,
    dir: PathBuf,
    thread: Option<JoinHandle<()>>,
}

/// What to do with a journal once its recording has ended.
pub enum JournalOutcome {
    /// The dictation completed or was abandoned on purpose. Delete it.
    Discard,
    /// Transcription failed. Keep it for History to offer later.
    Keep { failure: String },
}

impl JournalHandle {
    pub fn id(&self) -> &str {
        &self.id
    }

    /// Start journaling a recording.
    ///
    /// The writer runs until `running` goes false, then performs a final
    /// flush and exits. Returns `None` if the thread could not be
    /// spawned; the dictation continues without a journal.
    pub fn start(
        dir: PathBuf,
        meta: JournalMeta,
        samples: Arc<Mutex<VecDeque<f32>>>,
        diag: Arc<CaptureDiagnostics>,
        input_rate: u32,
        running: Arc<AtomicBool>,
    ) -> Option<Self> {
        let id = meta.id.clone();
        mark_active(&id);

        let thread_dir = dir.clone();
        let spawned = std::thread::Builder::new()
            .name("popo-recovery-journal".into())
            .spawn(move || {
                if let Err(e) =
                    run_writer(&thread_dir, &meta, &samples, &diag, input_rate, &running)
                {
                    tracing::warn!("recovery: journal disabled for this recording: {e}");
                }
            });

        match spawned {
            Ok(thread) => Some(Self {
                id,
                dir,
                thread: Some(thread),
            }),
            Err(e) => {
                tracing::warn!("recovery: could not start journal thread: {e}");
                clear_active(&id);
                None
            }
        }
    }

    /// Wait for the writer's final flush, then apply `outcome`. Blocking;
    /// call through `finish` from async code.
    pub fn finish_blocking(mut self, outcome: JournalOutcome) -> io::Result<()> {
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        let result = match outcome {
            JournalOutcome::Discard => delete(&self.dir, &self.id),
            JournalOutcome::Keep { failure } => match read_meta(&self.dir, &self.id) {
                Ok(mut meta) => {
                    meta.status = JournalStatus::Failed;
                    meta.failure = Some(failure);
                    write_meta(&self.dir, &meta)
                }
                // The writer never got as far as creating the sidecar.
                Err(e) => Err(e),
            },
        };
        clear_active(&self.id);
        result
    }

    /// Wait for the writer's final flush, hand the raw 16 kHz PCM-16 file
    /// to `use_file`, then delete the journal. Blocking.
    ///
    /// The journal stays marked active until it is deleted, so History
    /// never offers it for recovery while it is being encoded. The file
    /// is read in place: a two-hour journal is ~230 MB, too much to load.
    pub fn consume_file_blocking<R>(mut self, use_file: impl FnOnce(&Path) -> R) -> R {
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        let result = use_file(&pcm_path(&self.dir, &self.id));
        if let Err(e) = delete(&self.dir, &self.id) {
            tracing::warn!(
                "recovery: could not delete journal {} after use: {e}",
                self.id
            );
        }
        clear_active(&self.id);
        result
    }

    /// Async wrapper that runs `finish_blocking` off the runtime.
    /// Returns whether a recoverable journal now exists on disk.
    pub async fn finish(self, outcome: JournalOutcome) -> bool {
        let keeping = matches!(outcome, JournalOutcome::Keep { .. });
        let id = self.id.clone();
        match tokio::task::spawn_blocking(move || self.finish_blocking(outcome)).await {
            Ok(Ok(())) => keeping,
            Ok(Err(e)) => {
                tracing::warn!("recovery: finishing journal {id} failed: {e}");
                false
            }
            Err(e) => {
                tracing::warn!("recovery: journal finish task panicked: {e}");
                false
            }
        }
    }
}

impl Drop for JournalHandle {
    fn drop(&mut self) {
        // Dropped without `finish` (a panic on the dictation path). The
        // writer stops on its own when `running` goes false; the files
        // stay on disk, which is exactly what recovery needs.
        if self.thread.is_some() {
            clear_active(&self.id);
        }
    }
}

fn run_writer(
    dir: &Path,
    meta: &JournalMeta,
    samples: &Arc<Mutex<VecDeque<f32>>>,
    diag: &Arc<CaptureDiagnostics>,
    input_rate: u32,
    running: &Arc<AtomicBool>,
) -> io::Result<()> {
    write_meta(dir, meta)?;
    let mut file = OpenOptions::new()
        .create_new(true)
        .append(true)
        .open(pcm_path(dir, &meta.id))?;

    let flush_threshold = (input_rate.max(1) * FLUSH_EVERY_SECONDS) as u64;
    let max_bytes = MAX_JOURNAL_SECONDS * BYTES_PER_SECOND;
    let mut consumed: u64 = 0;
    let mut written_bytes: u64 = 0;
    let mut capped = false;

    loop {
        std::thread::sleep(POLL_INTERVAL);
        let stopping = !running.load(Ordering::Relaxed);

        let chunk: Vec<f32> = {
            let Ok(ring) = samples.lock() else {
                return Err(io::Error::other("audio buffer mutex poisoned"));
            };
            // Read together under the lock: the audio callback updates
            // `samples_written` while holding this same lock.
            let total = diag.samples_written.load(Ordering::Relaxed);
            let pending = total.saturating_sub(consumed);
            if pending == 0 || (!stopping && pending < flush_threshold) {
                Vec::new()
            } else {
                let (offset, lost) = new_samples_offset(consumed, total, ring.len());
                if lost > 0 {
                    tracing::warn!("recovery: {lost} samples dropped before they were journaled");
                }
                let mut take = ring.len().saturating_sub(offset);
                if !stopping {
                    take = aligned_input_len(take, input_rate);
                }
                consumed = consumed.saturating_add(lost).saturating_add(take as u64);
                ring.iter().skip(offset).take(take).copied().collect()
            }
        };

        if !chunk.is_empty() && !capped {
            let resampled = if input_rate == JOURNAL_SAMPLE_RATE {
                chunk
            } else {
                resample_to_16k(&chunk, input_rate as usize)
            };
            let mut bytes = f32_to_pcm16_bytes(&resampled);
            let room = max_bytes.saturating_sub(written_bytes) as usize;
            if bytes.len() >= room {
                bytes.truncate(room);
                capped = true;
                tracing::warn!(
                    "recovery: journal reached {MAX_JOURNAL_SECONDS}s; later audio is not journaled"
                );
            }
            file.write_all(&bytes)?;
            // Survives a process crash without this; survives power loss
            // only with it. Once a second is cheap.
            file.sync_data()?;
            written_bytes += bytes.len() as u64;
        }

        if stopping {
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("popo-recovery-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn meta(id: &str, started_at_ms: u64) -> JournalMeta {
        JournalMeta::new(
            id.to_string(),
            started_at_ms,
            Some("Zed".into()),
            Some("mode-code".into()),
            "en-US".into(),
            vec![],
        )
    }

    fn new_id() -> String {
        uuid::Uuid::new_v4().to_string()
    }

    #[test]
    fn ids_must_be_canonical_uuids() {
        assert!(is_valid_id(&new_id()));
        assert!(!is_valid_id("../../secrets"));
        assert!(!is_valid_id("..\\..\\gcp"));
        assert!(!is_valid_id(""));
        // Valid UUID, but not the canonical lowercase hyphenated form.
        let upper = new_id().to_uppercase();
        assert!(!is_valid_id(&upper));
        let simple = new_id().replace('-', "");
        assert!(!is_valid_id(&simple));
    }

    #[test]
    fn duration_follows_from_byte_count() {
        assert_eq!(duration_ms(32_000), 1_000);
        assert_eq!(duration_ms(16_000), 500);
        assert_eq!(duration_ms(0), 0);
    }

    #[test]
    fn sidecar_round_trips_and_is_written_atomically() {
        let dir = temp_dir();
        let id = new_id();
        let m = meta(&id, 1_700_000_000_000);
        write_meta(&dir, &m).unwrap();
        assert_eq!(read_meta(&dir, &id).unwrap(), m);
        assert!(!meta_tmp_path(&dir, &id).exists(), "temp file renamed away");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn sidecar_with_a_mismatched_id_is_rejected() {
        let dir = temp_dir();
        let id = new_id();
        let mut m = meta(&id, 1);
        m.id = new_id();
        fs::write(meta_path(&dir, &id), serde_json::to_vec(&m).unwrap()).unwrap();
        assert!(read_meta(&dir, &id).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn torn_final_sample_is_dropped_on_read() {
        let dir = temp_dir();
        let id = new_id();
        fs::write(pcm_path(&dir, &id), [1u8, 2, 3, 4, 5]).unwrap();
        assert_eq!(read_pcm(&dir, &id).unwrap(), vec![1, 2, 3, 4]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn list_is_newest_first_and_skips_active_and_foreign_files() {
        let dir = temp_dir();
        let old = new_id();
        let new = new_id();
        let active_one = new_id();
        for (id, t) in [(&old, 1_000), (&new, 2_000), (&active_one, 3_000)] {
            write_meta(&dir, &meta(id, t)).unwrap();
            fs::write(pcm_path(&dir, id), vec![0u8; 32_000]).unwrap();
        }
        fs::write(dir.join("notes.txt"), b"x").unwrap();
        fs::write(dir.join("not-a-uuid.pcm"), b"x").unwrap();

        let exclude: HashSet<String> = [active_one.clone()].into_iter().collect();
        let entries = list(&dir, &exclude);
        let ids: Vec<&str> = entries.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, vec![new.as_str(), old.as_str()]);
        assert_eq!(entries[0].duration_ms(), 1_000);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn audio_without_a_sidecar_is_listed_as_damaged() {
        let dir = temp_dir();
        let id = new_id();
        fs::write(pcm_path(&dir, &id), vec![0u8; 64_000]).unwrap();
        let entries = list(&dir, &HashSet::new());
        assert_eq!(entries.len(), 1);
        assert!(entries[0].meta.is_none());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn purge_policy_covers_retention_and_unusable_audio() {
        let day = 24 * 60 * 60 * 1000;
        let now = 100 * day;
        let fresh = JournalEntry {
            id: new_id(),
            meta: Some(meta("x", now - day)),
            pcm_bytes: 32_000,
        };
        assert!(!should_purge(&fresh, now, None));

        let expired = JournalEntry {
            meta: Some(meta("x", now - 8 * day)),
            ..fresh.clone()
        };
        assert!(should_purge(&expired, now, None));

        let too_short = JournalEntry {
            pcm_bytes: 6_400, // 200 ms
            ..fresh.clone()
        };
        assert!(should_purge(&too_short, now, None));

        let damaged_but_recent = JournalEntry {
            meta: None,
            ..fresh.clone()
        };
        assert!(!should_purge(&damaged_but_recent, now, Some(day)));
        assert!(should_purge(&damaged_but_recent, now, Some(8 * day)));
    }

    #[test]
    fn purge_deletes_files_and_stray_temp_sidecars() {
        let dir = temp_dir();
        let keep = new_id();
        let short = new_id();
        let now = 10 * 24 * 60 * 60 * 1000;
        write_meta(&dir, &meta(&keep, now)).unwrap();
        fs::write(pcm_path(&dir, &keep), vec![0u8; 32_000]).unwrap();
        write_meta(&dir, &meta(&short, now)).unwrap();
        fs::write(pcm_path(&dir, &short), vec![0u8; 100]).unwrap();
        fs::write(meta_tmp_path(&dir, &new_id()), b"{").unwrap();

        assert_eq!(purge(&dir, now, &HashSet::new()), 1);
        let left: Vec<String> = list(&dir, &HashSet::new())
            .into_iter()
            .map(|e| e.id)
            .collect();
        assert_eq!(left, vec![keep]);
        let temps = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .count();
        assert_eq!(temps, 0);
        fs::remove_dir_all(dir).unwrap();
    }

    /// Push `n` samples the way the audio callback does: buffer and
    /// counter updated under the same lock, ring capped at `cap`.
    fn push(ring: &Arc<Mutex<VecDeque<f32>>>, diag: &CaptureDiagnostics, n: usize, cap: usize) {
        let mut g = ring.lock().unwrap();
        for i in 0..n {
            if g.len() >= cap {
                g.pop_front();
            }
            g.push_back(if i % 2 == 0 { 0.25 } else { -0.25 });
        }
        diag.samples_written.fetch_add(n as u64, Ordering::Relaxed);
    }

    #[test]
    fn writer_journals_every_sample_including_after_the_ring_wraps() {
        let dir = temp_dir();
        let id = new_id();
        let ring = Arc::new(Mutex::new(VecDeque::new()));
        let diag = CaptureDiagnostics::new();
        let running = Arc::new(AtomicBool::new(true));

        let handle = JournalHandle::start(
            dir.clone(),
            meta(&id, 1),
            ring.clone(),
            diag.clone(),
            JOURNAL_SAMPLE_RATE,
            running.clone(),
        )
        .unwrap();
        assert!(active_ids().contains(&id));

        // 3 s of audio through a ring that only holds 1.5 s, in steps
        // small enough that the writer keeps up.
        let cap = 24_000;
        for _ in 0..30 {
            push(&ring, &diag, 1_600, cap);
            std::thread::sleep(Duration::from_millis(60));
        }
        running.store(false, Ordering::Relaxed);
        handle
            .finish_blocking(JournalOutcome::Keep {
                failure: "network".into(),
            })
            .unwrap();

        assert!(!active_ids().contains(&id));
        let pcm = read_pcm(&dir, &id).unwrap();
        assert_eq!(pcm.len(), 48_000 * 2, "every pushed sample journaled once");
        let m = read_meta(&dir, &id).unwrap();
        assert_eq!(m.status, JournalStatus::Failed);
        assert_eq!(m.failure.as_deref(), Some("network"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn into_audio_returns_the_whole_recording_and_deletes_the_journal() {
        let dir = temp_dir();
        let id = new_id();
        let ring = Arc::new(Mutex::new(VecDeque::new()));
        let diag = CaptureDiagnostics::new();
        let running = Arc::new(AtomicBool::new(true));
        let handle = JournalHandle::start(
            dir.clone(),
            meta(&id, 1),
            ring.clone(),
            diag.clone(),
            JOURNAL_SAMPLE_RATE,
            running.clone(),
        )
        .unwrap();

        // 4 s of audio through a ring holding under 2 s, so the ring alone
        // could not supply it. The ring must still exceed what the writer
        // can let pile up between polls (1 s flush threshold plus one
        // 250 ms poll at this 2x-real-time push rate), as the real 3-minute
        // ring always does; otherwise samples are legitimately dropped.
        for _ in 0..40 {
            push(&ring, &diag, 1_600, 30_000);
            std::thread::sleep(Duration::from_millis(50));
        }
        running.store(false, Ordering::Relaxed);
        let inner_id = id.clone();
        let audio = handle.consume_file_blocking(|path| {
            // Still active while in use, so History can't offer it.
            assert!(active_ids().contains(&inner_id));
            fs::read(path).unwrap()
        });
        assert_eq!(audio.len(), 64_000 * 2);
        assert!(!active_ids().contains(&id));
        assert!(list(&dir, &HashSet::new()).is_empty(), "journal deleted");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn discard_waits_for_the_writer_then_deletes_the_journal() {
        let dir = temp_dir();
        let id = new_id();
        let ring = Arc::new(Mutex::new(VecDeque::new()));
        let diag = CaptureDiagnostics::new();
        let running = Arc::new(AtomicBool::new(true));
        let handle = JournalHandle::start(
            dir.clone(),
            meta(&id, 1),
            ring.clone(),
            diag.clone(),
            48_000,
            running.clone(),
        )
        .unwrap();

        push(&ring, &diag, 48_000, usize::MAX);
        std::thread::sleep(Duration::from_millis(400));
        push(&ring, &diag, 48_000, usize::MAX);
        running.store(false, Ordering::Relaxed);
        handle.finish_blocking(JournalOutcome::Discard).unwrap();
        assert!(list(&dir, &HashSet::new()).is_empty(), "discard deletes");

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn writer_resamples_48k_without_losing_samples_at_flush_boundaries() {
        let dir = temp_dir();
        let id = new_id();
        let ring = Arc::new(Mutex::new(VecDeque::new()));
        let diag = CaptureDiagnostics::new();
        let running = Arc::new(AtomicBool::new(true));
        let handle = JournalHandle::start(
            dir.clone(),
            meta(&id, 1),
            ring.clone(),
            diag.clone(),
            48_000,
            running.clone(),
        )
        .unwrap();

        // Uneven pushes that are NOT multiples of the 3-sample block.
        for n in [50_001usize, 49_999, 10] {
            push(&ring, &diag, n, usize::MAX);
            std::thread::sleep(Duration::from_millis(300));
        }
        running.store(false, Ordering::Relaxed);
        handle
            .finish_blocking(JournalOutcome::Keep {
                failure: "x".into(),
            })
            .unwrap();

        // 100_010 input samples at 48 kHz → floor(100_010 / 3) = 33_336.
        // Mid-recording flushes are aligned to 3-sample blocks, so this
        // is exact however the writer's polls interleave with the
        // pushes. Without alignment each flush boundary would shave up
        // to two input samples.
        let samples = read_pcm(&dir, &id).unwrap().len() / 2;
        assert_eq!(samples, 33_336);
        fs::remove_dir_all(dir).unwrap();
    }
}
