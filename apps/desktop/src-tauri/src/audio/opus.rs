// audio/opus.rs — Ogg Opus (RFC 7845) for stored recordings.
//
// Settings → Store audio used to write 16 kHz PCM-16 WAV: 32 KB/s, so an
// 18.7 s dictation was 584 KB. Opus at 24 kb/s is about 3 KB/s, roughly a
// tenth, and wideband speech at that rate is effectively transparent.
// Smaller files mean faster cloud backup, less Firebase Storage spend,
// and a 10 MiB Storage-rule cap that now covers ~55 minutes rather than
// ~5.
//
// Codec: `opus-rs`, a pure-Rust port of libopus with `#![forbid(unsafe_code)]`,
// tested bit-for-bit against it. Container: the `ogg` crate. No C
// toolchain is involved, which is why Opus was deferred until now.
//
// Format decisions, each from RFC 7845:
//   - Mono, encoded at 16 kHz (`input sample rate` = 16000 in OpusHead).
//     Granule positions are ALWAYS in 48 kHz units regardless, so each
//     20 ms packet advances the granule by 960.
//   - `pre-skip` = the encoder's lookahead, converted to 48 kHz. The input
//     is padded with that many samples of silence (plus up to one frame)
//     so the real audio's tail is fully coded, and the final page's
//     granule is set to `pre_skip + input length` so players trim the pad
//     (§4.4 end trimming). Played length therefore equals input length.
//   - OpusHead and OpusTags each on their own page (§3).
//   - A page is closed about every second, so a player can seek by
//     bisection without decoding far.
//
// The decoder here exists only to compute waveform peaks for History. It
// produces a coarse envelope (one peak per 10 ms) rather than full PCM, so
// a large or hostile file cannot turn into hundreds of MB of samples.

use std::io::Cursor;

use ogg::reading::PacketReader;
use ogg::writing::{PacketWriteEndInfo, PacketWriter};
use opus_rs::{Application, OpusDecoder, OpusEncoder, Signal};

/// Rate the encoder runs at. Matches what the engine and journal use.
pub const OPUS_INPUT_RATE: u32 = 16_000;

/// 20 ms at 16 kHz: the standard Opus frame for speech.
const FRAME_SAMPLES: usize = 320;

/// Granule positions are in 48 kHz units (RFC 7845 §4).
const GRANULE_PER_SAMPLE: u64 = 48_000 / OPUS_INPUT_RATE as u64;

/// Target bitrate. Wideband speech is transparent well below this.
const BITRATE_BPS: i32 = 24_000;

/// Close a page every ~1 s of audio (50 × 20 ms).
const PACKETS_PER_PAGE: usize = 50;

/// Opus packets never exceed 1275 bytes per frame; leave headroom.
const MAX_PACKET_BYTES: usize = 4_000;

/// Longest audio the peak decoder will read: the 2-hour dictation cap plus
/// the journal's margin.
const MAX_DECODE_SECONDS: usize = 2 * 60 * 60 + 5 * 60;

/// Largest frame a decoder may be asked for: 120 ms at 16 kHz.
const MAX_DECODE_FRAME: usize = 1_920;

/// Envelope resolution for peaks: one value per 10 ms.
const ENVELOPE_BLOCK: usize = 160;

const VENDOR: &str = "PoPo (opus-rs 0.1.42)";

/// The 19-byte OpusHead identification header (RFC 7845 §5.1).
fn opus_head(pre_skip_48k: u16) -> Vec<u8> {
    let mut head = Vec::with_capacity(19);
    head.extend_from_slice(b"OpusHead");
    head.push(1); // version
    head.push(1); // channel count
    head.extend_from_slice(&pre_skip_48k.to_le_bytes());
    head.extend_from_slice(&OPUS_INPUT_RATE.to_le_bytes()); // original rate, informational
    head.extend_from_slice(&0i16.to_le_bytes()); // output gain
    head.push(0); // channel mapping family 0: mono/stereo
    head
}

