import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import type { Session } from "@popo/shared-types";
import { useHistoryStore } from "../store/historyStore";
import { useAuthStore } from "../store/authStore";
import { useSettingsStore } from "../store/settingsStore";
import { useAppIconsStore } from "../store/appIconsStore";
import { dataOwner } from "../lib/pendingSync";
import { uploadLocalSession } from "../lib/sessionUpload";
import { isFirebaseConfigured } from "../lib/firebase";
import type { SessionAudio } from "./useAudioUpload";

/**
 * useSessionSave — listen for `session:created` events from Rust and
 * persist every successful dictation.
 *
 * Persistence strategy:
 *   1. Always keep it on this PC first (historyStore.addLocal, saved by
 *      commands/sessions.rs), so it is in History at once and survives a
 *      restart whatever happens next.
 *   2. Signed in with "Keep sessions local" off: upload it to
 *      `users/{uid}/sessions/{sessionId}`; the local copy is removed once
 *      Firestore confirms. A failed upload is retried (lib/sessionUpload).
 *      Signed out, it waits for the next sign-in of the account it
 *      belongs to (the first account to sign in, if none has yet). With
 *      "Keep sessions local" on, it stays on this PC only.
 *
 * A session dictated while "Delete all my data" runs is held in memory
 * and kept once the deletion ends. Saved during it, its file could land
 * after the deletion removed the folder. When the cloud data was deleted
 * it stays on this PC only: it belonged to the deleted account, and would
 * otherwise go to whichever account signs in next. The same goes for a
 * recording that started before the deletion ended and finishes after.
 *
 * The Rust side emits the payload with camelCase keys (serde
 * rename_all = "camelCase"), matching the shared-types Session shape.
 *
 * Mount this once in AppShell alongside useAuth.
 */
export function useSessionSave() {
  const user = useAuthStore((s) => s.user);

  // Keep the sessions held during "Delete all my data" once it ends.
  useEffect(
    () =>
      useAuthStore.subscribe((state, previous) => {
        if (previous.deleting && !state.deleting) {
          const localOnly = deletionSucceeded;
          deletionSucceeded = false;
          // A recording that started before this moment belongs to the
          // deleted account, also when it ends after the deletion.
          if (localOnly) deletedAccountUntil = Date.now();
          for (const session of heldDuringDeletion.splice(0)) keepSession(session, localOnly);
        }
      }),
    [],
  );

  useEffect(() => {
    // Race guard: `listen()` is async. If the effect re-runs (e.g.
    // user sign-in flips auth state) before the Promise resolves,
    // the cleanup runs while `unlisten` is still null, leaving a
    // live listener from the PREVIOUS render plus a new one being
    // registered — both fire on every dictation. That was the
    // "saving twice" symptom. Fix: carry a `cancelled` flag so the
    // late-arriving listener immediately unsubscribes itself.
    let cancelled = false;
    let unlisten: (() => void) | null = null;

    listen<Session>("session:created", (event) => {
      if (cancelled) return; // render was torn down before this fired
      keepSession(event.payload);
    })
      .then((fn) => {
        if (cancelled) {
          // Effect was cleaned up before `listen()` resolved.
          // Immediately unsubscribe the pending listener so it
          // never receives events.
          fn();
          return;
        }
        unlisten = fn;
      })
      .catch((e) => {
        // Outside Tauri (pure Vite in browser) — silently degrade.
        // eslint-disable-next-line no-console
        console.warn("[popo] useSessionSave: could not register listener:", e);
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
    // Re-run when user changes so we always write to the current uid.
  }, [user]);

  // The recording follows the transcript: Rust encodes it after the
  // paste and emits `session:audio` with its path. Local only; the path
  // is machine-specific and never synced (useAudioUpload backs the file
  // itself up).
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<SessionAudio>("session:audio", (event) => {
      if (cancelled) return;
      const { id, audioStoragePath } = event.payload;
      useHistoryStore.getState().updateSession(id, { audioStoragePath });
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

/** Sessions dictated while "Delete all my data" runs. */
const heldDuringDeletion: Session[] = [];
let deletionSucceeded = false;
/** When a successful "Delete all my data" ended; null if none did. */
let deletedAccountUntil: number | null = null;

/**
 * "Delete all my data" removed the cloud data: the sessions held during
 * it, and any recording that started before it ended, stay on this PC
 * only. Call once the cloud deletion succeeded, before
 * `setDeleting(false)`.
 */
export function keepHeldSessionsLocal(): void {
  deletionSucceeded = true;
}

/** Keep a finished dictation on this PC, and upload it when it can be. */
function keepSession(session: Session, localOnly = false): void {
  const { status, deleting, user: current } = useAuthStore.getState();
  if (deleting) {
    heldDuringDeletion.push(session);
    return;
  }
  // `createdAt` is when the recording started.
  if (deletedAccountUntil !== null && session.createdAt <= deletedAccountUntil) {
    localOnly = true;
  }

  const signedIn = status === "signed-in" && Boolean(current?.uid);
  // Signed in as the account whose data this PC shows.
  const uid = signedIn && dataOwner() === current!.uid ? current!.uid : null;
  const privacyMode = useSettingsStore.getState().settings.privacyMode;
  // Signed out, it still waits for its account's next sign-in
  // (lib/sessionUpload retryUploads); "Keep sessions local" keeps it here.
  // Signed in while this PC still shows another account's data (switching
  // accounts failed), it belongs to neither for sure, so it stays here.
  const upload =
    isFirebaseConfigured && !privacyMode && !localOnly && (!signedIn || uid !== null);

  // 1. Keep it on this PC — instant History update, survives restarts.
  useHistoryStore.getState().addLocal({
    session,
    owner: uid ?? dataOwner(),
    upload,
  });

  // 1b. Dedup the app icon into appIconsStore (local, synchronous)
  //     so every row that knows an appName gets its icon on the
  //     next render, even before Firestore roundtrips complete.
  if (session.appName && session.appIcon) {
    useAppIconsStore.getState().upsert(session.appName, session.appIcon);
  }

  // 2. Firestore — only if signed in AND privacy mode is off.
  //    Privacy mode (Settings → Privacy) keeps sessions completely
  //    local. Per the brief it only affects sessions; modes and
  //    settings still sync. The upload also writes the app icon to the
  //    deduped `appIcons` collection, so the session document does not
  //    carry a 5 KB PNG.
  if (uid && upload) uploadLocalSession(uid, session);
}
