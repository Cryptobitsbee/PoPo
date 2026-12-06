# icons/

PoPo's icons for everything outside the app: `popo.exe`, the taskbar and tray, Start menu and desktop shortcuts, Settings → Apps, PoPo Setup and PoPo Uninstall (`icon.ico`), and the Microsoft Store package (`msix/`).

All of them are generated. Do not edit them by hand:

```sh
node scripts/gen-icons.mjs
```

The script draws the mark from its grid in `apps/setup/src/logo.rs` on a dark tile with depth (a lighter top, a soft sheen and a faint top rim, after Zed's app icon). Sizes of 40 px and below draw the letters solid, without the echo dots, so the mark stays readable at taskbar size. Rebuild the app afterwards; Tauri embeds the icons at build time.

| File | Used by |
| --- | --- |
| `icon.ico` (16 to 256 px) | `popo.exe`, the tray, the NSIS installer, `apps/setup` (PoPo Setup and PoPo Uninstall) |
| `32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.png` | `bundle.icon` in `tauri.conf.json` |
| `msix/<size>.png` | `scripts/build-msix.ps1`: Store tiles, StoreLogo and the taskbar target sizes |

The same script also writes the Partner Center logo (`docs/assets/store/logo-300.png`), the icon on the Google sign-in page (`assets/oauth/popo-icon.svg`) and the bare mark used inside the app (`apps/desktop/public/popo-mark.svg`).
