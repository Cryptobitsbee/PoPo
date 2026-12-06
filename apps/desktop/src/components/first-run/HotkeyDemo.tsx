import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { ArrowCounterClockwise, Check } from "@phosphor-icons/react";
import WaveformCanvas from "../pill/WaveformCanvas";
import DotMatrix from "../pill/DotMatrix";

/**
 * HotkeyDemo — a short demonstration of one dictation, shown on the
 * Welcome step of the setup assistant:
 *
 *   idle       → the shortcut's keys, pill asleep, empty text field
 *   recording  → keys press down, pill opens, waveform moves
 *   processing → DotMatrix loader in the pill
 *   success    → check mark, the sentence types into the text field
 *
 * It plays once and stops on the finished state (no perpetual motion,
 * DESIGN_SYSTEM §6), with a Replay button. With reduced motion it shows
 * the finished state straight away. Pure local state: it never touches
 * the Rust pipeline or any store.
 */

type Stage = "idle" | "recording" | "processing" | "success";

const SAMPLE_TEXT = "Hey team, I just finished the draft.";

const STAGE_MS: Record<Exclude<Stage, "success">, number> = {
  idle: 600,
  recording: 2000,
  processing: 850,
};

const TYPE_INTERVAL_MS = 28;
const EASE_OUT = [0.25, 1, 0.5, 1] as const;

/** Fixed bars like the real pill: syllable-like loudness, and each bar
 *  moving at its own rate (each one is a different pitch band). */
function computeBars(t: number): number[] {
  const level = Math.max(0, 0.6 + 0.3 * Math.sin(t * 7) + 0.1 * Math.sin(t * 17));
  return Array.from({ length: 16 }, (_, i) => {
    const fromCentre = Math.abs(i - 7.5) / 7.5;
    const envelope = 1 - 0.35 * fromCentre * fromCentre;
    const own = 0.5 + 0.5 * Math.sin(t * (6 + ((i * 7) % 11) * 0.9) + i * 2.3);
    return Math.min(1, level * envelope * own ** 1.3);
  });
}

export interface HotkeyDemoProps {
  /** Keys of the user's dictation shortcut, e.g. ["Ctrl", "Shift", "Space"]. */
  keys: string[];
}

