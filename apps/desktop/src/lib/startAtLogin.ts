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