/// The OpusTags comment header (RFC 7845 §5.2): a vendor string and no
/// user comments. Deliberately no title, date, app or transcript: the
/// file carries audio and nothing else about the user.
fn opus_tags() -> Vec<u8> {
    let mut tags = Vec::with_capacity(16 + VENDOR.len());
    tags.extend_from_slice(b"OpusTags");
    tags.extend_from_slice(&(VENDOR.len() as u32).to_le_bytes());
    tags.extend_from_slice(VENDOR.as_bytes());
    tags.extend_from_slice(&0u32.to_le_bytes()); // user comment count
    tags
}

/// Encode 16 kHz mono PCM-16 as an Ogg Opus file.
pub fn encode_ogg_opus(pcm: &[i16]) -> Result<Vec<u8>, String> {
    let mut encoder = OggOpusEncoder::new()?;
    encoder.push(pcm)?;
    encoder.finish()
}

/// Incremental Ogg Opus encoder, so a two-hour recording can be encoded
/// from its journal a block at a time instead of all in memory.
pub struct OggOpusEncoder {
    encoder: OpusEncoder,
    writer: PacketWriter<'static, Vec<u8>>,
    serial: u32,
    pre_skip_48k: u16,
    lookahead: usize,
    /// Input not yet encoded. Always keeps the last frame back, so the
    /// final packet, which must carry the end-of-stream flag and the
    /// trimming granule, is written by `finish`.
    pending: Vec<i16>,
    /// Real samples pushed so far.
    total: u64,
    frames_written: u64,
    packet: Vec<u8>,
}

impl OggOpusEncoder {
    pub fn new() -> Result<Self, String> {
        let mut encoder = OpusEncoder::new(OPUS_INPUT_RATE as i32, 1, Application::Voip)
            .map_err(|e| format!("opus encoder: {e}"))?;
        encoder.bitrate_bps = BITRATE_BPS;
        // Encoding is ~85x faster than real time in a release build even
        // at the top setting, and it runs after the paste, so take the
        // best quality.
        encoder.complexity = 10;
        encoder.set_signal(Signal::Voice);

        let lookahead = encoder.lookahead();
        let pre_skip_48k = u16::try_from(lookahead as u64 * GRANULE_PER_SAMPLE)
            .map_err(|_| "opus lookahead out of range".to_string())?;

        // Random serial per file, as RFC 3533 asks, so streams never
        // collide if a file is ever chained or muxed.
        let serial = uuid::Uuid::new_v4().as_u128() as u32;

        let mut writer = PacketWriter::new(Vec::with_capacity(64 * 1024));
        writer
            .write_packet(
                opus_head(pre_skip_48k),
                serial,
                PacketWriteEndInfo::EndPage,
                0,
            )
            .map_err(|e| format!("ogg write: {e}"))?;
        writer
            .write_packet(opus_tags(), serial, PacketWriteEndInfo::EndPage, 0)
            .map_err(|e| format!("ogg write: {e}"))?;

        Ok(Self {
            encoder,
            writer,
            serial,
            pre_skip_48k,
            lookahead,
            pending: Vec::with_capacity(FRAME_SAMPLES * 2),
            total: 0,
            frames_written: 0,
            packet: vec![0u8; MAX_PACKET_BYTES],
        })
    }

    /// Add audio. May be called any number of times.
    pub fn push(&mut self, pcm: &[i16]) -> Result<(), String> {
        self.total += pcm.len() as u64;
        self.pending.extend_from_slice(pcm);
        let ready = self.pending.len().saturating_sub(1) / FRAME_SAMPLES;
        for i in 0..ready {
            let frame: Vec<i16> = self.pending[i * FRAME_SAMPLES..(i + 1) * FRAME_SAMPLES].to_vec();
            self.write_frame(&frame, false)?;
        }
        self.pending.drain(..ready * FRAME_SAMPLES);
        Ok(())
    }

