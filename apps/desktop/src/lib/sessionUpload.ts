import { invoke } from "@tauri-apps/api/core";
import type { Session } from "@popo/shared-types";
import { lacksServerCreatedAt, saveAppIcon, saveSession, saveSessionEdit } from "./firestore";
import { uploadSessionAudio } from "./cloudAudio";
import { useHistoryStore, type LocalSessionEntry } from "../store/historyStore";
import { useSettingsStore } from "../store/settingsStore";
import { useAuthStore } from "../store/authStore";
import { trackSync } from "../store/syncLogStore";

/** Sessions being uploaded now, so a snapshot cannot upload one twice. */
const uploading = new Set<string>();

function sameTranscript(a: Session, b: Session): boolean {
  return a.rawTranscript === b.rawTranscript && a.formattedTranscript === b.formattedTranscript;
}

/**
 * The local copy's transcript may be newer than `sent`, the version in
 * the cloud: edited in History while the upload ran, or an edit whose
 * write failed. Write it (a merge of the two fields, so the audio link
 * stays), then let the local copy go.
 */
async function sendEditsThenForget(
  uid: string,
  id: string,
  sent: Session,
  addServerCreatedAt: boolean,
): Promise<void> {
  const path = `users/${uid}/sessions/${id}`;
  let stamp = addServerCreatedAt;
  for (;;) {
    const latest = useHistoryStore.getState().local[id]?.session;
    if (!latest || sameTranscript(latest, sent)) break;
    await trackSync("write", path, () =>
      saveSessionEdit(
        uid,
        id,
        {
          rawTranscript: latest.rawTranscript,
          formattedTranscript: latest.formattedTranscript,
        },
        stamp,
      ),
    );
    stamp = false;
    sent = latest;
  }
  useHistoryStore.getState().forgetLocal(id);
}

/** The app's icon, once per app (`users/{uid}/appIcons`), not per session. */
function uploadAppIcon(uid: string, session: Session): void {
  if (!session.appName || !session.appIcon) return;
  trackSync("write", `users/${uid}/appIcons/${session.appName}`, () =>
    saveAppIcon(uid, session.appName!, session.appIcon!),
  ).catch(() => {
    // trackSync logged it; the next session from this app tries again.
  });
}

/**
 * The recording of a session uploaded after the fact (dictated signed
 * out, or a failed upload): hooks/useAudioUpload only sends it when it is
 * saved, which needs the session in the cloud and someone signed in.
 */
async function uploadLateRecording(uid: string, id: string): Promise<void> {
  const { storeAudio, privacyMode } = useSettingsStore.getState().settings;
  if (!storeAudio || privacyMode) return;
  const { local, audioPaths } = useHistoryStore.getState();
  const session = local[id]?.session;
  if (session?.audioCloudPath) return;
  const path = session?.audioStoragePath ?? audioPaths[id];
  if (path) await uploadSessionAudio(uid, id, path);
}

/**
 * Upload a session kept on this PC to `uid`'s history. Once Firestore
 * confirms it, the local copy is removed; if the upload fails it stays
 * and is tried again (`retryUploads`).
 *
 * `late`: the session was not uploaded when it was dictated, so its
 * recording goes up here too.
 */
export function uploadLocalSession(uid: string, session: Session, late = false): void {
  const id = session.id;
  if (uploading.has(id)) return;
  uploading.add(id);
  void (async () => {
    await trackSync("write", `users/${uid}/sessions/${id}`, () => saveSession(uid, session));
    uploadAppIcon(uid, session);
    if (late) await uploadLateRecording(uid, id);
    // Just written, so it has its creation time.
    await sendEditsThenForget(uid, id, session, false);
  })()
    .catch(() => {
      // trackSync logged it; the session stays on this PC for a retry.
    })
    .finally(() => uploading.delete(id));
}

/** A session already in the cloud: send a local edit the cloud lacks, then forget it. */
function finishUploaded(uid: string, session: Session, cloud: Session): void {
  const id = session.id;
  if (sameTranscript(session, cloud)) {
    useHistoryStore.getState().forgetLocal(id);
    return;
  }
  uploading.add(id);
  sendEditsThenForget(uid, id, cloud, lacksServerCreatedAt(cloud))
    .catch(() => {
      // trackSync logged it; tried again on the next snapshot.
    })
    .finally(() => uploading.delete(id));
}

/**
 * Upload `uid`'s sessions that are still waiting, unless "Keep sessions
 * local" is on now. Sessions already in the cloud just lose their copy,
 * after any edit the cloud copy lacks (that goes up whatever "Keep
 * sessions local" says, like any edit to a session in the cloud).
 */
export function retryUploads(uid: string): void {
  // "Delete all my data" is running: nothing goes up until it ends.
  if (useAuthStore.getState().deleting) return;
  const { local, remote } = useHistoryStore.getState();
  const inCloud = new Map(remote.map((s) => [s.id, s]));
  const privacyMode = useSettingsStore.getState().settings.privacyMode;
  for (const entry of Object.values(local)) {
    if (!entry.upload || entry.owner !== uid) continue;
    const id = entry.session.id;
    if (uploading.has(id)) continue;
    const cloud = inCloud.get(id);
    if (cloud) {
      finishUploaded(uid, entry.session, cloud);
    } else if (!privacyMode) {
      uploadLocalSession(uid, entry.session, true);
    }
  }
}

/** Load the sessions kept on this PC. */
export async function loadLocalSessions(): Promise<LocalSessionEntry[]> {
  try {
    return await invoke<LocalSessionEntry[]>("cmd_local_sessions_list");
  } catch {
    return []; // outside Tauri, or the folder cannot be read
  }
}

/**
 * Where each session's recording is on this PC, by session id. A session
 * uploaded to the cloud loses its local entry, and the cloud copy never
 * holds the machine-local path, so without this its local playback would
 * be gone after a restart.
 */
export async function loadLocalAudioPaths(): Promise<Record<string, string>> {
  try {
    return await invoke<Record<string, string>>("cmd_local_audio_paths");
  } catch {
    return {}; // outside Tauri, or no recordings saved
  }
}
