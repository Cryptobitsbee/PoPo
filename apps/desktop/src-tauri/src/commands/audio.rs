// commands/audio.rs — path-constrained local audio commands.
//
// Narrow IPC access to audio files created by
// `audio::storage::save_session_audio` under:
//   %APPDATA%\ai.popo.desktop\audio\{sessionId}.opus   (Session 66 onward)
//   %APPDATA%\ai.popo.desktop\audio\{sessionId}.wav    (earlier versions)
//
// Frontend-provided paths are untrusted. Every command canonicalizes both
// the app audio directory and requested file, rejects path/junction escapes,
// requires a regular .opus or .wav file, and is callable only from the main
// webview.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, WebviewWindow};

const MAX_AUDIO_FILE_BYTES: u64 = 64 * 1024 * 1024;

fn require_main_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("audio file commands are available only to the main window".into());
    }
    Ok(())
}

fn audio_dir_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|base| base.join("audio"))
        .map_err(|e| format!("app_data_dir failed: {e}"))
}

fn validate_audio_file(requested: &Path, audio_dir: &Path) -> Result<PathBuf, String> {
    let canonical_dir = std::fs::canonicalize(audio_dir)
        .map_err(|e| format!("audio directory is unavailable: {e}"))?;
    let canonical_file =
        std::fs::canonicalize(requested).map_err(|e| format!("audio file is unavailable: {e}"))?;

    if !canonical_file.starts_with(&canonical_dir) {
        return Err("requested audio file is outside PoPo's audio directory".into());
    }
    let is_audio = canonical_file
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("opus") || ext.eq_ignore_ascii_case("wav"));
    if !is_audio {
        return Err("requested audio file must have a .opus or .wav extension".into());
    }

    let metadata = std::fs::metadata(&canonical_file)
        .map_err(|e| format!("could not inspect audio file: {e}"))?;
    if !metadata.is_file() {
        return Err("requested audio path is not a regular file".into());
    }
    if metadata.len() > MAX_AUDIO_FILE_BYTES {
        return Err("audio file is too large to read safely".into());
    }

    Ok(canonical_file)
}

fn validated_path(
    app: &AppHandle,
    window: &WebviewWindow,
    requested: &str,
) -> Result<PathBuf, String> {
    require_main_window(window)?;
    let audio_dir = audio_dir_path(app)?;
    validate_audio_file(Path::new(requested), &audio_dir)
}

/// Read a local PoPo recording for upload or Blob-based playback.
///
/// Returned as raw bytes (an `ArrayBuffer` in the webview), not a JSON
/// number array: a 2-hour recording is ~22 MB, which as JSON would be
/// ~80 MB of text and a 22-million-element JS array.
#[tauri::command]
pub async fn cmd_read_audio_bytes(
    app: AppHandle,
    window: WebviewWindow,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let safe_path = validated_path(&app, &window, &path)?;
    tokio::fs::read(&safe_path)
        .await
        .map(tauri::ipc::Response::new)
        .map_err(|e| format!("failed to read audio file: {e}"))
}

/// Delete one local PoPo recording. The same path validation as reads
/// applies.
#[tauri::command]
pub async fn cmd_delete_audio_file(
    app: AppHandle,
    window: WebviewWindow,
    path: String,
) -> Result<(), String> {
    let safe_path = validated_path(&app, &window, &path)?;
    tokio::fs::remove_file(&safe_path)
        .await
        .map_err(|e| format!("failed to delete audio file: {e}"))
}

/// Delete a session's local recording (`<id>.opus` or `<id>.wav` in the
/// audio folder) by session id. A missing file is not an error.
#[tauri::command]
pub async fn cmd_delete_session_audio(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<(), String> {
    require_main_window(&window)?;
    if !valid_session_id(&id) {
        return Err("invalid session id".into());
    }
    let audio_dir = audio_dir_path(&app)?;
    for ext in ["opus", "wav"] {
        match tokio::fs::remove_file(audio_dir.join(format!("{id}.{ext}"))).await {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("failed to delete audio file: {e}")),
        }
    }
    Ok(())
}