    fn write_frame(&mut self, frame: &[i16], last: bool) -> Result<(), String> {
        let len = self
            .encoder
            .encode_i16(frame, FRAME_SAMPLES, &mut self.packet)
            .map_err(|e| format!("opus encode: {e}"))?;
        self.frames_written += 1;
        let granule = if last {
            // End trimming: the final granule says exactly how much of the
            // stream is real audio.
            self.pre_skip_48k as u64 + self.total * GRANULE_PER_SAMPLE
        } else {
            self.frames_written * FRAME_SAMPLES as u64 * GRANULE_PER_SAMPLE
        };
        let end = if last {
            PacketWriteEndInfo::EndStream
        } else if self.frames_written % PACKETS_PER_PAGE as u64 == 0 {
            PacketWriteEndInfo::EndPage
        } else {
            PacketWriteEndInfo::NormalPacket
        };
        self.writer
            .write_packet(self.packet[..len].to_vec(), self.serial, end, granule)
            .map_err(|e| format!("ogg write: {e}"))
    }

    /// Flush the encoder and return the complete file.
    pub fn finish(mut self) -> Result<Vec<u8>, String> {
        if self.total == 0 {
            return Err("no audio to encode".into());
        }
        // Pad with `lookahead` samples of silence so the end of the real
        // audio makes it out of the encoder's delay line, then up to a
        // whole frame. `pending` is never empty here (see its field
        // comment), so this always writes at least the final frame.
        let mut tail = std::mem::take(&mut self.pending);
        let coded = tail.len() + self.lookahead;
        tail.resize(coded.div_ceil(FRAME_SAMPLES).max(1) * FRAME_SAMPLES, 0);
        let frames = tail.len() / FRAME_SAMPLES;
        for (i, frame) in tail.chunks_exact(FRAME_SAMPLES).enumerate() {
            self.write_frame(frame, i + 1 == frames)?;
        }
        Ok(self.writer.into_inner())
    }
}

/// Parsed OpusHead fields the decoder needs.
struct Head {
    channels: usize,
    pre_skip_48k: u64,
}

fn parse_head(packet: &[u8]) -> Result<Head, String> {
    if packet.len() < 19 || &packet[..8] != b"OpusHead" {
        return Err("not an Ogg Opus file".into());
    }
    if packet[8] >> 4 != 0 {
        // Major version must be 0 (version 1 is "0.1").
        return Err("unsupported Ogg Opus version".into());
    }
    let channels = packet[9] as usize;
    if !(1..=2).contains(&channels) || packet[18] != 0 {
        return Err("unsupported Opus channel layout".into());
    }
    let pre_skip_48k = u16::from_le_bytes([packet[10], packet[11]]) as u64;
    Ok(Head {
        channels,
        pre_skip_48k,
    })
}

/// Decode an Ogg Opus file into a coarse amplitude envelope: the peak
/// absolute sample of every 10 ms block, first channel, in [0, 1].
///
/// For waveform peaks only. Bounded by `MAX_DECODE_SECONDS`; a malformed
/// packet is an error, never a panic.
pub fn decode_envelope(bytes: &[u8]) -> Result<Vec<f32>, String> {
    let mut envelope = Vec::new();
    let mut block_peak = 0f32;
    let mut block_len = 0usize;
    decode_samples(bytes, MAX_DECODE_SECONDS, |sample| {
        block_peak = block_peak.max(sample.abs());
        block_len += 1;
        if block_len == ENVELOPE_BLOCK {
            envelope.push(block_peak.min(1.0));
            block_peak = 0.0;
            block_len = 0;
        }
    })?;
    if block_len > 0 {
        envelope.push(block_peak.min(1.0));
    }
    Ok(envelope)
}

/// Decode an Ogg Opus file to 16 kHz mono PCM-16 (first channel), at
/// most `max_seconds` long.
pub fn decode_pcm16(bytes: &[u8], max_seconds: usize) -> Result<Vec<i16>, String> {
    let mut pcm = Vec::new();
    decode_samples(bytes, max_seconds, |sample| {
        pcm.push((sample.clamp(-1.0, 1.0) * 32767.0) as i16);
    })?;
    Ok(pcm)
}

