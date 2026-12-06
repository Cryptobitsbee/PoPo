import { useCallback, useRef, useState, type KeyboardEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowLeft, ArrowRight, Check } from "@phosphor-icons/react";
import Button from "../shared/Button";
import PopoMark from "../layout/PopoMark";
import { useSettingsStore } from "../../store/settingsStore";
import { hotkeyKeys } from "./setupParts";
import { useCloudConnection } from "./useCloudConnection";
import WelcomeStep from "./WelcomeStep";
import CloudStep from "./CloudStep";
import TryItStep from "./TryItStep";
import FinishStep from "./FinishStep";

/**
 * FirstRunOverlay — the setup assistant shown on first launch.
 *
 * A two-pane layout in the familiar shape of a Windows setup: the steps
 * on the left, the current step on the right, Back and Continue at the
 * bottom right. Each step does real work rather than describing it:
 *
 *   1. Welcome      what PoPo does (a short demo) and what setup needs
 *   2. Google Cloud the key file and project ID, checked with Google
 *   3. Try it       one real dictation into a box on the page
 *   4. Finish       start with Windows, optional sync, the shortcuts
 *
 * Every step can be reached from the list, and "Skip setup" leaves at any
 * time; everything here is also in Settings. No global key handlers: the
 * steps contain text fields and dropdowns, which own the arrow keys and
 * Escape.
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

const RAIL_WIDTH = 248;
/** Width of the step column; centred in the pane on large windows. */
const COLUMN_WIDTH = 640;

export default function FirstRunOverlay({
  onDismiss,
}: {
  onDismiss: () => void;
}) {
  const hotkey = useSettingsStore((s) => s.settings.hotkey);
  const keys = hotkeyKeys(hotkey);
  const cloud = useCloudConnection();
  const reduceMotion = useReducedMotion() ?? false;

  const [index, setIndex] = useState(0);
  const [furthest, setFurthest] = useState(0);
  const [dictated, setDictated] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const step = STEPS[index].id;
  const isFirst = index === 0;
  const isLast = index === STEPS.length - 1;

  const goTo = useCallback((next: number) => {
    setIndex(next);
    setFurthest((f) => Math.max(f, next));
    scrollRef.current?.scrollTo({ top: 0 });
  }, []);

  const finish = useCallback(() => {
    markFirstRunComplete();
    onDismiss();
  }, [onDismiss]);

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

  return (
    <motion.div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-step-title"
      onKeyDown={trapFocus}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2, ease: EASE_OUT }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 100,
        display: "flex",
        background: "var(--bg-base)",
      }}
    >
      {/* ── Step list ─────────────────────────────────────────────── */}
      <nav
        aria-label="Setup steps"
        style={{
          width: RAIL_WIDTH,
          flexShrink: 0,
          display: "flex",
          flexDirection: "column",
          background: "var(--bg-void)",
        }}
      >
        <div
          data-tauri-drag-region
          style={{
            height: 72,
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "0 24px",
            flexShrink: 0,
          }}
        >
          {/* Tight mark: the padded PNG at 24 px drew the letters about
              16 px wide, too small to read. "Getting started", not
              "setup": PoPo is already installed when this opens, right
              after PoPo Setup's own window. */}
          <PopoMark tight size={32} />
          <span
            style={{
              fontFamily: "var(--font-pixel-square)",
              fontSize: "var(--text-base)",
              color: "var(--text-primary)",
              pointerEvents: "none",
            }}
          >
            Getting started
          </span>
        </div>

        <ol
          style={{
            listStyle: "none",
            margin: "var(--sp-4) 0 0",
            padding: "0 12px",
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          {STEPS.map((s, i) => (
            <StepItem
              key={s.id}
              number={i + 1}
              label={s.label}
              current={i === index}
              complete={isComplete(s.id)}
              hasNext={i < STEPS.length - 1}
              onSelect={() => goTo(i)}
            />
          ))}
        </ol>

        <div style={{ marginTop: "auto", padding: "0 24px 24px" }}>
          <SkipButton onClick={finish} />
          <p
            style={{
              margin: "6px 0 0",
              fontFamily: "var(--font-pixel-line)",
              fontSize: "var(--text-xs)",
              lineHeight: 1.5,
              color: "var(--text-ghost)",
            }}
          >
            Everything here is also in Settings.
          </p>
        </div>
      </nav>

      {/* ── Current step ──────────────────────────────────────────── */}
      <main
        style={{
          position: "relative",
          flex: 1,
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
        }}
      >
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
            zIndex: 1,
          }}
        />

        <div
          ref={scrollRef}
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            padding: "64px 56px 32px",
          }}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={step}
              initial={{ opacity: 0, x: reduceMotion ? 0 : 12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: reduceMotion ? 0 : -8 }}
              transition={{ duration: 0.16, ease: EASE_OUT }}
              style={{ maxWidth: COLUMN_WIDTH, margin: "0 auto" }}
            >
              {step === "welcome" && <WelcomeStep keys={keys} />}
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
            padding: "14px 56px",
            borderTop: "1px solid var(--border-faint)",
            flexShrink: 0,
          }}
        >
          {/* Same column as the step, so Continue stays near the content
              when the window is maximized. */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "var(--sp-3)",
              maxWidth: COLUMN_WIDTH,
              margin: "0 auto",
            }}
          >
            <span
              style={{
                flex: 1,
                fontFamily: "var(--font-pixel-line)",
                fontSize: "var(--text-xs)",
                color: "var(--text-secondary)",
              }}
            >
              Step {index + 1} of {STEPS.length}
            </span>
            {!isFirst && (
              <Button
                variant="ghost"
                onClick={() => goTo(index - 1)}
                iconLeft={<ArrowLeft size={13} weight="regular" />}
              >
                Back
              </Button>
            )}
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
      </main>
    </motion.div>
  );
}

