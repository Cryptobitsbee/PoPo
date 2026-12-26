import { useCallback, useRef, useState, type KeyboardEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowRight, Check } from "@phosphor-icons/react";
import Button from "../shared/Button";
import PopoMark from "../layout/PopoMark";
import WindowControls from "../layout/WindowControls";
import { useSettingsStore } from "../../store/settingsStore";
import { useModesStore } from "../../store/modesStore";
import { hotkeyKeys } from "./setupParts";
import { useCloudConnection } from "./useCloudConnection";
import WelcomeStep from "./WelcomeStep";
import CloudStep from "./CloudStep";
import TryItStep from "./TryItStep";
import FinishStep from "./FinishStep";

/**
 * FirstRunOverlay — the setup assistant shown on first launch.
 *
 * It is drawn in the main window's own frame: the dark 64px rail with the
 * PoPo mark where the sidebar has it, and the content panel with its
 * hairline and rounded corner. When setup ends, only the panel's content
 * changes and the sidebar's icons appear, so the app feels like the same
 * place the user was just in.
 *
 * Inside the panel: the steps across the top (styled like the Settings
 * tabs), one step at a time in the middle, Back and Continue at the
 * bottom. Each step shows what it is about before it asks for anything:
 *
 *   1. Welcome      a dictation acted out with the real pill
 *   2. Google Cloud where speech goes, then the key file and project ID
 *   3. Try it       one real dictation into a box on the page
 *   4. Finish       the shortcuts, start with Windows, optional sync
 *
 * Every step can be reached from the step list, and "Skip setup" leaves
 * at any time; everything here is also in Settings. No global key
 * handlers: the steps contain text fields and dropdowns, which own the
 * arrow keys and Escape.
 *
 * Persistence:
 *   - Rust `%APPDATA%\ai.popo.desktop\.installed` marker (gates show_main).
 *   - React `localStorage["popo:first-run-complete"]` (gates this overlay).
 */

const FIRST_RUN_KEY = "popo:first-run-complete";
const EASE_OUT = [0.25, 1, 0.5, 1] as const;

export function shouldShowFirstRun(): boolean {
  try {
    return localStorage.getItem(FIRST_RUN_KEY) !== "1";
  } catch {
    return true;
  }
}

function markFirstRunComplete(): void {
  try {
    localStorage.setItem(FIRST_RUN_KEY, "1");
  } catch {
    /* quota / private mode — ignore */
  }
}

type StepId = "welcome" | "cloud" | "try" | "finish";

const STEPS: { id: StepId; label: string }[] = [
  { id: "welcome", label: "Welcome" },
  { id: "cloud", label: "Google Cloud" },
  { id: "try", label: "Try it" },
  { id: "finish", label: "Finish" },
];

/** Same as the main window's sidebar (Sidebar.tsx). */
const RAIL_WIDTH = 64;
/** Width of the step column; centred in the panel on large windows. */
const COLUMN_WIDTH = 600;
const PANEL_INLINE = 48;

/**
 * A step slides 8px in the direction of travel and fades.
 *
 * `dir` defaults to 1: when the whole assistant closes, the root's exit
 * reaches this child without the inner AnimatePresence's `custom`, and
 * `8 * undefined` is NaN. An x of NaN never finishes animating, so the
 * exit never completed and the invisible assistant stayed on top of the
 * window, swallowing every click until PoPo was restarted (0.2.1).
 */
const stepMotion = {
  enter: (dir: number = 1) => ({ opacity: 0, x: 8 * dir }),
  center: {
    opacity: 1,
    x: 0,
    transition: { duration: 0.22, ease: EASE_OUT },
  },
  exit: (dir: number = 1) => ({
    opacity: 0,
    x: -8 * dir,
    transition: { duration: 0.12, ease: EASE_OUT },
  }),
};

