import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef, type ReactNode } from "react";

/**
 * Modal — shared modal primitive.
 *
 * Per brief §3 Modes "Mode Editor Modal":
 *   Backdrop: bg rgba(8,8,8,0.82), blur(6px)
 *   Panel: bg --bg-surface, border 1px --border-subtle, radius --radius-card
 *   Width default 520px · max-height 90vh · padding --sp-8
 *   Entrance: scale 0.98→1 + opacity 0→1, 200ms ease-out; exit to 0.99
 *   in 150ms (a large surface scales less than a menu, and leaves faster)
 *
 * Rendered via React Portal into document.body so it escapes any
 * overflow:hidden ancestor (AppShell has overflow:hidden on main).
 *
 * Closes on:
 *   - Escape key (always)
 *   - Backdrop click (configurable; default on)
 *
 * Focus: while open, the app behind is `inert` (no Tab, no clicks, hidden
 * from screen readers), focus moves into the panel unless a child already
 * took it with autoFocus, Tab cycles inside it, and on close focus returns
 * to the control that opened it.
 *
 * Note: ModeEditor is a brief-authored exception to impeccable's
 * "no modal-first" rule (logged in DESIGN_SYSTEM §12.3). Use Modal
 * sparingly — most surfaces should prefer inline progressive UI.
 */

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  closeOnBackdrop?: boolean;
  /** aria-label for the panel itself (for screen readers). */
  label?: string;
  /**
   * Actions pinned below the scrolling body (Save, Cancel), so a long
   * form never hides them past the bottom edge.
   */
  footer?: ReactNode;
}

/** Modals open now; the app stays inert until the last one closes. */
let openModals = 0;

export default function Modal({
  open,
  onClose,
  children,
  width = 520,
  closeOnBackdrop = true,
  label,
  footer,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);

  // The element focused before opening, read while rendering the open:
  // a child's autoFocus moves focus during the commit, before any effect
  // here could read it.
  const openerRef = useRef<HTMLElement | null>(null);
  const renderedOpen = useRef(false);
  if (open && !renderedOpen.current && typeof document !== "undefined") {
    openerRef.current = document.activeElement as HTMLElement | null;
  }
  renderedOpen.current = open;

  // Escape closes (always, regardless of closeOnBackdrop); Tab stays in
  // the panel.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const items = focusableIn(panel);
      if (items.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !panel.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !panel.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // The app behind goes inert while the panel is open; focus moves in
  // and, on close, back to where it was.
  useEffect(() => {
    if (!open) return;
    const opener = openerRef.current;
    const app = document.getElementById("root");
    openModals += 1;
    app?.setAttribute("inert", "");
    // After mount, so a child's autoFocus wins.
    const frame = requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (panel && !panel.contains(document.activeElement)) {
        (focusableIn(panel)[0] ?? panel).focus();
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      openModals -= 1;
      if (openModals === 0) app?.removeAttribute("inert");
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { duration: 0.2, ease: [0.25, 1, 0.5, 1] } }}
          exit={{ opacity: 0, transition: { duration: 0.15, ease: [0.25, 1, 0.5, 1] } }}
          onClick={closeOnBackdrop ? onClose : undefined}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(8, 8, 8, 0.82)",
            backdropFilter: "blur(6px)",
            WebkitBackdropFilter: "blur(6px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            zIndex: 100,
          }}
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={label}
            tabIndex={-1}
            initial={{ scale: 0.98, opacity: 0 }}
            animate={{
              scale: 1,
              opacity: 1,
              transition: { duration: 0.2, ease: [0.16, 1, 0.3, 1] },
            }}
            exit={{
              scale: 0.99,
              opacity: 0,
              transition: { duration: 0.15, ease: [0.16, 1, 0.3, 1] },
            }}
            onClick={(e) => e.stopPropagation()}
            style={{
              width,
              maxWidth: "100%",
              maxHeight: "90vh",
              padding: footer ? 0 : "var(--sp-8)",
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-card)",
              display: "flex",
              flexDirection: "column",
              overflow: footer ? "hidden" : "auto",
              // Scrolling past the end of a long form must not scroll the
              // page behind.
              overscrollBehavior: "contain",
            }}
          >
            {footer ? (
              <>
                <div
                  style={{
                    flex: "1 1 auto",
                    minHeight: 0,
                    overflowY: "auto",
                    overscrollBehavior: "contain",
                    padding: "var(--sp-8) var(--sp-8) var(--sp-6)",
                  }}
                >
                  {children}
                </div>
                <div
                  style={{
                    flexShrink: 0,
                    display: "flex",
                    justifyContent: "flex-end",
                    gap: "var(--sp-3)",
                    padding: "var(--sp-4) var(--sp-8)",
                    borderTop: "1px solid var(--border-faint)",
                  }}
                >
                  {footer}
                </div>
              </>
            ) : (
              children
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/** Tabbable elements inside `root`, in tab order. */
function focusableIn(root: HTMLElement): HTMLElement[] {
  const selector = [
    "a[href]",
    "button:not([disabled])",
    "input:not([disabled]):not([type=hidden])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    "[tabindex]:not([tabindex='-1'])",
  ].join(",");
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.getClientRects().length > 0 && !el.closest("[inert]"),
  );
}