/// Shared decode loop: validates the headers, honours pre-skip, and hands
/// every first-channel sample at 16 kHz to `sink`, up to `max_seconds`.
fn decode_samples(
    bytes: &[u8],
    max_seconds: usize,
    mut sink: impl FnMut(f32),
) -> Result<(), String> {
    let mut reader = PacketReader::new(Cursor::new(bytes));
    let read =
        |r: &mut PacketReader<Cursor<&[u8]>>| r.read_packet().map_err(|e| format!("ogg read: {e}"));

    let head = match read(&mut reader)? {
        Some(p) => parse_head(&p.data)?,
        None => return Err("empty Ogg file".into()),
    };
    match read(&mut reader)? {
        Some(p) if p.data.starts_with(b"OpusTags") => {}
        _ => return Err("missing OpusTags header".into()),
    }

    let mut decoder = OpusDecoder::new(OPUS_INPUT_RATE as i32, head.channels)
        .map_err(|e| format!("opus decoder: {e}"))?;
    let mut frame = vec![0f32; MAX_DECODE_FRAME * head.channels];

    let mut skip = (head.pre_skip_48k / GRANULE_PER_SAMPLE) as usize;
    let max_samples = max_seconds * OPUS_INPUT_RATE as usize;
    let mut produced = 0usize;

    'packets: while let Some(packet) = read(&mut reader)? {
        let n = decoder
            .decode(&packet.data, MAX_DECODE_FRAME, &mut frame)
            .map_err(|e| format!("opus decode: {e}"))?;
        // End trimming (RFC 7845 §4.4): the last page's granule position
        // says how much of the stream is real audio; the rest is encoder
        // padding.
        let limit = if packet.last_in_stream() {
            let real = packet.absgp_page().saturating_sub(head.pre_skip_48k) / GRANULE_PER_SAMPLE;
            (real as usize).min(max_samples)
        } else {
            max_samples
        };
        for i in 0..n {
            if skip == 0 && produced >= limit {
                break 'packets;
            }
            if skip > 0 {
                skip -= 1;
                continue;
            }
            sink(frame[i * head.channels]);
            produced += 1;
            if produced >= max_samples {
                break 'packets;
            }
        }
    }
    Ok(())
}

