// gcp/probe.rs — opt-in measurement of the real Live API. Never runs in CI.
//
// Streams a recording to Gemini 3.5 Transcribe Live on the configured
// Vertex project and prints a timeline of what the server sends back:
// when finals arrive, whether and when the turn completes, and how much
// text came back. It exists because the documentation does not say how a
// long manual-VAD turn behaves, and the relay's segment lengths are
// chosen from what this measures.
//
// It spends money (about $0.0055 per minute of audio) and sends the
// recording to Google, exactly as a dictation would. Run it explicitly:
//
//   $env:POPO_PROBE_AUDIO = "C:\...\audio\<id>.opus"   # .opus or raw 16 kHz .pcm
//   $env:POPO_PROBE_MODE  = "SMART"                    # or VERBATIM (default SMART)
//   $env:POPO_PROBE_SPEED = "2"                        # x real time (default 1)
//   $env:POPO_PROBE_SECONDS = "600"                    # optional cap on audio sent
//   cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib \
//     live_api_probe -- --ignored --nocapture
//
// Credentials come from the app's own %APPDATA%\ai.popo.desktop\gcp.json.
// No token, key or transcript text beyond a short excerpt is printed.

use super::*;
use std::time::Instant;

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

fn load_pcm(path: &str, max_seconds: usize) -> Vec<u8> {
    let bytes = std::fs::read(path).expect("POPO_PROBE_AUDIO is not readable");
    if crate::audio::opus::looks_like_ogg(&bytes) {
        crate::audio::opus::decode_pcm16(&bytes, max_seconds)
            .expect("not a valid Ogg Opus file")
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .collect()
    } else {
        let cap = max_seconds * SAMPLE_RATE as usize * 2;
        bytes.into_iter().take(cap).collect()
    }
}

fn excerpt(text: &str, head: usize, tail: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= head + tail + 5 {
        return text.to_string();
    }
    let a: String = chars[..head].iter().collect();
    let b: String = chars[chars.len() - tail..].iter().collect();
    format!("{a} … {b}")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "calls the paid Vertex AI Live API; see the header of gcp/probe.rs"]
