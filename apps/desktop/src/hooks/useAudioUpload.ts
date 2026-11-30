import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { ref, uploadBytes } from "firebase/storage";
import { doc, updateDoc } from "firebase/firestore";
import { storage, db, isFirebaseConfigured } from "../lib/firebase";
import { useAuthStore } from "../store/authStore";
import { useSettingsStore } from "../store/settingsStore";
import { useHistoryStore } from "../store/historyStore";
import {
  audioFormatOfPath,
  audioMimeType,
  cloudAudioPath,
  readLocalAudio,
} from "../lib/audio-format";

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
  const user = useAuthStore((s) => s.user);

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

      const uid = user?.uid;
      if (!uid || !isFirebaseConfigured || !storage || !db) return;
      if (!audioStoragePath) return;
      // `session:created` arrives first, so the session is normally in
      // the store; the metadata below is only descriptive if it is not.
      const session = useHistoryStore
        .getState()
        .sessions.find((s) => s.id === id);

      try {
        // Read the recording via Rust command (no fs-plugin scope needed).
        const uint8 = await readLocalAudio(audioStoragePath);
        if (uint8.length === 0) {
          // eslint-disable-next-line no-console
          console.warn(
            "[popo] useAudioUpload: empty bytes from cmd_read_audio_bytes",
          );
          return;
        }

        // Opus since Session 66, WAV for older local files. Object name
        // and content type must agree with the format: Storage Rules
        // pair `.opus` with `audio/ogg` and `.wav` with `audio/wav`.
        const format = audioFormatOfPath(audioStoragePath);
        const contentType = audioMimeType(format);
        const blob = new Blob([uint8], { type: contentType });

        // Persist only the object path. Playback resolves an authenticated
        // download URL on demand through the Firebase SDK instead of storing
        // a long-lived bearer URL in Firestore.
        const cloudPath = cloudAudioPath(uid, id, format);
        const audioRef = ref(storage, cloudPath);
        await uploadBytes(audioRef, blob, {
          contentType,
          customMetadata: {
            sessionId: id,
            durationMs: String(session?.durationMs ?? 0),
            language: session?.language ?? "",
          },
        });

        const sessionRef = doc(db, "users", uid, "sessions", id);
        await updateDoc(sessionRef, { audioCloudPath: cloudPath });

        useHistoryStore.getState().updateSession(id, { audioCloudPath: cloudPath });

        // eslint-disable-next-line no-console
        console.info(
          `[popo] audio uploaded (${(uint8.length / 1024).toFixed(0)} KB) → ${cloudPath}`,
        );
      } catch (e) {
        // eslint-disable-next-line no-console
        console.warn("[popo] useAudioUpload failed:", e);
        // Non-blocking — local audioStoragePath still works for same-device playback.
      }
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
  }, [user]);
}