/// True when `bytes` start like an Ogg file.
pub fn looks_like_ogg(bytes: &[u8]) -> bool {
    bytes.starts_with(b"OggS")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 440 Hz tone at -6 dBFS, `ms` long, 16 kHz.
    fn tone(ms: usize) -> Vec<i16> {
        let n = ms * OPUS_INPUT_RATE as usize / 1000;
        (0..n)
            .map(|i| {
                let t = i as f32 / OPUS_INPUT_RATE as f32;
                ((t * 440.0 * std::f32::consts::TAU).sin() * 0.5 * i16::MAX as f32) as i16
            })
            .collect()
    }

    /// Every Ogg page in `bytes`: (header_type, granule, segments).
    fn pages(bytes: &[u8]) -> Vec<(u8, u64)> {
        let mut out = Vec::new();
        let mut at = 0;
        while at + 27 <= bytes.len() {
            assert_eq!(&bytes[at..at + 4], b"OggS", "page capture at {at}");
            let flags = bytes[at + 5];
            let granule = u64::from_le_bytes(bytes[at + 6..at + 14].try_into().unwrap());
            let segments = bytes[at + 26] as usize;
            let body: usize = bytes[at + 27..at + 27 + segments]
                .iter()
                .map(|&s| s as usize)
                .sum();
            out.push((flags, granule));
            at += 27 + segments + body;
        }
        assert_eq!(at, bytes.len(), "no trailing garbage");
        out
    }

    #[test]
    fn empty_input_is_rejected() {
        assert!(encode_ogg_opus(&[]).is_err());
    }

    #[test]
    fn headers_follow_rfc_7845() {
        let bytes = encode_ogg_opus(&tone(500)).unwrap();
        let mut reader = PacketReader::new(Cursor::new(&bytes[..]));
        let head = reader.read_packet().unwrap().unwrap();
        assert_eq!(head.data.len(), 19);
        assert_eq!(&head.data[..8], b"OpusHead");
        assert_eq!(head.data[8], 1, "version");
        assert_eq!(head.data[9], 1, "mono");
        assert_eq!(
            u32::from_le_bytes(head.data[12..16].try_into().unwrap()),
            16_000
        );
        assert_eq!(head.data[18], 0, "mapping family 0");
        assert!(head.first_in_stream());
        assert!(head.last_in_page(), "OpusHead alone on the first page");

        let tags = reader.read_packet().unwrap().unwrap();
        assert!(tags.data.starts_with(b"OpusTags"));
        assert!(tags.last_in_page(), "OpusTags ends its page");
    }

    #[test]
    fn pages_have_valid_flags_and_monotonic_granules() {
        // 3.3 s: several audio pages plus a partial last one.
        let bytes = encode_ogg_opus(&tone(3_300)).unwrap();
        let pages = pages(&bytes);
        assert!(pages.len() >= 5, "head, tags, and several audio pages");
        assert_eq!(pages[0].0 & 0x02, 0x02, "BOS on first page");
        assert_eq!(pages[0].1, 0);
        assert_eq!(pages[1].1, 0);
        let last = pages.last().unwrap();
        assert_eq!(last.0 & 0x04, 0x04, "EOS on last page");
        let mut prev = 0;
        for &(_, g) in &pages[2..] {
            assert!(g >= prev, "granules never go backwards");
            prev = g;
        }
    }

    #[test]
    fn final_granule_trims_to_the_exact_input_length() {
        let pcm = tone(1_234);
        let bytes = encode_ogg_opus(&pcm).unwrap();
        let mut reader = PacketReader::new(Cursor::new(&bytes[..]));
        let head = parse_head(&reader.read_packet().unwrap().unwrap().data).unwrap();
        let mut last_granule = 0;
        while let Some(p) = reader.read_packet().unwrap() {
            if p.last_in_stream() {
                last_granule = p.absgp_page();
            }
        }
        // Played length = final granule - pre-skip, in 48 kHz units.
        assert_eq!(
            last_granule - head.pre_skip_48k,
            pcm.len() as u64 * GRANULE_PER_SAMPLE
        );
    }

    #[test]
    fn speech_rate_file_is_about_a_tenth_of_pcm16() {
        let pcm = tone(10_000);
        let bytes = encode_ogg_opus(&pcm).unwrap();
        let wav_bytes = pcm.len() * 2;
        let ratio = bytes.len() as f32 / wav_bytes as f32;
        assert!(
            ratio < 0.15,
            "Opus {} B vs PCM {} B (ratio {ratio:.3})",
            bytes.len(),
            wav_bytes
        );
    }

    #[test]
    fn decoded_envelope_matches_the_signal() {
        // 1 s of tone, then 1 s of silence.
        let mut pcm = tone(1_000);
        pcm.extend(std::iter::repeat_n(0i16, 16_000));
        let bytes = encode_ogg_opus(&pcm).unwrap();
        let env = decode_envelope(&bytes).unwrap();

        // 2 s at one value per 10 ms, give or take the padded last frame.
        assert!((198..=203).contains(&env.len()), "got {}", env.len());
        let loud: f32 = env[10..90].iter().sum::<f32>() / 80.0;
        let quiet: f32 = env[120..190].iter().sum::<f32>() / 70.0;
        assert!(loud > 0.3, "tone should decode near -6 dBFS, got {loud}");
        assert!(quiet < 0.02, "silence should decode near zero, got {quiet}");
    }

    #[test]
    fn decoder_rejects_non_opus_input_without_panicking() {
        assert!(decode_envelope(b"").is_err());
        assert!(decode_envelope(b"RIFF\0\0\0\0WAVEfmt ").is_err());
        // A real Ogg page header with garbage after it.
        let mut fake = encode_ogg_opus(&tone(200)).unwrap();
        let len = fake.len();
        for b in &mut fake[60..len] {
            *b = 0xA5;
        }
        assert!(decode_envelope(&fake).is_err());
    }

    #[test]
    fn ogg_sniffing() {
        assert!(looks_like_ogg(b"OggS\0"));
        assert!(!looks_like_ogg(b"RIFF"));
    }
}
