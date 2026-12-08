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

/** A map with no inherited keys, so an id like "toString" finds nothing. */
function problemsOf(skipped: SkippedModeHotkey[]): Record<string, string> {
  const problems: Record<string, string> = Object.create(null);
  for (const s of skipped) problems[s.modeId] = s.reason;
  return problems;
}

export const useModeHotkeyStatusStore = create<ModeHotkeyStatusStore>((set) => ({
  problems: problemsOf([]),
  setSkipped: (skipped) => set({ problems: problemsOf(skipped) }),
}));
