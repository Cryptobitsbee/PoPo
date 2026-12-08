import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useSettingsStore } from "../store/settingsStore";

/**
 * Turn start at login on or off for this PC, then save the choice.
 * Returns the error to show, or null. Only called when the user flips
 * the switch: PoPo never re-applies it on launch, so turning PoPo off in
 * Task Manager → Startup apps stays off.
 */
export async function applyStartAtLogin(enabled: boolean): Promise<string | null> {
  try {
    await invoke("cmd_set_start_at_login", { enabled });
  } catch (error) {
    return String(error);
  }
  useSettingsStore.getState().update({ startAtLogin: enabled });
  return null;
}

/**
 * State for a start-at-login switch. While Windows applies a change the
 * switch shows the new position and is disabled: the saved setting only
 * changes once the command returns, so a second click in between would
 * have sent the same change again instead of undoing it.
 */
export function useStartAtLogin(): {
  checked: boolean;
  busy: boolean;
  error: string | null;
  toggle: (enabled: boolean) => void;
} {
  const saved = useSettingsStore((s) => s.settings.startAtLogin);
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = (enabled: boolean) => {
    if (pending !== null) return;
    setPending(enabled);
    void applyStartAtLogin(enabled).then((result) => {
      setError(result);
      setPending(null);
    });
  };

  return { checked: pending ?? saved, busy: pending !== null, error, toggle };
}