async fn live_api_probe() {
    let Some(audio_path) = env("POPO_PROBE_AUDIO") else {
        panic!("set POPO_PROBE_AUDIO to an .opus or 16 kHz .pcm file");
    };
    let mode = match env("POPO_PROBE_MODE").as_deref() {
        Some("VERBATIM") => TranscribeMode::Verbatim,
        _ => TranscribeMode::Smart,
    };
    let speed: f64 = env("POPO_PROBE_SPEED")
        .and_then(|s| s.parse().ok())
        .unwrap_or(1.0f64)
        .max(0.1);
    let max_seconds: usize = env("POPO_PROBE_SECONDS")
        .and_then(|s| s.parse().ok())
        .unwrap_or(3_600);

    let appdata = std::env::var("APPDATA").expect("APPDATA");
    let cfg_path = std::path::Path::new(&appdata).join("ai.popo.desktop/gcp.json");
    let cfg: Value = serde_json::from_slice(&std::fs::read(&cfg_path).expect("gcp.json"))
        .expect("gcp.json is not JSON");
    let key_path = cfg["service_account_path"]
        .as_str()
        .expect("service_account_path");
    let project = cfg["project_id"].as_str().expect("project_id").to_string();
    let auth = crate::gcp::auth::Authenticator::from_service_account_file(key_path)
        .await
        .expect("service account");
    let token = auth.access_token().await.expect("token");

    let pcm = load_pcm(&audio_path, max_seconds);
    let audio_ms = pcm.len() as u64 / BYTES_PER_MS;
    eprintln!(
        "PROBE mode={} speed={speed}x audio={:.1}s",
        mode.as_wire(),
        audio_ms as f64 / 1000.0
    );

    let config = SessionConfig {
        mode,
        language_codes: vec![],
        custom_vocabulary: vec![],
    };
    let mut request = ws_endpoint(STT_LOCATION).into_client_request().unwrap();
    request.headers_mut().insert(
        "authorization",
        HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
    );
    let t0 = Instant::now();
    let (ws, _) = tokio_tungstenite::connect_async(request)
        .await
        .expect("connect");
    let (mut sink, mut source) = ws.split();
    sink.send(Message::Text(
        build_setup_message(&project, STT_LOCATION, &config).to_string(),
    ))
    .await
    .unwrap();

    // Reader: a timeline of everything except interim text, which is
    // only counted.
    let (done_tx, mut done_rx) = mpsc::unbounded_channel::<(u128, String)>();
    let reader = tokio::spawn(async move {
        let mut interims = 0u64;
        let mut interim_bytes = 0u64;
        let mut last_final = String::new();
        let mut finals = 0u32;
        while let Some(frame) = source.next().await {
            let ms = t0.elapsed().as_millis();
            let raw = match frame {
                Ok(Message::Text(t)) => t,
                Ok(Message::Binary(b)) => String::from_utf8_lossy(&b).into_owned(),
                Ok(Message::Close(c)) => {
                    eprintln!("  {ms:>7} ms  CLOSE {c:?}");
                    break;
                }
                Ok(_) => continue,
                Err(e) => {
                    eprintln!("  {ms:>7} ms  READ ERROR {e}");
                    break;
                }
            };
            let v: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            if v.get("setupComplete").is_some() {
                let _ = done_tx.send((ms, "setup".into()));
                eprintln!("  {ms:>7} ms  setupComplete");
                continue;
            }
            if let Some(g) = v.get("goAway") {
                eprintln!("  {ms:>7} ms  goAway {g}");
            }
            let Some(sc) = v.get("serverContent") else {
                let keys: Vec<&String> = v
                    .as_object()
                    .map(|o| o.keys().collect())
                    .unwrap_or_default();
                eprintln!("  {ms:>7} ms  other frame keys={keys:?}");
                continue;
            };
            if let Some(t) = sc["interimInputTranscription"]["text"].as_str() {
                interims += 1;
                interim_bytes += t.len() as u64;
            }
            if let Some(t) = sc["inputTranscription"]["text"].as_str() {
                finals += 1;
                last_final = t.to_string();
                eprintln!(
                    "  {ms:>7} ms  FINAL #{finals}: {} chars, {} words, \"{}\"",
                    t.chars().count(),
                    t.split_whitespace().count(),
                    excerpt(t, 40, 60)
                );
            }
            let mut flags = Vec::new();
            for key in [
                "turnComplete",
                "generationComplete",
                "interrupted",
                "waitingForInput",
            ] {
                if sc.get(key).and_then(Value::as_bool) == Some(true) {
                    flags.push(key);
                }
            }
            let other: Vec<&String> = sc
                .as_object()
                .map(|o| {
                    o.keys()
                        .filter(|k| {
                            !matches!(
                                k.as_str(),
                                "interimInputTranscription"
                                    | "inputTranscription"
                                    | "turnComplete"
                                    | "generationComplete"
                            )
                        })
                        .collect()
                })
                .unwrap_or_default();
            if !flags.is_empty() || !other.is_empty() {
                eprintln!("  {ms:>7} ms  flags={flags:?} other_keys={other:?}");
            }
            if flags.contains(&"turnComplete") || flags.contains(&"generationComplete") {
                let _ = done_tx.send((ms, "complete".into()));
            }
        }
        eprintln!(
            "PROBE interims={interims} ({} KB) finals={finals}",
            interim_bytes / 1024
        );
        last_final
    });

    // Gate on setupComplete like production.
    let (setup_ms, _) = tokio::time::timeout(Duration::from_secs(15), done_rx.recv())
        .await
        .expect("setup timed out")
        .expect("socket closed before setup");
    eprintln!("PROBE setup in {setup_ms} ms");

    sink.send(Message::Text(
        Outbound::ActivityStart.to_frame().to_string(),
    ))
    .await
    .unwrap();
    let pace = Duration::from_secs_f64(0.1 / speed);
    let stream_start = Instant::now();
    for (i, chunk) in pcm.chunks(3_200).enumerate() {
        let frame = Outbound::Audio(chunk.to_vec()).to_frame().to_string();
        if let Err(e) = sink.send(Message::Text(frame)).await {
            eprintln!("PROBE write failed at chunk {i}: {e}");
            break;
        }
        if i % 600 == 0 && i > 0 {
            eprintln!(
                "  {:>7} ms  ... sent {} s of audio",
                t0.elapsed().as_millis(),
                i / 10
            );
        }
        let due = pace * (i as u32 + 1);
        if let Some(wait) = due.checked_sub(stream_start.elapsed()) {
            tokio::time::sleep(wait).await;
        }
    }
    let end_ms = t0.elapsed().as_millis();
    sink.send(Message::Text(Outbound::ActivityEnd.to_frame().to_string()))
        .await
        .unwrap();
    eprintln!("  {end_ms:>7} ms  activityEnd sent");

    // Completions can arrive before activityEnd (the server ending a long
    // turn on its own). Only one after activityEnd ends the wait.
    let completed = tokio::time::timeout(Duration::from_secs(120), async {
        while let Some((ms, what)) = done_rx.recv().await {
            if what == "complete" {
                if ms < end_ms {
                    eprintln!("PROBE completion at {ms} ms came BEFORE activityEnd");
                    continue;
                }
                return Some(ms);
            }
        }
        None
    })
    .await
    .ok()
    .flatten();
    match completed {
        Some(ms) => eprintln!(
            "PROBE turn complete {} ms after activityEnd",
            ms.saturating_sub(end_ms)
        ),
        None => eprintln!("PROBE no completion after activityEnd within 120 s"),
    }
    let _ = sink.send(Message::Close(None)).await;
    let text = tokio::time::timeout(Duration::from_secs(10), reader)
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or_default();
    let words = text.split_whitespace().count();
    eprintln!(
        "PROBE result: {words} words for {:.1} min of audio ({:.0} words/min)",
        audio_ms as f64 / 60_000.0,
        words as f64 / (audio_ms as f64 / 60_000.0).max(0.01)
    );
    eprintln!("PROBE tail: \"{}\"", excerpt(&text, 0, 200));
}

