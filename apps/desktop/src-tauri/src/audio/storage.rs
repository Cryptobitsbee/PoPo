// audio/storage.rs — optional on-disk audio retention.
//
// Controlled by the Settings → Privacy → "Store audio" toggle. When
// enabled, every successful dictation writes its audio to
// `%APPDATA%\ai.popo.desktop\audio\{sessionId}.opus`.
//
// Format (Session 66): Ogg Opus, 16 kHz mono, ~24 kb/s. See
// `audio/opus.rs` for the encoder and every format decision. About a tenth
// of the 16 kHz PCM-16 WAV used before (an 18.7 s dictation: ~584 KB as
// WAV, ~56 KB as Opus). Verified to decode and play in Microsoft Edge,
// whose engine is the WebView2 runtime PoPo's windows run in.
//
// Recordings saved by earlier versions are `{sessionId}.wav` and stay
// readable everywhere (playback, waveform peaks, upload, deletion).
//
// The file path is returned in the `session:created` event payload as
// `audioStoragePath`; `useAudioUpload` then backs it up to Firebase
// Storage under the same extension.

use anyhow::{Context, Result};
use std::io::Read;
use std::path::{Path, PathBuf};

use super::opus::{encode_ogg_opus, OggOpusEncoder, OPUS_INPUT_RATE};
use super::pcm::{resample_to_16k, TARGET_SR};

/// Extension of recordings written by this version.
pub const AUDIO_EXTENSION: &str = "opus";

/// Samples read per block when encoding from a journal: ~2 s.
const BLOCK_SAMPLES: usize = 32_768;

/// Where `session_id`'s recording is written. Creates the folder.
fn audio_path(app: &tauri::AppHandle, session_id: &str) -> Result<PathBuf> {
    use tauri::Manager;
    let mut path: PathBuf = app
        .path()
        .app_data_dir()
        .context("could not resolve app_data_dir")?;
    path.push("audio");
    std::fs::create_dir_all(&path).context("failed to create audio dir")?;
    path.push(format!("{session_id}.{AUDIO_EXTENSION}"));
    Ok(path)
}

/// Feed 16 kHz PCM-16 little-endian from `reader` to `f` in blocks.
fn for_each_block(mut reader: impl Read, mut f: impl FnMut(&[i16]) -> Result<()>) -> Result<()> {
    let mut buf = vec![0u8; BLOCK_SAMPLES * 2];
    let mut samples = Vec::with_capacity(BLOCK_SAMPLES);
    loop {
        // Fill the block, so a short read can't split a sample.
        let mut filled = 0;
        while filled < buf.len() {
            let n = reader.read(&mut buf[filled..]).context("read audio")?;
            if n == 0 {
                break;
            }
            filled += n;
        }
        samples.clear();
        samples.extend(
            buf[..filled & !1]
                .chunks_exact(2)
                .map(|p| i16::from_le_bytes([p[0], p[1]])),
        );
        if !samples.is_empty() {
            f(&samples)?;
        }
        if filled < buf.len() {
            return Ok(());
        }
    }
}

/// The playback gain `normalize_for_playback` would apply, from the peak
/// of the whole recording.
fn playback_gain(peak: f32) -> f32 {
    const TARGET_PEAK: f32 = 0.7;
    const SILENCE_THRESHOLD: f32 = 0.0001;
    if peak < SILENCE_THRESHOLD || peak >= TARGET_PEAK {
        1.0
    } else {
        TARGET_PEAK / peak
    }
}

/// Encode 16 kHz PCM-16 read through `open` (called twice: once for the
/// peak, once to encode) as Ogg Opus, normalised like
/// `save_session_audio`. Memory stays at one block however long it is.
fn encode_pcm16_stream<R: Read>(mut open: impl FnMut() -> Result<R>) -> Result<(Vec<u8>, u64)> {
    let mut peak = 0i32;
    for_each_block(open()?, |block| {
        peak = block.iter().fold(peak, |p, &s| p.max((s as i32).abs()));
        Ok(())
    })?;
    let gain = playback_gain(peak as f32 / 32768.0);
    if gain != 1.0 {
        tracing::info!(
            "audio normalize: peak {:.4} → gain {gain:.2}×",
            peak as f32 / 32768.0
        );
    }

    let mut encoder = OggOpusEncoder::new().map_err(|e| anyhow::anyhow!(e))?;
    let mut scaled = Vec::with_capacity(BLOCK_SAMPLES);
    let mut total = 0u64;
    for_each_block(open()?, |block| {
        scaled.clear();
        scaled.extend(
            block
                .iter()
                .map(|&s| (s as f32 * gain).clamp(-32768.0, 32767.0) as i16),
        );
        total += scaled.len() as u64;
        encoder.push(&scaled).map_err(|e| anyhow::anyhow!(e))
    })?;
    let encoded = encoder.finish().map_err(|e| anyhow::anyhow!(e))?;
    Ok((encoded, total))
}

