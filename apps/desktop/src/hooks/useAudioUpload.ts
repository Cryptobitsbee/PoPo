import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { useAuthStore } from "../store/authStore";
import { useSettingsStore } from "../store/settingsStore";
import { dataOwner } from "../lib/pendingSync";
import { uploadSessionAudio } from "../lib/cloudAudio";

/** Payload of Rust's `session:audio`: a session's recording was saved. */
export interface SessionAudio {
  id: string;
  audioStoragePath: string;
}

/**
 * useAudioUpload — listens for `session:audio` events from Rust and
 * uploads the saved recording to the configured Firebase Storage bucket.
 *
 * Since Session 66 Rust emits `session:created` first, without audio, so
 * the transcript is in History at once, and `session:audio` once the
 * recording is encoded (seconds later, longer for a long dictation).
 *
 * Storage path in Firebase: `audio/{uid}/{sessionId}.opus` (Ogg Opus, since
 * Session 66), or `.wav` for a WAV recorded by an earlier version.
 *
 * Why we use `cmd_read_audio_bytes` (Rust command) instead of
 * `@tauri-apps/plugin-fs`:
 *   In Tauri v2 the fs plugin is path-scoped. Without an explicit scope
 *   entry in tauri.conf.json, `readFile()` fails silently with a
 *   permission error. Rust commands have no such restriction — they run
 *   with the OS user's full filesystem permissions.
 *
 * Fallback chain for audio URL in SessionRow:
 *   1. `audioDownloadUrl` (Firebase Storage) — works on ANY device when
 *      the user is signed in. Written here + stored in Firestore.
 *   2. `audioStoragePath` via `convertFileSrc` — works only on the
 *      recording device. Used when cloud URL is not yet available.
 */
export function useAudioUpload() {
  useEffect(() => {
    // Same race guard as useSessionSave: if the effect re-runs
    // before `listen()` resolves, the pending listener would be
    // orphaned and upload every audio file twice.
    let cancelled = false;
    let unlisten: (() => void) | null = null;

    listen<SessionAudio>("session:audio", async (event) => {
      if (cancelled) return;
      const { id, audioStoragePath } = event.payload;

      // Guard: storeAudio must be on, privacy mode off, and the user
      // signed in. Privacy mode keeps sessions off Firebase, and their
      // recordings with them (PRIVACY.md); before Session 66 this hook
      // didn't check it and uploaded the audio anyway.
      const { storeAudio, privacyMode } = useSettingsStore.getState().settings;
      if (!storeAudio || privacyMode) return;

      // The account signed in now, if this PC shows its data. Read when
      // the event arrives: `user` from the render can be stale.
      const { status, user: current } = useAuthStore.getState();
      const uid =
        status === "signed-in" && current?.uid && dataOwner() === current.uid
          ? current.uid
          : null;
      if (!uid || !audioStoragePath) return;
      await uploadSessionAudio(uid, id, audioStoragePath);
    })
      .then((fn) => {
        if (cancelled) {
          fn();
          return;
        }
        unlisten = fn;
      })
      .catch(() => {
        /* Outside Tauri — no-op. */
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
}
