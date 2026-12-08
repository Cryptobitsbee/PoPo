import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { ArrowSquareOut, Check, Warning } from "@phosphor-icons/react";
import DotMatrix from "../pill/DotMatrix";
import FieldError from "../shared/FieldError";

/**
 * Small building blocks shared by the setup assistant's steps
 * (FirstRunOverlay). Everything uses the design tokens in globals.css,
 * the same ones the main window's pages use.
 */

/** Size of a step's heading. Larger than a page title (--text-xl): each
 *  step is one screen with one thing to read first, like the v2
 *  marketing images (one headline, one line under it, one picture). */
export const SETUP_TITLE_SIZE = 34;

/** "Ctrl+Shift+Space" → ["Ctrl", "Shift", "Space"]. */
export function hotkeyKeys(hotkey: string): string[] {
  const keys = hotkey
    .split("+")
    .map((k) => k.trim())
    .filter(Boolean);
  return keys.length ? keys : ["Ctrl", "Shift", "Space"];
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd
      style={{
        display: "inline-flex",
        alignItems: "center",
        height: 20,
        padding: "0 6px",
        background: "var(--bg-elevated)",
        border: "1px solid var(--border-default)",
        borderRadius: "var(--radius-micro)",
        fontFamily: "var(--font-pixel-square)",
        fontSize: "var(--text-xs)",
        lineHeight: 1,
        color: "var(--text-primary)",
        whiteSpace: "nowrap",
        verticalAlign: "baseline",
      }}
    >
      {children}
    </kbd>
  );
}

/** A shortcut as key caps joined by "+", e.g. Ctrl + Shift + Space. */
export function KeyCombo({ keys }: { keys: string[] }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 3,
        whiteSpace: "nowrap",
        verticalAlign: "middle",
      }}
    >
      {keys.map((key, i) => (
        <span
          key={`${key}-${i}`}
          style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
        >
          {i > 0 && (
            <span aria-hidden style={{ color: "var(--text-ghost)" }}>
              +
            </span>
          )}
          <Kbd>{key}</Kbd>
        </span>
      ))}
    </span>
  );
}

export function StepHeader({
  title,
  focusOnMount = true,
  children,
}: {
  title: string;
  /** Move focus here when the step appears, so screen readers announce it. */
  focusOnMount?: boolean;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    if (focusOnMount) ref.current?.focus({ preventScroll: true });
  }, [focusOnMount]);

  return (
    <header style={{ marginBottom: "var(--sp-8)", textAlign: "center" }}>
      <h1
        ref={ref}
        id="setup-step-title"
        tabIndex={-1}
        style={{
          margin: 0,
          outline: "none",
          fontFamily: "var(--font-pixel-square)",
          fontSize: SETUP_TITLE_SIZE,
          fontWeight: 500,
          lineHeight: 1.15,
          letterSpacing: "-0.01em",
          color: "var(--text-primary)",
          textWrap: "balance",
        }}
      >
        {title}
      </h1>
      {children && (
        <p
          style={{
            margin: "var(--sp-4) auto 0",
            maxWidth: "50ch",
            fontFamily: "var(--font-pixel-line)",
            fontSize: "var(--text-base)",
            lineHeight: 1.6,
            color: "var(--text-secondary)",
            textWrap: "balance",
          }}
        >
          {children}
        </p>
      )}
    </header>
  );
}

/**
 * The recessed panel each step uses to show the thing it is about: the
 * pill and a text field on Welcome, the connection on Google Cloud, the
 * shortcuts on Finish. The window's darkest surface, so it reads as a
 * view into the screen rather than another card.
 */
export function Stage({
  children,
  style,
  className,
}: {
  children: ReactNode;
  style?: CSSProperties;
  className?: string;
}) {
  return (
    <div
      className={className}
      style={{
        position: "relative",
        background: "var(--bg-void)",
        border: "1px solid var(--border-faint)",
        borderRadius: "var(--radius-card)",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/** Ids for a field's hint and error, for the control's aria-describedby. */
export function fieldIds(id: string) {
  return { hint: `${id}-hint`, error: `${id}-error` };
}

/** Label above a control, with an optional hint, or an error, below it. */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  /** Shown in place of the hint while set. */
  error?: string | null;
  children: ReactNode;
}) {
  const ids = htmlFor ? fieldIds(htmlFor) : null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <label
        htmlFor={htmlFor}
        style={{
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-sm)",
          color: "var(--text-primary)",
        }}
      >
        {label}
      </label>
      {children}
      {error ? (
        <FieldError id={ids?.error ?? ""}>{error}</FieldError>
      ) : (
        hint && (
          <span
            id={ids?.hint}
            style={{
              fontFamily: "var(--font-pixel-line)",
              fontSize: "var(--text-xs)",
              lineHeight: 1.5,
              color: "var(--text-secondary)",
            }}
          >
            {hint}
          </span>
        )
      )}
    </div>
  );
}

export type StatusTone = "busy" | "ok" | "error" | "info";

/**
 * One-line status with an icon. Presentational: put it inside a live
 * region that is always rendered (role="status", or role="alert" for a
 * failure), so screen readers hear each change.
 */
export function StatusLine({
  tone,
  children,
  style,
}: {
  tone: StatusTone;
  children: ReactNode;
  style?: CSSProperties;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 8,
        fontFamily: "var(--font-pixel-line)",
        fontSize: "var(--text-sm)",
        lineHeight: 1.5,
        color:
          tone === "info" ? "var(--text-secondary)" : "var(--text-primary)",
        ...style,
      }}
    >
      {tone !== "info" && (
        <span
          aria-hidden
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 16,
            height: 20,
            flexShrink: 0,
          }}
        >
          {tone === "busy" && <DotMatrix size={12} tone="secondary" />}
          {tone === "ok" && (
            <Check size={15} weight="bold" color="var(--accent-success)" />
          )}
          {tone === "error" && (
            <Warning size={15} weight="bold" color="var(--accent-error)" />
          )}
        </span>
      )}
      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{children}</span>
    </div>
  );
}

/** Opens a console page in the default browser (capability-scoped). */
export function ExternalLink({
  url,
  children,
}: {
  url: string;
  children: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const open = async (event: MouseEvent) => {
    event.preventDefault();
    try {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(url);
    } catch {
      window.open(url, "_blank", "noopener");
    }
  };
  return (
    <a
      href={url}
      onClick={open}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      rel="noopener noreferrer"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        flexShrink: 0,
        fontFamily: "var(--font-pixel-square)",
        fontSize: "var(--text-xs)",
        color: "var(--text-primary)",
        textDecoration: "underline",
        textDecorationColor: hovered
          ? "var(--text-secondary)"
          : "var(--border-strong)",
        textUnderlineOffset: 3,
        whiteSpace: "nowrap",
        transition: "text-decoration-color 120ms ease",
      }}
    >
      {children}
      <ArrowSquareOut size={11} weight="regular" aria-hidden />
      <span style={visuallyHidden}>(opens in your browser)</span>
    </a>
  );
}

export const visuallyHidden: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  border: 0,
};