fn last_words(text: &str, n: usize) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    words[words.len().saturating_sub(n)..].join(" ")
}

fn first_words(text: &str, n: usize) -> String {
    text.split_whitespace()
        .take(n)
        .collect::<Vec<_>>()
        .join(" ")
}

/// The relay end to end against the real service, with production timing.
///
/// Live (default): streams `POPO_PROBE_AUDIO` at real time through
/// `Relay`, as a dictation would, and reports the segments, how long
/// release took, and the words on each side of every seam.
/// `POPO_PROBE_OFFLINE=1`: runs `transcribe_recording` instead (the
/// recovery and Test page path).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "calls the paid Vertex AI Live API; see the header of gcp/probe.rs"]
async fn relay_probe() {
    use crate::gcp::relay::{transcribe_recording, Opener, Relay, Timing};

    let _ = tracing_subscriber::fmt()
        .with_env_filter("info")
        .with_test_writer()
        .try_init();
    let audio_path = env("POPO_PROBE_AUDIO").expect("set POPO_PROBE_AUDIO");
    let mode = match env("POPO_PROBE_MODE").as_deref() {
        Some("VERBATIM") => TranscribeMode::Verbatim,
        _ => TranscribeMode::Smart,
    };
    let offline = env("POPO_PROBE_OFFLINE").is_some();
    let max_seconds: usize = env("POPO_PROBE_SECONDS")
        .and_then(|s| s.parse().ok())
        .unwrap_or(3_600);

    let appdata = std::env::var("APPDATA").expect("APPDATA");
    let cfg_path = std::path::Path::new(&appdata).join("ai.popo.desktop/gcp.json");
    let cfg: Value = serde_json::from_slice(&std::fs::read(&cfg_path).expect("gcp.json"))
        .expect("gcp.json is not JSON");
    let key_path = cfg["service_account_path"].as_str().unwrap().to_string();
    let project = cfg["project_id"].as_str().unwrap().to_string();
    let auth = crate::gcp::auth::Authenticator::from_service_account_file(&key_path)
        .await
        .expect("service account");
    let config = SessionConfig {
        mode,
        language_codes: vec![],
        custom_vocabulary: vec![],
    };
    let opener: Opener = Arc::new(move || {
        let auth = auth.clone();
        let project = project.clone();
        let config = config.clone();
        Box::pin(async move {
            let token = auth.access_token().await?;
            LiveSession::open(&token, &project, config).await
        })
    });

    let pcm = load_pcm(&audio_path, max_seconds);
    let audio_s = pcm.len() as f64 / (SAMPLE_RATE as f64 * 2.0);
    eprintln!(
        "RELAY mode={} offline={offline} audio={audio_s:.1}s",
        mode.as_wire()
    );

    let started = Instant::now();
    let (text, parts) = if offline {
        let text = transcribe_recording(opener, &pcm, Timing::default())
            .await
            .expect("transcribe_recording failed");
        eprintln!("RELAY offline took {:.1}s", started.elapsed().as_secs_f64());
        (text, Vec::new())
    } else {
        let first = opener().await.expect("first socket");
        let relay = Relay::start(first, opener, Timing::default());
        let sender = relay.sender();
        let mut ticker = tokio::time::interval(Duration::from_millis(100));
        for chunk in pcm.chunks(3_200) {
            ticker.tick().await;
            sender
                .send_audio(chunk.to_vec())
                .await
                .expect("relay stopped");
        }
        let released = Instant::now();
        let result = relay.finish().await.expect("relay failed");
        eprintln!(
            "RELAY release to transcript: {} ms, {} segments",
            released.elapsed().as_millis(),
            result.segments
        );
        (result.text, result.parts)
    };

    let words = text.split_whitespace().count();
    eprintln!(
        "RELAY result: {words} words for {:.1} min ({:.0} words/min)",
        audio_s / 60.0,
        words as f64 / (audio_s / 60.0)
    );
    for (i, pair) in parts.windows(2).enumerate() {
        eprintln!(
            "RELAY seam {i}|{}: \"…{}\" | \"{}…\"",
            i + 1,
            last_words(&pair[0], 10),
            first_words(&pair[1], 10)
        );
    }
    eprintln!("RELAY tail: \"…{}\"", last_words(&text, 25));
}

