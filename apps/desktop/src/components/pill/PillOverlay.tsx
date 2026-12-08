import { usePillStore } from "../../store/pillStore";
import { useSettingsStore } from "../../store/settingsStore";
import PillSurface from "./PillSurface";

/**
 * PillOverlay — the pill in the pill window.
 *
 * Reads state and bars from pillStore (Zustand) and never writes. The
 * store is driven by:
 *   - Rust events via hooks/usePillEvents (production)
 *   - hooks/usePillDemo (dev cycle when VITE_PILL_DEMO=1 or ?demo=1)
 *
 * The drawing itself is PillSurface, shared with the setup assistant's
 * demo so both always look the same.
 */
export default function PillOverlay() {
  const state = usePillStore((s) => s.state);
  const bars = usePillStore((s) => s.bars);

  // Pill opacity is user-tunable (Session 49 feature #20). PillPage
  // subscribes to cross-webview settings updates, so this re-renders
  // live while the user drags the Settings sliders.
  const sleepOpacity = useSettingsStore((s) => s.settings.pillSleepOpacity);
  const activeOpacity = useSettingsStore((s) => s.settings.pillActiveOpacity);

  // Sleep gets the user's sleep opacity; ready a slight attenuation of
  // active (0.85×) for the "just arrived" feel; everything else full
  // active opacity.
  const opacity =
    state === "sleep"
      ? sleepOpacity
      : state === "ready"
        ? activeOpacity * 0.85
        : activeOpacity;

  return (
    <PillSurface state={state} bars={bars} opacity={opacity} draggable />
  );
}
