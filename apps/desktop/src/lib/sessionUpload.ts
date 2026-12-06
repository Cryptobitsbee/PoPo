import { invoke } from "@tauri-apps/api/core";
import type { Session } from "@popo/shared-types";
import { saveSession } from "./firestore";
import { useHistoryStore, type LocalSessionEntry } from "../store/historyStore";
import { useSettingsStore } from "../store/settingsStore";
import { trackSync } from "../store/syncLogStore";

/** Sessions being uploaded now, so a snapshot cannot upload one twice. */
const uploading = new Set<string>();

/**
 * Upload a session kept on this PC to `uid`'s history. Once Firestore
 * confirms it, the local copy is removed; if the upload fails it stays
 * and is tried again (`retryUploads`).
 */
export function uploadLocalSession(uid: string, session: Session): void {
  if (uploading.has(session.id)) return;
  uploading.add(session.id);
  trackSync("write", `users/${uid}/sessions/${session.id}`, () => saveSession(uid, session))
    .then(() => useHistoryStore.getState().forgetLocal(session.id))
    .catch(() => {
      // trackSync logged it; the session stays on this PC for a retry.
    })
    .finally(() => uploading.delete(session.id));
}

/**
 * Upload `uid`'s sessions that are still waiting, unless "Keep sessions
 * local" is on now. Sessions already in the cloud just lose their copy.
 */
export function retryUploads(uid: string): void {
  const { local, remote } = useHistoryStore.getState();
  const inCloud = new Set(remote.map((s) => s.id));
  const privacyMode = useSettingsStore.getState().settings.privacyMode;
  for (const entry of Object.values(local)) {
    if (!entry.upload || entry.owner !== uid) continue;
    if (inCloud.has(entry.session.id)) {
      useHistoryStore.getState().forgetLocal(entry.session.id);
    } else if (!privacyMode) {
      uploadLocalSession(uid, entry.session);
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
