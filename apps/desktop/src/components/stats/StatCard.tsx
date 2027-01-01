import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";

/**
 * StatCard — one of the 4 headline metrics on the Stats page.
 *
 * Per brief §3 Stats:
 *   Card: bg --bg-surface, border 1px --border-subtle,
 *         radius --radius-card, padding --sp-6 by --sp-4
 *   Value: GeistPixelSquare --text-stat --text-primary
 *   Label: GeistPixelGrid --text-xs --text-secondary, mt --sp-2
 *   Numbers animate count-up on mount (600ms)
 *
 * The count-up runs once, on the first Stats visit in a window
 * (`animate`), and never under the OS reduced-motion setting. Values that
 * change afterwards, as new sessions come in, show at once rather than
 * counting up from zero again.
 *
 * Uses requestAnimationFrame for the count-up (not Framer Motion's
 * animate() so we don't pull that into the Stats chunk just for 4
 * numbers). Easing is ease-out-quart per impeccable motion-design.md.
 */

export interface StatCardProps {
  value: number;
  label: string;
  /** Formatter for display. Default: integer with locale grouping. */
  format?: (n: number) => string;
  /** Count-up duration in ms. */
  duration?: number;
  /** Count up from zero on mount. Default true. */
  animate?: boolean;
}

export default function StatCard({
  value,
  label,
  format = (n) => Math.round(n).toLocaleString(),
  duration = 600,
  animate = true,
}: StatCardProps) {
  const reduceMotion = useReducedMotion();
  const countUp = animate && !reduceMotion;
  const [displayed, setDisplayed] = useState(countUp ? 0 : value);
  const startRef = useRef<number | null>(null);
  const targetRef = useRef(value);
  // The count-up has run (or was skipped): later values show directly.
  const settled = useRef(!countUp);

  // The loop below reads the latest value from targetRef, so a value
  // that changes mid-count-up retargets it on the same timeline instead
  // of restarting it from zero.
  useEffect(() => {
    targetRef.current = value;
    if (settled.current) setDisplayed(value);
  }, [value]);

  useEffect(() => {
    if (settled.current) return;
    let rafId: number;
    const step = (now: number) => {
      if (startRef.current == null) startRef.current = now;
      const elapsed = now - startRef.current;
      const t = Math.min(elapsed / duration, 1);
      // ease-out-quart
      const eased = 1 - Math.pow(1 - t, 4);
      setDisplayed(targetRef.current * eased);
      if (t < 1) rafId = requestAnimationFrame(step);
      else {
        setDisplayed(targetRef.current);
        settled.current = true;
      }
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [duration]);

  return (
    <div
      style={{
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
        borderRadius: "var(--radius-card)",
        padding: "var(--sp-6) var(--sp-4)",
        display: "flex",
        flexDirection: "column",
        gap: "var(--sp-2)",
      }}
    >
      <div
        style={{
          fontFamily: "var(--font-pixel-square)",
          // Shrinks in a narrow window so large totals stay inside the card.
          fontSize: "clamp(24px, 3.2vw, var(--text-stat))",
          lineHeight: 1.1,
          color: "var(--text-primary)",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {format(displayed)}
      </div>
      <div
        style={{
          // Session 53: unified section-heading style.
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-sm)",
          lineHeight: 1.2,
          color: "var(--text-secondary)",
          textTransform: "uppercase",
          letterSpacing: "0.12em",
          fontWeight: 500,
        }}
      >
        {label}
      </div>
    </div>
  );
}
