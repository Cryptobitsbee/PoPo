import DotMatrix from "../pill/DotMatrix";
import { useSettingsStore } from "../../store/settingsStore";

/**
 * EmptyState — shown when the History list has no sessions at all.
 *
 * Per brief §3 History:
 *   Centered vertically: DotMatrix pattern (subtle)
 *   "No sessions yet"         GeistPixelSquare --text-sm --text-ghost
 *   "Hold [Ctrl+Shift+Space]  GeistPixelGrid   --text-xs --text-ghost
 *    anywhere to start"
 *
 * Also used for search-no-match (with a different message passed in).
 * The DotMatrix doubles as "empty pattern" (brief allows — DotMatrix is
 * the only permitted loader/empty visual per DESIGN_SYSTEM §4).
 */

export interface EmptyStateProps {
  /** Main heading line. Default for "no sessions yet". */
  headline?: string;
  /** Secondary instructional line. */
  subline?: React.ReactNode;
  /** One next action under the text, such as Clear filters. */
  action?: React.ReactNode;
}

export default function EmptyState({
  headline = "No sessions yet",
  subline,
  action,
}: EmptyStateProps) {
  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: "var(--sp-3)",
        padding: "var(--sp-12) var(--sp-6)",
        minHeight: 280,
      }}
    >
      {/* Decoration here, not a loader: hidden so it is not announced as
          "Loading". */}
      <div aria-hidden="true">
        <DotMatrix size={28} tone="ghost" />
      </div>
      <div
        style={{
          marginTop: "var(--sp-4)",
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-sm)",
          color: "var(--text-ghost)",
          lineHeight: 1.3,
        }}
      >
        {headline}
      </div>
      {subline && (
        <div
          style={{
            fontFamily: "var(--font-pixel-grid)",
            fontSize: "var(--text-xs)",
            color: "var(--text-ghost)",
            lineHeight: 1.4,
            textAlign: "center",
          }}
        >
          {subline}
        </div>
      )}
      {action && <div style={{ marginTop: "var(--sp-2)" }}>{action}</div>}
    </div>
  );
}

/**
 * Rendering the keystroke in the default "start" subline as <kbd> tags.
 * Use this when the caller wants the stock copy. Kept as a named export
 * so it's easy to import both pieces together.
 */
export function StartHintSubline() {
  // The user's own shortcut, not the default one.
  const hotkey = useSettingsStore((s) => s.settings.hotkey);
  const toggle = useSettingsStore((s) => s.settings.recordingMode) === "toggle";
  const keys = (hotkey || "Ctrl+Shift+Space").split("+").filter(Boolean);
  return (
    <span>
      {toggle ? "Press " : "Hold "}
      {keys.map((key, i) => (
        <span key={`${key}-${i}`}>
          {i > 0 && " + "}
          <Kbd>{key}</Kbd>
        </span>
      ))}{" "}
      {/* Toggle mode records until the second press. */}
      {toggle ? "in any app to start dictating, and again to paste" : "in any app to start dictating"}
    </span>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: "0 6px",
        height: 18,
        marginInline: 2,
        background: "var(--bg-elevated)",
        border: "1px solid var(--border-subtle)",
        borderRadius: "var(--radius-micro)",
        fontFamily: "var(--font-pixel-square)",
        fontSize: "var(--text-2xs)",
        lineHeight: 1.2,
        color: "var(--text-secondary)",
      }}
    >
      {children}
    </kbd>
  );
}
