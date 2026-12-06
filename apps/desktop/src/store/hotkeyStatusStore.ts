import { create } from "zustand";

/**
 * Whether Windows accepted the saved shortcut when PoPo pushed it, at
 * start-up or after a sign-in loaded it. Another app may own the combo;
 * Rust then keeps the previous shortcut, and Settings says so instead of
 * showing a shortcut that does nothing.
 */
interface HotkeyStatusStore {
  error: string | null;
  setError: (error: string | null) => void;
}

export const useHotkeyStatusStore = create<HotkeyStatusStore>((set) => ({
  error: null,
  setError: (error) => set({ error }),
}));