export default function HotkeyDemo({ keys }: HotkeyDemoProps) {
  const reduceMotion = useReducedMotion() ?? false;
  const [run, setRun] = useState(0);
  const [stage, setStage] = useState<Stage>(reduceMotion ? "success" : "idle");
  const [bars, setBars] = useState<number[]>(() => new Array(16).fill(0));
  const [typed, setTyped] = useState(reduceMotion ? SAMPLE_TEXT : "");
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (reduceMotion) {
      setStage("success");
      setTyped(SAMPLE_TEXT);
      return;
    }

    let cancelled = false;
    const timers: number[] = [];
    const later = (fn: () => void, ms: number) =>
      timers.push(window.setTimeout(() => !cancelled && fn(), ms));

    setStage("idle");
    setTyped("");
    setBars(new Array(16).fill(0));

    later(() => {
      setStage("recording");
      const start = performance.now();
      const tick = () => {
        if (cancelled) return;
        setBars(computeBars((performance.now() - start) / 1000));
        rafRef.current = window.requestAnimationFrame(tick);
      };
      rafRef.current = window.requestAnimationFrame(tick);
    }, STAGE_MS.idle);

    later(() => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      setBars(new Array(16).fill(0));
      setStage("processing");
    }, STAGE_MS.idle + STAGE_MS.recording);

    later(
      () => {
        setStage("success");
        let index = 0;
        const typing = window.setInterval(() => {
          if (cancelled) return;
          index += 1;
          setTyped(SAMPLE_TEXT.slice(0, index));
          if (index >= SAMPLE_TEXT.length) window.clearInterval(typing);
        }, TYPE_INTERVAL_MS);
        timers.push(typing);
      },
      STAGE_MS.idle + STAGE_MS.recording + STAGE_MS.processing,
    );

    return () => {
      cancelled = true;
      timers.forEach((id) => {
        window.clearTimeout(id);
        window.clearInterval(id);
      });
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [run, reduceMotion]);

  const pressed = stage === "recording" || stage === "processing";
  const finished = stage === "success" && typed.length === SAMPLE_TEXT.length;

  const pillWidth =
    stage === "idle"
      ? 80
      : stage === "recording"
        ? 176
        : stage === "processing"
          ? 144
          : 96;
  const pillHeight = stage === "idle" ? 14 : 40;

  return (
    <div
      role="img"
      aria-label={`Demonstration: hold ${keys.join(" + ")}, speak, and let go. The words appear in the text field.`}
      style={{
        position: "relative",
        width: "100%",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 22,
      }}
    >
      {/* The shortcut's keys */}
      <div
        aria-hidden
        style={{ display: "flex", alignItems: "center", gap: 8 }}
      >
        {keys.map((key, i) => (
          <span
            key={`${key}-${i}`}
            style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
          >
            {i > 0 && (
              <span
                style={{
                  fontFamily: "var(--font-pixel-line)",
                  fontSize: "var(--text-sm)",
                  color: "var(--text-ghost)",
                }}
              >
                +
              </span>
            )}
            <KeyCap
              label={key}
              pressed={pressed}
              delay={i * 60}
              animate={!reduceMotion}
            />
          </span>
        ))}
      </div>

      {/* The pill */}
      <div
        aria-hidden
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          height: 44,
        }}
      >
        <motion.div
          initial={false}
          animate={{ width: pillWidth, height: pillHeight }}
          transition={
            reduceMotion
              ? { duration: 0 }
              : { type: "spring", stiffness: 420, damping: 34 }
          }
          style={{
            borderRadius: 9999,
            overflow: "hidden",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background:
              stage === "idle" ? "var(--pill-sleep-bg)" : "var(--pill-bg)",
            border: `1px solid ${
              stage === "idle"
                ? "var(--pill-sleep-border)"
                : "var(--border-default)"
            }`,
          }}
        >
          <AnimatePresence mode="wait" initial={false}>
            {stage === "recording" && (
              <motion.div
                key="rec"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: "100%",
                  height: "100%",
                }}
              >
                <WaveformCanvas bars={bars} tone="active" barMaxHeight={20} />
              </motion.div>
            )}
            {stage === "processing" && (
              <motion.div
                key="proc"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  paddingInline: 14,
                }}
              >
                <DotMatrix size={14} tone="primary" />
                <span
                  style={{
                    fontFamily: "var(--font-pixel-line)",
                    fontSize: "var(--text-xs)",
                    color: "var(--text-secondary)",
                    whiteSpace: "nowrap",
                  }}
                >
                  transcribing
                </span>
              </motion.div>
            )}
            {stage === "success" && (
              <motion.div
                key="ok"
                initial={reduceMotion ? false : { opacity: 0, scale: 0.7 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.22, ease: EASE_OUT }}
                style={{ display: "flex" }}
              >
                <Check size={18} weight="bold" color="var(--text-primary)" />
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      </div>

      {/* A text field in some other app, where the words land */}
      <div
        aria-hidden
        style={{
          width: "100%",
          maxWidth: 380,
          height: 40,
          borderRadius: "var(--radius-button)",
          border: "1px solid var(--border-default)",
          background: "var(--bg-elevated)",
          display: "flex",
          alignItems: "center",
          padding: "0 12px",
          gap: 2,
        }}
      >
        {/* Caret: before the placeholder while waiting, after the text
            while typing, gone once the sentence is in. */}
        {!typed && <Caret dim={stage === "idle"} />}
        <span
          style={{
            fontFamily: "var(--font-pixel-line)",
            fontSize: "var(--text-sm)",
            color: typed ? "var(--text-primary)" : "var(--text-ghost)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {typed || "Message"}
        </span>
        {typed && !finished && <Caret dim={false} />}
      </div>

      {/* Replay, once the demo has finished. Reserves its height so the
          layout does not shift when it appears. */}
      <div style={{ height: 24, display: "flex", alignItems: "center" }}>
        {!reduceMotion && finished && (
          <ReplayButton onClick={() => setRun((n) => n + 1)} />
        )}
      </div>
    </div>
  );
}

function Caret({ dim }: { dim: boolean }) {
  return (
    <span
      style={{
        display: "inline-block",
        flexShrink: 0,
        width: 1.5,
        height: 15,
        margin: "0 1px",
        background: "var(--text-primary)",
        opacity: dim ? 0.6 : 1,
      }}
    />
  );
}

function ReplayButton({ onClick }: { onClick: () => void }) {
  const [hovered, setHovered] = useState(false);
  return (
    <motion.button
      type="button"
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2 }}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        height: 24,
        padding: "0 8px",
        background: "transparent",
        border: "none",
        borderRadius: "var(--radius-badge)",
        fontFamily: "var(--font-pixel-square)",
        fontSize: "var(--text-xs)",
        color: hovered ? "var(--text-primary)" : "var(--text-secondary)",
        cursor: "pointer",
        transition: "color 120ms ease",
      }}
    >
      <ArrowCounterClockwise size={12} weight="regular" aria-hidden />
      Replay
    </motion.button>
  );
}

// ── Key cap ──────────────────────────────────────────────────────────

function KeyCap({
  label,
  pressed,
  delay,
  animate,
}: {
  label: string;
  pressed: boolean;
  delay: number;
  animate: boolean;
}) {
  return (
    <motion.kbd
      initial={false}
      animate={{ y: pressed ? 2 : 0 }}
      transition={
        animate
          ? {
              duration: 0.16,
              delay: pressed ? delay / 1000 : 0,
              ease: [0.16, 1, 0.3, 1],
            }
          : { duration: 0 }
      }
      style={{
        minWidth: label.length > 4 ? 72 : 48,
        height: 34,
        padding: "0 12px",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: "var(--radius-button)",
        // Depth from surface steps and border, not shadows (§10): the key
        // drops a surface and gains a stronger edge while held.
        background: pressed ? "var(--bg-surface)" : "var(--bg-elevated)",
        border: `1px solid ${pressed ? "var(--border-control)" : "var(--border-default)"}`,
        fontFamily: "var(--font-pixel-square)",
        fontSize: "var(--text-xs)",
        color: pressed ? "var(--text-primary)" : "var(--text-secondary)",
        transition:
          "background-color 120ms ease, border-color 120ms ease, color 120ms ease",
        userSelect: "none",
      }}
    >
      {label}
    </motion.kbd>
  );
}
