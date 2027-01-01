import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PillState } from "@popo/shared-types";
import WaveformContent from "./WaveformContent";
import ProcessingContent from "./ProcessingContent";
import SuccessContent from "./SuccessContent";
import ErrorContent from "./ErrorContent";

/**
 * PillSurface — the pill itself: one morphing motion.div whose inner
 * content crossfades with AnimatePresence mode="wait". It never swaps
 * with sibling components.
 *
 * Presentational: state, bars and opacity come in as props. PillOverlay
 * feeds it from pillStore in the pill window; the setup assistant's demo
 * (first-run/HotkeyDemo) feeds it a scripted dictation, so the demo is
 * the real pill rather than a drawing of it.
 *
 * See:
 *   - docs/DESIGN_SYSTEM.md §7 (state→size table, transitions, waveform spec)
 *   - docs/DESIGN_SYSTEM.md §12 (skill reconciliation; pill is brief-blessed
 *     rounded-full exception; backdrop-filter is only purposeful glassmorphism)
 */

interface PillStyleSpec {
  width: number;
  height: number;
}

// Sizes are hard-coded per brief §2 / DESIGN_SYSTEM §7: they are part of
// the pill's visual language, not user-configurable. Only opacity is
// user-tunable (Settings, pill opacity sliders).
export const PILL_STYLES: Record<PillState, PillStyleSpec> = {
  // Sleep is intentionally quiet. Session 50: 30% smaller (80×14
  // → 56×10). The cursor proximity zone in src-tauri/src/lib.rs
  // (pill_half_w 28) tracks this width.
  sleep: { width: 56, height: 10 },
  // Active/ready: 132×40 (25% narrower than the earlier 176×40).
  // Processing and error shrank to match, so nothing widens mid-flow.
  ready: { width: 132, height: 40 },
  active: { width: 132, height: 40 },
  processing: { width: 108, height: 40 },
  success: { width: 96, height: 40 },
  error: { width: 108, height: 40 },
};

// Spring tuned per brief §2: "stiffness:380, damping:28". No bounce.
const DEFAULT_TRANSITION = {
  type: "spring" as const,
  stiffness: 380,
  damping: 28,
};

// Reduced-motion fallback: linear 150ms, no spring overshoot.
const REDUCED_TRANSITION = {
  type: "tween" as const,
  duration: 0.15,
  ease: "linear" as const,
};

export interface PillSurfaceProps {
  state: PillState;
  /** 16 band levels in 0..1, used in the ready and active states. */
  bars: number[];
  /** Final opacity of the surface for this state. */
  opacity: number;
  /**
   * The real pill in its own window: while asleep it is the handle that
   * drags the window. Off for previews inside the main window.
   */
  draggable?: boolean;
}

