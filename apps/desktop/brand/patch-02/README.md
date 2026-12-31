# Patch 02 · Windows desktop handoff

Current icons: `patch-mark.png` (the symbol with no tile, from `render-mark.mjs`) for the app, and `patch-sidebar.svg` for the tray. `node scripts/gen-icons.mjs` builds them. The tile files below (`patch-icon-large.png`, `patch.ico`) are no longer used.

This folder is a handoff, not a live resource directory. No icon has been installed. Use these files rather than the older metallic sidebar preview.

- [patch-icon-large.png](patch-icon-large.png): 1024×1024 metallic Windows tile. The symbol already fills 72% of the width. Do not add another tile or more padding. Use this master for external PNGs and MSIX sizes.
- [patch.ico](patch.ico): Windows multi-size icon from that master, with 16, 20, 24, 30, 32, 36, 40, 48, 64 and 256 px frames.
- [patch-sidebar.svg](patch-sidebar.svg): transparent, square, flat `#9A978C` (`--text-secondary`). Render at **30×30 CSS px** on the sidebar; no metal, tile or shadow.

## Integration notes for the desktop agent

1. Update `scripts/gen-icons.mjs` before regenerating `apps/desktop/src-tauri/icons/`, including `icon.ico` and `msix/`. The old generator draws the previous pixel logo and also writes `apps/desktop/public/popo-mark.svg`; avoid overwriting the new in-app mark. Review installer assets separately if included in scope.
2. For the in-app logo, use the square SVG in `apps/desktop/src/components/layout/PopoMark.tsx`. The current PNG fallback and 30:22 tight aspect belong to the old mark. Use `size={30}` in `Sidebar.tsx` and the matching rail in `components/first-run/FirstRunOverlay.tsx`. Keep the 18 px tray example in `FinishStep.tsx` small. Preserve the rail spacing and drag region.
3. Compare the result with the [Settings screenshot](../../../../docs/assets/logo-studies/patch-metal/patch-windows-flat.png) and [Windows size comparison](../../../../docs/assets/logo-studies/patch-metal/taskbar.png). Use the larger row. The artwork source is in `docs/assets/logo-studies/patch-metal/`.