/// Where each session's recording is on this PC, by session id.
///
/// A session uploaded to the cloud loses its local History entry, and the
/// cloud copy never holds the machine-local path, so after a restart the
/// frontend would no longer know a recording is here. Read only from
/// PoPo's own audio folder.
#[tauri::command]
pub async fn cmd_local_audio_paths(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<HashMap<String, String>, String> {
    require_main_window(&window)?;
    let audio_dir = audio_dir_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || recordings_by_id(&audio_dir))
        .await
        .map_err(|e| format!("could not list recordings: {e}"))
}

/// `<id>.opus` and `<id>.wav` files in `dir`, by id, as the same path
/// string `audio::storage` reports. Opus wins when both exist.
fn recordings_by_id(dir: &Path) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return out; // no recordings saved yet
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let (Some(id), Some(ext)) = (
            path.file_stem().and_then(|s| s.to_str()),
            path.extension().and_then(|e| e.to_str()),
        ) else {
            continue;
        };
        if !valid_session_id(id) {
            continue;
        }
        let text = path.to_string_lossy().into_owned();
        if ext.eq_ignore_ascii_case("opus") {
            out.insert(id.to_string(), text);
        } else if ext.eq_ignore_ascii_case("wav") {
            out.entry(id.to_string()).or_insert(text);
        }
    }
    out
}

fn valid_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Compute normalized waveform peaks from a local PoPo recording.
///
/// `async` so the file read and the Opus decode run off the IPC thread.
/// It used to be a synchronous command doing file I/O, which blocks the
/// thread that services every other IPC call while it runs (one of the
/// suspects for the reported app freezes).
#[tauri::command]
pub async fn cmd_get_audio_peaks(
    app: AppHandle,
    window: WebviewWindow,
    path: String,
    bar_count: usize,
) -> Result<Vec<f32>, String> {
    let safe_path = validated_path(&app, &window, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let bytes =
            std::fs::read(&safe_path).map_err(|e| format!("failed to read audio file: {e}"))?;
        peaks_from_audio_bytes(&bytes, bar_count)
    })
    .await
    .map_err(|e| format!("peaks task failed: {e}"))?
}

/// Peaks for either stored format, chosen by content rather than by
/// extension: Ogg Opus (Session 66 onward) or WAV (earlier versions).
fn peaks_from_audio_bytes(bytes: &[u8], bar_count: usize) -> Result<Vec<f32>, String> {
    if crate::audio::opus::looks_like_ogg(bytes) {
        let envelope = crate::audio::opus::decode_envelope(bytes)?;
        Ok(bucket_peaks(&envelope, bar_count))
    } else {
        peaks_from_wav_bytes(bytes, bar_count)
    }
}

/// Peak-per-bucket of a mono signal (or envelope), normalized to 0..1 by
/// the global max. Shared by every format so the same audio always draws
/// the same waveform.
fn bucket_peaks(mono: &[f32], bar_count: usize) -> Vec<f32> {
    let bar_count = bar_count.clamp(1, 256);
    if mono.is_empty() {
        return vec![0.0; bar_count];
    }

    let per_bucket = (mono.len() / bar_count).max(1);
    let mut peaks = Vec::with_capacity(bar_count);
    let mut global_max = 0.0_f32;

    for index in 0..bar_count {
        let start = index.saturating_mul(per_bucket).min(mono.len());
        let end = ((index + 1).saturating_mul(per_bucket)).min(mono.len());
        let peak = mono[start..end]
            .iter()
            .map(|sample| sample.abs())
            .fold(0.0_f32, f32::max);
        global_max = global_max.max(peak);
        peaks.push(peak);
    }

    if global_max > 0.0 {
        for peak in &mut peaks {
            *peak /= global_max;
        }
    }
    peaks
}

/// Peak-per-bucket on channel 0 of a WAV.
fn peaks_from_reader<R: std::io::Read>(
    reader: hound::WavReader<R>,
    bar_count: usize,
) -> Result<Vec<f32>, String> {
    let spec = reader.spec();
    let samples: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Int => {
            let bits = spec.bits_per_sample;
            if !(1..=32).contains(&bits) {
                return Err(format!("unsupported WAV bit depth: {bits}"));
            }
            let max_val = (1u64 << (bits - 1)) as f32;
            reader
                .into_samples::<i32>()
                .filter_map(Result::ok)
                .map(|sample| sample as f32 / max_val)
                .collect()
        }
        hound::SampleFormat::Float => reader
            .into_samples::<f32>()
            .filter_map(Result::ok)
            .collect(),
    };

    let channels = spec.channels as usize;
    // Channel 0 only. Averaging channels dilutes a mic-array recording
    // (Session 45), so this must match `audio/capture.rs`.
    let mono: Vec<f32> = if channels <= 1 {
        samples
    } else {
        samples.iter().step_by(channels).copied().collect()
    };

    Ok(bucket_peaks(&mono, bar_count))
}

