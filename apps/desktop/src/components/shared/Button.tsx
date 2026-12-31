import {
  useState,
  type ButtonHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";
import DotMatrix from "../pill/DotMatrix";

/**
 * Button — the 3-variant action button per DESIGN_SYSTEM §9.
 *
 *   ghost:   text --text-secondary, hover --text-primary, no bg
 *   subtle:  bg --bg-elevated, border --border-subtle, hover border --border-default
 *   primary: bg --bg-high, border --border-default, text --text-primary
 *
 * Font: GeistPixelSquare --text-sm · radius --radius-button · px-4 py-2.
 *
 * Press feedback: a 0.96 scale over 150ms ease-out while held, by mouse
 * or by Space, from the `[data-popo-press]` rule in globals.css. Never on
 * a disabled or busy button. Pass `static` where the motion would
 * distract.
 *
 * Busy (`busy`): a request started by this button is running. The button
 * keeps focus and its label, shows the DotMatrix loader beside the label,
 * reports `aria-disabled` and ignores further clicks. Native `disabled`
 * would drop keyboard focus to the page the moment the request starts.
 *
 * Not for window controls (see WindowControls.tsx — those are 24px
 * icon-only). Not for NavItems (see NavItem.tsx). This is the standard
 * "do an action" button used in Settings, Modes, Test, GCP Setup, etc.
 */

export type ButtonVariant = "ghost" | "subtle" | "primary";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  iconLeft?: ReactNode;
  iconRight?: ReactNode;
  fullWidth?: boolean;
  /** A request this button started is running. See the note above. */
  busy?: boolean;
  /** No press scale. */
  static?: boolean;
}

export default function Button({
  variant = "subtle",
  iconLeft,
  iconRight,
  fullWidth,
  busy = false,
  static: isStatic = false,
  children,
  style,
  disabled,
  onClick,
  ...rest
}: ButtonProps) {
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);

  const isDisabled = disabled === true;
  const inert = isDisabled || busy;

  const variantStyles = getVariantStyles(variant, {
    hovered: hovered && !inert,
    pressed: pressed && !inert,
  });

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (busy) {
      // Also stops a type="submit" button resubmitting its form.
      e.preventDefault();
      return;
    }
    onClick?.(e);
  };

  const leading = busy ? <DotMatrix size={12} tone="secondary" /> : iconLeft;

  return (
    <button
      {...rest}
      disabled={isDisabled}
      aria-disabled={busy || undefined}
      // The loader is hidden, so this says an operation is in progress.
      aria-busy={busy || undefined}
      data-popo-press={isStatic ? undefined : ""}
      data-popo-static={isStatic ? "" : undefined}
      onClick={handleClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        setPressed(false);
      }}
      onMouseDown={() => setPressed(true)}
      onMouseUp={() => setPressed(false)}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        height: 32,
        // An icon's side gets 2px less padding (optical alignment).
        paddingBlock: 0,
        paddingInlineStart: leading ? 14 : 16,
        paddingInlineEnd: iconRight ? 14 : 16,
        width: fullWidth ? "100%" : undefined,
        fontFamily: "var(--font-pixel-square)",
        fontSize: "var(--text-sm)",
        lineHeight: 1.2,
        borderRadius: "var(--radius-button)",
        cursor: isDisabled ? "not-allowed" : busy ? "progress" : "pointer",
        opacity: isDisabled ? 0.5 : 1,
        transition:
          "background-color 120ms ease, border-color 120ms ease, color 120ms ease, scale 150ms ease-out",
        ...variantStyles,
        ...style,
      }}
    >
      {/* Icons are decoration: the label names the button. */}
      {leading && (
        <span aria-hidden="true" style={{ display: "inline-flex" }}>
          {leading}
        </span>
      )}
      <span>{children}</span>
      {iconRight && (
        <span aria-hidden="true" style={{ display: "inline-flex" }}>
          {iconRight}
        </span>
      )}
    </button>
  );
}

function getVariantStyles(
  variant: ButtonVariant,
  states: { hovered: boolean; pressed: boolean },
): React.CSSProperties {
  switch (variant) {
    case "ghost":
      return {
        background: "transparent",
        border: "1px solid transparent",
        color: states.hovered ? "var(--text-primary)" : "var(--text-secondary)",
      };
    case "primary":
      return {
        background: states.pressed ? "var(--bg-elevated)" : "var(--bg-high)",
        border: `1px solid ${
          states.hovered ? "var(--border-strong)" : "var(--border-default)"
        }`,
        color: "var(--text-primary)",
      };
    case "subtle":
    default:
      return {
        background: states.pressed ? "var(--bg-high)" : "var(--bg-elevated)",
        border: `1px solid ${
          states.hovered ? "var(--border-default)" : "var(--border-subtle)"
        }`,
        // Primary text at rest: in secondary grey these actions read as
        // disabled. Disabled is shown by opacity.
        color: "var(--text-primary)",
      };
  }
}
