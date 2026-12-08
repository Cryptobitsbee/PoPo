import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { doc, updateDoc } from "firebase/firestore";
import type { Session } from "@popo/shared-types";
import { db, isFirebaseConfigured, storage } from "./firebase";
import { audioFormatOfPath, audioMimeType, cloudAudioPath, readLocalAudio } from "./audio-format";
import { useHistoryStore } from "../store/historyStore";
import { trackSync } from "../store/syncLogStore";

/**
 * Resolve cloud audio only when playback is requested.
 *
 * New sessions persist an object path, not a long-lived bearer URL. The
 * Firebase SDK checks the signed-in user's Storage rules before issuing the
 * temporary in-memory download URL. Existing sessions keep working through
 * the legacy URL fallback until they are deleted.
 */
export async function resolveCloudAudioUrl(
  session: Session,
): Promise<string | null> {
  if (session.audioCloudPath) {
    if (!storage) return null;
    return getDownloadURL(ref(storage, session.audioCloudPath));
  }
  return session.audioDownloadUrl ?? null;
}

/**
 * Back up a session's local recording to `audio/{uid}/{id}.opus` (or
 * `.wav` for an older one) and link it from the session document, which
 * must already be in Firestore. Failures are logged, not thrown: local
 * playback keeps working without the cloud copy.
 *
 * The caller checks Store audio, Keep sessions local and the account.
 */
export async function uploadSessionAudio(
  uid: string,
  id: string,
  audioStoragePath: string,
): Promise<void> {
  if (!isFirebaseConfigured || !storage || !db) return;
  // `session:created` arrives first, so the session is normally in the
  // store; the metadata below is only descriptive if it is not.
  const session = useHistoryStore.getState().sessions.find((s) => s.id === id);
  try {
    // Read the recording via Rust command (no fs-plugin scope needed).
    const uint8 = await readLocalAudio(audioStoragePath);
    if (uint8.length === 0) {
      // eslint-disable-next-line no-console
      console.warn("[popo] audio upload: empty bytes from cmd_read_audio_bytes");
      return;
    }

    // Opus since Session 66, WAV for older local files. Object name and
    // content type must agree with the format: Storage Rules pair `.opus`
    // with `audio/ogg` and `.wav` with `audio/wav`.
    const format = audioFormatOfPath(audioStoragePath);
    const contentType = audioMimeType(format);
    const blob = new Blob([uint8], { type: contentType });

    // Persist only the object path. Playback resolves an authenticated
    // download URL on demand through the Firebase SDK instead of storing a
    // long-lived bearer URL in Firestore.
    const cloudPath = cloudAudioPath(uid, id, format);
    const audioRef = ref(storage, cloudPath);
    const sessionRef = doc(db, "users", uid, "sessions", id);
    // Through trackSync like every cloud write, so it shows in the sync
    // log and account deletion waits for it.
    await trackSync("write", cloudPath, async () => {
      await uploadBytes(audioRef, blob, {
        contentType,
        customMetadata: {
          sessionId: id,
          durationMs: String(session?.durationMs ?? 0),
          language: session?.language ?? "",
        },
      });
      await updateDoc(sessionRef, { audioCloudPath: cloudPath });
    });

    useHistoryStore.getState().updateSession(id, { audioCloudPath: cloudPath });

    // eslint-disable-next-line no-console
    console.info(`[popo] audio uploaded (${(uint8.length / 1024).toFixed(0)} KB) → ${cloudPath}`);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[popo] audio upload failed:", e);
  }
}