export default function FirstRunOverlay({
  onDismiss,
}: {
  onDismiss: () => void;
}) {
  const hotkey = useSettingsStore((s) => s.settings.hotkey);
  const defaultModeId = useSettingsStore((s) => s.settings.defaultModeId);
  const modes = useModesStore((s) => s.modes);
  const keys = hotkeyKeys(hotkey);
  const cloud = useCloudConnection();
  const modeName =
    modes.find((m) => m.id === defaultModeId)?.name ??
    modes.find((m) => m.isDefault)?.name ??
    "Auto";

  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState(1);
  const [furthest, setFurthest] = useState(0);
  const [dictated, setDictated] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const step = STEPS[index].id;
  const isFirst = index === 0;
  const isLast = index === STEPS.length - 1;

  const goTo = useCallback(
    (next: number) => {
      setDirection(next >= index ? 1 : -1);
      setIndex(next);
      setFurthest((f) => Math.max(f, next));
      scrollRef.current?.scrollTo({ top: 0 });
    },
    [index],
  );

  // Closing fades the assistant out here and only then unmounts it.
  // It used to rely on AnimatePresence's exit in AppShell, which could
  // fail to finish and leave the invisible assistant covering the
  // window, so no click reached the app until PoPo was restarted
  // (reported on 0.2.1). From the first frame of closing it takes no
  // clicks, and it is removed after the fade whatever the animation does.
  const [closing, setClosing] = useState(false);
  const finish = useCallback(() => {
    if (closing) return;
    markFirstRunComplete();
    setClosing(true);
    window.setTimeout(onDismiss, 220);
  }, [closing, onDismiss]);

  const onDictated = useCallback(() => setDictated(true), []);

  const isComplete = (id: StepId): boolean => {
    if (id === "welcome") return furthest > 0;
    if (id === "cloud") return cloud.state === "connected";
    if (id === "try") return dictated;
    return false;
  };

  // Keep Tab inside the assistant while it covers the window.
  const trapFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || !rootRef.current) return;
    const focusable = Array.from(
      rootRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const primaryLabel = isFirst ? "Get started" : isLast ? "Finish" : "Continue";
  const column = { maxWidth: COLUMN_WIDTH, margin: "0 auto" } as const;

  return (
    <motion.div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-step-title"
      onKeyDown={trapFocus}
      initial={{ opacity: 0 }}
      animate={{ opacity: closing ? 0 : 1 }}
      transition={{ duration: 0.2, ease: EASE_OUT }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 100,
        pointerEvents: closing ? "none" : "auto",
        display: "flex",
        background: "var(--bg-void)",
      }}
    >
      {/* Minimise, maximise and close, in the window's top-right corner
          as in the app (this overlay covers the window). Inside the
          dialog, so Tab and the trap below reach them. */}
      <WindowControls />

      {/* ── Rail: the sidebar's place, with only the mark ───────────── */}
      <div
        data-tauri-drag-region
        style={{
          width: RAIL_WIDTH,
          flexShrink: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
        }}
      >
        <div
          data-tauri-drag-region
          style={{
            height: 72,
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
          }}
        >
          <PopoMark size={30} />
        </div>
      </div>

      <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
        {/* Frameless-window drag strip. The window controls sit above it. */}
        <div
          data-tauri-drag-region
          aria-hidden
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: 40,
          }}
        />

        {/* ── Panel: the content panel's place ──────────────────────── */}
        <div
          style={{
            position: "absolute",
            top: 40,
            left: 0,
            right: 0,
            bottom: 0,
            display: "flex",
            flexDirection: "column",
            background: "var(--bg-base)",
            borderTop: "1px solid var(--border-subtle)",
            borderLeft: "1px solid var(--border-subtle)",
            borderTopLeftRadius: "var(--radius-card)",
            overflow: "hidden",
          }}
        >
          {/* Steps across the top, centred; Skip at the right. */}
          <div
            style={{
              position: "relative",
              flexShrink: 0,
              display: "flex",
              justifyContent: "center",
              padding: `var(--sp-5) ${PANEL_INLINE + 96}px 0`,
            }}
          >
            <nav aria-label="Setup steps" style={{ minWidth: 0 }}>
              <ol
                style={{
                  listStyle: "none",
                  margin: 0,
                  padding: 0,
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "center",
                  columnGap: "var(--sp-6)",
                  rowGap: "var(--sp-2)",
                }}
              >
                {STEPS.map((s, i) => (
                  <StepItem
                    key={s.id}
                    number={i + 1}
                    label={s.label}
                    current={i === index}
                    complete={isComplete(s.id)}
                    onSelect={() => goTo(i)}
                  />
                ))}
              </ol>
            </nav>
            <div
              style={{
                position: "absolute",
                top: "var(--sp-5)",
                right: PANEL_INLINE / 2,
              }}
            >
              <SkipButton onClick={finish} />
            </div>
          </div>

          <div
            ref={scrollRef}
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: "auto",
              overscrollBehavior: "contain",
              padding: `clamp(32px, 9vh, 88px) ${PANEL_INLINE}px var(--sp-8)`,
            }}
          >
            <AnimatePresence mode="wait" initial={false} custom={direction}>
              <motion.div
                key={step}
                custom={direction}
                variants={stepMotion}
                initial="enter"
                animate="center"
                exit="exit"
                style={column}
              >
                {step === "welcome" && (
                  <WelcomeStep keys={keys} modeName={modeName} />
                )}
                {step === "cloud" && <CloudStep connection={cloud} />}
                {step === "try" && (
                  <TryItStep
                    cloudState={cloud.state}
                    keys={keys}
                    onConnectCloud={() => goTo(1)}
                    onSuccess={onDictated}
                  />
                )}
                {step === "finish" && <FinishStep keys={keys} />}
              </motion.div>
            </AnimatePresence>
          </div>

          <footer
            style={{
              flexShrink: 0,
              padding: `var(--sp-4) ${PANEL_INLINE}px var(--sp-5)`,
            }}
          >
            {/* Same column as the step, so Continue stays near the content
                when the window is maximized. */}
            <div
              style={{
                ...column,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "var(--sp-3)",
              }}
            >
              <div>
                {!isFirst && (
                  <Button
                    variant="ghost"
                    onClick={() => goTo(index - 1)}
                    iconLeft={<ArrowLeft size={13} weight="regular" />}
                  >
                    Back
                  </Button>
                )}
              </div>
              <Button
                variant="primary"
                onClick={isLast ? finish : () => goTo(index + 1)}
                iconRight={
                  isLast ? (
                    <Check size={13} weight="bold" />
                  ) : (
                    <ArrowRight size={13} weight="regular" />
                  )
                }
              >
                {primaryLabel}
              </Button>
            </div>
          </footer>
        </div>
      </div>
    </motion.div>
  );
}

