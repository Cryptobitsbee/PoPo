import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";

/**
 * SegmentedControl — iOS-style 2-or-3 option selector.
 *
 * Used in Settings for:
 *   RECORDING · Mode:          push-to-talk ◎ toggle ◎
 *   PASTE · Paste Method:      clipboard ◎ keystroke ◎
 *
 * Inactive segment: color --text-secondary, no bg
 * Active segment:   bg --bg-high, color --text-primary
 * Container: bg --bg-elevated, border --border-subtle, radius --radius-button
 * Segments animate their bg via CSS transition (120ms ease).
 */

export interface SegmentedControlOption<V extends string = string> {
  value: V;
  label: ReactNode;
}

export interface SegmentedControlProps<V extends string = string> {
  value: V;
  options: SegmentedControlOption<V>[];
  onChange: (value: V) => void;
  "aria-label"?: string;
}

export default function SegmentedControl<V extends string = string>({
  value,
  options,
  onChange,
  "aria-label": ariaLabel,
}: SegmentedControlProps<V>) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  // Radio group keyboard model (APG): one Tab stop, on the checked
  // segment; arrow keys move to the next or previous one and select it,
  // wrapping at the ends.
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = options.findIndex((o) => o.value === value);
    const last = options.length - 1;
    const next =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (at + 1) % options.length
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (at + last) % options.length
          : -1;
    if (next < 0) return;
    event.preventDefault();
    onChange(options[next].value);
    refs.current[options[next].value]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      onKeyDown={move}
      style={{
        display: "inline-flex",
        padding: 2,
        background: "var(--bg-elevated)",
        border: "1px solid var(--border-subtle)",
        borderRadius: "var(--radius-button)",
      }}
    >
      {options.map((opt, i) => (
        <Segment
          key={opt.value}
          option={opt}
          active={opt.value === value}
          // The checked segment is the Tab stop; the first when none is.
          tabbable={
            opt.value === value ||
            (i === 0 && !options.some((o) => o.value === value))
          }
          onPick={() => onChange(opt.value)}
          buttonRef={(el) => {
            refs.current[opt.value] = el;
          }}
        />
      ))}
    </div>
  );
}

function Segment<V extends string>({
  option,
  active,
  tabbable,
  onPick,
  buttonRef,
}: {
  option: SegmentedControlOption<V>;
  active: boolean;
  tabbable: boolean;
  onPick: () => void;
  buttonRef: (el: HTMLButtonElement | null) => void;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      ref={buttonRef}
      type="button"
      role="radio"
      aria-checked={active}
      tabIndex={tabbable ? 0 : -1}
      onClick={onPick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        padding: "4px 12px",
        height: 24,
        background: active ? "var(--bg-high)" : "transparent",
        border: "none",
        borderRadius: 6,
        fontFamily: "var(--font-pixel-square)",
        fontSize: "var(--text-xs)",
        lineHeight: 1.2,
        color: active
          ? "var(--text-primary)"
          : hovered
            ? "var(--text-secondary)"
            : "var(--text-ghost)",
        cursor: "pointer",
        transition: "background-color 120ms ease, color 120ms ease",
        whiteSpace: "nowrap",
      }}
    >
      {option.label}
    </button>
  );
}