export default function PillSurface({
  state,
  bars,
  opacity,
  draggable = false,
}: PillSurfaceProps) {
  const prefersReducedMotion = useReducedMotion();
  const sizing = PILL_STYLES[state];
  const transition = prefersReducedMotion
    ? REDUCED_TRANSITION
    : DEFAULT_TRANSITION;

  const background =
    state === "sleep"
      ? "var(--pill-surface-sleep-bg)"
      : "var(--pill-surface-bg)";
  const borderColor =
    state === "error"
      ? "var(--accent-error)"
      : state === "sleep"
        ? "var(--pill-sleep-border)"
        : "var(--pill-border)";

  // Drag behavior: Tauri's declarative `data-tauri-drag-region` attribute
  // lives on the pill surface ONLY during sleep state. Tauri's webview
  // intercepts pointerdown on this element SYNCHRONOUSLY (no JS await
  // chain) and initiates a window drag via the native Win32 message
  // mechanism — which is why the async startDragging() approach we tried
  // in Session 14 failed (Windows classified the input as a click by the
  // time the dynamic import completed).
  //
  // In non-sleep states the attribute is omitted so an accidental click
  // mid-dictation doesn't tug the pill. (PillPage also sets
  // setIgnoreCursorEvents(true) for non-sleep states.)
  const realPill = draggable
    ? {
        "data-pill-surface": true,
        "data-pill-state": state,
        ...(state === "sleep" ? { "data-tauri-drag-region": true } : {}),
      }
    : {};

  const surface = useRef<HTMLDivElement>(null);
  usePillGlass(surface, draggable, state, opacity);

  return (
    <motion.div
      {...realPill}
      ref={surface}
      layout
      animate={{
        width: sizing.width,
        height: sizing.height,
        opacity,
        borderColor,
      }}
      transition={transition}
      style={{
        // Not animated by Motion: the colour behind these variables
        // changes once the desktop blur reports in.
        background,
        transition: "background-color 150ms ease",
        borderRadius: "var(--radius-pill)",
        borderWidth: 1,
        borderStyle: "solid",
        // Blur is popo's single purposeful glassmorphism use
        // (DESIGN_SYSTEM §12.3).
        backdropFilter: `blur(var(--pill-blur))`,
        WebkitBackdropFilter: `blur(var(--pill-blur))`,
        overflow: "hidden",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        // The sleeping real pill gets a grab cursor as a drag affordance.
        cursor: draggable && state === "sleep" ? "grab" : "default",
      }}
    >
      <AnimatePresence mode="wait">
        {(state === "ready" || state === "active") && (
          <motion.div
            key="wave"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            // Exit ≈ 75% of enter per motion-design.md "perceived-performance".
            transition={{ duration: 0.12, ease: [0.25, 1, 0.5, 1] }}
            style={pillInnerStyle}
          >
            <WaveformContent bars={bars} state={state} />
          </motion.div>
        )}

        {state === "processing" && (
          <motion.div
            key="proc"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12, ease: [0.25, 1, 0.5, 1] }}
            style={pillInnerStyle}
          >
            <ProcessingContent />
          </motion.div>
        )}

        {state === "success" && (
          <motion.div
            key="ok"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: [0.16, 1, 0.3, 1] }}
            style={pillInnerStyle}
          >
            <SuccessContent />
          </motion.div>
        )}

        {state === "error" && (
          <motion.div
            key="err"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: [0.16, 1, 0.3, 1] }}
            style={pillInnerStyle}
          >
            <ErrorContent />
          </motion.div>
        )}

        {/* sleep: no inner content — the pill shape IS the UI. */}
      </AnimatePresence>
    </motion.div>
  );
}

/**
 * Keep the blurred desktop (src-tauri/src/glass.rs) under the real pill while
 * it changes size or moves. The rectangle is sampled per frame while the
 * springs run, and not at all when the pill is still. `data-glass` on <html> switches to the see-through tint
 * only once Windows says the blur is showing.
 */
function usePillGlass(
  surface: React.RefObject<HTMLDivElement | null>,
  enabled: boolean,
  state: PillState,
  opacity: number,
) {
  useEffect(() => {
    if (!enabled) return;
    let until = 0;
    let frame = 0;
    let sent = "";
    const sample = () => {
      frame = 0;
      const rect = surface.current?.getBoundingClientRect();
      if (!rect) return;
      // Physical pixels: the page's ratio includes Windows' text size.
      const ratio = window.devicePixelRatio;
      const area = {
        x: rect.x * ratio,
        y: rect.y * ratio,
        width: rect.width * ratio,
        height: rect.height * ratio,
      };
      const key = JSON.stringify(area);
      if (key !== sent) {
        sent = key;
        invoke<boolean>("cmd_set_pill_glass", { ...area, opacity })
          .then((on) => document.documentElement.toggleAttribute("data-glass", on === true))
          // Outside Tauri (tests, screenshots) the pill stays solid.
          .catch(() => {});
      }
      if (performance.now() < until) frame = requestAnimationFrame(sample);
    };
    const follow = () => {
      until = performance.now() + 700;
      if (!frame) frame = requestAnimationFrame(sample);
    };
    follow();
    // The row around the pill also resizes when the app icon slides in or
    // out beside it, which moves the pill without changing its state.
    // Moving to a screen with another scale resizes only the window.
    window.addEventListener("resize", follow);
    const row = surface.current?.parentElement;
    const observer = row ? new ResizeObserver(follow) : null;
    if (row) observer?.observe(row);
    return () => {
      window.removeEventListener("resize", follow);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [surface, enabled, state, opacity]);
}

const pillInnerStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: "100%",
  height: "100%",
};
