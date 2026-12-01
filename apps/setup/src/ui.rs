// ui.rs — the Setup window.
//
// One small borderless window in PoPo's dark palette: the PoPo mark
// drawn from its grid cells (logo.rs), a status line and a thin progress
// bar, like the setup windows of current desktop apps. Drawn with
// Direct2D and DirectWrite, so it is sharp at any DPI, and it keeps
// Windows' rounded corners and shadow.
//
// Motion, all of it tied to state:
//   - the mark assembles cell by cell when the window opens;
//   - while installing, a light band sweeps across the echo cells;
//   - the bar eases toward an estimate (silent NSIS reports no progress)
//     and fills when the installer exits.
// With "Animation effects" off in Windows, the mark is static and the
// bar updates without easing.
//
// The window closes by itself after a successful install. NSIS starts
// PoPo (/R). On failure it shows what happened with Try again and Close.

use std::cell::RefCell;
use std::sync::atomic::{AtomicI32, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use windows::core::{w, Result, HSTRING, PCWSTR};
use windows::Win32::Foundation::{
    GetLastError, BOOL, COLORREF, ERROR_ALREADY_EXISTS, HANDLE, HINSTANCE, HWND, LPARAM, LRESULT,
    POINT, RECT, WPARAM,
};
use windows::Win32::Graphics::Direct2D::Common::{
    D2D1_ALPHA_MODE_IGNORE, D2D1_COLOR_F, D2D1_PIXEL_FORMAT, D2D_POINT_2F, D2D_RECT_F, D2D_SIZE_U,
};
use windows::Win32::Graphics::Direct2D::{
    D2D1CreateFactory, ID2D1Factory, ID2D1HwndRenderTarget, ID2D1SolidColorBrush, ID2D1StrokeStyle,
    D2D1_DRAW_TEXT_OPTIONS_NONE, D2D1_ELLIPSE, D2D1_FACTORY_TYPE_SINGLE_THREADED,
    D2D1_FEATURE_LEVEL_DEFAULT, D2D1_HWND_RENDER_TARGET_PROPERTIES, D2D1_PRESENT_OPTIONS_NONE,
    D2D1_RENDER_TARGET_PROPERTIES, D2D1_RENDER_TARGET_TYPE_DEFAULT, D2D1_RENDER_TARGET_USAGE_NONE,
    D2D1_ROUNDED_RECT,
};
use windows::Win32::Graphics::DirectWrite::{
    DWriteCreateFactory, IDWriteFactory, IDWriteFontCollection, IDWriteTextFormat,
    DWRITE_FACTORY_TYPE_SHARED, DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL,
    DWRITE_FONT_WEIGHT, DWRITE_FONT_WEIGHT_NORMAL, DWRITE_FONT_WEIGHT_SEMI_BOLD,
    DWRITE_MEASURING_MODE_NATURAL, DWRITE_PARAGRAPH_ALIGNMENT_CENTER,
    DWRITE_PARAGRAPH_ALIGNMENT_NEAR, DWRITE_TEXT_ALIGNMENT_CENTER, DWRITE_WORD_WRAPPING_WRAP,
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
    ReleaseCapture, SetCapture, TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT, VK_ESCAPE, VK_LEFT,
    VK_RETURN, VK_RIGHT, VK_SPACE, VK_TAB,
};
use windows::Win32::UI::Shell::{
    ITaskbarList3, TaskbarList, TBPF_ERROR, TBPF_NOPROGRESS, TBPF_NORMAL,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowW, GetClientRect,
    GetCursorPos, GetMessageW, KillTimer, LoadCursorW, LoadIconW, PostMessageW, PostQuitMessage,
    RegisterClassExW, RegisterWindowMessageW, SetForegroundWindow, SetTimer, SetWindowPos,
    SetWindowTextW, ShowWindow, SystemParametersInfoW, TranslateMessage, CS_HREDRAW, CS_VREDRAW,
    HTCAPTION, HTCLIENT, IDC_ARROW, MSG, SPI_GETCLIENTAREAANIMATION, SWP_FRAMECHANGED,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_RESTORE, SW_SHOW,
    SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, WINDOW_EX_STYLE, WM_APP, WM_CLOSE, WM_CREATE, WM_DESTROY,
    WM_DPICHANGED, WM_KEYDOWN, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_NCCALCSIZE,
    WM_NCHITTEST, WM_PAINT, WM_SIZE, WM_TIMER, WNDCLASSEXW, WS_CAPTION, WS_MINIMIZEBOX, WS_POPUP,
    WS_SYSMENU,
};

use crate::install::{self, Failure};
use crate::logo;

// ── Layout (device-independent pixels) ──────────────────────────────
const WIDTH: f32 = 440.0;
const HEIGHT: f32 = 320.0;
const CELL: f32 = 5.0;
const STATUS_TOP: f32 = 212.0;
/// Centres the mark in the space above the status line.
const LOGO_TOP: f32 = (STATUS_TOP - 24.0 - logo::ROWS as f32 * CELL) / 2.0 + 12.0;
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
/// Opacity of the echo cells, as in the logo artwork.
const ECHO_ALPHA: f32 = 0.31;

// ── Timing ──────────────────────────────────────────────────────────
const CELL_STAGGER: f32 = 0.012; // seconds per diagonal step
const CELL_DURATION: f32 = 0.32;
const ECHO_DELAY: f32 = 0.12;
const INTRO_TOTAL: f32 = 1.0;
const WAVE_PERIOD: f32 = 1.7;
const FILL_DURATION: f32 = 0.35;
const HOLD_AFTER_FRESH: f32 = 0.9;
const HOLD_AFTER_UPDATE: f32 = 2.2;
const FRAME_MS: u32 = 16;

const CLASS_NAME: PCWSTR = w!("PoPoSetupWindow");
const WM_APP_INSTALLED: u32 = WM_APP + 1;
const TIMER_ID: usize = 1;

/// Process exit code: 0 after a successful install.
pub static EXIT_CODE: AtomicI32 = AtomicI32::new(1);

/// The shell's "TaskbarButtonCreated" message, registered at startup. Kept
/// outside App so the window procedure can match it without borrowing.
static TASKBAR_CREATED: AtomicU32 = AtomicU32::new(0);

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Demo {
    Succeed,
    Fail,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Button {
    Retry,
    Close,
}

enum Phase {
    Installing { since: Instant },
    Finishing { since: Instant, from: f32 },
    Failed { title: String, detail: String },
}

type Outcome = Arc<Mutex<Option<std::result::Result<(), Failure>>>>;

struct Fonts {
    status: IDWriteTextFormat,
    title: IDWriteTextFormat,
    detail: IDWriteTextFormat,
    button: IDWriteTextFormat,
}

struct App {
    hwnd: HWND,
    factory: ID2D1Factory,
    fonts: Fonts,
    target: Option<ID2D1HwndRenderTarget>,
    brush: Option<ID2D1SolidColorBrush>,
    dpi: u32,
    opened: Instant,
    last_frame: Instant,
    reduce_motion: bool,
    phase: Phase,
    progress: f32,
    /// Version of the PoPo already installed for this user, if any.
    previous: Option<String>,
    webview2_needed: bool,
    demo: Option<Demo>,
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

/// Returns None, after bringing the existing window forward, when Setup
/// is already running.
pub fn single_instance() -> Option<InstanceGuard> {
    unsafe {
        let handle = CreateMutexW(None, true, w!("Local\\PoPoSetupSingleInstance")).ok()?;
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

/// Create the window, start the install and run until the window closes.
pub fn run(demo: Option<Demo>) -> Result<()> {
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
            w!("PoPo Setup"),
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
        let app = App {
            hwnd,
            factory,
            fonts,
            target: None,
            brush: None,
            dpi: dpi_x,
            opened: now,
            last_frame: now,
            reduce_motion: !client_animations_enabled(),
            phase: Phase::Installing { since: now },
            progress: 0.0,
            previous: install::installed_version(),
            webview2_needed: !install::webview2_installed(),
            demo,
            outcome: Arc::new(Mutex::new(None)),
            hover: None,
            pressed: None,
            focus: Button::Retry,
            show_focus: false,
            tracking_mouse: false,
            taskbar: None,
            timer_running: false,
        };
        APP.with(|slot| *slot.borrow_mut() = Some(app));

        update_title(hwnd, "PoPo Setup");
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
            app.start_install();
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
                app.pressed = app.button_at(point);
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
            let effect = with_app(|app| app.key(key)).unwrap_or(Effect::None);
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
        std::thread::spawn(move || {
            let result = match demo {
                Some(Demo::Succeed) => {
                    std::thread::sleep(Duration::from_millis(2400));
                    Ok(())
                }
                Some(Demo::Fail) => {
                    std::thread::sleep(Duration::from_millis(1800));
                    Err(Failure::Exit(2))
                }
                None => install::run_installer(true),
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
                            Err(failure) => {
                                let (title, detail) = failure.describe(self.webview2_needed);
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
                let hold = if self.previous.is_some() {
                    HOLD_AFTER_UPDATE
                } else {
                    HOLD_AFTER_FRESH
                };
                if t >= FILL_DURATION + hold {
                    effect = Effect::Close;
                }
            }
            Phase::Failed { .. } => {
                // The intro may still be playing; stop once it is done.
                if open_for >= INTRO_TOTAL {
                    self.stop_timer();
                }
            }
        }

        if self.reduce_motion && matches!(self.phase, Phase::Failed { .. }) {
            self.stop_timer();
        }
        self.sync_taskbar();
        self.invalidate();
        effect
    }

    /// Window title; it doubles as the status for screen readers.
    fn title(&self) -> String {
        match &self.phase {
            Phase::Failed { title, .. } => format!("PoPo Setup - {title}"),
            Phase::Finishing { .. } => "PoPo Setup - Done".to_string(),
            Phase::Installing { .. } => "PoPo Setup".to_string(),
        }
    }

    fn activate(&mut self, button: Button) -> Effect {
        match button {
            Button::Close => Effect::Close,
            Button::Retry => {
                self.phase = Phase::Installing {
                    since: Instant::now(),
                };
                self.progress = 0.0;
                self.hover = None;
                self.webview2_needed = !install::webview2_installed();
                self.start_install();
                self.ensure_timer();
                update_title(self.hwnd, &self.title());
                Effect::None
            }
        }
    }

    fn key(&mut self, key: u16) -> Effect {
        if !matches!(self.phase, Phase::Failed { .. }) {
            return Effect::None;
        }
        match key {
            k if k == VK_ESCAPE.0 => Effect::Close,
            k if k == VK_RETURN.0 || k == VK_SPACE.0 => self.activate(self.focus),
            k if k == VK_TAB.0 || k == VK_LEFT.0 || k == VK_RIGHT.0 => {
                self.focus = match self.focus {
                    Button::Retry => Button::Close,
                    Button::Close => Button::Retry,
                };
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
            }
            if matches!(self.phase, Phase::Finishing { .. }) && self.progress >= 0.999 {
                let _ = taskbar.SetProgressState(self.hwnd, TBPF_NOPROGRESS);
            }
        }
    }

    /// Which button, if any, is under a client-area point (in pixels).
    fn button_at(&self, point: POINT) -> Option<Button> {
        if !matches!(self.phase, Phase::Failed { .. }) {
            return None;
        }
        let scale = self.dpi as f32 / 96.0;
        let (x, y) = (point.x as f32 / scale, point.y as f32 / scale);
        button_rects()
            .into_iter()
            .find(|(_, r)| x >= r.left && x < r.right && y >= r.top && y < r.bottom)
            .map(|(button, _)| button)
    }

    fn status_text(&self) -> String {
        match &self.phase {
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
                    self.draw_progress(&target, &brush);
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

    unsafe fn draw_logo(
        &self,
        target: &ID2D1HwndRenderTarget,
        brush: &ID2D1SolidColorBrush,
        t: f32,
    ) {
        let width = logo::COLUMNS as f32 * CELL;
        let left = (WIDTH - width) / 2.0;
        let top = LOGO_TOP;
        let offset = logo::ECHO_OFFSET as f32;
        let animate = !self.reduce_motion;

        // The light band only means "working", so it runs only while
        // installing and fades out over the fill when the install ends.
        let wave_strength = match &self.phase {
            Phase::Installing { .. } if animate => ((t - INTRO_TOTAL) / 0.4).clamp(0.0, 1.0),
            Phase::Finishing { since, .. } if animate => {
                1.0 - (since.elapsed().as_secs_f32() / FILL_DURATION).clamp(0.0, 1.0)
            }
            _ => 0.0,
        };

        // Echo layer first: the squares are drawn over it.
        for &(c, r) in logo::SQUARES.iter() {
            let (c, r) = (c as f32, r as f32);
            let appear = if animate {
                ease_out_quart((t - ECHO_DELAY - (c + r) * CELL_STAGGER) / CELL_DURATION)
            } else {
                1.0
            };
            if appear <= 0.0 {
                continue;
            }
            let phase = (c + r) / 32.0 - t / WAVE_PERIOD;
            let band = (0.5 + 0.5 * (phase * std::f32::consts::TAU).cos()).powi(8);
            let alpha = (ECHO_ALPHA + 0.42 * band * wave_strength) * appear;
            let radius = CELL * 0.47 * (0.5 + 0.5 * appear);
            brush.SetColor(&color(INK, alpha));
            target.FillEllipse(
                &D2D1_ELLIPSE {
                    point: D2D_POINT_2F {
                        x: left + (c + offset + 0.5) * CELL,
                        y: top + (r + offset + 0.5) * CELL,
                    },
                    radiusX: radius,
                    radiusY: radius,
                },
                brush,
            );
        }

        for &(c, r) in logo::SQUARES.iter() {
            let (c, r) = (c as f32, r as f32);
            let appear = if animate {
                ease_out_quart((t - (c + r) * CELL_STAGGER) / CELL_DURATION)
            } else {
                1.0
            };
            if appear <= 0.0 {
                continue;
            }
            let half = CELL * logo::SQUARE_SIZE * (0.5 + 0.5 * appear) / 2.0;
            let (cx, cy) = (left + (c + 0.5) * CELL, top + (r + 0.5) * CELL);
            brush.SetColor(&color(INK, appear));
            target.FillRoundedRectangle(
                &D2D1_ROUNDED_RECT {
                    rect: rect(cx - half, cy - half, cx + half, cy + half),
                    radiusX: CELL * 0.08,
                    radiusY: CELL * 0.08,
                },
                brush,
            );
        }
    }

    unsafe fn draw_progress(&self, target: &ID2D1HwndRenderTarget, brush: &ID2D1SolidColorBrush) {
        let (left, right) = (BAR_INSET, WIDTH - BAR_INSET);
        let radius = BAR_HEIGHT / 2.0;
        brush.SetColor(&color(TRACK, 1.0));
        target.FillRoundedRectangle(
            &D2D1_ROUNDED_RECT {
                rect: rect(left, BAR_TOP, right, BAR_TOP + BAR_HEIGHT),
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
                    rect: rect(left, BAR_TOP, fill, BAR_TOP + BAR_HEIGHT),
                    radiusX: radius,
                    radiusY: radius,
                },
                brush,
            );
        }
    }

    unsafe fn draw_buttons(&self, target: &ID2D1HwndRenderTarget, brush: &ID2D1SolidColorBrush) {
        for (button, bounds) in button_rects() {
            let hovered = self.hover == Some(button);
            let pressed = self.pressed == Some(button);
            let label = match button {
                Button::Retry => "Try again",
                Button::Close => "Close",
            };
            let shape = D2D1_ROUNDED_RECT {
                rect: bounds,
                radiusX: 8.0,
                radiusY: 8.0,
            };
            if button == Button::Retry {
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
            let ink = if button == Button::Retry || hovered {
                INK
            } else {
                SECONDARY
            };
            self.draw_text(target, brush, label, &self.fonts.button, ink, 1.0, bounds);
        }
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
        let make =
            |size: f32, weight: DWRITE_FONT_WEIGHT, wrap: bool| -> Result<IDWriteTextFormat> {
                let format = dwrite.CreateTextFormat(
                    family,
                    None,
                    weight,
                    DWRITE_FONT_STYLE_NORMAL,
                    DWRITE_FONT_STRETCH_NORMAL,
                    size,
                    w!("en-us"),
                )?;
                format.SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER)?;
                if wrap {
                    format.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_NEAR)?;
                    format.SetWordWrapping(DWRITE_WORD_WRAPPING_WRAP)?;
                } else {
                    format.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER)?;
                }
                Ok(format)
            };
        Ok(Fonts {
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

fn ease_out_quart(x: f32) -> f32 {
    let x = x.clamp(0.0, 1.0);
    1.0 - (1.0 - x).powi(4)
}

#[cfg(test)]
mod tests {
    use super::{button_rects, ease_out_quart, to_px, HEIGHT, WIDTH};

    #[test]
    fn easing_is_clamped_and_monotonic() {
        assert_eq!(ease_out_quart(-1.0), 0.0);
        assert_eq!(ease_out_quart(2.0), 1.0);
        assert!(ease_out_quart(0.25) < ease_out_quart(0.5));
    }

    #[test]
    fn layout_fits_the_window() {
        for (_, r) in button_rects() {
            assert!(r.left >= 0.0 && r.right <= WIDTH && r.bottom <= HEIGHT);
        }
        assert_eq!(to_px(WIDTH, 144), 660);
    }
}
