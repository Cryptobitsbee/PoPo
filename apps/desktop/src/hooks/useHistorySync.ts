import { useEffect } from "react";
import { subscribeToSessions } from "../lib/firestore";
import { loadLocalAudioPaths, loadLocalSessions, retryUploads } from "../lib/sessionUpload";
import { dataOwner } from "../lib/pendingSync";
import { useHistoryStore } from "../store/historyStore";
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
export function useHistorySync() {
  const uid = useAuthStore((s) => (s.status === "signed-in" ? (s.user?.uid ?? null) : null));
  const status = useAuthStore((s) => s.status);
  const remoteLimit = useHistoryStore((s) => s.remoteLimit);

  useEffect(() => {
    let cancelled = false;
    void loadLocalAudioPaths().then((paths) => {
      if (!cancelled) useHistoryStore.getState().setAudioPaths(paths);
    });
    void loadLocalSessions().then((entries) => {
      if (cancelled) return;
      useHistoryStore.getState().setLocal(entries);
      const { user, status: now } = useAuthStore.getState();
      if (now === "signed-in" && user?.uid && dataOwner() === user.uid) retryUploads(user.uid);
    });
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
        retryUploads(uid);
      },
      remoteLimit,
    );
    return () => unsubscribe();
  }, [uid, status, remoteLimit]);
}
