// audio/processor.rs — 16 bar heights for the pill's WaveformCanvas.
//
// Called every 40 ms while recording. The bars stay in place and each
// one follows its own part of the voice:
//
//   - The latest ~40 ms is split into 16 mel-spaced bands (90 Hz to
//     7 kHz, the way the ear resolves pitch). The middle of the pill
//     shows about 210-510 Hz, where every voice has energy; higher bands sit
//     further out, alternating left and right, so pitch and vowels
//     change the shape and the halves differ.
//   - Each band tracks its own recent peak (auto-sensitivity), so every
//     bar can reach full height instead of following one shared level.
//     A band is never boosted more than 12 dB above the loudest band,
//     so a pure low tone still lights only the middle.
//   - A noise gate follows the room's background level; below it the
//     bars rest as dots.
//   - Bars rise fast and fall slowly (attack/release), and blend a
//     little with their neighbours so the motion looks fluid.
//
// `recent_peak` is the loudest level of the last 640 ms (16 ticks). The
// hotkey task uses it to tell voice from silence.

use std::collections::VecDeque;
use std::f32::consts::PI;
use std::sync::{Arc, Mutex};

/// Number of bars per waveform event.
pub const BARS: usize = 16;

/// Band index (0 = lowest) shown at each bar position. Bands 1 and 2
/// (about 210-510 Hz) in the middle, the pitch band (0) and band 3 beside
/// them, then higher bands alternating outwards.
const BAND_AT: [usize; BARS] = [14, 12, 10, 8, 6, 4, 0, 1, 2, 3, 5, 7, 9, 11, 13, 15];

const LOW_HZ: f32 = 90.0;
const HIGH_HZ: f32 = 7_000.0;
/// Each band's dB range below its ceiling.
const RANGE_DB: f32 = 30.0;
/// Most a quiet band is boosted relative to the loudest band.
const MAX_BOOST_DB: f32 = 12.0;
/// How fast a band's peak sinks back, per 40 ms tick (2 dB/s).
const PEAK_DECAY_DB: f32 = 0.08;
/// Evens out speech's natural fall-off towards high pitches.
const TILT_DB_PER_BAND: f32 = 1.6;
/// Per-tick smoothing weights: rise fast, fall slowly.
const ATTACK: f32 = 0.65;
const RELEASE: f32 = 0.22;
/// Share of each bar taken from each neighbour.
const DIFFUSION: f32 = 0.12;

/// One tick's output.
pub struct Frame {
    pub bars: [f32; BARS],
    /// Loudest level (0..1) of the last 16 ticks, for voice detection.
    pub recent_peak: f32,
}

/// Waveform state for one recording.
pub struct BarMeter {
    levels: [f32; BARS],
    peaks_db: [f32; BARS],
    noise_floor: f32,
    bars: [f32; BARS],
}

impl BarMeter {
    pub fn new() -> Self {
        Self {
            levels: [0.0; BARS],
            peaks_db: [f32::MIN; BARS],
            // About -47 dBFS; the first quiet tick pulls it down to the room.
            noise_floor: 0.3,
            bars: [0.0; BARS],
        }
    }