/// Host that Firebase Storage download URLs must come from.
const FIREBASE_STORAGE_HOST: &str = "firebasestorage.googleapis.com";

/// Cap on a cloud audio download. Storage rules already limit objects to
/// 24 MiB (a 2-hour Opus recording is ~22 MB); this is the client-side
/// belt to that braces.
const MAX_CLOUD_AUDIO_BYTES: usize = 26 * 1024 * 1024;

/// Validate a Firebase Storage download URL before Rust fetches it.
///
/// This command makes an outbound request on the frontend's behalf, so the
/// URL is treated as untrusted input even though it originates from
/// Firebase's own `getDownloadURL`. Without these checks the command would
/// be an SSRF primitive: any webview could ask Rust to GET an arbitrary
/// host, including link-local metadata endpoints.
///
/// Requirements: HTTPS, exactly the Firebase Storage host (no subdomain
/// suffix tricks), and a path under the per-user `audio/` prefix that
/// Storage Rules already scope to the owner's UID.
fn validate_cloud_audio_url(raw: &str) -> Result<(), String> {
    let rest = raw
        .strip_prefix("https://")
        .ok_or_else(|| "cloud audio URL must use https".to_string())?;

    let host_end = rest.find('/').unwrap_or(rest.len());
    let host = &rest[..host_end];
    if host != FIREBASE_STORAGE_HOST {
        return Err(format!("unexpected cloud audio host: {host}"));
    }

    // Check the PATH only. Testing the whole remainder would let a query
    // string smuggle the prefix past the check:
    // `.../o/secrets%2Fkey?x=/o/audio%2F` contains "/o/audio%2F" but names
    // a different object.
    let after_host = &rest[host_end..];
    let path = after_host.split(['?', '#']).next().unwrap_or_default();

    // Firebase download URLs are `/v0/b/{bucket}/o/{percent-encoded object}`.
    // Require that exact shape and the `audio/` object prefix (encoded as
    // `audio%2F`, or literal `audio/` if a caller ever passes it decoded).
    let Some(object) = path
        .strip_prefix("/v0/b/")
        .and_then(|tail| tail.split_once("/o/"))
        .map(|(_bucket, object)| object)
    else {
        return Err("cloud audio URL is not a Firebase Storage object URL".into());
    };
    if !(object.starts_with("audio%2F") || object.starts_with("audio/")) {
        return Err("cloud audio URL is not under the audio/ prefix".into());
    }

    Ok(())
}

/// Compute waveform peaks for a recording that exists only in the cloud.
///
/// Why this is a Rust command rather than a `fetch` in the webview:
/// Firebase Storage does not return an `Access-Control-Allow-Origin`
/// header, so a cross-origin `fetch` is blocked by CORS. `<audio>` plays
/// the same URL fine because media elements are exempt from CORS, which
/// is why playback works while the waveform did not. Rust has no CORS, so
/// the download happens here and only the tiny peak array crosses IPC.
///
/// Needed because sessions can legitimately have no local WAV: since
/// Session 61 new session documents do not persist a machine-local path,
/// and older documents may point at a file that no longer exists on this
/// machine (`os error 2`).
#[tauri::command]
pub async fn cmd_get_cloud_audio_peaks(
    window: WebviewWindow,
    url: String,
    bar_count: usize,
) -> Result<Vec<f32>, String> {
    require_main_window(&window)?;
    validate_cloud_audio_url(&url)?;

    // Redirects are DISABLED. URL validation only proves something about
    // the first request; following a redirect would let the response send
    // us anywhere, which is the classic way an SSRF allowlist is bypassed.
    // Firebase serves download URLs directly, so nothing legitimate is lost.
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("cloud audio client setup failed: {e}"))?;

    let mut response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("cloud audio download failed: {e}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "cloud audio download returned HTTP {}",
            response.status().as_u16()
        ));
    }

    // Enforce the size cap WHILE reading, not after. Checking the length
    // of a fully buffered body bounds nothing: the memory has already been
    // spent. Reject early on a declared oversize length, then count bytes
    // as they arrive in case the header is absent or wrong.
    if response
        .content_length()
        .is_some_and(|len| len > MAX_CLOUD_AUDIO_BYTES as u64)
    {
        return Err("cloud audio file is larger than expected".into());
    }

    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("cloud audio body read failed: {e}"))?
    {
        if bytes.len() + chunk.len() > MAX_CLOUD_AUDIO_BYTES {
            return Err("cloud audio file is larger than expected".into());
        }
        bytes.extend_from_slice(&chunk);
    }

    // Opus decode is CPU work; keep it off the async worker.
    tauri::async_runtime::spawn_blocking(move || peaks_from_audio_bytes(&bytes, bar_count))
        .await
        .map_err(|e| format!("peaks task failed: {e}"))?
}

