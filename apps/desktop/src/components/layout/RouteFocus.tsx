import { useEffect, useRef } from "react";
import { Outlet, useLocation } from "react-router-dom";

/**
 * RouteFocus — what a page change means to assistive technology.
 *
 * Client-side navigation resets nothing, so after a click in the sidebar a
 * screen reader would say nothing and Tab would carry on from the sidebar.
 * On every page change this names the page in `document.title` (2.4.2)
 * and moves focus to the page's <h1> (2.4.3), which a screen reader reads
 * out and from which Tab enters the page. The first page shown keeps
 * focus where it is: nothing was navigated yet.
 *
 * A layout route around the pages, so AppShell stays as it is.
 */
export default function RouteFocus() {
  const { pathname } = useLocation();
  // The page last handled. Survives StrictMode's double effect run, so
  // the first page is never mistaken for a navigation.
  const shown = useRef<string | null>(null);

  useEffect(() => {
    const heading = document.querySelector<HTMLElement>("main h1");
    const page = heading?.textContent?.trim();
    document.title = page ? `${page} · PoPo` : "PoPo";

    const first = shown.current === null;
    const same = shown.current === pathname;
    shown.current = pathname;
    if (first || same || !heading) return;
    heading.setAttribute("tabindex", "-1");
    heading.focus({ preventScroll: true });
  }, [pathname]);

  return <Outlet />;
}