function StepItem({
  number,
  label,
  current,
  complete,
  hasNext,
  onSelect,
}: {
  number: number;
  label: string;
  current: boolean;
  complete: boolean;
  hasNext: boolean;
  onSelect: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const marker = current ? "current" : complete ? "complete" : "upcoming";

  return (
    <li style={{ position: "relative" }}>
      {/* Connector to the next step's marker. */}
      {hasNext && (
        <span
          aria-hidden
          style={{
            position: "absolute",
            left: 23,
            top: 31,
            width: 1,
            height: 24,
            background: "var(--border-default)",
          }}
        />
      )}
      <button
        type="button"
        onClick={onSelect}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        aria-current={current ? "step" : undefined}
        aria-label={`Step ${number}, ${label}${complete ? ", done" : ""}`}
        style={{
          position: "relative",
          width: "100%",
          height: 40,
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "0 12px",
          background: current || hovered ? "var(--bg-surface)" : "transparent",
          border: "none",
          borderRadius: "var(--radius-button)",
          cursor: "pointer",
          textAlign: "left",
          transition: "background-color 120ms ease",
        }}
      >
        <span
          aria-hidden
          style={{
            width: 22,
            height: 22,
            flexShrink: 0,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 9999,
            fontFamily: "var(--font-pixel-square)",
            fontSize: "var(--text-xs)",
            lineHeight: 1,
            background:
              marker === "current"
                ? "var(--text-primary)"
                : marker === "complete"
                  ? "var(--bg-high)"
                  : "var(--bg-void)",
            color:
              marker === "current" ? "var(--bg-void)" : "var(--text-secondary)",
            border:
              marker === "upcoming"
                ? "1px solid var(--border-strong)"
                : marker === "complete"
                  ? "1px solid var(--border-default)"
                  : "1px solid var(--text-primary)",
            transition:
              "background-color 150ms ease, color 150ms ease, border-color 150ms ease",
          }}
        >
          {marker === "complete" ? (
            <Check size={11} weight="bold" color="var(--text-primary)" />
          ) : (
            number
          )}
        </span>
        <span
          style={{
            fontFamily: "var(--font-pixel-square)",
            fontSize: "var(--text-sm)",
            color: current ? "var(--text-primary)" : "var(--text-secondary)",
          }}
        >
          {label}
        </span>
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
