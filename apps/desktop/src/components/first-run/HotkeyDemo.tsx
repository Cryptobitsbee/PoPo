import { useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowCounterClockwise, Minus, Square, X } from "@phosphor-icons/react";
import type { PillState } from "@popo/shared-types";
import PillSurface from "../pill/PillSurface";
import { ModeLabel } from "../pill/ModeChip";

/**
 * HotkeyDemo — one dictation, acted out on the Welcome step.
 *
 * One picture, as in the v2 marketing images: another app's message
 * window, with the real pill (PillSurface, the component the pill window
 * draws) sitting on its top edge.
 *
 *   idle       pill asleep, empty message box
 *   recording  pill open with moving bars, mode label above it
 *   processing the pill's loader
 *   success    check mark; the sentence is pasted into the box at once
 *   done       pill asleep again, the sentence stays
 *
 * It plays once and stops on the finished state (no perpetual motion,
 * DESIGN_SYSTEM §6), with a Replay button. With reduced motion it shows
 * the finished state straight away. Pure local state: it never touches
 * the Rust pipeline or any store.
 */

type DemoStep = "idle" | "recording" | "processing" | "success" | "done";

const SAMPLE_TEXT = "Hey team, I just finished the draft.";

/** How long each step lasts, in order. "done" is the resting state. */
const TIMELINE: [Exclude<DemoStep, "done">, number][] = [
  ["idle", 800],
  ["recording", 2200],
  ["processing", 900],
  ["success", 800],
];

const EASE_OUT = [0.25, 1, 0.5, 1] as const;

const PILL_STATE: Record<DemoStep, PillState> = {
  idle: "sleep",
  recording: "active",
  processing: "processing",
  success: "success",
  done: "sleep",
};

/** Band levels like the real pill's: louder in the middle, each band
 *  moving at its own rate. */
function computeBars(t: number): number[] {
  const level = Math.max(
    0,
    0.6 + 0.3 * Math.sin(t * 7) + 0.1 * Math.sin(t * 17),
  );
  return Array.from({ length: 16 }, (_, i) => {
    const fromCentre = Math.abs(i - 7.5) / 7.5;
    const envelope = 1 - 0.35 * fromCentre * fromCentre;
    const own = 0.5 + 0.5 * Math.sin(t * (6 + ((i * 7) % 11) * 0.9) + i * 2.3);
    return Math.min(1, level * envelope * own ** 1.3);
  });
}

const SILENT = new Array<number>(16).fill(0);

/** Where the pill's centre line sits: on the window's top edge. */
const PILL_LINE = 52;

export interface HotkeyDemoProps {
  /** Keys of the user's dictation shortcut, e.g. ["Ctrl", "Shift", "Space"]. */
  keys: string[];
  /** The mode a dictation uses by default, shown above the pill. */
  modeName: string;
}

