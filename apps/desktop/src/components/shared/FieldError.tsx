import type { ReactNode } from "react";
import { WarningCircle } from "@phosphor-icons/react";

/**
 * FieldError — the inline message under a form field that failed
 * validation on submit.
 *
 * The field points at it with `aria-describedby={id}` and sets
 * `aria-invalid`, so a screen reader reads it with the field when the
 * form moves focus there. Not a live region: the focus move is the
 * announcement.
 *
 * Drawn in --text-secondary with an icon, like RecoveryBanner's errors:
 * --accent-error measures about 2:1 on the dark surfaces, below the 4.5:1
 * small text needs, and the icon keeps the meaning off colour alone.
 */
export default function FieldError({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  return (
    <p
      id={id}
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: "var(--sp-2)",
        margin: "var(--sp-2) 0 0",
        fontFamily: "var(--font-pixel-line)",
        fontSize: "var(--text-xs)",
        lineHeight: 1.5,
        color: "var(--text-secondary)",
      }}
    >
      <WarningCircle
        size={13}
        weight="regular"
        aria-hidden="true"
        style={{ flexShrink: 0, marginTop: 2 }}
      />
      <span>{children}</span>
    </p>
  );
}