fn write_and_log(path: &Path, encoded: &[u8], samples: u64) -> Result<String> {
    std::fs::write(path, encoded).context("failed to write audio file")?;
    let path_str = path.to_string_lossy().into_owned();
    let secs = samples as f32 / OPUS_INPUT_RATE as f32;
    tracing::info!(
        "audio stored: {} ({:.1}s, {:.0} KB Opus, {:.1} KB/s; PCM-16 would be {:.0} KB)",
        path_str,
        secs,
        encoded.len() as f32 / 1024.0,
        encoded.len() as f32 / 1024.0 / secs.max(0.01),
        (samples * 2) as f32 / 1024.0,
    );
    Ok(path_str)
}

/// Store a recording from a raw 16 kHz PCM-16 file (a recovery journal)
/// without loading it into memory. Blocking: run off the async runtime.
pub fn save_pcm16_file(
    app: &tauri::AppHandle,
    session_id: &str,
    pcm_file: &Path,
) -> Result<String> {
    let path = audio_path(app, session_id)?;
    let (encoded, samples) = encode_pcm16_stream(|| {
        std::fs::File::open(pcm_file)
            .map(std::io::BufReader::new)
            .context("open journal")
    })?;
    write_and_log(&path, &encoded, samples)
}

/// Store a recording from 16 kHz PCM-16 bytes already in memory.
/// Blocking: run off the async runtime.
pub fn save_pcm16_bytes(app: &tauri::AppHandle, session_id: &str, pcm: &[u8]) -> Result<String> {
    let path = audio_path(app, session_id)?;
    let (encoded, samples) = encode_pcm16_stream(|| Ok(std::io::Cursor::new(pcm)))?;
    write_and_log(&path, &encoded, samples)
}

/// Write the recording to disk as Ogg Opus and return the absolute path.
///
/// `samples` is mono f32 at `input_sample_rate`: the capture rate (often
/// 48 kHz) for the ring-buffer fallback, or 16 kHz when the caller passes
/// the recovery journal's complete copy.
pub fn save_session_audio(
    app: &tauri::AppHandle,
    session_id: &str,
    samples: &[f32],
    input_sample_rate: u32,
) -> Result<String> {
    if samples.is_empty() {
        return Err(anyhow::anyhow!(
            "storeAudio: sample buffer is empty — was storeAudio enabled before recording started?"
        ));
    }
    let path = audio_path(app, session_id)?;

    // Loudness for AUDIBLE playback (Session 46). Built-in laptop mics
    // often peak around 0.001–0.005, which is a valid signal for the
    // speech model but inaudible to a person. One uniform gain brings
    // the peak to about -3 dBFS. Only the saved file is affected; the
    // live transcription path always uses the raw signal.
    let normalized = normalize_for_playback(samples);

    // Shared resampler, not the integer box-average this file used to
    // carry: that one rounded 44.1 kHz → 16 kHz to a 3:1 ratio, so a
    // 44.1 kHz microphone's recordings played ~9% fast and
    // high-pitched. `resample_to_16k` handles fractional ratios.
    let resampled = if input_sample_rate as usize == TARGET_SR {
        normalized
    } else {
        resample_to_16k(&normalized, input_sample_rate as usize)
    };
    debug_assert_eq!(TARGET_SR as u32, OPUS_INPUT_RATE);
    let pcm16: Vec<i16> = resampled.iter().map(|&s| f32_to_i16(s)).collect();

    let encoded = encode_ogg_opus(&pcm16).map_err(|e| anyhow::anyhow!(e))?;
    write_and_log(&path, &encoded, pcm16.len() as u64)
}

/// Convert a float sample in [-1.0, 1.0] to a signed 16-bit PCM sample.
#[inline]
fn f32_to_i16(s: f32) -> i16 {
    (s.clamp(-1.0, 1.0) * 32767.0) as i16
}

