import { create } from "zustand";

/** A mode shortcut Rust could not register, from cmd_set_mode_bindings. */
export interface SkippedModeHotkey {
  modeId: string;
  /** Finishes "This shortcut …", e.g. "is your main dictation shortcut". */
  reason: string;
}

/**
 * Mode shortcuts that do nothing, and why. Shown in the mode editor;
 * before, a clash was only written to the log.
 */
interface ModeHotkeyStatusStore {
  problems: Record<string, string>;
  setSkipped: (skipped: SkippedModeHotkey[]) => void;
}

export const useModeHotkeyStatusStore = create<ModeHotkeyStatusStore>((set) => ({
  problems: {},
  setSkipped: (skipped) =>
    set({ problems: Object.fromEntries(skipped.map((s) => [s.modeId, s.reason])) }),
}));
