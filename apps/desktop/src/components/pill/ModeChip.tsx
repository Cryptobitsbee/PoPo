import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { usePillStore } from "../../store/pillStore";
import { firstRunHintsLeft } from "./FirstRunHint";

/**
 * ModeChip — the mode this dictation uses, shown just above the pill
 * while recording (e.g. "Code" when the app is bound to Code mode).
 *
 * Rust emits `pill:mode` with the mode name on every press; the store
 * clears it when the pill goes back to sleep. Hidden while a notice or
 * a first-run hint is showing, so the pill window never overflows
 * (those notices already name the mode when it matters).
 */
export default function ModeChip() {
  const state = usePillStore((s) => s.state);
  const mode = usePillStore((s) => s.mode);
  const error = usePillStore((s) => s.error);

  const recording = state === "ready" || state === "active";
  const visible = recording && Boolean(mode) && !error && !firstRunHintsLeft();

  return <ModeLabel mode={visible ? (mode ?? null) : null} announce />;
}

/**
 * The chip itself, shared with the setup assistant's demo. Shows `mode`
 * when it is set and fades out when it becomes null.
 */
export function ModeLabel({
  mode,
  announce = false,
}: {
  mode: string | null;
  /** The real chip is a status, so the mode is read out on each press. */
  announce?: boolean;
}) {
  const reduceMotion = useReducedMotion();

  return (
    <AnimatePresence>
      {mode && (
        <motion.div
          key={mode}
          {...(announce
            ? { role: "status", "aria-label": `Mode: ${mode}` }
            : {})}
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 3 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          transition={{ duration: 0.18, ease: [0.25, 1, 0.5, 1] }}
          style={{
            display: "inline-flex",
            alignItems: "center",
            height: 20,
            padding: "0 9px",
            background: "var(--pill-bg)",
            border: "1px solid var(--pill-border)",
            backdropFilter: "blur(var(--pill-blur))",
            WebkitBackdropFilter: "blur(var(--pill-blur))",
            borderRadius: "var(--radius-pill)",
            fontFamily: "var(--font-pixel-grid)",
            fontSize: "var(--text-xs)",
            lineHeight: 1,
            color: "var(--text-secondary)",
            whiteSpace: "nowrap",
            maxWidth: 200,
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {mode}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
