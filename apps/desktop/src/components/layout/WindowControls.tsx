import { useState, type ComponentType } from "react";
import { X, Minus, type IconProps } from "@phosphor-icons/react";

/**
 * WindowControls — minimize and close for the frameless main window. PoPo
 * is a small tool, so the window does not maximize (`maximizable: false`
 * in tauri.conf.json also covers double-clicking the drag region).
 *
 *   Minimize → standard window minimize.
 *   Close    → HIDES the window (tray keeps the app alive). Right-click
 *              tray → Quit is the only way to fully exit popo.
 *
 * Drag-region opt-out: each button sets data-tauri-drag-region="false" so
 * mousedown on a button click-triggers it rather than dragging the window.
 *
 * Z-index 200 (Session 56): explicitly above Modal's backdrop (zIndex
 * 100). Without this, opening a Mode editor / Snippet editor / GCP
 * wizard / etc. would hide the controls behind the backdrop, and the
 * user couldn't minimize/close the app while a modal was open.
 * Window controls are SYSTEM-LEVEL affordances; they should always be
 * accessible regardless of what content layer is in front.
 */

export default function WindowControls() {
  return (
    <div
      style={{
        position: "absolute",
        top: 8,
        right: 12,
        display: "flex",
        gap: 2,
        // Above Modal's backdrop (z-index 100) so controls are
        // always reachable. Session 56.
        zIndex: 200,
      }}
    >
      <WindowButton label="Minimize" icon={Minus} onClick={handleMinimize} />
      <WindowButton label="Close" icon={X} onClick={handleHide} />
    </div>
  );
}

interface WindowButtonProps {
  label: string;
  icon: ComponentType<IconProps>;
  onClick: () => void | Promise<void>;
}

function WindowButton({ label, icon: Icon, onClick }: WindowButtonProps) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      // Explicit drag opt-out so mousedown doesn't start a drag.
      data-tauri-drag-region="false"
      style={{
        width: 24,
        height: 24,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 0,
        background: hovered ? "var(--bg-elevated)" : "transparent",
        border: "none",
        borderRadius: "var(--radius-micro)",
        cursor: "pointer",
        transition: "background-color 120ms ease",
      }}
    >
      <Icon
        size={12}
        weight="regular"
        // Session 55 hierarchy: secondary at rest, primary on hover.
        color={hovered ? "var(--text-primary)" : "var(--text-secondary)"}
        style={{ transition: "color 120ms ease" }}
      />
    </button>
  );
}

async function handleMinimize() {
  try {
    const { getCurrentWebviewWindow } =
      await import("@tauri-apps/api/webviewWindow");
    await getCurrentWebviewWindow().minimize();
  } catch {
    // Outside Tauri context — silently ignore.
  }
}

async function handleHide() {
  try {
    const { getCurrentWebviewWindow } =
      await import("@tauri-apps/api/webviewWindow");
    await getCurrentWebviewWindow().hide();
  } catch {
    // Outside Tauri context — silently ignore.
  }
}
