# Patch 02 · Windows desktop handoff

Current icons: `patch-mark.png` (the symbol with no tile, from `render-mark.mjs`) for the app, and `patch-sidebar.svg` for the tray. `node scripts/gen-icons.mjs` builds them. The tile files below (`patch-icon-large.png`, `patch.ico`) are no longer used.

- [patch-sidebar.svg](patch-sidebar.svg): transparent, square, flat `#9A978C` (`--text-secondary`). In the app it is `components/layout/PopoMark.tsx`, at 30×30 CSS px in the sidebar.
