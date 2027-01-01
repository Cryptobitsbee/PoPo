import type { CSSProperties } from "react";

/**
 * PopoMark — the brand glyph inside the app (sidebar, setup rail, tray
 * cue on the Finish step).
 *
 * The "patch" mark from `apps/desktop/brand/patch-02/patch-sidebar.svg`:
 * flat, square, transparent, drawn in --text-secondary. No metal, tile
 * or shadow inside the app; the metallic tile (`patch-icon-large.png`)
 * is only for the Windows icon outside it (scripts/gen-icons.mjs).
 *
 * Inline SVG, so it is crisp at every size and takes its colour from
 * CSS. The sidebar renders it at 30 px.
 */

export interface PopoMarkProps {
  /** Edge length in CSS px. */
  size?: number;
  /** Fill colour. Default: --text-secondary. */
  color?: string;
  style?: CSSProperties;
}

export default function PopoMark({
  size = 30,
  color = "var(--text-secondary)",
  style,
}: PopoMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      role="img"
      aria-label="PoPo"
      style={{ display: "block", flexShrink: 0, pointerEvents: "none", ...style }}
    >
      <g transform="translate(1 0)" fill={color}>
        <path
          fillRule="evenodd"
          d="M5 36Q5 8 33 8H65Q93 8 93 36V48H65V65H47V92H33Q5 92 5 64Z M22 33a6 6 0 0 1 12 0v17a6 6 0 0 1 -12 0ZM45 36a6 6 0 0 1 12 0v11a6 6 0 0 1 -12 0Z"
        />
        <rect x="70" y="70" width="22" height="22" rx="4" />
      </g>
    </svg>
  );
}
