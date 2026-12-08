import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";

/**
 * Keyboard behaviour for PoPo's popover dropdowns (Select, MultiSelect,
 * AppPicker, the History filters), after the ARIA listbox pattern:
 *
 *   - Opening moves focus into the list: to the selected item, or the
 *     first. A search field inside that takes focus itself (autoFocus)
 *     keeps it.
 *   - ArrowDown / ArrowUp move between items, Home / End jump to the
 *     ends. From the search field, ArrowDown enters the list; ArrowUp on
 *     the first item goes back to it.
 *   - ArrowDown on the closed trigger opens it.
 *   - Closing (Escape, a pick, a click outside) returns focus to the
 *     trigger when it was in the list, so it is not dropped on the page.
 *
 * Escape and click-outside stay with each component, as before.
 */
export function useDropdownKeyboard({
  open,
  setOpen,
  triggerRef,
  popoverRef,
  arrows = true,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  triggerRef: RefObject<HTMLElement | null>;
  popoverRef: RefObject<HTMLElement | null>;
  /** False for popovers that are not a single list (a calendar). */
  arrows?: boolean;
}) {
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      const frame = requestAnimationFrame(() => {
        const popover = popoverRef.current;
        if (!popover || popover.contains(document.activeElement)) return;
        const list = items(popover);
        const selected = list.find((el) => el.getAttribute("aria-selected") === "true");
        (selected ?? list[0])?.focus();
      });
      return () => cancelAnimationFrame(frame);
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const active = document.activeElement;
    const inPopover = popoverRef.current?.contains(active) ?? false;
    if (inPopover || active === document.body || active === null) {
      triggerRef.current?.focus();
    }
  }, [open, popoverRef, triggerRef]);

  const onPopoverKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!arrows) return;
    const popover = popoverRef.current;
    if (!popover) return;
    const list = items(popover);
    if (list.length === 0) return;
    const active = document.activeElement as HTMLElement | null;
    const index = active ? list.indexOf(active) : -1;
    const search = popover.querySelector<HTMLInputElement>("input");
    let next: HTMLElement | undefined;
    switch (event.key) {
      case "ArrowDown":
        next = index < 0 ? list[0] : list[(index + 1) % list.length];
        break;
      case "ArrowUp":
        if (index === 0 && search) next = search;
        else next = index < 0 ? list[list.length - 1] : list[(index - 1 + list.length) % list.length];
        break;
      case "Home":
        if (index < 0) return; // keep Home for the caret in the search field
        next = list[0];
        break;
      case "End":
        if (index < 0) return;
        next = list[list.length - 1];
        break;
      default:
        return;
    }
    event.preventDefault();
    next?.focus();
  };

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!open && event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
    }
  };

  return { onPopoverKeyDown, onTriggerKeyDown };
}

/** The options of a popover, in order. Only options: the search field,
 *  Refresh and Add around a list are reached with Tab, not the arrows. */
function items(popover: HTMLElement): HTMLElement[] {
  return Array.from(
    popover.querySelectorAll<HTMLElement>('[role="option"]'),
  ).filter(
    (el, i, all) =>
      all.indexOf(el) === i &&
      !(el as HTMLButtonElement).disabled &&
      el.getAttribute("aria-disabled") !== "true" &&
      el.getClientRects().length > 0,
  );
}