    pub fn tick(&mut self, samples: &Arc<Mutex<VecDeque<f32>>>, sample_rate_hz: u32) -> Frame {
        let (level, bands_db) = analyze(samples, sample_rate_hz);
        self.levels.rotate_left(1);
        self.levels[BARS - 1] = level;
        let recent_peak = self.levels.iter().cloned().fold(0.0, f32::max);

        // Noise floor: drops at once. It rises ~4 %/s from frames near it
        // (a fan switching on), and only ~0.5 %/s during speech, so a long
        // stretch without pauses doesn't close the gate.
        let rise = if level - self.noise_floor < 0.15 {
            0.0015
        } else {
            0.0002
        };
        self.noise_floor = level.min(self.noise_floor + rise);
        let above = level - self.noise_floor;
        let gate = smoothstep(0.06, 0.18, above);
        let loudness = 0.55 + 0.45 * ((above - 0.1) / 0.35).clamp(0.0, 1.0);

        // Per-band height relative to its own recent peak.
        let mut band_value = [0.0f32; BARS];
        if let Some(bands_db) = bands_db {
            for (peak, db) in self.peaks_db.iter_mut().zip(bands_db) {
                *peak = db.max(*peak - PEAK_DECAY_DB);
            }
            let loudest = self.peaks_db.iter().cloned().fold(f32::MIN, f32::max);
            for k in 0..BARS {
                let ceiling = self.peaks_db[k].max(loudest - MAX_BOOST_DB);
                let v = ((bands_db[k] - (ceiling - RANGE_DB)) / RANGE_DB).clamp(0.0, 1.0);
                band_value[k] = v.powf(1.3);
            }
        }

        // Place bands, shape towards the edges, gate by loudness.
        let mut target = [0.0f32; BARS];
        for (i, t) in target.iter_mut().enumerate() {
            let from_centre =
                (i as f32 - (BARS as f32 - 1.0) / 2.0).abs() / ((BARS as f32 - 1.0) / 2.0);
            let envelope = 1.0 - 0.35 * from_centre * from_centre;
            *t = band_value[BAND_AT[i]] * envelope * gate * loudness;
        }

        // A little coupling between neighbours.
        let mut spread = target;
        for i in 0..BARS {
            let left = if i > 0 { target[i - 1] } else { target[i] };
            let right = if i + 1 < BARS {
                target[i + 1]
            } else {
                target[i]
            };
            spread[i] = target[i] * (1.0 - 2.0 * DIFFUSION) + DIFFUSION * (left + right);
        }

        for (bar, t) in self.bars.iter_mut().zip(spread) {
            let k = if t > *bar { ATTACK } else { RELEASE };
            *bar = (*bar + (t - *bar) * k).clamp(0.0, 1.0);
            if *bar < 0.005 {
                *bar = 0.0;
            }
        }

        Frame {
            bars: self.bars,
            recent_peak,
        }
    }
}

fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Loudness (0..1) of the latest ~40 ms, and the dB level of each band
/// when there is a full window of audio.
fn analyze(samples: &Arc<Mutex<VecDeque<f32>>>, sample_rate_hz: u32) -> (f32, Option<[f32; BARS]>) {
    let rate = sample_rate_hz.max(8_000) as usize;
    // ~40 ms, rounded up to a power of two (2048 at 44.1/48 kHz).
    let n = (rate / 25).next_power_of_two();

    let latest: Vec<f32> = {
        let Ok(buf) = samples.lock() else {
            return (0.0, None);
        };
        let take = buf.len().min(n);
        buf.iter().skip(buf.len() - take).cloned().collect()
    };
    if latest.is_empty() {
        return (0.0, None);
    }
    let level = level_from_rms(rms(&latest));
    if latest.len() < n {
        return (level, None);
    }
    (level, Some(band_levels_db(&latest, rate)))
}

fn rms(x: &[f32]) -> f32 {
    (x.iter().map(|s| s * s).sum::<f32>() / x.len() as f32).sqrt()
}

/// dBFS scale: -65 dBFS → 0.0, -5 dBFS → 1.0. With the 8× input boost:
///   raw rms 0.001 → boosted 0.008 (-42 dBFS) → ~0.38
///   raw rms 0.005 → boosted 0.04  (-28 dBFS) → ~0.62
///   raw rms 0.05  → boosted 0.4   (-8 dBFS)  → ~0.95
fn level_from_rms(rms: f32) -> f32 {
    const FLOOR_DBFS: f32 = -65.0;
    const CEIL_DBFS: f32 = -5.0;
    let db = if rms > 1e-9 {
        20.0 * rms.log10()
    } else {
        FLOOR_DBFS - 1.0
    };
    ((db - FLOOR_DBFS) / (CEIL_DBFS - FLOOR_DBFS)).clamp(0.0, 1.0)
}

fn hz_to_mel(hz: f32) -> f32 {
    2595.0 * (1.0 + hz / 700.0).log10()
}

fn mel_to_hz(mel: f32) -> f32 {
    700.0 * (10f32.powf(mel / 2595.0) - 1.0)
}

