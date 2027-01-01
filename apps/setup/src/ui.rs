// ui.rs — the Setup window.
//
// One small borderless window in PoPo's dark palette: the PoPo mark
// drawn as vectors, a status line and a thin progress
// bar, like the setup windows of current desktop apps. Drawn with
// Direct2D and DirectWrite, so it is sharp at any DPI, and it keeps
// Windows' rounded corners and shadow.
//
// Motion, all of it tied to state:
//   - the mark settles into place when the window opens;
//   - while installing, its small square blinks like a typing cursor;
//   - the bar eases toward an estimate (silent NSIS reports no progress)
//     and fills when the installer exits.
// With "Animation effects" off in Windows, the mark is static and the
// bar updates without easing.
//
// The window closes by itself after a successful install. NSIS starts
// PoPo (/R). On failure it shows what happened with Try again and Close.
//
// The same window is PoPo Uninstall (Mode::Uninstall, uninstall.rs): it
// asks whether to keep the user's PoPo data on this PC, then removes PoPo
// with a status line and bar, and closes once it is done.

use std::cell::RefCell;
use std::sync::atomic::{AtomicI32, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use windows::core::{w, Result, HSTRING, PCWSTR};
use windows::Foundation::Numerics::Matrix3x2;
use windows::Win32::Foundation::{
    CloseHandle, GetLastError, BOOL, COLORREF, ERROR_ALREADY_EXISTS, HANDLE, HINSTANCE, HWND,
    LPARAM, LRESULT, POINT, RECT, WPARAM,
};
use windows::Win32::Graphics::Direct2D::Common::{
    D2D1_ALPHA_MODE_IGNORE, D2D1_COLOR_F, D2D1_FIGURE_BEGIN_FILLED, D2D1_FIGURE_END_CLOSED,
    D2D1_PIXEL_FORMAT, D2D_POINT_2F, D2D_RECT_F, D2D_SIZE_U,
};
use windows::Win32::Graphics::Direct2D::{
    D2D1CreateFactory, ID2D1Factory, ID2D1HwndRenderTarget, ID2D1PathGeometry,
    ID2D1SolidColorBrush, ID2D1StrokeStyle, D2D1_DRAW_TEXT_OPTIONS_NONE, D2D1_ELLIPSE,
    D2D1_FACTORY_TYPE_SINGLE_THREADED, D2D1_FEATURE_LEVEL_DEFAULT,
    D2D1_HWND_RENDER_TARGET_PROPERTIES, D2D1_PRESENT_OPTIONS_NONE, D2D1_QUADRATIC_BEZIER_SEGMENT,
    D2D1_RENDER_TARGET_PROPERTIES, D2D1_RENDER_TARGET_TYPE_DEFAULT, D2D1_RENDER_TARGET_USAGE_NONE,
    D2D1_ROUNDED_RECT,
};
use windows::Win32::Graphics::DirectWrite::{
    DWriteCreateFactory, IDWriteFactory, IDWriteFontCollection, IDWriteTextFormat,
    DWRITE_FACTORY_TYPE_SHARED, DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL,
    DWRITE_FONT_WEIGHT, DWRITE_FONT_WEIGHT_NORMAL, DWRITE_FONT_WEIGHT_SEMI_BOLD,
    DWRITE_MEASURING_MODE_NATURAL, DWRITE_PARAGRAPH_ALIGNMENT_CENTER,
    DWRITE_PARAGRAPH_ALIGNMENT_NEAR, DWRITE_TEXT_ALIGNMENT, DWRITE_TEXT_ALIGNMENT_CENTER,
    DWRITE_TEXT_ALIGNMENT_LEADING, DWRITE_WORD_WRAPPING_WRAP,
};
use windows::Win32::Graphics::Dwm::{
    DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMWA_BORDER_COLOR,
    DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
};
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::Graphics::Gdi::{
    BeginPaint, EndPaint, GetMonitorInfoW, InvalidateRect, MonitorFromPoint, ScreenToClient,
    MONITORINFO, MONITOR_DEFAULTTOPRIMARY, PAINTSTRUCT,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::CreateMutexW;
use windows::Win32::UI::Controls::{MARGINS, WM_MOUSELEAVE};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, ReleaseCapture, SetCapture, TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT,
    VK_ESCAPE, VK_LEFT, VK_RETURN, VK_RIGHT, VK_SHIFT, VK_SPACE, VK_TAB,
};
use windows::Win32::UI::Shell::{
    ITaskbarList3, TaskbarList, TBPF_ERROR, TBPF_NOPROGRESS, TBPF_NORMAL,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowW, GetClientRect,
    GetCursorPos, GetMessageW, KillTimer, LoadCursorW, LoadIconW, MessageBoxW, PostMessageW,
    PostQuitMessage, RegisterClassExW, RegisterWindowMessageW, SetForegroundWindow, SetTimer,
    SetWindowPos, SetWindowTextW, ShowWindow, SystemParametersInfoW, TranslateMessage, CS_HREDRAW,
    CS_VREDRAW, HTCAPTION, HTCLIENT, IDC_ARROW, MB_ICONINFORMATION, MB_OK, MSG,
    SPI_GETCLIENTAREAANIMATION, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    SWP_NOZORDER, SW_RESTORE, SW_SHOW, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, WA_INACTIVE,
    WINDOW_EX_STYLE, WM_ACTIVATE, WM_APP, WM_CLOSE, WM_CREATE, WM_DESTROY, WM_DPICHANGED,
    WM_KEYDOWN, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_NCCALCSIZE, WM_NCHITTEST, WM_PAINT,
    WM_SIZE, WM_TIMER, WNDCLASSEXW, WS_CAPTION, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU,
};

use crate::install::{self, Failure};
use crate::uninstall;

// ── Layout (device-independent pixels) ──────────────────────────────
const WIDTH: f32 = 440.0;
const HEIGHT: f32 = 320.0;
/// Side of the mark: larger in Setup, smaller in Uninstall, where the
/// question and the choice need the room.
const MARK: f32 = 92.0;
const UNINSTALL_MARK: f32 = 68.0;
const STATUS_TOP: f32 = 212.0;
/// Centres the mark in the space above the status line.
const LOGO_TOP: f32 = (STATUS_TOP - 24.0 - MARK) / 2.0 + 12.0;
/// Uninstall: the mark above the question (and a failure), and its place
/// while removing, where it sits like Setup's, centred above the status.
/// It glides between the two when the phase changes.
const UNINSTALL_LOGO_TOP: f32 = 34.0;
const UNINSTALL_PROGRESS_LOGO_TOP: f32 = 58.0;
/// Uninstall layout, below the smaller mark.
const U_TITLE_TOP: f32 = 128.0;
const U_STATUS_TOP: f32 = 186.0;
const CHECK_LEFT: f32 = 66.0;
const CHECK_TOP: f32 = 192.0;
const CHECK_SIZE: f32 = 16.0;
const BAR_INSET: f32 = 44.0;
const BAR_TOP: f32 = HEIGHT - 42.0;
const BAR_HEIGHT: f32 = 3.0;
const BUTTON_W: f32 = 116.0;
const BUTTON_H: f32 = 32.0;
const BUTTON_GAP: f32 = 8.0;
const BUTTON_TOP: f32 = HEIGHT - 58.0;

// ── Palette: PoPo's design tokens (apps/desktop/src/styles/globals.css)
const BG: (u8, u8, u8) = (0x0d, 0x0d, 0x0d); // --bg-base
const INK: (u8, u8, u8) = (0xed, 0xeb, 0xe6); // --text-primary
const SECONDARY: (u8, u8, u8) = (0x9a, 0x97, 0x8c); // --text-secondary
const TRACK: (u8, u8, u8) = (0x22, 0x22, 0x22); // --bg-high
const BUTTON_FILL: (u8, u8, u8) = (0x22, 0x22, 0x22); // --bg-high
const BUTTON_EDGE: (u8, u8, u8) = (0x3d, 0x3a, 0x36); // --border-strong
const BUTTON_EDGE_HOVER: (u8, u8, u8) = (0x62, 0x60, 0x5a); // --border-control
const WINDOW_EDGE: COLORREF = COLORREF(0x0027_2a2c); // --border-default as 0x00BBGGRR

// ── Timing ──────────────────────────────────────────────────────────
const INTRO_FADE: f32 = 0.45; // seconds for the mark to settle
const INTRO_TOTAL: f32 = 1.0;
const BLINK_PERIOD: f32 = 1.1;
const FILL_DURATION: f32 = 0.35;
const HOLD_AFTER_FRESH: f32 = 0.9;
const HOLD_AFTER_UPDATE: f32 = 2.2;
const HOLD_AFTER_UNINSTALL: f32 = 2.6;
const FRAME_MS: u32 = 16;
/// Enter, Space and clicks on the buttons do nothing for this long after
/// the window opens, and Enter and Space for this long after it comes to
/// the front, so a key or click meant for another window cannot start
/// the uninstall.
const INPUT_GUARD: Duration = Duration::from_millis(600);

const CLASS_NAME: PCWSTR = w!("PoPoSetupWindow");
const WM_APP_INSTALLED: u32 = WM_APP + 1;
const TIMER_ID: usize = 1;

/// Process exit code: 0 after a successful install or uninstall.
pub static EXIT_CODE: AtomicI32 = AtomicI32::new(1);

/// The shell's "TaskbarButtonCreated" message, registered at startup. Kept
/// outside App so the window procedure can match it without borrowing.
static TASKBAR_CREATED: AtomicU32 = AtomicU32::new(0);

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Demo {
    Succeed,
    Fail,
}

/// What the window does.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Install,
    Uninstall,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Button {
    Retry,
    Close,
    /// Uninstall's checkbox: also remove the user's data.
    RemoveData,
    Uninstall,
    Cancel,
}

enum Phase {
    /// Uninstall only: the question, before anything changes.
    Confirm,
    /// Installing, or removing in Uninstall.
    Installing {
        since: Instant,
    },
    Finishing {
        since: Instant,
        from: f32,
    },
    Failed {
        title: String,
        detail: String,
    },
}

/// The worker's result: Ok, or the failure's title and detail.
type Outcome = Arc<Mutex<Option<std::result::Result<(), (String, String)>>>>;

struct Fonts {
    status: IDWriteTextFormat,
    title: IDWriteTextFormat,
    detail: IDWriteTextFormat,
    button: IDWriteTextFormat,
    label: IDWriteTextFormat,
    hint: IDWriteTextFormat,
}

struct App {
    hwnd: HWND,
    factory: ID2D1Factory,
    /// The mark's body, built once.
    mark: ID2D1PathGeometry,
    fonts: Fonts,
    target: Option<ID2D1HwndRenderTarget>,
    brush: Option<ID2D1SolidColorBrush>,
    dpi: u32,
    opened: Instant,
    /// Enter and Space press buttons only from this moment (INPUT_GUARD).
    keys_armed_at: Instant,
    last_frame: Instant,
    reduce_motion: bool,
    mode: Mode,
    phase: Phase,
    progress: f32,
    /// Current top of the mark; moves towards logo_target().
    logo_top: f32,
    /// Version of the PoPo already installed for this user, if any.
    previous: Option<String>,
    webview2_needed: bool,
    demo: Option<Demo>,
    /// Uninstall: also remove the user's PoPo data on this PC.
    remove_data: bool,
    outcome: Outcome,
    hover: Option<Button>,
    pressed: Option<Button>,
    focus: Button,
    show_focus: bool,
    tracking_mouse: bool,
    taskbar: Option<ITaskbarList3>,
    timer_running: bool,
}

thread_local! {
    static APP: RefCell<Option<App>> = const { RefCell::new(None) };
}

/// Holds the single-instance mutex for the life of the process.
pub struct InstanceGuard(#[allow(dead_code)] HANDLE);

/// Held by the one Setup or Uninstall allowed to change the installation,
/// for the life of the process.
pub struct OperationGuard(#[allow(dead_code)] HANDLE);

/// One lock for Setup and Uninstall together (`single_instance` only
/// stops a second copy of the same one), so an update cannot write files
/// while an uninstall deletes them. NSIS's own uninstall run during an
/// update (uninstall::pass_through) is part of that update and does not
/// take it. None when another one holds it: its window, if it has one, is
/// brought forward, and `interactive` also says why nothing else happens.
pub fn operation_lock(interactive: bool) -> Option<OperationGuard> {
    unsafe {
        let handle = CreateMutexW(None, true, w!("Local\\PoPoSetupOperation")).ok()?;
        if GetLastError() == ERROR_ALREADY_EXISTS {
            // Closed before the message box, so this process does not keep
            // the lock alive after its real holder exits.
            let _ = CloseHandle(handle);
            if let Ok(existing) = FindWindowW(CLASS_NAME, None) {
                let _ = ShowWindow(existing, SW_RESTORE);
                let _ = SetForegroundWindow(existing);
            }
            if interactive {
                show_message(
                    "Another PoPo Setup or Uninstall is running. Let it finish or close it, then try again.",
                );
            }
            return None;
        }
        Some(OperationGuard(handle))
    }
}

/// A plain message box, for the few cases where no window opens.
pub fn show_message(text: &str) {
    unsafe {
        let _ = MessageBoxW(
            HWND::default(),
            &HSTRING::from(text),
            w!("PoPo"),
            MB_OK | MB_ICONINFORMATION,
        );
    }
}

/// Returns None, after bringing the existing window forward, when Setup
/// is already running.
pub fn single_instance(mode: Mode) -> Option<InstanceGuard> {
    let name = match mode {
        Mode::Install => w!("Local\\PoPoSetupSingleInstance"),
        Mode::Uninstall => w!("Local\\PoPoUninstallSingleInstance"),
    };
    unsafe {
        let handle = CreateMutexW(None, true, name).ok()?;
        if GetLastError() == ERROR_ALREADY_EXISTS {
            if let Ok(existing) = FindWindowW(CLASS_NAME, None) {
                let _ = ShowWindow(existing, SW_RESTORE);
                let _ = SetForegroundWindow(existing);
            }
            return None;
        }
        Some(InstanceGuard(handle))
    }
}

/// Create the window, start the install (or ask about the uninstall) and
/// run until the window closes.
pub fn run(mode: Mode, demo: Option<Demo>) -> Result<()> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        TASKBAR_CREATED.store(
            RegisterWindowMessageW(w!("TaskbarButtonCreated")),
            Ordering::SeqCst,
        );
        let instance: HINSTANCE = GetModuleHandleW(None)?.into();

        let class = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(window_proc),
            hInstance: instance,
            // Resource 1 is the PoPo icon (build.rs).
            hIcon: LoadIconW(instance, PCWSTR(1 as _)).unwrap_or_default(),
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            lpszClassName: CLASS_NAME,
            ..Default::default()
        };
        RegisterClassExW(&class);

        // Open on the monitor the user is working on, at its scale.
        let mut cursor = POINT::default();
        let _ = GetCursorPos(&mut cursor);
        let monitor = MonitorFromPoint(cursor, MONITOR_DEFAULTTOPRIMARY);
        let (mut dpi_x, mut dpi_y) = (96u32, 96u32);
        let _ = GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let _ = GetMonitorInfoW(monitor, &mut info);
        let work = info.rcWork;
        let (w, h) = (to_px(WIDTH, dpi_x), to_px(HEIGHT, dpi_x));
        let x = work.left + ((work.right - work.left) - w) / 2;
        let y = work.top + ((work.bottom - work.top) - h) / 2;

        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            CLASS_NAME,
            match mode {
                Mode::Install => w!("PoPo Setup"),
                Mode::Uninstall => w!("Uninstall PoPo"),
            },
            // A caption style keeps DWM's shadow and rounded corners;
            // WM_NCCALCSIZE removes the visible frame.
            WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX,
            x,
            y,
            w,
            h,
            None,
            None,
            instance,
            None,
        )?;

        let factory: ID2D1Factory = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
        let dwrite: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?;
        let fonts = create_fonts(&dwrite)?;

        let corner = DWMWCP_ROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner as *const _ as _,
            std::mem::size_of_val(&corner) as u32,
        );
        let edge = WINDOW_EDGE;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            &edge as *const _ as _,
            std::mem::size_of_val(&edge) as u32,
        );
        let dark = BOOL(1);
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            &dark as *const _ as _,
            std::mem::size_of_val(&dark) as u32,
        );
        let margins = MARGINS {
            cxLeftWidth: 1,
            cxRightWidth: 1,
            cyTopHeight: 1,
            cyBottomHeight: 1,
        };
        let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);

        let now = Instant::now();
        let phase = match mode {
            Mode::Install => Phase::Installing { since: now },
            Mode::Uninstall if demo.is_none() && uninstall::install_dir().is_none() => {
                let (title, detail) = uninstall::Failure::NotInstalled.describe();
                Phase::Failed { title, detail }
            }
            Mode::Uninstall => Phase::Confirm,
        };
        let previous = match mode {
            Mode::Install => install::installed_version(),
            Mode::Uninstall => uninstall::installed_version(),
        };
        let app = App {
            hwnd,
            mark: mark_geometry(&factory)?,
            factory,
            fonts,
            target: None,
            brush: None,
            dpi: dpi_x,
            opened: now,
            keys_armed_at: now + INPUT_GUARD,
            last_frame: now,
            reduce_motion: !client_animations_enabled(),
            mode,
            phase,
            progress: 0.0,
            logo_top: 0.0,
            previous,
            webview2_needed: mode == Mode::Install && !install::webview2_installed(),
            demo,
            remove_data: false,
            outcome: Arc::new(Mutex::new(None)),
            hover: None,
            pressed: None,
            focus: match mode {
                Mode::Install => Button::Retry,
                Mode::Uninstall => Button::Uninstall,
            },
            show_focus: false,
            tracking_mouse: false,
            taskbar: None,
            timer_running: false,
        };
        APP.with(|slot| *slot.borrow_mut() = Some(app));
        with_app(|app| app.logo_top = app.logo_target());

        if let Some(title) = with_app(|app| app.title()) {
            update_title(hwnd, &title);
        }
        // Recalculate the frame now that the window procedure answers
        // WM_NCCALCSIZE with an empty frame, so no caption is drawn.
        let _ = SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
        let _ = ShowWindow(hwnd, SW_SHOW);
        let _ = SetForegroundWindow(hwnd);
        with_app(|app| {
            if matches!(app.phase, Phase::Installing { .. }) {
                app.start_install();
            }
            app.ensure_timer();
        });

        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
    Ok(())
}