/// Shared peak extraction so the local-file and cloud paths cannot drift.
fn peaks_from_wav_bytes(bytes: &[u8], bar_count: usize) -> Result<Vec<f32>, String> {
    use hound::WavReader;
    let reader = WavReader::new(std::io::Cursor::new(bytes))
        .map_err(|e| format!("failed to parse WAV: {e}"))?;
    peaks_from_reader(reader, bar_count)
}

#[cfg(test)]
mod tests {
    use super::validate_cloud_audio_url;

    const OK_URL: &str = "https://firebasestorage.googleapis.com/v0/b/popo-flow.firebasestorage.app/o/audio%2Fuid123%2Fsess.wav?alt=media&token=abc";

    #[test]
    fn accepts_a_real_firebase_audio_url() {
        assert!(validate_cloud_audio_url(OK_URL).is_ok());
    }

    #[test]
    fn rejects_plain_http() {
        let http = OK_URL.replace("https://", "http://");
        assert!(validate_cloud_audio_url(&http).is_err());
    }

    #[test]
    fn rejects_other_hosts() {
        assert!(
            validate_cloud_audio_url("https://evil.example.com/v0/b/x/o/audio%2Fa.wav").is_err()
        );
    }

    #[test]
    fn rejects_host_suffix_spoofing() {
        // A naive `ends_with` check would accept this.
        assert!(validate_cloud_audio_url(
            "https://firebasestorage.googleapis.com.evil.test/v0/b/x/o/audio%2Fa.wav"
        )
        .is_err());
    }

    #[test]
    fn rejects_link_local_metadata_endpoint() {
        // The SSRF case this validation exists to prevent.
        assert!(validate_cloud_audio_url("https://169.254.169.254/latest/meta-data/").is_err());
    }

    #[test]
    fn rejects_objects_outside_the_audio_prefix() {
        assert!(validate_cloud_audio_url(
            "https://firebasestorage.googleapis.com/v0/b/popo-flow/o/secrets%2Fkey.json"
        )
        .is_err());
    }

    #[test]
    fn rejects_prefix_smuggled_through_the_query_string() {
        // Names `secrets/key.json`; the `audio%2F` only appears in the
        // query. A whole-string `contains` check accepted this.
        assert!(validate_cloud_audio_url(
            "https://firebasestorage.googleapis.com/v0/b/popo-flow/o/secrets%2Fkey.json?x=/o/audio%2F"
        )
        .is_err());
    }

    #[test]
    fn rejects_prefix_smuggled_through_the_fragment() {
        assert!(validate_cloud_audio_url(
            "https://firebasestorage.googleapis.com/v0/b/popo-flow/o/secrets%2Fkey.json#/o/audio%2F"
        )
        .is_err());
    }

    #[test]
    fn rejects_paths_that_are_not_object_urls() {
        // Right host, contains the prefix, but not the /v0/b/{bucket}/o/ shape.
        assert!(validate_cloud_audio_url(
            "https://firebasestorage.googleapis.com/upload/o/audio%2Fa.wav"
        )
        .is_err());
    }

    #[test]
    fn accepts_a_decoded_audio_prefix() {
        assert!(validate_cloud_audio_url(
            "https://firebasestorage.googleapis.com/v0/b/popo-flow/o/audio/uid/a.wav?alt=media"
        )
        .is_ok());
    }
}

