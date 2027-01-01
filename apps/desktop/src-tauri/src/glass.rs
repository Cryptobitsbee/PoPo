// glass.rs — the blurred desktop behind the pill.
//
// The pill window is much larger than the pill and never takes focus, so
// Windows' own acrylic (as on the main window) would fill the whole rectangle
// and turn solid grey. Instead the system compositor draws the desktop behind
// the window, clipped to the pill's rounded rectangle, under the transparent
// web page. The page reports where the pill is; its colour tint stays in CSS.

use std::cell::RefCell;

use windows::core::Interface;
use windows::Foundation::Numerics::{Vector2, Vector3};
use windows::System::{DispatcherQueue, DispatcherQueueController};
use windows::Win32::Foundation::{BOOL, HWND};
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_HOSTBACKDROPBRUSH};
use windows::Win32::System::WinRT::Composition::ICompositorDesktopInterop;
use windows::Win32::System::WinRT::{
    CreateDispatcherQueueController, DispatcherQueueOptions, DQTAT_COM_NONE, DQTYPE_THREAD_CURRENT,
};
use windows::UI::Composition::Desktop::DesktopWindowTarget;
use windows::UI::Composition::{CompositionRoundedRectangleGeometry, Compositor, ContainerVisual};
use windows::UI::ViewManagement::UISettings;

struct Glass {
    _queue: Option<DispatcherQueueController>,
    _target: DesktopWindowTarget,
    root: ContainerVisual,
    clip: CompositionRoundedRectangleGeometry,
}

thread_local! {
    /// Made on first use, on the thread that owns the pill window. `None`
    /// inside means the blur isn't available, so it isn't tried again.
    static GLASS: RefCell<Option<Option<Glass>>> = const { RefCell::new(None) };
}

impl Glass {
    fn new(hwnd: HWND) -> windows::core::Result<Self> {
        // The compositor needs a dispatcher queue on its thread.
        let queue = if DispatcherQueue::GetForCurrentThread().is_ok() {
            None
        } else {
            let options = DispatcherQueueOptions {
                dwSize: std::mem::size_of::<DispatcherQueueOptions>() as u32,
                threadType: DQTYPE_THREAD_CURRENT,
                apartmentType: DQTAT_COM_NONE,
            };
            // SAFETY: a plain call with a filled-in struct.
            Some(unsafe { CreateDispatcherQueueController(options) }?)
        };

        let on = BOOL::from(true);
        // SAFETY: the window is live and the attribute is a BOOL of this size.
        unsafe {
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_HOSTBACKDROPBRUSH,
                (&on as *const BOOL).cast(),
                std::mem::size_of::<BOOL>() as u32,
            )?;
        }

        let compositor = Compositor::new()?;
        let interop: ICompositorDesktopInterop = compositor.cast()?;
        // SAFETY: the window is live. Not topmost: it lies under the web view.
        let target = unsafe { interop.CreateDesktopWindowTarget(hwnd, false)? };
        let root = compositor.CreateContainerVisual()?;
        let clip = compositor.CreateRoundedRectangleGeometry()?;
        root.SetClip(&compositor.CreateGeometricClipWithGeometry(&clip)?)?;
        let backdrop = compositor.CreateSpriteVisual()?;
        backdrop.SetRelativeSizeAdjustment(Vector2 { X: 1.0, Y: 1.0 })?;
        backdrop.SetBrush(&compositor.CreateHostBackdropBrush()?)?;
        root.Children()?.InsertAtTop(&backdrop)?;
        target.SetRoot(&root)?;
        Ok(Self {
            _queue: queue,
            _target: target,
            root,
            clip,
        })
    }

    /// Move the blur to the pill. All values are physical pixels.
    fn place(&self, rect: [f32; 4], opacity: f32) -> windows::core::Result<()> {
        let [x, y, width, height] = rect;
        let size = Vector2 {
            X: width,
            Y: height,
        };
        self.root.SetOffset(Vector3 { X: x, Y: y, Z: 0.0 })?;
        self.root.SetSize(size)?;
        self.root.SetOpacity(opacity)?;
        self.clip.SetSize(size)?;
        self.clip.SetCornerRadius(Vector2 {
            X: height / 2.0,
            Y: height / 2.0,
        })
    }
}

/// Windows 11 with Settings → Personalisation → Colours → Transparency on.
fn transparency_on() -> bool {
    UISettings::new()
        .and_then(|settings| settings.AdvancedEffectsEnabled())
        .unwrap_or(false)
}

/// Put the blur behind the pill, whose rectangle is in physical pixels. The
/// page converts with its own `devicePixelRatio`, which also includes the
/// Windows text-size setting that the window's scale factor leaves out.
/// Returns whether it is showing, so the page knows it can use a see-through
/// tint. Synchronous, so it runs on the window's own thread.
#[tauri::command]
pub fn cmd_set_pill_glass(
    window: tauri::WebviewWindow,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    opacity: f64,
) -> bool {
    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    let rect = [x, y, width, height].map(|value| value as f32);
    let visible = if transparency_on() {
        opacity.clamp(0.0, 1.0) as f32
    } else {
        0.0
    };
    GLASS.with(|slot| {
        let mut slot = slot.borrow_mut();
        let glass = slot.get_or_insert_with(|| {
            Glass::new(HWND(hwnd.0 as _))
                .map_err(|error| tracing::warn!("pill glass unavailable: {error}"))
                .ok()
        });
        match glass {
            Some(glass) => glass.place(rect, visible).is_ok() && transparency_on(),
            None => false,
        }
    })
}
