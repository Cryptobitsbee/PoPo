import { useEffect } from "react";
import { subscribeToSessions } from "../lib/firestore";
import { loadLocalAudioPaths, loadLocalSessions, retryUploads } from "../lib/sessionUpload";
import { dataOwner } from "../lib/pendingSync";
import { historyClears, useHistoryStore } from "../store/historyStore";
import { useAuthStore } from "../store/authStore";
import { isFirebaseConfigured } from "../lib/firebase";

/**
 * useHistorySync — fill History.
 *
 *   - At startup, the sessions kept on this PC (commands/sessions.rs)
 *     and where their recordings are.
 *   - While signed in, the account's sessions from Firestore, live. Each
 *     snapshot also retries sessions still waiting for their upload.
 *   - On sign-out, lib/accountData removes the cloud sessions from the
 *     screen; the ones kept on this PC stay.
 */
/** This PC's sessions and recording paths are loaded (see below). */
let localLoaded = false;

export function useHistorySync() {
  const uid = useAuthStore((s) => (s.status === "signed-in" ? (s.user?.uid ?? null) : null));
  const status = useAuthStore((s) => s.status);
  const remoteLimit = useHistoryStore((s) => s.remoteLimit);

  useEffect(() => {
    let cancelled = false;
    const clearsBefore = historyClears();
    // Both first: an upload needs the session's recording path, and a
    // session saved before its recording was encoded finds it only in
    // the scan. Retried uploads wait for both (`localLoaded`).
    void Promise.all([loadLocalAudioPaths(), loadLocalSessions()]).then(
      ([paths, entries]) => {
        // "Delete all my data" ran while this read was out: its result
        // is the deleted list and must not come back.
        if (cancelled || historyClears() !== clearsBefore) return;
        useHistoryStore.getState().setAudioPaths(paths);
        useHistoryStore.getState().setLocal(entries);
        localLoaded = true;
        const { user, status: now } = useAuthStore.getState();
        if (now === "signed-in" && user?.uid && dataOwner() === user.uid) retryUploads(user.uid);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    // Signed out or no Firebase: History shows only this PC's sessions.
    if (status === "signed-out" || status === "unconfigured") {
      if (!useHistoryStore.getState().hydrated) useHistoryStore.getState().setRemote([]);
    }
    if (!isFirebaseConfigured || !uid) return;

    const unsubscribe = subscribeToSessions(
      uid,
      (sessions) => {
        if (useAuthStore.getState().deleting || dataOwner() !== uid) return;
        useHistoryStore.getState().setRemote(sessions);
        if (localLoaded) retryUploads(uid);
      },
      remoteLimit,
    );
    return () => unsubscribe();
  }, [uid, status, remoteLimit]);
}
