# icons/

PoPo's icons for everything outside the app: `popo.exe`, the taskbar and tray, Start menu and desktop shortcuts, Settings → Apps, PoPo Setup and PoPo Uninstall (`icon.ico`), and the Microsoft Store package (`msix/`).

All of them are generated. Do not edit them by hand:

```sh
node scripts/gen-icons.mjs
```

The app icon is the silver "patch" mark with no tile behind it (`apps/desktop/brand/patch-02/patch-mark.png`); the tray uses the flat mark (`tray.png`). Rebuild the app afterwards; Tauri embeds the icons at build time.

| File | Used by |
| --- | --- |
| `icon.ico` (16 to 256 px) | `popo.exe`, the tray, the NSIS installer, `apps/setup` (PoPo Setup and PoPo Uninstall) |
| `32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.ico` | `bundle.icon` in `tauri.conf.json` |
| `msix/<size>.png` | `scripts/build-msix.ps1`: Store tiles, StoreLogo and the taskbar target sizes |

The same script also writes the Partner Center logo (`docs/assets/store/logo-300.png`).
