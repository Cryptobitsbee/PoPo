import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { RecoveredSession, RecoveryItem } from "@popo/shared-types";

/**
 * useRecovery — unfinished recordings for the History banner (ROADMAP #5).
 *
 * Rust keeps the audio of any dictation that didn't finish: the app was
 * closed or crashed while recording, or transcription failed at release.
 * This hook lists them and transcribes or discards them.
 *
 * Refreshes on mount and whenever Rust emits `recovery:available`, which
 * it does the moment a failed dictation's audio has been saved, so an
 * open History page shows it without a reload.
 *
 * A successful recovery arrives in History through the normal
 * `session:created` event (useSessionSave), so this hook never touches
 * the history store itself.
 *
 * There is deliberately no loading flag: the list starts empty and the
 * banner renders only once there is something in it, so a page with no
 * unfinished recordings never shows a placeholder.
 */

export type RecoveryActivity = "transcribing" | "discarding";

export interface UseRecovery {
  items: RecoveryItem[];
  /** In-flight action per recording id. */
  activity: Record<string, RecoveryActivity>;
  /** Last error per recording id, shown inline on its row. */
  errors: Record<string, string>;
  recover: (id: string) => Promise<RecoveredSession | null>;
  discard: (id: string) => Promise<void>;
}

function messageOf(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}

export function useRecovery(): UseRecovery {
  const [items, setItems] = useState<RecoveryItem[]>([]);
  const [activity, setActivity] = useState<Record<string, RecoveryActivity>>(
    {},
  );
  const [errors, setErrors] = useState<Record<string, string>>({});

  const refresh = useCallback(async () => {
    try {
      setItems(await invoke<RecoveryItem[]>("cmd_list_recoveries"));
    } catch {
      // Outside Tauri, or the listing failed. Showing nothing is the
      // right fallback: this banner is a convenience, not a gate.
    }
  }, []);

  useEffect(() => {
    // Same listener race guard as useSessionSave: if the effect is torn
    // down before `listen()` resolves, unsubscribe immediately.
    let cancelled = false;
    let unlisten: (() => void) | null = null;

    void refresh();
    listen("recovery:available", () => {
      if (!cancelled) void refresh();
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* Outside Tauri: no-op. */
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [refresh]);

  const setBusy = (id: string, value: RecoveryActivity | null) =>
    setActivity((prev) => {
      const next = { ...prev };
      if (value) next[id] = value;
      else delete next[id];
      return next;
    });

  const setError = (id: string, value: string | null) =>
    setErrors((prev) => {
      const next = { ...prev };
      if (value) next[id] = value;
      else delete next[id];
      return next;
    });

  const recover = useCallback(
    async (id: string) => {
      setBusy(id, "transcribing");
      setError(id, null);
      try {
        const result = await invoke<RecoveredSession>("cmd_recover_recording", {
          id,
        });
        setItems((prev) => prev.filter((item) => item.id !== id));
        return result;
      } catch (error) {
        setError(id, messageOf(error));
        return null;
      } finally {
        setBusy(id, null);
      }
    },
    [],
  );

  const discard = useCallback(async (id: string) => {
    setBusy(id, "discarding");
    setError(id, null);
    try {
      await invoke("cmd_discard_recovery", { id });
      setItems((prev) => prev.filter((item) => item.id !== id));
    } catch (error) {
      setError(id, messageOf(error));
    } finally {
      setBusy(id, null);
    }
  }, []);

  return { items, activity, errors, recover, discard };
}