export default function HotkeyDemo({ keys, modeName }: HotkeyDemoProps) {
  const reduceMotion = useReducedMotion() ?? false;
  const [run, setRun] = useState(0);
  const [step, setStep] = useState<DemoStep>(reduceMotion ? "done" : "idle");
  const [bars, setBars] = useState<number[]>(SILENT);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (reduceMotion) {
      setStep("done");
      return;
    }

    let cancelled = false;
    const timers: number[] = [];
    const stopBars = () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };

    let at = 0;
    for (const [name, ms] of TIMELINE) {
      timers.push(
        window.setTimeout(() => {
          if (cancelled) return;
          setStep(name);
          if (name === "recording") {
            const t0 = performance.now();
            const tick = () => {
              if (cancelled) return;
              setBars(computeBars((performance.now() - t0) / 1000));
              rafRef.current = window.requestAnimationFrame(tick);
            };
            rafRef.current = window.requestAnimationFrame(tick);
          } else {
            stopBars();
            setBars(SILENT);
          }
        }, at),
      );
      at += ms;
    }
    timers.push(window.setTimeout(() => !cancelled && setStep("done"), at));

    return () => {
      cancelled = true;
      timers.forEach((id) => window.clearTimeout(id));
      stopBars();
    };
  }, [run, reduceMotion]);

  const pillState = PILL_STATE[step];
  const pasted = step === "success" || step === "done";

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: "var(--sp-4)",
      }}
    >
      <div
        role="img"
        aria-label={`Demonstration: hold ${keys.join(" + ")} and talk, then let go. The pill shows PoPo listening, and your words are pasted into the message box.`}
        style={{
          position: "relative",
          width: "min(460px, 100%)",
          paddingTop: PILL_LINE,
        }}
      >
        <MessageWindow text={pasted ? SAMPLE_TEXT : ""} />

        {/* The pill, centred on the window's top edge, with the mode
            label above it while it listens. */}
        <div
          aria-hidden
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: PILL_LINE - 20,
            height: 40,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div style={{ position: "relative" }}>
            <div
              style={{
                position: "absolute",
                left: "50%",
                bottom: "calc(100% + 8px)",
                transform: "translateX(-50%)",
              }}
            >
              <ModeLabel mode={step === "recording" ? modeName : null} />
            </div>
            <PillSurface
              state={pillState}
              bars={bars}
              // The real sleeping pill is faint over other apps; here it
              // must still read as "PoPo is waiting".
              opacity={pillState === "sleep" ? 0.8 : 1}
            />
          </div>
        </div>
      </div>

      {/* Reserves its height, so nothing moves when it appears. */}
      <div style={{ height: 28, display: "flex", alignItems: "center" }}>
        {!reduceMotion && step === "done" && (
          <ReplayButton onClick={() => setRun((n) => n + 1)} />
        )}
      </div>
    </div>
  );
}

/** Another app's message window, where the words land. */
function MessageWindow({ text }: { text: string }) {
  const reduceMotion = useReducedMotion() ?? false;
  return (
    <div
      aria-hidden
      style={{
        padding: "32px 24px 24px",
        background: "var(--bg-surface)",
        border: "1px solid var(--border-faint)",
        borderRadius: "var(--radius-card)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          paddingBottom: 12,
          marginBottom: 14,
          borderBottom: "1px solid var(--border-faint)",
          color: "var(--text-ghost)",
        }}
      >
        <span
          style={{
            flex: 1,
            fontFamily: "var(--font-pixel-square)",
            fontSize: "var(--text-sm)",
            color: "var(--text-secondary)",
          }}
        >
          New message
        </span>
        <Minus size={11} weight="regular" />
        <Square size={10} weight="regular" />
        <X size={11} weight="regular" />
      </div>
      <div
        style={{
          minHeight: 24,
          display: "flex",
          alignItems: "center",
          gap: 2,
          textAlign: "start",
        }}
      >
        {text ? (
          <motion.span
            // Pasted, so it arrives whole rather than letter by letter.
            initial={
              reduceMotion ? { opacity: 0 } : { opacity: 0, filter: "blur(4px)" }
            }
            animate={
              reduceMotion ? { opacity: 1 } : { opacity: 1, filter: "blur(0px)" }
            }
            transition={{ duration: 0.25, ease: EASE_OUT }}
            style={{
              fontFamily: "var(--font-pixel-line)",
              fontSize: "var(--text-base)",
              color: "var(--text-primary)",
            }}
          >
            {text}
          </motion.span>
        ) : (
          <>
            <span
              style={{
                display: "inline-block",
                width: 1.5,
                height: 17,
                background: "var(--text-primary)",
              }}
            />
            <span
              style={{
                fontFamily: "var(--font-pixel-line)",
                fontSize: "var(--text-base)",
                color: "var(--text-ghost)",
              }}
            >
              Message
            </span>
          </>
        )}
      </div>
    </div>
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
      data-popo-press=""
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2 }}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        height: 28,
        paddingInline: "8px 10px",
        background: "transparent",
        border: "none",
        borderRadius: "var(--radius-button)",
        fontFamily: "var(--font-pixel-square)",
        fontSize: "var(--text-xs)",
        color: hovered ? "var(--text-primary)" : "var(--text-secondary)",
        cursor: "pointer",
        transition: "color 120ms ease, scale 150ms ease-out",
      }}
    >
      <ArrowCounterClockwise size={12} weight="regular" aria-hidden />
      Replay
    </motion.button>
  );
}