#[cfg(test)]
mod path_tests {
    use super::*;
    use std::fs;

    fn test_root() -> PathBuf {
        std::env::temp_dir().join(format!("popo-audio-test-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn accepts_regular_wav_inside_audio_directory() {
        let root = test_root();
        let audio_dir = root.join("audio");
        fs::create_dir_all(&audio_dir).unwrap();
        let wav = audio_dir.join("session.wav");
        fs::write(&wav, b"RIFF").unwrap();

        let result = validate_audio_file(&wav, &audio_dir);
        assert!(result.is_ok());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_files_outside_audio_directory() {
        let root = test_root();
        let audio_dir = root.join("audio");
        fs::create_dir_all(&audio_dir).unwrap();
        let outside = root.join("outside.wav");
        fs::write(&outside, b"RIFF").unwrap();

        let error = validate_audio_file(&outside, &audio_dir).unwrap_err();
        assert!(error.contains("outside"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn accepts_opus_recordings_inside_audio_directory() {
        let root = test_root();
        let audio_dir = root.join("audio");
        fs::create_dir_all(&audio_dir).unwrap();
        let opus = audio_dir.join("session.opus");
        fs::write(&opus, b"OggS").unwrap();
        assert!(validate_audio_file(&opus, &audio_dir).is_ok());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn peaks_are_computed_for_both_stored_formats() {
        // The same 1 s fade-in, stored both ways, must draw the same shape:
        // quiet at the start, loud at the end. A 300 Hz tone rather than a
        // DC ramp, because Opus (like any speech codec) removes DC.
        let ramp: Vec<i16> = (0..16_000)
            .map(|i| {
                let t = i as f32 / 16_000.0;
                let tone = (t * 300.0 * std::f32::consts::TAU).sin();
                (tone * t * 0.8 * i16::MAX as f32) as i16
            })
            .collect();

        let opus = crate::audio::opus::encode_ogg_opus(&ramp).unwrap();
        let opus_peaks = peaks_from_audio_bytes(&opus, 8).unwrap();

        let mut wav = Vec::new();
        {
            let spec = hound::WavSpec {
                channels: 1,
                sample_rate: 16_000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            };
            let mut w = hound::WavWriter::new(std::io::Cursor::new(&mut wav), spec).unwrap();
            for s in &ramp {
                w.write_sample(*s).unwrap();
            }
            w.finalize().unwrap();
        }
        let wav_peaks = peaks_from_audio_bytes(&wav, 8).unwrap();

        for peaks in [&opus_peaks, &wav_peaks] {
            assert_eq!(peaks.len(), 8);
            assert!(peaks[0] < 0.25, "starts quiet: {peaks:?}");
            assert!(peaks[7] > 0.9, "ends loud: {peaks:?}");
        }
        assert!(peaks_from_audio_bytes(b"not audio at all", 8).is_err());
    }

    #[test]
    fn rejects_non_wav_files_inside_audio_directory() {
        let root = test_root();
        let audio_dir = root.join("audio");
        fs::create_dir_all(&audio_dir).unwrap();
        let text = audio_dir.join("notes.txt");
        fs::write(&text, b"not audio").unwrap();

        let error = validate_audio_file(&text, &audio_dir).unwrap_err();
        assert!(error.contains(".wav"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn lists_recordings_by_session_id() {
        let root = test_root();
        let audio_dir = root.join("audio");
        fs::create_dir_all(&audio_dir).unwrap();
        for name in [
            "a1.opus",
            "b2.wav",
            "c3.wav",
            "c3.opus",
            "notes.txt",
            "bad id.opus",
        ] {
            fs::write(audio_dir.join(name), b"x").unwrap();
        }
        fs::create_dir_all(audio_dir.join("d4.opus")).unwrap(); // a folder, not a file

        let found = recordings_by_id(&audio_dir);
        let path = |name: &str| audio_dir.join(name).to_string_lossy().into_owned();
        assert_eq!(found.len(), 3, "{found:?}");
        assert_eq!(found["a1"], path("a1.opus"));
        assert_eq!(found["b2"], path("b2.wav"));
        assert_eq!(found["c3"], path("c3.opus"), "Opus wins over an older WAV");
        assert!(recordings_by_id(&root.join("missing")).is_empty());
        fs::remove_dir_all(root).unwrap();
    }
}
