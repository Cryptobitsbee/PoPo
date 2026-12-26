import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import type { Session } from "@popo/shared-types";
import { useHistoryStore } from "../store/historyStore";
import { useAppIconsStore } from "../store/appIconsStore";

/** Payload of Rust's `session:audio` event. */
interface SessionAudio {
  id: string;
  audioStoragePath: string;
}

/**
 * useSessionSave — listen for `session:created` events from Rust and
 * keep every successful dictation on this PC (historyStore.addSession,
 * saved by commands/sessions.rs), so it is in History at once and
 * survives a restart.
 *
 * The Rust side emits the payload with camelCase keys (serde
 * rename_all = "camelCase"), matching the shared-types Session shape.
 *
 * Mount this once in AppShell.
 */
export function useSessionSave() {
  useEffect(() => {
    // Race guard: `listen()` is async. If the effect is torn down before
    // the Promise resolves, the cleanup runs while `unlisten` is still
    // null; the `cancelled` flag makes the late listener unsubscribe
    // itself, so a dictation is never saved twice.
    let cancelled = false;
    let unlisten: (() => void) | null = null;

    listen<Session>("session:created", (event) => {
      if (cancelled) return;
      keepSession(event.payload);
    })
      .then((fn) => {
        if (cancelled) {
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
  }, []);

  // The recording follows the transcript: Rust encodes it after the
  // paste and emits `session:audio` with its path on this PC.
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

/** Keep a finished dictation on this PC. */
function keepSession(session: Session): void {
  useHistoryStore.getState().addSession(session);

  // Dedup the app icon into appIconsStore so every row that knows an
  // appName gets its icon on the next render.
  if (session.appName && session.appIcon) {
    useAppIconsStore.getState().upsert(session.appName, session.appIcon);
  }
}