/// dB level of 16 mel-spaced bands, with a tilt towards the highs.
/// `x.len()` must be a power of two.
fn band_levels_db(x: &[f32], rate: usize) -> [f32; BARS] {
    let n = x.len();
    let mut re: Vec<f32> = x
        .iter()
        .enumerate()
        .map(|(i, s)| s * (0.5 - 0.5 * (2.0 * PI * i as f32 / n as f32).cos()))
        .collect();
    let mut im = vec![0.0f32; n];
    fft(&mut re, &mut im);

    let bin_hz = rate as f32 / n as f32;
    let (mel_lo, mel_hi) = (
        hz_to_mel(LOW_HZ),
        hz_to_mel(HIGH_HZ.min(rate as f32 / 2.0 - bin_hz)),
    );
    let mut out = [0.0f32; BARS];
    let mut lo = ((LOW_HZ / bin_hz) as usize).max(1);
    for (k, db) in out.iter_mut().enumerate() {
        let edge_hz = mel_to_hz(mel_lo + (mel_hi - mel_lo) * (k + 1) as f32 / BARS as f32);
        let hi = ((edge_hz / bin_hz).round() as usize).clamp(lo + 1, n / 2);
        let (mut peak, mut sum) = (0.0f32, 0.0f32);
        for b in lo..hi {
            let p = re[b] * re[b] + im[b] * im[b];
            peak = peak.max(p);
            sum += p;
        }
        // Mostly the strongest bin, so a harmonic shows clearly.
        let power = 0.6 * peak + 0.4 * sum / (hi - lo) as f32;
        *db = 10.0 * (power + 1e-12).log10() + TILT_DB_PER_BAND * k as f32;
        lo = hi.min(n / 2 - 1);
    }
    out
}