fn with_app<R>(f: impl FnOnce(&mut App) -> R) -> Option<R> {
    APP.with(|slot| slot.borrow_mut().as_mut().map(f))
}

/// Things that re-enter the window procedure, run after the borrow ends.
enum Effect {
    None,
    Close,
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_CREATE => LRESULT(0),
        // The whole window is client area: no visible frame or caption.
        WM_NCCALCSIZE if wparam.0 != 0 => LRESULT(0),
        WM_NCHITTEST => {
            let mut point = POINT {
                x: (lparam.0 & 0xffff) as i16 as i32,
                y: ((lparam.0 >> 16) & 0xffff) as i16 as i32,
            };
            let _ = ScreenToClient(hwnd, &mut point);
            let over_button = with_app(|app| app.button_at(point)).flatten().is_some();
            // Drag the window from anywhere except the buttons.
            LRESULT(if over_button { HTCLIENT } else { HTCAPTION } as isize)
        }
        WM_PAINT => {
            let mut paint = PAINTSTRUCT::default();
            BeginPaint(hwnd, &mut paint);
            with_app(|app| app.render());
            let _ = EndPaint(hwnd, &paint);
            LRESULT(0)
        }
        WM_SIZE => {
            let width = (lparam.0 & 0xffff) as u32;
            let height = ((lparam.0 >> 16) & 0xffff) as u32;
            with_app(|app| {
                if let Some(target) = &app.target {
                    let _ = target.Resize(&D2D_SIZE_U { width, height });
                }
            });
            LRESULT(0)
        }
        WM_DPICHANGED => {
            let dpi = (wparam.0 & 0xffff) as u32;
            let suggested = &*(lparam.0 as *const RECT);
            with_app(|app| {
                app.dpi = dpi;
                if let Some(target) = &app.target {
                    target.SetDpi(dpi as f32, dpi as f32);
                }
            });
            let _ = SetWindowPos(
                hwnd,
                None,
                suggested.left,
                suggested.top,
                suggested.right - suggested.left,
                suggested.bottom - suggested.top,
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
            LRESULT(0)
        }
        WM_TIMER => {
            let effect = with_app(|app| app.tick()).unwrap_or(Effect::None);
            run_effect(hwnd, effect);
            LRESULT(0)
        }
        WM_APP_INSTALLED => {
            with_app(|app| app.ensure_timer());
            LRESULT(0)
        }
        WM_ACTIVATE => {
            if (wparam.0 & 0xffff) as u32 != WA_INACTIVE {
                with_app(|app| {
                    app.keys_armed_at = app.keys_armed_at.max(Instant::now() + INPUT_GUARD);
                });
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_MOUSEMOVE => {
            let point = point_from(lparam);
            with_app(|app| {
                if !app.tracking_mouse {
                    let mut track = TRACKMOUSEEVENT {
                        cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    app.tracking_mouse = TrackMouseEvent(&mut track).is_ok();
                }
                let hover = app.button_at(point);
                if hover != app.hover {
                    app.hover = hover;
                    app.invalidate();
                }
            });
            LRESULT(0)
        }
        WM_MOUSELEAVE => {
            with_app(|app| {
                app.tracking_mouse = false;
                if app.hover.take().is_some() {
                    app.invalidate();
                }
            });
            LRESULT(0)
        }
        WM_LBUTTONDOWN => {
            let point = point_from(lparam);
            with_app(|app| {
                app.pressed = app
                    .button_at(point)
                    .filter(|_| app.opened.elapsed() >= INPUT_GUARD);
                if app.pressed.is_some() {
                    SetCapture(hwnd);
                    app.show_focus = false;
                    app.invalidate();
                }
            });
            LRESULT(0)
        }
        WM_LBUTTONUP => {
            let point = point_from(lparam);
            let _ = ReleaseCapture();
            let effect = with_app(|app| {
                let pressed = app.pressed.take();
                app.invalidate();
                match pressed {
                    Some(button) if app.button_at(point) == Some(button) => app.activate(button),
                    _ => Effect::None,
                }
            })
            .unwrap_or(Effect::None);
            run_effect(hwnd, effect);
            LRESULT(0)
        }
        WM_KEYDOWN => {
            let key = wparam.0 as u16;
            // Bit 30: the key was already down, so this is auto-repeat or a
            // key held since before the window had the keyboard.
            let repeat = lparam.0 & (1 << 30) != 0;
            let effect = with_app(|app| app.key(key, repeat)).unwrap_or(Effect::None);
            run_effect(hwnd, effect);
            LRESULT(0)
        }
        WM_CLOSE => {
            // Closing mid-install would leave a half-written install, so
            // only allow it once the installer has finished or failed.
            let allowed =
                with_app(|app| !matches!(app.phase, Phase::Installing { .. })).unwrap_or(true);
            if allowed {
                let _ = DestroyWindow(hwnd);
            }
            // Closing the question leaves EXIT_CODE at 1: cancelled.
            LRESULT(0)
        }
        WM_DESTROY => {
            APP.with(|slot| slot.borrow_mut().take());
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ if msg != 0 && msg == TASKBAR_CREATED.load(Ordering::SeqCst) => {
            let taskbar: Option<ITaskbarList3> =
                CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER).ok();
            with_app(|app| {
                if let Some(taskbar) = &taskbar {
                    let _ = taskbar.HrInit();
                }
                app.taskbar = taskbar;
                app.sync_taskbar();
            });
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn run_effect(hwnd: HWND, effect: Effect) {
    if let Effect::Close = effect {
        unsafe {
            let _ = DestroyWindow(hwnd);
        }
    }
}

fn point_from(lparam: LPARAM) -> POINT {
    POINT {
        x: (lparam.0 & 0xffff) as i16 as i32,
        y: ((lparam.0 >> 16) & 0xffff) as i16 as i32,
    }
}

impl App {
    fn start_install(&mut self) {
        *self.outcome.lock().unwrap() = None;
        let outcome = Arc::clone(&self.outcome);
        let hwnd = self.hwnd.0 as usize;
        let demo = self.demo;
        let mode = self.mode;
        let webview2_needed = self.webview2_needed;
        let remove_data = self.remove_data;
        std::thread::spawn(move || {
            let result = match (mode, demo) {
                (_, Some(Demo::Succeed)) => {
                    std::thread::sleep(Duration::from_millis(2400));
                    Ok(())
                }
                (Mode::Install, Some(Demo::Fail)) => {
                    std::thread::sleep(Duration::from_millis(1800));
                    Err(Failure::Exit(2).describe(webview2_needed))
                }
                (Mode::Uninstall, Some(Demo::Fail)) => {
                    std::thread::sleep(Duration::from_millis(1800));
                    Err(uninstall::Failure::Exit(2).describe())
                }
                (Mode::Install, None) => {
                    install::run_installer(true).map_err(|f| f.describe(webview2_needed))
                }
                (Mode::Uninstall, None) => {
                    uninstall::run_uninstaller(remove_data).map_err(|f| f.describe())
                }
            };
            *outcome.lock().unwrap() = Some(result);
            unsafe {
                let _ = PostMessageW(
                    HWND(hwnd as *mut core::ffi::c_void),
                    WM_APP_INSTALLED,
                    WPARAM(0),
                    LPARAM(0),
                );
            }
        });
    }

    fn ensure_timer(&mut self) {
        if !self.timer_running {
            unsafe { SetTimer(self.hwnd, TIMER_ID, FRAME_MS, None) };
            self.timer_running = true;
        }
    }

    fn stop_timer(&mut self) {
        if self.timer_running {
            unsafe {
                let _ = KillTimer(self.hwnd, TIMER_ID);
            }
            self.timer_running = false;
        }
    }

    fn invalidate(&self) {
        unsafe {
            let _ = InvalidateRect(self.hwnd, None, false);
        }
    }

    /// Advance the state machine by one frame.
    fn tick(&mut self) -> Effect {
        let now = Instant::now();
        let dt = now.duration_since(self.last_frame).as_secs_f32().min(0.1);
        self.last_frame = now;
        let open_for = now.duration_since(self.opened).as_secs_f32();

        let target = self.logo_target();
        self.logo_top = if self.reduce_motion || (target - self.logo_top).abs() < 0.05 {
            target
        } else {
            self.logo_top + (target - self.logo_top) * (dt * 10.0).min(1.0)
        };
        let logo_settled = self.logo_top == target;

        let finished = self.outcome.lock().unwrap().clone();
        let mut effect = Effect::None;

        match &self.phase {
            Phase::Installing { since } => {
                let elapsed = now.duration_since(*since).as_secs_f32();
                // Estimate: most of the bar in the first seconds, never
                // reaching the end until the installer exits.
                let tau = if self.webview2_needed { 40.0 } else { 1.6 };
                let target = 0.06 + 0.86 * (1.0 - (-elapsed / tau).exp());
                self.progress = if self.reduce_motion {
                    target
                } else {
                    self.progress + (target - self.progress) * (dt * 6.0).min(1.0)
                };
                // Let the opening animation finish before announcing
                // success, so a fast install still reads as a sequence.
                if let Some(result) = finished {
                    if open_for >= INTRO_TOTAL || self.reduce_motion {
                        match result {
                            Ok(()) => {
                                EXIT_CODE.store(0, Ordering::SeqCst);
                                self.phase = Phase::Finishing {
                                    since: now,
                                    from: self.progress,
                                };
                            }
                            Err((title, detail)) => {
                                EXIT_CODE.store(1, Ordering::SeqCst);
                                self.phase = Phase::Failed { title, detail };
                                self.focus = Button::Retry;
                            }
                        }
                        update_title(self.hwnd, &self.title());
                    }
                }
            }
            Phase::Finishing { since, from } => {
                let t = now.duration_since(*since).as_secs_f32();
                let k = if self.reduce_motion {
                    1.0
                } else {
                    ease_out_quart(t / FILL_DURATION)
                };
                self.progress = from + (1.0 - from) * k;
                let hold = match self.mode {
                    Mode::Uninstall => HOLD_AFTER_UNINSTALL,
                    Mode::Install if self.previous.is_some() => HOLD_AFTER_UPDATE,
                    Mode::Install => HOLD_AFTER_FRESH,
                };
                if t >= FILL_DURATION + hold {
                    effect = Effect::Close;
                }
            }
            Phase::Failed { .. } | Phase::Confirm => {
                // The intro or the mark's move may still be playing; stop
                // once both are done.
                if open_for >= INTRO_TOTAL && logo_settled {
                    self.stop_timer();
                }
            }
        }

        if self.reduce_motion && matches!(self.phase, Phase::Failed { .. } | Phase::Confirm) {
            self.stop_timer();
        }
        self.sync_taskbar();
        self.invalidate();
        effect
    }

    /// Where the mark belongs in the current phase.
    fn logo_target(&self) -> f32 {
        match (self.mode, &self.phase) {
            (Mode::Install, _) => LOGO_TOP,
            (Mode::Uninstall, Phase::Installing { .. } | Phase::Finishing { .. }) => {
                UNINSTALL_PROGRESS_LOGO_TOP
            }
            (Mode::Uninstall, _) => UNINSTALL_LOGO_TOP,
        }
    }

    /// Window title; it doubles as the status for screen readers.
    fn title(&self) -> String {
        let name = match self.mode {
            Mode::Install => "PoPo Setup",
            Mode::Uninstall => "Uninstall PoPo",
        };
        match &self.phase {
            Phase::Failed { title, .. } => format!("{name} - {title}"),
            Phase::Finishing { .. } => format!("{name} - Done"),
            Phase::Installing { .. } | Phase::Confirm => name.to_string(),
        }
    }

    /// The buttons that exist in the current phase, in Tab order.
    fn buttons(&self) -> &'static [Button] {
        match self.phase {
            Phase::Failed { .. } => &[Button::Retry, Button::Close],
            Phase::Confirm => &[Button::RemoveData, Button::Uninstall, Button::Cancel],
            _ => &[],
        }
    }

    fn activate(&mut self, button: Button) -> Effect {
        match button {
            Button::Close | Button::Cancel => Effect::Close,
            Button::RemoveData => {
                self.remove_data = !self.remove_data;
                self.invalidate();
                Effect::None
            }
            Button::Retry | Button::Uninstall => {
                self.phase = Phase::Installing {
                    since: Instant::now(),
                };
                self.progress = 0.0;
                self.hover = None;
                self.webview2_needed = self.mode == Mode::Install && !install::webview2_installed();
                self.start_install();
                self.ensure_timer();
                update_title(self.hwnd, &self.title());
                Effect::None
            }
        }
    }

    fn key(&mut self, key: u16, repeat: bool) -> Effect {
        let buttons = self.buttons();
        if buttons.is_empty() {
            return Effect::None;
        }
        let armed = !repeat && Instant::now() >= self.keys_armed_at;
        match key {
            k if k == VK_ESCAPE.0 => Effect::Close,
            k if (k == VK_RETURN.0 || k == VK_SPACE.0) && !armed => Effect::None,
            // Enter always means the main action; Space presses the focused control.
            k if k == VK_RETURN.0 && self.focus == Button::RemoveData => {
                self.activate(Button::Uninstall)
            }
            k if k == VK_RETURN.0 || k == VK_SPACE.0 => self.activate(self.focus),
            k if k == VK_TAB.0 || k == VK_LEFT.0 || k == VK_RIGHT.0 => {
                let at = buttons.iter().position(|b| *b == self.focus).unwrap_or(0);
                let back = k == VK_LEFT.0 || shift_down();
                let next = if back {
                    (at + buttons.len() - 1) % buttons.len()
                } else {
                    (at + 1) % buttons.len()
                };
                self.focus = buttons[next];
                self.show_focus = true;
                self.invalidate();
                Effect::None
            }
            _ => Effect::None,
        }
    }

    fn sync_taskbar(&self) {
        let Some(taskbar) = &self.taskbar else { return };
        unsafe {
            match self.phase {
                Phase::Installing { .. } | Phase::Finishing { .. } => {
                    let _ = taskbar.SetProgressState(self.hwnd, TBPF_NORMAL);
                    let _ =
                        taskbar.SetProgressValue(self.hwnd, (self.progress * 1000.0) as u64, 1000);
                }
                Phase::Failed { .. } => {
                    let _ = taskbar.SetProgressState(self.hwnd, TBPF_ERROR);
                    let _ = taskbar.SetProgressValue(self.hwnd, 1000, 1000);
                }
                Phase::Confirm => {
                    let _ = taskbar.SetProgressState(self.hwnd, TBPF_NOPROGRESS);
                }
            }
            if matches!(self.phase, Phase::Finishing { .. }) && self.progress >= 0.999 {
                let _ = taskbar.SetProgressState(self.hwnd, TBPF_NOPROGRESS);
            }
        }
    }

    /// Which button, if any, is under a client-area point (in pixels).
    fn button_at(&self, point: POINT) -> Option<Button> {
        let scale = self.dpi as f32 / 96.0;
        let (x, y) = (point.x as f32 / scale, point.y as f32 / scale);
        let rects: &[(Button, D2D_RECT_F)] = match self.phase {
            Phase::Failed { .. } => &button_rects(),
            Phase::Confirm => &confirm_rects(),
            _ => return None,
        };
        rects
            .iter()
            .find(|(_, r)| x >= r.left && x < r.right && y >= r.top && y < r.bottom)
            .map(|(button, _)| *button)
    }

    fn status_text(&self) -> String {
        if self.mode == Mode::Uninstall {
            return match &self.phase {
                Phase::Installing { .. } => "Removing PoPo…".into(),
                Phase::Finishing { .. } => "PoPo has been removed.".into(),
                Phase::Failed { title, .. } => title.clone(),
                Phase::Confirm => "Uninstall PoPo?".into(),
            };
        }
        match &self.phase {
            Phase::Confirm => String::new(),
            Phase::Installing { .. } if self.webview2_needed => {
                "Installing PoPo and Microsoft Edge WebView2…".into()
            }
            Phase::Installing { .. } => match self.previous.as_deref() {
                Some(previous) if previous != install::VERSION => "Updating PoPo…".into(),
                _ => "Installing PoPo…".into(),
            },
            // NSIS restarts PoPo. After an update it opens in the tray, as
            // it does at sign-in; after a first install its window opens.
            Phase::Finishing { .. } => match self.previous.as_deref() {
                Some(previous) if previous != install::VERSION => format!(
                    "Updated to {}. PoPo is running in the system tray.",
                    install::VERSION
                ),
                Some(_) => "PoPo is installed and running in the system tray.".into(),
                None => "Starting PoPo…".into(),
            },
            Phase::Failed { title, .. } => title.clone(),
        }
    }

    // ── Drawing ─────────────────────────────────────────────────────

    fn render(&mut self) {
        if self.target.is_none() && self.create_target().is_err() {
            return;
        }
        let (Some(target), Some(brush)) = (self.target.clone(), self.brush.clone()) else {
            return;
        };
        let t = self.opened.elapsed().as_secs_f32();
        unsafe {
            target.BeginDraw();
            target.Clear(Some(&color(BG, 1.0)));
            self.draw_logo(&target, &brush, t);
            if self.mode == Mode::Uninstall {
                self.draw_uninstall(&target, &brush);
            } else {
                match &self.phase {
                    Phase::Failed { title, detail } => {
                        self.draw_text(
                            &target,
                            &brush,
                            title,
                            &self.fonts.title,
                            INK,
                            1.0,
                            rect(40.0, 188.0, WIDTH - 40.0, 212.0),
                        );
                        self.draw_text(
                            &target,
                            &brush,
                            detail,
                            &self.fonts.detail,
                            SECONDARY,
                            1.0,
                            rect(36.0, 216.0, WIDTH - 36.0, 258.0),
                        );
                        self.draw_buttons(&target, &brush);
                    }
                    _ => {
                        let status = self.status_text();
                        self.draw_text(
                            &target,
                            &brush,
                            &status,
                            &self.fonts.status,
                            SECONDARY,
                            1.0,
                            rect(24.0, STATUS_TOP, WIDTH - 24.0, STATUS_TOP + 24.0),
                        );
                        self.draw_progress(&target, &brush, BAR_TOP);
                    }
                }
            }
            if target.EndDraw(None, None).is_err() {
                // Device lost (driver update, display change): rebuild on
                // the next frame.
                self.target = None;
                self.brush = None;
                self.invalidate();
            }
        }
    }

    fn create_target(&mut self) -> Result<()> {
        unsafe {
            let mut client = RECT::default();
            GetClientRect(self.hwnd, &mut client)?;
            let properties = D2D1_RENDER_TARGET_PROPERTIES {
                r#type: D2D1_RENDER_TARGET_TYPE_DEFAULT,
                pixelFormat: D2D1_PIXEL_FORMAT {
                    format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    alphaMode: D2D1_ALPHA_MODE_IGNORE,
                },
                dpiX: self.dpi as f32,
                dpiY: self.dpi as f32,
                usage: D2D1_RENDER_TARGET_USAGE_NONE,
                minLevel: D2D1_FEATURE_LEVEL_DEFAULT,
            };
            let hwnd_properties = D2D1_HWND_RENDER_TARGET_PROPERTIES {
                hwnd: self.hwnd,
                pixelSize: D2D_SIZE_U {
                    width: (client.right - client.left).max(1) as u32,
                    height: (client.bottom - client.top).max(1) as u32,
                },
                presentOptions: D2D1_PRESENT_OPTIONS_NONE,
            };
            let target = self
                .factory
                .CreateHwndRenderTarget(&properties, &hwnd_properties)?;
            let brush = target.CreateSolidColorBrush(&color(INK, 1.0), None)?;
            self.target = Some(target);
            self.brush = Some(brush);
        }
        Ok(())
    }

    /// The patch mark, as in apps/desktop/brand/patch-02/patch-sidebar.svg:
    /// drawn in its 100-unit box, then scaled into place.
    unsafe fn draw_logo(
        &self,
        target: &ID2D1HwndRenderTarget,
        brush: &ID2D1SolidColorBrush,
        t: f32,
    ) {
        let (size, top) = match self.mode {
            Mode::Install => (MARK, LOGO_TOP),
            Mode::Uninstall => (UNINSTALL_MARK, self.logo_top),
        };
        let animate = !self.reduce_motion;
        let appear = if animate {
            ease_out_quart(t / INTRO_FADE)
        } else {
            1.0
        };
        if appear <= 0.0 {
            return;
        }
        let scale = size / 100.0 * (0.92 + 0.08 * appear);
        target.SetTransform(&Matrix3x2 {
            M11: scale,
            M12: 0.0,
            M21: 0.0,
            M22: scale,
            M31: WIDTH / 2.0 - 50.0 * scale,
            M32: top + size / 2.0 - 50.0 * scale,
        });

        let rounded =
            |left: f32, top: f32, right: f32, bottom: f32, radius: f32| D2D1_ROUNDED_RECT {
                rect: rect(left, top, right, bottom),
                radiusX: radius,
                radiusY: radius,
            };
        brush.SetColor(&color(INK, appear));
        target.FillGeometry(&self.mark, brush, None);
        // The eyes are the window's colour over the body.
        brush.SetColor(&color(BG, 1.0));
        target.FillRoundedRectangle(&rounded(23.0, 27.0, 35.0, 56.0, 6.0), brush);
        target.FillRoundedRectangle(&rounded(46.0, 30.0, 58.0, 53.0, 6.0), brush);

        // The detached square is the cursor: it blinks while PoPo installs.
        let working = matches!(self.phase, Phase::Installing { .. }) && animate && t > INTRO_TOTAL;
        let blink = if working {
            let phase = (t - INTRO_TOTAL) / BLINK_PERIOD;
            0.6 + 0.4 * (phase * std::f32::consts::TAU).cos()
        } else {
            1.0
        };
        brush.SetColor(&color(INK, appear * blink));
        target.FillRoundedRectangle(&rounded(71.0, 70.0, 93.0, 92.0, 4.0), brush);

        target.SetTransform(&Matrix3x2 {
            M11: 1.0,
            M12: 0.0,
            M21: 0.0,
            M22: 1.0,
            M31: 0.0,
            M32: 0.0,
        });
    }

    unsafe fn draw_progress(
        &self,
        target: &ID2D1HwndRenderTarget,
        brush: &ID2D1SolidColorBrush,
        bar_top: f32,
    ) {
        let (left, right) = (BAR_INSET, WIDTH - BAR_INSET);
        let radius = BAR_HEIGHT / 2.0;
        brush.SetColor(&color(TRACK, 1.0));
        target.FillRoundedRectangle(
            &D2D1_ROUNDED_RECT {
                rect: rect(left, bar_top, right, bar_top + BAR_HEIGHT),
                radiusX: radius,
                radiusY: radius,
            },
            brush,
        );
        let fill = left + (right - left) * self.progress.clamp(0.0, 1.0);
        if fill > left + radius {
            brush.SetColor(&color(INK, 1.0));
            target.FillRoundedRectangle(
                &D2D1_ROUNDED_RECT {
                    rect: rect(left, bar_top, fill, bar_top + BAR_HEIGHT),
                    radiusX: radius,
                    radiusY: radius,
                },
                brush,
            );
        }
    }

    unsafe fn draw_buttons(&self, target: &ID2D1HwndRenderTarget, brush: &ID2D1SolidColorBrush) {
        let rects: Vec<(Button, D2D_RECT_F)> = match self.phase {
            Phase::Confirm => confirm_rects()
                .into_iter()
                .filter(|(b, _)| *b != Button::RemoveData)
                .collect(),
            _ => button_rects().to_vec(),
        };
        for (button, bounds) in rects {
            let hovered = self.hover == Some(button);
            let pressed = self.pressed == Some(button);
            let label = match button {
                Button::Retry => "Try again",
                Button::Close => "Close",
                Button::Uninstall => "Uninstall",
                Button::Cancel => "Cancel",
                Button::RemoveData => "",
            };
            let primary = matches!(button, Button::Retry | Button::Uninstall);
            let shape = D2D1_ROUNDED_RECT {
                rect: bounds,
                radiusX: 8.0,
                radiusY: 8.0,
            };
            if primary {
                // Primary: filled, like the app's primary button.
                brush.SetColor(&color(BUTTON_FILL, 1.0));
                target.FillRoundedRectangle(&shape, brush);
                brush.SetColor(&color(
                    if hovered || pressed {
                        BUTTON_EDGE_HOVER
                    } else {
                        BUTTON_EDGE
                    },
                    1.0,
                ));
                target.DrawRoundedRectangle(&shape, brush, 1.0, None::<&ID2D1StrokeStyle>);
            } else if hovered || pressed {
                brush.SetColor(&color(BUTTON_FILL, 1.0));
                target.FillRoundedRectangle(&shape, brush);
            }
            if self.show_focus && self.focus == button {
                let ring = D2D1_ROUNDED_RECT {
                    rect: rect(
                        bounds.left - 3.0,
                        bounds.top - 3.0,
                        bounds.right + 3.0,
                        bounds.bottom + 3.0,
                    ),
                    radiusX: 10.0,
                    radiusY: 10.0,
                };
                brush.SetColor(&color(SECONDARY, 1.0));
                target.DrawRoundedRectangle(&ring, brush, 2.0, None::<&ID2D1StrokeStyle>);
            }
            let ink = if primary || hovered { INK } else { SECONDARY };
            self.draw_text(target, brush, label, &self.fonts.button, ink, 1.0, bounds);
        }
    }

    /// Everything below the mark in Uninstall.
    unsafe fn draw_uninstall(&self, target: &ID2D1HwndRenderTarget, brush: &ID2D1SolidColorBrush) {
        let version = self
            .previous
            .as_deref()
            .map(|v| format!("PoPo {v}"))
            .unwrap_or_else(|| "PoPo".to_string());
        match &self.phase {
            Phase::Confirm => {
                self.draw_text(
                    target,
                    brush,
                    "Uninstall PoPo?",
                    &self.fonts.title,
                    INK,
                    1.0,
                    rect(40.0, U_TITLE_TOP, WIDTH - 40.0, U_TITLE_TOP + 24.0),
                );
                self.draw_text(
                    target,
                    brush,
                    &format!("{version} will be removed from this PC."),
                    &self.fonts.detail,
                    SECONDARY,
                    1.0,
                    rect(36.0, U_TITLE_TOP + 28.0, WIDTH - 36.0, U_TITLE_TOP + 48.0),
                );
                self.draw_checkbox(target, brush);
                self.draw_buttons(target, brush);
            }
            Phase::Failed { title, detail } => {
                self.draw_text(
                    target,
                    brush,
                    title,
                    &self.fonts.title,
                    INK,
                    1.0,
                    rect(40.0, U_TITLE_TOP, WIDTH - 40.0, U_TITLE_TOP + 24.0),
                );
                self.draw_text(
                    target,
                    brush,
                    detail,
                    &self.fonts.detail,
                    SECONDARY,
                    1.0,
                    rect(36.0, U_TITLE_TOP + 28.0, WIDTH - 36.0, U_TITLE_TOP + 70.0),
                );
                self.draw_buttons(target, brush);
            }
            Phase::Installing { .. } | Phase::Finishing { .. } => {
                let status = self.status_text();
                self.draw_text(
                    target,
                    brush,
                    &status,
                    &self.fonts.title,
                    INK,
                    1.0,
                    rect(24.0, U_STATUS_TOP, WIDTH - 24.0, U_STATUS_TOP + 24.0),
                );
                let note = match (&self.phase, self.remove_data) {
                    (Phase::Finishing { .. }, true) => {
                        "Your PoPo data was removed from this PC too."
                    }
                    (Phase::Finishing { .. }, false) => {
                        "Your settings and history stay here if you reinstall PoPo."
                    }
                    (_, true) => "Removing the app and your PoPo data…",
                    (_, false) => "Your settings and history stay on this PC.",
                };
                self.draw_text(
                    target,
                    brush,
                    note,
                    &self.fonts.status,
                    SECONDARY,
                    1.0,
                    rect(24.0, U_STATUS_TOP + 26.0, WIDTH - 24.0, U_STATUS_TOP + 46.0),
                );
                self.draw_progress(target, brush, BAR_TOP);
            }
        }
    }

    /// "Also remove my PoPo data": a checkbox with a label and a hint.
    unsafe fn draw_checkbox(&self, target: &ID2D1HwndRenderTarget, brush: &ID2D1SolidColorBrush) {
        let hovered = matches!(self.hover, Some(Button::RemoveData));
        let box_rect = rect(
            CHECK_LEFT,
            CHECK_TOP,
            CHECK_LEFT + CHECK_SIZE,
            CHECK_TOP + CHECK_SIZE,
        );
        let shape = D2D1_ROUNDED_RECT {
            rect: box_rect,
            radiusX: 4.0,
            radiusY: 4.0,
        };
        if self.remove_data {
            brush.SetColor(&color(INK, 1.0));
            target.FillRoundedRectangle(&shape, brush);
            // The tick, in the background colour.
            brush.SetColor(&color(BG, 1.0));
            let p = |x: f32, y: f32| D2D_POINT_2F {
                x: CHECK_LEFT + x,
                y: CHECK_TOP + y,
            };
            target.DrawLine(
                p(4.0, 8.4),
                p(6.9, 11.2),
                brush,
                2.0,
                None::<&ID2D1StrokeStyle>,
            );
            target.DrawLine(
                p(6.9, 11.2),
                p(12.2, 5.2),
                brush,
                2.0,
                None::<&ID2D1StrokeStyle>,
            );
        } else {
            brush.SetColor(&color(BUTTON_FILL, 1.0));
            target.FillRoundedRectangle(&shape, brush);
            brush.SetColor(&color(
                if hovered {
                    BUTTON_EDGE_HOVER
                } else {
                    BUTTON_EDGE
                },
                1.0,
            ));
            target.DrawRoundedRectangle(&shape, brush, 1.0, None::<&ID2D1StrokeStyle>);
        }
        if self.show_focus && self.focus == Button::RemoveData {
            let ring = D2D1_ROUNDED_RECT {
                rect: rect(
                    box_rect.left - 3.0,
                    box_rect.top - 3.0,
                    box_rect.right + 3.0,
                    box_rect.bottom + 3.0,
                ),
                radiusX: 6.0,
                radiusY: 6.0,
            };
            brush.SetColor(&color(SECONDARY, 1.0));
            target.DrawRoundedRectangle(&ring, brush, 2.0, None::<&ID2D1StrokeStyle>);
        }
        let text_left = CHECK_LEFT + CHECK_SIZE + 10.0;
        self.draw_text(
            target,
            brush,
            "Also remove my PoPo data from this PC",
            &self.fonts.label,
            INK,
            1.0,
            rect(text_left, CHECK_TOP - 2.0, WIDTH - 40.0, CHECK_TOP + 18.0),
        );
        self.draw_text(target, brush,
            "Settings, history, recordings and your Gemini key. Your Google account and key file are not touched.",
            &self.fonts.hint, SECONDARY, 1.0,
            rect(text_left, CHECK_TOP + 19.0, WIDTH - 40.0, CHECK_TOP + 52.0));
    }

    #[allow(clippy::too_many_arguments)]
    unsafe fn draw_text(
        &self,
        target: &ID2D1HwndRenderTarget,
        brush: &ID2D1SolidColorBrush,
        text: &str,
        format: &IDWriteTextFormat,
        ink: (u8, u8, u8),
        alpha: f32,
        bounds: D2D_RECT_F,
    ) {
        let wide: Vec<u16> = text.encode_utf16().collect();
        brush.SetColor(&color(ink, alpha));
        target.DrawText(
            &wide,
            format,
            &bounds,
            brush,
            D2D1_DRAW_TEXT_OPTIONS_NONE,
            DWRITE_MEASURING_MODE_NATURAL,
        );
    }
}

/// Uninstall's question: the checkbox row and the two buttons.
fn confirm_rects() -> [(Button, D2D_RECT_F); 3] {
    let [(_, uninstall), (_, cancel)] = button_rects();
    [
        (
            Button::RemoveData,
            rect(
                CHECK_LEFT - 6.0,
                CHECK_TOP - 6.0,
                WIDTH - 36.0,
                CHECK_TOP + 54.0,
            ),
        ),
        (Button::Uninstall, uninstall),
        (Button::Cancel, cancel),
    ]
}

fn shift_down() -> bool {
    unsafe { GetKeyState(VK_SHIFT.0 as i32) < 0 }
}

fn button_rects() -> [(Button, D2D_RECT_F); 2] {
    let total = BUTTON_W * 2.0 + BUTTON_GAP;
    let left = (WIDTH - total) / 2.0;
    [
        (
            Button::Retry,
            rect(left, BUTTON_TOP, left + BUTTON_W, BUTTON_TOP + BUTTON_H),
        ),
        (
            Button::Close,
            rect(
                left + BUTTON_W + BUTTON_GAP,
                BUTTON_TOP,
                left + BUTTON_W * 2.0 + BUTTON_GAP,
                BUTTON_TOP + BUTTON_H,
            ),
        ),
    ]
}

/// Never borrows App: SetWindowTextW re-enters the window procedure.
fn update_title(hwnd: HWND, title: &str) {
    unsafe {
        let _ = SetWindowTextW(hwnd, &HSTRING::from(title));
    }
}

fn create_fonts(dwrite: &IDWriteFactory) -> Result<Fonts> {
    unsafe {
        // Segoe UI Variable on Windows 11, Segoe UI on Windows 10.
        let mut collection: Option<IDWriteFontCollection> = None;
        dwrite.GetSystemFontCollection(&mut collection, BOOL(0))?;
        let mut has_variable = BOOL(0);
        let mut index = 0u32;
        if let Some(collection) = &collection {
            let _ = collection.FindFamilyName(
                w!("Segoe UI Variable Text"),
                &mut index,
                &mut has_variable,
            );
        }
        let family = if has_variable.as_bool() {
            w!("Segoe UI Variable Text")
        } else {
            w!("Segoe UI")
        };
        let make_aligned = |size: f32,
                            weight: DWRITE_FONT_WEIGHT,
                            wrap: bool,
                            align: DWRITE_TEXT_ALIGNMENT|
         -> Result<IDWriteTextFormat> {
            let format = dwrite.CreateTextFormat(
                family,
                None,
                weight,
                DWRITE_FONT_STYLE_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                size,
                w!("en-us"),
            )?;
            format.SetTextAlignment(align)?;
            if wrap {
                format.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_NEAR)?;
                format.SetWordWrapping(DWRITE_WORD_WRAPPING_WRAP)?;
            } else {
                format.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER)?;
            }
            Ok(format)
        };
        let make = |size: f32, weight: DWRITE_FONT_WEIGHT, wrap: bool| {
            make_aligned(size, weight, wrap, DWRITE_TEXT_ALIGNMENT_CENTER)
        };
        Ok(Fonts {
            label: make_aligned(
                13.0,
                DWRITE_FONT_WEIGHT_NORMAL,
                false,
                DWRITE_TEXT_ALIGNMENT_LEADING,
            )?,
            hint: make_aligned(
                11.0,
                DWRITE_FONT_WEIGHT_NORMAL,
                true,
                DWRITE_TEXT_ALIGNMENT_LEADING,
            )?,
            status: make(13.0, DWRITE_FONT_WEIGHT_NORMAL, false)?,
            title: make(15.0, DWRITE_FONT_WEIGHT_SEMI_BOLD, false)?,
            detail: make(12.0, DWRITE_FONT_WEIGHT_NORMAL, true)?,
            button: make(13.0, DWRITE_FONT_WEIGHT_NORMAL, false)?,
        })
    }
}

fn client_animations_enabled() -> bool {
    let mut enabled = BOOL(1);
    unsafe {
        let _ = SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION,
            0,
            Some(&mut enabled as *mut BOOL as *mut core::ffi::c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        );
    }
    enabled.as_bool()
}

fn to_px(dips: f32, dpi: u32) -> i32 {
    (dips * dpi as f32 / 96.0).round() as i32
}

fn rect(left: f32, top: f32, right: f32, bottom: f32) -> D2D_RECT_F {
    D2D_RECT_F {
        left,
        top,
        right,
        bottom,
    }
}

fn color(rgb: (u8, u8, u8), alpha: f32) -> D2D1_COLOR_F {
    D2D1_COLOR_F {
        r: rgb.0 as f32 / 255.0,
        g: rgb.1 as f32 / 255.0,
        b: rgb.2 as f32 / 255.0,
        a: alpha.clamp(0.0, 1.0),
    }
}

/// The body of the patch mark, without its eyes and square.
unsafe fn mark_geometry(factory: &ID2D1Factory) -> Result<ID2D1PathGeometry> {
    let point = |x: f32, y: f32| D2D_POINT_2F { x, y };
    let geometry = factory.CreatePathGeometry()?;
    let sink = geometry.Open()?;
    let curve = |x1: f32, y1: f32, x2: f32, y2: f32| {
        sink.AddQuadraticBezier(&D2D1_QUADRATIC_BEZIER_SEGMENT {
            point1: point(x1, y1),
            point2: point(x2, y2),
        });
    };
    sink.BeginFigure(point(6.0, 36.0), D2D1_FIGURE_BEGIN_FILLED);
    curve(6.0, 8.0, 34.0, 8.0);
    sink.AddLine(point(66.0, 8.0));
    curve(94.0, 8.0, 94.0, 36.0);
    for (x, y) in [
        (94.0, 48.0),
        (66.0, 48.0),
        (66.0, 65.0),
        (48.0, 65.0),
        (48.0, 92.0),
        (34.0, 92.0),
    ] {
        sink.AddLine(point(x, y));
    }
    curve(6.0, 92.0, 6.0, 64.0);
    sink.EndFigure(D2D1_FIGURE_END_CLOSED);
    sink.Close()?;
    Ok(geometry)
}

fn ease_out_quart(x: f32) -> f32 {
    let x = x.clamp(0.0, 1.0);
    1.0 - (1.0 - x).powi(4)
}

#[cfg(test)]
mod tests {
    use super::{button_rects, confirm_rects, ease_out_quart, to_px, HEIGHT, WIDTH};

    #[test]
    fn easing_is_clamped_and_monotonic() {
        assert_eq!(ease_out_quart(-1.0), 0.0);
        assert_eq!(ease_out_quart(2.0), 1.0);
        assert!(ease_out_quart(0.25) < ease_out_quart(0.5));
    }

    #[test]
    fn layout_fits_the_window() {
        for (_, r) in button_rects().into_iter().chain(confirm_rects()) {
            assert!(r.left >= 0.0 && r.right <= WIDTH && r.bottom <= HEIGHT);
        }
        assert_eq!(to_px(WIDTH, 144), 660);
    }
}