/**
 * One step in the list across the top. Looks like a Settings tab: the
 * current one is bright with a line under it, which slides to the next
 * step. Done steps show a check in place of their number.
 */
function StepItem({
  number,
  label,
  current,
  complete,
  onSelect,
}: {
  number: number;
  label: string;
  current: boolean;
  complete: boolean;
  onSelect: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const marker = current ? "current" : complete ? "complete" : "upcoming";

  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        aria-current={current ? "step" : undefined}
        aria-label={`${label}, step ${number} of ${STEPS.length}${complete ? ", done" : ""}`}
        style={{
          position: "relative",
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          height: 32,
          padding: "0 0 2px",
          background: "transparent",
          border: "none",
          cursor: "pointer",
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-sm)",
          lineHeight: 1.2,
          whiteSpace: "nowrap",
          color:
            current || hovered ? "var(--text-primary)" : "var(--text-secondary)",
          transition: "color 120ms ease",
        }}
      >
        <span
          aria-hidden
          style={{
            width: 18,
            height: 18,
            flexShrink: 0,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 9999,
            fontSize: "var(--text-2xs)",
            lineHeight: 1,
            background:
              marker === "current"
                ? "var(--text-primary)"
                : marker === "complete"
                  ? "var(--bg-high)"
                  : "transparent",
            color:
              marker === "current" ? "var(--bg-void)" : "var(--text-secondary)",
            border: `1px solid ${
              marker === "current"
                ? "var(--text-primary)"
                : marker === "complete"
                  ? "var(--border-default)"
                  : "var(--border-strong)"
            }`,
            transition:
              "background-color 150ms ease, color 150ms ease, border-color 150ms ease",
          }}
        >
          {marker === "complete" ? (
            <Check size={10} weight="bold" color="var(--text-primary)" />
          ) : (
            number
          )}
        </span>
        {label}
        {current && (
          <motion.span
            layoutId="setup-step-line"
            aria-hidden
            transition={{ type: "spring", duration: 0.4, bounce: 0 }}
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: -2,
              height: 2,
              background: "var(--text-primary)",
            }}
          />
        )}
      </button>
    </li>
  );
}

function SkipButton({ onClick }: { onClick: () => void }) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        flexShrink: 0,
        height: 32,
        padding: 0,
        background: "transparent",
        border: "none",
        fontFamily: "var(--font-pixel-square)",
        fontSize: "var(--text-sm)",
        color: hovered ? "var(--text-primary)" : "var(--text-secondary)",
        textDecoration: "underline",
        textDecorationColor: hovered
          ? "var(--text-secondary)"
          : "var(--border-strong)",
        textUnderlineOffset: 3,
        cursor: "pointer",
        transition: "color 120ms ease, text-decoration-color 120ms ease",
      }}
    >
      Skip setup
    </button>
  );
}