fn appdata_opener(mode: TranscribeMode) -> crate::gcp::relay::Opener {
    let appdata = std::env::var("APPDATA").expect("APPDATA");
    let cfg_path = std::path::Path::new(&appdata).join("ai.popo.desktop/gcp.json");
    let cfg: Value = serde_json::from_slice(&std::fs::read(&cfg_path).expect("gcp.json"))
        .expect("gcp.json is not JSON");
    let key_path = cfg["service_account_path"].as_str().unwrap().to_string();
    let project = cfg["project_id"].as_str().unwrap().to_string();
    let config = SessionConfig {
        mode,
        language_codes: vec![],
        custom_vocabulary: vec![],
    };
    let auth = std::sync::Arc::new(tokio::sync::OnceCell::new());
    Arc::new(move || {
        let auth = auth.clone();
        let key_path = key_path.clone();
        let project = project.clone();
        let config = config.clone();
        Box::pin(async move {
            let auth = auth
                .get_or_try_init(|| {
                    crate::gcp::auth::Authenticator::from_service_account_file(key_path)
                })
                .await?;
            let token = auth.access_token().await?;
            LiveSession::open(&token, &project, config).await
        })
    })
}

fn rms(frame: &[u8]) -> f32 {
    let n = frame.len() / 2;
    let sum: f64 = frame
        .chunks_exact(2)
        .map(|p| {
            let s = i16::from_le_bytes([p[0], p[1]]) as f64 / 32768.0;
            s * s
        })
        .sum();
    (sum / n.max(1) as f64).sqrt() as f32
}

