import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { ArrowSquareOut, Check, Warning } from "@phosphor-icons/react";
import DotMatrix from "../pill/DotMatrix";

/**
 * Small building blocks shared by the setup assistant's steps
 * (FirstRunOverlay). Everything uses the design tokens in globals.css.
 */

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
    <header style={{ marginBottom: "var(--sp-6)" }}>
      <h1
        ref={ref}
        id="setup-step-title"
        tabIndex={-1}
        style={{
          margin: 0,
          outline: "none",
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-xl)",
          fontWeight: 500,
          lineHeight: 1.2,
          color: "var(--text-primary)",
          textWrap: "balance",
        }}
      >
        {title}
      </h1>
      {children && (
        <p
          style={{
            margin: "var(--sp-2) 0 0",
            maxWidth: "56ch",
            fontFamily: "var(--font-pixel-line)",
            fontSize: "var(--text-sm)",
            lineHeight: 1.65,
            color: "var(--text-secondary)",
            textWrap: "pretty",
          }}
        >
          {children}
        </p>
      )}
    </header>
  );
}

/** Label above a control, with an optional hint below it. */
export function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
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
      {hint && (
        <span
          style={{
            fontFamily: "var(--font-pixel-line)",
            fontSize: "var(--text-xs)",
            lineHeight: 1.5,
            color: "var(--text-secondary)",
          }}
        >
          {hint}
        </span>
      )}
    </div>
  );
}

export type StatusTone = "busy" | "ok" | "error" | "info";

/** One-line status with an icon. Announced to screen readers. */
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
      role={tone === "error" ? "alert" : "status"}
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
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
};