/// One-pass loudness normalization for the saved file. See the comment
/// at its use in `save_session_audio`.
fn normalize_for_playback(samples: &[f32]) -> Vec<f32> {
    if samples.is_empty() {
        return Vec::new();
    }

    /// Target peak level for the saved file (~ -3 dBFS).
    const TARGET_PEAK: f32 = 0.7;
    /// Below this, the buffer is essentially silence — don't amplify or
    /// we'd just make the recorded noise floor loud.
    const SILENCE_THRESHOLD: f32 = 0.0001;

    let peak: f32 = samples.iter().copied().fold(0.0f32, |a, s| a.max(s.abs()));

    if peak < SILENCE_THRESHOLD || peak >= TARGET_PEAK {
        // True silence, or already loud enough: save as-is.
        return samples.to_vec();
    }

    let gain = TARGET_PEAK / peak;
    tracing::info!(
        "audio normalize: peak {:.4} → gain {:.2}× (target peak {:.2})",
        peak,
        gain,
        TARGET_PEAK
    );
    samples
        .iter()
        .map(|s| (s * gain).clamp(-1.0, 1.0))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quiet_audio_is_raised_to_the_target_peak() {
        let out = normalize_for_playback(&[0.0, 0.01, -0.005]);
        let peak = out.iter().fold(0.0f32, |a, s| a.max(s.abs()));
        assert!((peak - 0.7).abs() < 1e-4);
    }

    #[test]
    fn silence_and_loud_audio_are_left_alone() {
        assert_eq!(normalize_for_playback(&[0.0, 0.00005]), vec![0.0, 0.00005]);
        assert_eq!(normalize_for_playback(&[0.9, -0.2]), vec![0.9, -0.2]);
    }

    fn pcm_bytes(samples: &[i16]) -> Vec<u8> {
        samples.iter().flat_map(|s| s.to_le_bytes()).collect()
    }

    #[test]
    fn streamed_encode_matches_the_whole_buffer_and_normalizes_once() {
        // 5 s of a quiet 300 Hz tone (peak ~0.03): several blocks, and a
        // gain that must come from the whole recording, not per block.
        let n = 5 * OPUS_INPUT_RATE as usize;
        let quiet: Vec<i16> = (0..n)
            .map(|i| ((i as f32 * 300.0 * std::f32::consts::TAU / 16_000.0).sin() * 1_000.0) as i16)
            .collect();
        let bytes = pcm_bytes(&quiet);
        let (encoded, samples) =
            encode_pcm16_stream(|| Ok(std::io::Cursor::new(&bytes[..]))).unwrap();
        assert_eq!(samples, n as u64);

        let decoded = crate::audio::opus::decode_pcm16(&encoded, 60).unwrap();
        assert_eq!(decoded.len(), n, "exact length after pre-skip and end trim");
        let peak = decoded.iter().map(|s| (*s as i32).abs()).max().unwrap() as f32 / 32768.0;
        assert!((0.6..0.8).contains(&peak), "normalised to ~0.7, got {peak}");
    }

    #[test]
    fn blocks_survive_reads_that_split_a_sample() {
        // A reader that returns one byte at a time.
        struct Trickle<'a>(&'a [u8]);
        impl Read for Trickle<'_> {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                if self.0.is_empty() || buf.is_empty() {
                    return Ok(0);
                }
                buf[0] = self.0[0];
                self.0 = &self.0[1..];
                Ok(1)
            }
        }
        let samples: Vec<i16> = (0..70_000).map(|i| (i % 2000) as i16 - 1000).collect();
        let bytes = pcm_bytes(&samples);
        let mut seen = Vec::new();
        for_each_block(Trickle(&bytes), |b| {
            seen.extend_from_slice(b);
            Ok(())
        })
        .unwrap();
        assert_eq!(seen, samples);
    }

    #[test]
    fn resampling_44k_keeps_real_time_duration() {
        // The old 3:1 box-average turned 1 s at 44.1 kHz into 14,700
        // samples labelled as 16 kHz: 0.92 s, played back ~9% fast.
        let one_second = vec![0.1f32; 44_100];
        let out = resample_to_16k(&one_second, 44_100);
        assert!((15_990..=16_000).contains(&out.len()), "got {}", out.len());
    }
}
