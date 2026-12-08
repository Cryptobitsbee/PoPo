import { useState, type MouseEvent } from "react";
import { AnimatePresence } from "framer-motion";
import { Outlet } from "react-router-dom";
import Sidebar from "./Sidebar";
import WindowControls from "./WindowControls";
import { useAuth } from "../../hooks/useAuth";
import { useSessionSave } from "../../hooks/useSessionSave";
import { useHistorySync } from "../../hooks/useHistorySync";
import { useModesSync } from "../../hooks/useModesSync";
import { useSettingsSync } from "../../hooks/useSettingsSync";
import { useAppIconsSync } from "../../hooks/useAppIconsSync";
import { useSnippetsSync } from "../../hooks/useSnippetsSync";
import { useDictionarySync } from "../../hooks/useDictionarySync";
import { useSnippetUsageEvents } from "../../hooks/useSnippetUsageEvents";
import { useApplySettingsToRust } from "../../hooks/useApplySettingsToRust";
import { useAudioUpload } from "../../hooks/useAudioUpload";
import { useCrossWebviewSync } from "../../hooks/useCrossWebviewSync";
import FirstRunOverlay, {
  shouldShowFirstRun,
} from "../first-run/FirstRunOverlay";

/**
 * AppShell — the frameless main-window layout.
 *
 * Layout:
 *   [64px sidebar --bg-void] | [40px top strip --bg-void          ]
 *                            | [content panel --bg-base           ]
 *   The sidebar colour wraps the left and top of the content, which
 *   sits in a panel with a hairline on its top and left edges and a
 *   rounded top-left corner, so the two areas never blend together.
 *   The top strip is the drag region and holds the window controls.
 *
 * Children rendered via react-router <Outlet /> using nested routing
 * (see App.tsx). Each route's component becomes the page content.
 *
 * Page transitions: INTENTIONALLY NONE. Session 30 polish: a page-level
 * fade + stagger combined with in-page staggered components (SessionRow,
 * StatCard, etc.) produced a perceived "flash then re-animate" lag. Desktop
 * apps in popo's reference set (Linear, Figma, VS Code) all swap pages
 * instantly. We do the same here and let each page's own component motion
 * carry the feel of arrival.
 *
 * Visible only on main-window routes. The pill route is NOT wrapped in
 * AppShell — see App.tsx for the routing structure.
 */

export default function AppShell() {
  // First-run overlay visibility. Read once at mount; the effect below
  // flips it off when either the user dismisses it or another tab
  // sets the localStorage flag. Shown above the entire AppShell when
  // this is the user's first launch post-install.
  const [showFirstRun, setShowFirstRun] = useState<boolean>(() =>
    shouldShowFirstRun(),
  );

  // Install the Firebase auth state listener once per main-window
  // lifetime. Subsequent renders are cheap (hook is idempotent).
  useAuth();

  // Save every successful dictation to Firestore (if signed in) and
  // immediately prepend it to the in-memory historyStore.
  useSessionSave();

  // Subscribe to Firestore sessions in real-time. Fires when the user
  // signs in, populating History with all past dictations.
  useHistorySync();

  // On sign-in, reconcile local modes with Firestore: push seeds if
  // remote is empty, otherwise replace local with remote.
  useModesSync();

  // On sign-in, reconcile local Settings (non-GCP) with Firestore.
  useSettingsSync();

  // On sign-in, subscribe to the deduped app-icons collection so every
  // machine sees icons for apps the user has dictated into from any
  // device (see appIconsStore).
  useAppIconsSync();

  // On sign-in, subscribe to Snippets + Dictionary so the user's
  // text-expansion shortcuts and speech vocabulary hints follow them
  // across devices.
  useSnippetsSync();
  useDictionarySync();

  // Listen for Rust's `snippets:expanded` event and bump usageCount.
  useSnippetUsageEvents();

  // Push hotkey + mic selection from the settings store to the Rust
  // core (global-shortcut registration + cpal device pick).
  useApplySettingsToRust();

  // Upload audio to Firebase Storage when storeAudio is on + signed in.
  useAudioUpload();

  // Stay in sync with other Tauri webviews (the Quick switcher window
  // mutates settings + modes too). Without this, picking a mode in the
  // switcher would update the switcher's own JS store + localStorage
  // + Firestore, but the main window's Settings page would keep
  // displaying the old default until the next page reload. Symmetric
  // listener lives in QuickSwitcherPage. See `lib/cross-webview-sync.ts`
  // for the IPC-based bridge.
  useCrossWebviewSync();

  // While the setup assistant covers the window, everything behind it
  // leaves the tab order and the accessibility tree (`inert`). React 18
  // passes the attribute through as a string.
  const behindSetup = (showFirstRun ? { inert: "" } : {}) as object;

  return (
    <div
      style={{
        display: "flex",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        position: "relative", // anchors the window controls
        background: "var(--bg-void)", // absorbs the sidebar bg behind everything
      }}
    >
      {/* First stop for Tab: past the eight sidebar links to the page
          (WCAG 2.4.1). Hidden until it has keyboard focus. */}
      <a
        {...behindSetup}
        href="#main"
        className="popo-skip-link"
        onClick={skipToContent}
      >
        Skip to content
      </a>

      <div {...behindSetup} style={{ display: "flex", flexShrink: 0 }}>
        <Sidebar />
      </div>

      <div
        {...behindSetup}
        style={{
          flex: 1,
          position: "relative",
          overflow: "hidden",
          height: "100%",
        }}
      >
        {/*
          Drag region: the 40px top strip above the content panel. The
          window controls (rendered last, at the root) sit above it.
        */}
        <div
          data-tauri-drag-region
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: 40,
            zIndex: 5,
          }}
          aria-hidden
        />

        {/* Content panel: flush with the right and bottom window edges.
            The page's landmark, so the window controls stay outside it. */}
        <main
          id="main"
          tabIndex={-1}
          style={{
            position: "absolute",
            top: 40,
            left: 0,
            right: 0,
            bottom: 0,
            background: "var(--bg-base)",
            borderTop: "1px solid var(--border-subtle)",
            borderLeft: "1px solid var(--border-subtle)",
            borderTopLeftRadius: "var(--radius-card)",
            overflow: "hidden",
            outline: "none",
          }}
        >
          {/* Page scroll container. Instant page swap, see top-of-file note. */}
          <div style={{ position: "absolute", inset: 0, overflow: "auto" }}>
            <Outlet />
          </div>
        </main>
      </div>

      {/* Window controls (z-index 200). While the setup assistant is open
          it draws them itself, inside its dialog and focus trap. */}
      {!showFirstRun && <WindowControls />}

      {/* First-run setup assistant — covers the entire main window on
          fresh installs. Dismissed by Skip setup or Finish. */}
      <AnimatePresence>
        {showFirstRun && (
          <FirstRunOverlay
            key="first-run"
            onDismiss={() => setShowFirstRun(false)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

/** Moves focus to the page heading (or the page itself) without changing the URL. */
function skipToContent(event: MouseEvent<HTMLAnchorElement>) {
  event.preventDefault();
  const main = document.getElementById("main");
  const heading = main?.querySelector<HTMLElement>("h1");
  if (heading) {
    heading.setAttribute("tabindex", "-1");
    heading.focus();
  } else {
    main?.focus();
  }
}