/// In-place iterative radix-2 FFT. `re.len()` must be a power of two.
fn fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let angle = -2.0 * PI / len as f32;
        let (w_re, w_im) = (angle.cos(), angle.sin());
        for start in (0..n).step_by(len) {
            let (mut c_re, mut c_im) = (1.0f32, 0.0f32);
            for k in 0..len / 2 {
                let a = start + k;
                let b = a + len / 2;
                let t_re = re[b] * c_re - im[b] * c_im;
                let t_im = re[b] * c_im + im[b] * c_re;
                re[b] = re[a] - t_re;
                im[b] = im[a] - t_im;
                re[a] += t_re;
                im[a] += t_im;
                let next = c_re * w_re - c_im * w_im;
                c_im = c_re * w_im + c_im * w_re;
                c_re = next;
            }
        }
        len <<= 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ring(samples: Vec<f32>) -> Arc<Mutex<VecDeque<f32>>> {
        Arc::new(Mutex::new(samples.into_iter().collect()))
    }

    fn tone(hz: f32, amp: f32, rate: u32, len: usize) -> Vec<f32> {
        (0..len)
            .map(|i| amp * (2.0 * PI * hz * i as f32 / rate as f32).sin())
            .collect()
    }

    /// Run a few ticks of quiet room noise first, as a real recording does.
    fn settle(meter: &mut BarMeter) {
        let quiet = ring(vec![0.0; 4800]);
        for _ in 0..5 {
            meter.tick(&quiet, 48_000);
        }
    }

    fn run(samples: Vec<f32>, rate: u32, ticks: usize) -> [f32; BARS] {
        let mut meter = BarMeter::new();
        settle(&mut meter);
        let buf = ring(samples);
        let mut bars = [0.0; BARS];
        for _ in 0..ticks {
            bars = meter.tick(&buf, rate).bars;
        }
        bars
    }

    #[test]
    fn silence_gives_flat_bars() {
        let bars = run(vec![0.0; 4800], 48_000, 10);
        assert!(bars.iter().all(|b| *b == 0.0));
    }

    #[test]
    fn empty_buffer_gives_flat_bars() {
        let mut meter = BarMeter::new();
        let frame = meter.tick(&ring(Vec::new()), 48_000);
        assert!(frame.bars.iter().all(|b| *b == 0.0));
        assert_eq!(frame.recent_peak, 0.0);
    }

    #[test]
    fn voice_reaches_full_height() {
        let bars = run(tone(180.0, 0.3, 48_000, 4800), 48_000, 10);
        let tallest = bars.iter().cloned().fold(0.0, f32::max);
        assert!(tallest > 0.8, "tallest bar {tallest}");
        assert!(bars.iter().all(|b| (0.0..=1.0).contains(b)));
    }

    #[test]
    fn low_pitch_lights_the_middle_high_pitch_the_sides() {
        let low = run(tone(150.0, 0.3, 48_000, 4800), 48_000, 10);
        let high = run(tone(4_000.0, 0.3, 48_000, 4800), 48_000, 10);
        let middle = |b: &[f32; BARS]| b[6] + b[7] + b[8] + b[9];
        let sides = |b: &[f32; BARS]| b[0] + b[1] + b[14] + b[15];
        assert!(middle(&low) > sides(&low));
        assert!(sides(&high) > middle(&high));
    }

    #[test]
    fn bars_differ_from_each_other() {
        // Two tones: bars at their bands stand out from the rest.
        let rate = 48_000;
        let a = tone(200.0, 0.2, rate, 4800);
        let b = tone(1_200.0, 0.2, rate, 4800);
        let mixed: Vec<f32> = a.iter().zip(&b).map(|(x, y)| x + y).collect();
        let bars = run(mixed, rate, 10);
        let max = bars.iter().cloned().fold(0.0, f32::max);
        let min = bars.iter().cloned().fold(1.0, f32::min);
        assert!(max - min > 0.4, "spread {}", max - min);
    }

    #[test]
    fn louder_sound_gives_taller_bars() {
        let quiet = run(tone(220.0, 0.002, 48_000, 4800), 48_000, 10);
        let loud = run(tone(220.0, 0.3, 48_000, 4800), 48_000, 10);
        let sum = |b: &[f32; BARS]| b.iter().sum::<f32>();
        assert!(sum(&loud) > sum(&quiet));
    }

    #[test]
    fn bars_fall_slower_than_they_rise() {
        let mut meter = BarMeter::new();
        settle(&mut meter);
        let loud = ring(tone(180.0, 0.3, 48_000, 4800));
        let quiet = ring(vec![0.0; 4800]);
        let up = meter.tick(&loud, 48_000).bars[7];
        for _ in 0..10 {
            meter.tick(&loud, 48_000);
        }
        let top = meter.tick(&loud, 48_000).bars[7];
        let down = meter.tick(&quiet, 48_000).bars[7];
        assert!(up > 0.3, "first rise {up}");
        assert!(top - down < up, "fall {} vs rise {up}", top - down);
    }

    #[test]
    fn continuous_speech_keeps_the_bars_up() {
        // 30 s of voice with no pauses at all.
        let bars = run(tone(180.0, 0.3, 48_000, 4800), 48_000, 750);
        let tallest = bars.iter().cloned().fold(0.0, f32::max);
        assert!(tallest > 0.8, "tallest bar after 30 s {tallest}");
    }

    #[test]
    fn recent_peak_holds_for_sixteen_ticks() {
        let mut meter = BarMeter::new();
        let loud = ring(tone(220.0, 0.3, 48_000, 4800));
        let quiet = ring(vec![0.0; 4800]);
        let peak = meter.tick(&loud, 48_000).recent_peak;
        assert!(peak > 0.5);
        for _ in 0..15 {
            assert_eq!(meter.tick(&quiet, 48_000).recent_peak, peak);
        }
        assert_eq!(meter.tick(&quiet, 48_000).recent_peak, 0.0);
    }

    #[test]
    fn works_at_16_khz() {
        let mut meter = BarMeter::new();
        let quiet = ring(vec![0.0; 1600]);
        for _ in 0..5 {
            meter.tick(&quiet, 16_000);
        }
        let buf = ring(tone(200.0, 0.3, 16_000, 1600));
        let mut bars = [0.0; BARS];
        for _ in 0..10 {
            bars = meter.tick(&buf, 16_000).bars;
        }
        let middle = bars[6..=9].iter().cloned().fold(0.0, f32::max);
        assert!(middle > 0.5, "middle bars {middle}");
    }
}
