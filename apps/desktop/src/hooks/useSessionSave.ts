import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import type { Session } from "@popo/shared-types";
import { useHistoryStore } from "../store/historyStore";
import { useAuthStore } from "../store/authStore";
import { useSettingsStore } from "../store/settingsStore";
import { useAppIconsStore } from "../store/appIconsStore";
import { saveAppIcon } from "../lib/firestore";
import { trackSync } from "../store/syncLogStore";
import { dataOwner } from "../lib/pendingSync";
import { uploadLocalSession } from "../lib/sessionUpload";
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
 *      Otherwise it stays on this PC only.
 *
 * The Rust side emits the payload with camelCase keys (serde
 * rename_all = "camelCase"), matching the shared-types Session shape.
 *
 * Mount this once in AppShell alongside useAuth.
 */
export function useSessionSave() {
  const user = useAuthStore((s) => s.user);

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
      const session = event.payload;

      // Signed in as the account whose data this PC shows.
      const { status, deleting, user: current } = useAuthStore.getState();
      const uid =
        status === "signed-in" && !deleting && current?.uid && dataOwner() === current.uid
          ? current.uid
          : null;
      const privacyMode = useSettingsStore.getState().settings.privacyMode;
      const upload = Boolean(uid) && !privacyMode;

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
      //    settings still sync.
      if (uid && upload) {
        uploadLocalSession(uid, session);

        // 2b. Upsert the app icon into the deduped `appIcons`
        //     collection. Fire-and-forget — if this write fails we
        //     still have the in-memory store copy; next session for
        //     the same app will retry. This is what prevents the
        //     session doc from carrying a redundant 5 KB PNG per row.
        if (session.appName && session.appIcon) {
          trackSync(
            "write",
            `users/${uid}/appIcons/${session.appName}`,
            () => saveAppIcon(uid, session.appName!, session.appIcon!),
          ).catch(() => {
            /* see above */
          });
        }
      }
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