/// Reconstruct where the live relay cut a recording, show the loudness
/// around each cut, and transcribe each checked seam three ways: whole,
/// and split exactly as the relay split it, in SMART and VERBATIM.
///
///   POPO_PROBE_AUDIO         the saved .opus of the dictation
///   POPO_PROBE_SEGMENT_ENDS  the "segment N ends at X s" values, in order
///   POPO_PROBE_CHECK         which seams to transcribe, e.g. "1,2"
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "calls the paid Vertex AI Live API; see the header of gcp/probe.rs"]
async fn seam_probe() {
    use crate::gcp::relay::{transcribe_recording, Timing};

    const FRAME: usize = 640; // 20 ms
    let pcm = load_pcm(&env("POPO_PROBE_AUDIO").expect("POPO_PROBE_AUDIO"), 7_500);
    let energies: Vec<f32> = pcm.chunks_exact(FRAME).map(rms).collect();
    let ends: Vec<f64> = env("POPO_PROBE_SEGMENT_ENDS")
        .expect("POPO_PROBE_SEGMENT_ENDS")
        .split(',')
        .map(|s| s.trim().parse().unwrap())
        .collect();
    let check: Vec<usize> = env("POPO_PROBE_CHECK")
        .unwrap_or_default()
        .split(',')
        .filter_map(|s| s.trim().parse().ok())
        .collect();
    let frames_at = |s: f64| (s * 50.0).round() as usize;
    let secs = |f: usize| f as f64 / 50.0;
    let mmss = |f: usize| format!("{}:{:05.2}", f / 3000, (f % 3000) as f64 / 50.0);

    // Chain the cuts: each segment starts where the previous one's shared
    // pause tail began.
    let mut seg_start = 0usize;
    let mut seams = Vec::new();
    for (k, x) in ends.iter().enumerate() {
        let end_est = seg_start + frames_at(*x);
        let seg = &energies[seg_start..end_est.min(energies.len())];
        let mut sorted = seg.to_vec();
        sorted.sort_by(|a, b| a.total_cmp(b));
        let level = sorted[(sorted.len() - 1) * 8 / 10];
        let threshold = (level * 0.25).max(0.002);
        // The quiet run (>= 5 frames under the most relaxed threshold)
        // whose end is nearest the logged cut.
        let mut best: Option<(usize, usize)> = None;
        let mut i = end_est.saturating_sub(100);
        while i < (end_est + 100).min(energies.len()) {
            if energies[i] <= threshold {
                let start = i;
                while i < energies.len() && energies[i] <= threshold {
                    i += 1;
                }
                if i - start >= 5 {
                    let dist = (i as i64 - end_est as i64).abs();
                    if best.is_none_or(|(_, e)| dist < (e as i64 - end_est as i64).abs()) {
                        best = Some((start, i));
                    }
                }
            }
            i += 1;
        }
        let (run_start, run_end) = best.unwrap_or((end_est, end_est));
        let next = run_start.max(run_end.saturating_sub(15));
        eprintln!(
            "SEAM {k}: cut at {} (logged {:.1}s into segment, run {} frames = {} ms, mean {:.0}% of level); next segment starts {}",
            mmss(run_end),
            secs(run_end - seg_start),
            run_end - run_start,
            (run_end - run_start) * 20,
            100.0 * energies[run_start..run_end].iter().sum::<f32>()
                / (run_end - run_start).max(1) as f32
                / level,
            mmss(next)
        );
        // Loudness strip, 3 s either side: '#' >= 25%, '+' 5–25%, '.' < 5%
        // of the segment's loud level; '|' marks the cut, '>' where the
        // next segment starts.
        let lo = run_end.saturating_sub(150);
        let hi = (run_end + 150).min(energies.len());
        let mut strip = String::new();
        for f in lo..hi {
            if f == next {
                strip.push('>');
            }
            if f == run_end {
                strip.push('|');
            }
            let r = energies[f] / level;
            strip.push(if r >= 0.25 {
                '#'
            } else if r >= 0.05 {
                '+'
            } else {
                '.'
            });
        }
        eprintln!("  {} .. {}", mmss(lo), mmss(hi));
        for line in strip.as_bytes().chunks(100) {
            eprintln!("  {}", String::from_utf8_lossy(line));
        }
        seams.push((run_end, next));
        seg_start = next;
    }

    // A timing that never splits a short clip.
    let whole = Timing {
        seek_after: Duration::from_secs(3_000),
        hard_limit: Duration::from_secs(3_600),
        ..Timing::default()
    };
    let window = 12 * 50;
    for &k in &check {
        let (cut, next) = seams[k];
        let a = cut.saturating_sub(window) * FRAME;
        let b = ((cut + window) * FRAME).min(pcm.len());
        eprintln!("\nSEAM {k} at {}:", mmss(cut));
        for (name, mode) in [
            ("SMART", TranscribeMode::Smart),
            ("VERBATIM", TranscribeMode::Verbatim),
        ] {
            let opener = appdata_opener(mode);
            let one = transcribe_recording(opener.clone(), &pcm[a..b], whole.clone())
                .await
                .unwrap_or_else(|e| format!("<error: {e:#}>"));
            let left = transcribe_recording(opener.clone(), &pcm[a..cut * FRAME], whole.clone())
                .await
                .unwrap_or_else(|e| format!("<error: {e:#}>"));
            let right = transcribe_recording(opener.clone(), &pcm[next * FRAME..b], whole.clone())
                .await
                .unwrap_or_else(|e| format!("<error: {e:#}>"));
            eprintln!("  {name} whole : \"{}\"", one);
            eprintln!("  {name} before: \"…{}\"", last_words(&left, 14));
            eprintln!("  {name} after : \"{}…\"", first_words(&right, 14));
        }
    }
}
