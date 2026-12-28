//! Windows 托盘菜单使用独立的桌面磨砂层，保留前景窗口的透明阴影。

use std::{cell::RefCell, ffi::c_void, mem, ptr};
use windows_sys::{
    Win32::{
        Foundation::{
            ERROR_CLASS_ALREADY_EXISTS, GetLastError, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM,
        },
        Graphics::{
            Dwm::{
                DWMSBT_TRANSIENTWINDOW, DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_USE_IMMERSIVE_DARK_MODE,
                DwmExtendFrameIntoClientArea, DwmSetWindowAttribute,
            },
            Gdi::{ClientToScreen, CreateRoundRectRgn, DeleteObject, SetWindowRgn},
        },
        System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
        UI::{
            Controls::MARGINS,
            HiDpi::GetDpiForWindow,
            WindowsAndMessaging::{
                CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, HTTRANSPARENT,
                RegisterClassW, SW_HIDE, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_SHOWWINDOW,
                SetWindowPos, ShowWindow, WM_ERASEBKGND, WM_NCHITTEST, WNDCLASSW, WS_DISABLED,
                WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
            },
        },
    },
    core::BOOL,
    w,
};

thread_local! {
    static BACKDROP: RefCell<Option<Backdrop>> = const { RefCell::new(None) };
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Bounds {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    radius: i32,
}

impl Bounds {
    /// 将整个原生矩形放进前景圆角，系统合成即使忽略窗口区域也不会在角落露底。
    fn from_client(origin: POINT, client: RECT, dpi: u32, inset: f64, radius: f64) -> Option<Self> {
        if dpi == 0 {
            return None;
        }
        let scale = dpi as f64 / 96.0;
        // 圆弧与 45° 对角线的交点给出四边最小内缩量，另留一物理像素给抗锯齿。
        let corner = radius * (1.0 - std::f64::consts::FRAC_1_SQRT_2);
        let edge = ((inset + corner) * scale).ceil() as i32 + 1;
        let inner_radius = ((inset + radius) * scale - f64::from(edge)).max(0.0);
        let width = client.right - client.left - 2 * edge;
        let height = client.bottom - client.top - 2 * edge;
        if width <= 0 || height <= 0 {
            return None;
        }
        Some(Self {
            x: origin.x + edge,
            y: origin.y + edge,
            width,
            height,
            radius: (inner_radius.ceil() as i32).min(width.min(height) / 2),
        })
    }
}

struct Backdrop {
    hwnd: HWND,
    bounds: Option<Bounds>,
}

impl Backdrop {
    /// 在托盘 UI 线程创建无背景刷和不可激活的独立磨砂窗口。
    fn create() -> Option<Self> {
        let class = w!("MiraiPlayerTrayBackdrop");
        // 安全：窗口和背景效果全部由所属 UI 线程操作。
        unsafe {
            let instance = GetModuleHandleW(ptr::null());
            let window_class = WNDCLASSW {
                lpfnWndProc: Some(window_proc),
                hInstance: instance,
                lpszClassName: class,
                ..Default::default()
            };
            if RegisterClassW(&window_class) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
                return None;
            }
            let hwnd = CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
                class,
                ptr::null(),
                WS_POPUP | WS_DISABLED,
                0,
                0,
                0,
                0,
                ptr::null_mut(),
                ptr::null_mut(),
                instance,
                ptr::null(),
            );
            if hwnd.is_null() {
                return None;
            }
            let backdrop = Self { hwnd, bounds: None };
            apply_acrylic(hwnd).then_some(backdrop)
        }
    }

    /// 按圆角裁切磨砂区域，并把它定位在前景菜单下面。
    fn position(&mut self, foreground: HWND, bounds: Bounds, opening: bool) -> bool {
        if self.bounds == Some(bounds) && !opening {
            return true;
        }
        // 安全：句柄在当前 UI 线程有效；SetWindowRgn 成功时由系统持有区域。
        unsafe {
            let diameter = bounds.radius * 2;
            let region = CreateRoundRectRgn(0, 0, bounds.width, bounds.height, diameter, diameter);
            if region.is_null() {
                return false;
            }
            if SetWindowRgn(self.hwnd, region, 1) == 0 {
                DeleteObject(region);
                return false;
            }
            if SetWindowPos(
                self.hwnd,
                foreground,
                bounds.x,
                bounds.y,
                bounds.width,
                bounds.height,
                SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
            ) == 0
            {
                return false;
            }
        }
        self.bounds = Some(bounds);
        true
    }
}

impl Drop for Backdrop {
    /// 销毁小窗时一并释放系统磨砂和裁切区域。
    fn drop(&mut self) {
        // 安全：窗口始终由创建它的 UI 线程销毁。
        unsafe { DestroyWindow(self.hwnd) };
    }
}

/// 只让 DWM 绘制磨砂，原生后景不拦截鼠标。
unsafe extern "system" fn window_proc(hwnd: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match message {
        WM_ERASEBKGND => 1,
        WM_NCHITTEST => HTTRANSPARENT as LRESULT,
        // 安全：将其余消息原样交给 Win32 默认过程。
        _ => unsafe { DefWindowProcW(hwnd, message, w, l) },
    }
}

/// 无焦点小窗优先采用兼容的 Accent Acrylic，必要时尝试 Win11 系统临时窗亚克力。
fn apply_acrylic(hwnd: HWND) -> bool {
    let build = windows_version::OsVersion::current().build;
    if build >= 17763 && apply_accent(hwnd) {
        return true;
    }
    if build < 22621 {
        return false;
    }
    let dark = 1i32;
    let material = DWMSBT_TRANSIENTWINDOW;
    let margins = MARGINS {
        cxLeftWidth: -1,
        cxRightWidth: -1,
        cyTopHeight: -1,
        cyBottomHeight: -1,
    };
    // 安全：DWM 同步读取 Win32 类型，不保留栈地址。
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
            ptr::from_ref(&dark).cast(),
            mem::size_of_val(&dark) as u32,
        );
        DwmExtendFrameIntoClientArea(hwnd, &margins) >= 0
            && DwmSetWindowAttribute(
                hwnd,
                DWMWA_SYSTEMBACKDROP_TYPE as u32,
                ptr::from_ref(&material).cast(),
                mem::size_of_val(&material) as u32,
            ) >= 0
    }
}

/// 动态调用与 Tauri window-vibrancy 相同的兼容接口，并保留其执行结果。
fn apply_accent(hwnd: HWND) -> bool {
    #[repr(C)]
    struct AccentPolicy {
        state: u32,
        flags: u32,
        color: u32,
        animation: u32,
    }
    #[repr(C)]
    struct CompositionAttribute {
        attribute: u32,
        data: *mut c_void,
        size: usize,
    }
    type SetComposition = unsafe extern "system" fn(HWND, *const CompositionAttribute) -> BOOL;
    const WCA_ACCENT_POLICY: u32 = 19;
    const ACCENT_ENABLE_ACRYLICBLURBEHIND: u32 = 4;
    // 安全：系统入口使用 Win32 调用约定和原生 ABI，User32 已由当前窗口加载。
    unsafe {
        let module = GetModuleHandleW(w!("user32.dll"));
        if module.is_null() {
            return false;
        }
        let Some(function) =
            GetProcAddress(module, c"SetWindowCompositionAttribute".as_ptr().cast())
        else {
            return false;
        };
        let set_composition =
            mem::transmute::<unsafe extern "system" fn() -> isize, SetComposition>(function);
        let mut accent = AccentPolicy {
            state: ACCENT_ENABLE_ACRYLICBLURBEHIND,
            flags: 0,
            // ABGR 的轻量深色底由前景继续叠加当前玻璃材质。
            color: u32::from_le_bytes([19, 22, 29, 36]),
            animation: 0,
        };
        set_composition(
            hwnd,
            &CompositionAttribute {
                attribute: WCA_ACCENT_POLICY,
                data: ptr::from_mut(&mut accent).cast(),
                size: mem::size_of::<AccentPolicy>(),
            },
        ) != 0
    }
}

/// 查询前景客户区在桌面的实际像素位置和 DPI。
fn foreground_bounds(foreground: HWND, inset: f64, radius: f64) -> Option<Bounds> {
    let mut origin = POINT::default();
    let mut client = RECT::default();
    // 安全：查询前景 HWND，结果写入有效的栈变量。
    unsafe {
        if GetClientRect(foreground, &mut client) == 0
            || ClientToScreen(foreground, &mut origin) == 0
        {
            return None;
        }
        Bounds::from_client(origin, client, GetDpiForWindow(foreground), inset, radius)
    }
}

/// 前景成功显示后才打开磨砂，原生失败时保持 CSS 材质。
pub(super) fn show(foreground: HWND, inset: f64, radius: f64) -> bool {
    // Windows 10 的 Accent Acrylic 底图按矩形合成，会露出托盘的四个圆角。
    // 在这些系统由 WebView 的同一圆角外壳绘制玻璃、描边和阴影。
    if windows_version::OsVersion::current().build < 22_000 {
        return false;
    }
    BACKDROP.with_borrow_mut(|slot| {
        if slot.is_none() {
            *slot = Backdrop::create();
        }
        place(slot, foreground, inset, radius, true).unwrap_or(false)
    })
}

/// 跟随前景位置和 DPI 变化，返回磨砂更新的结果。
pub(super) fn sync(foreground: HWND, inset: f64, radius: f64) -> Option<bool> {
    BACKDROP.with_borrow_mut(|slot| {
        slot.as_ref()?.bounds?;
        place(slot, foreground, inset, radius, false)
    })
}

/// 定位失败时销毁后景，避免桌面上留下独立磨砂层。
fn place(
    slot: &mut Option<Backdrop>,
    foreground: HWND,
    inset: f64,
    radius: f64,
    opening: bool,
) -> Option<bool> {
    let backdrop = slot.as_mut()?;
    let placed = foreground_bounds(foreground, inset, radius)
        .is_some_and(|bounds| backdrop.position(foreground, bounds, opening));
    if !placed {
        *slot = None;
    }
    Some(placed)
}

/// 收起时隐藏磨砂窗口，下一次右键复用同一个窗口。
pub(super) fn hide() {
    BACKDROP.with_borrow_mut(|slot| {
        if let Some(backdrop) = slot {
            backdrop.bounds = None;
            // 安全：窗口只在持有其句柄的 UI 线程显示和隐藏。
            unsafe { ShowWindow(backdrop.hwnd, SW_HIDE) };
        }
    });
}

/// 前景销毁时同步释放磨砂窗口。
pub(super) fn destroy() {
    BACKDROP.with_borrow_mut(|slot| *slot = None);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 125% DPI 下保留透明阴影和圆角，定位兼容负坐标显示器。
    #[test]
    fn backdrop_bounds_follow_the_menu_not_the_shadow() {
        let bounds = Bounds::from_client(
            POINT { x: -320, y: 730 },
            RECT {
                left: 0,
                top: 0,
                right: 370,
                bottom: 500,
            },
            120,
            24.0,
            18.0,
        );
        assert_eq!(
            bounds,
            Some(Bounds {
                x: -282,
                y: 768,
                width: 294,
                height: 424,
                radius: 15,
            })
        );
    }

    /// 不依赖 SetWindowRgn 裁切，检查各缩放比例下矩形四角均在前景圆弧以内。
    #[test]
    fn rectangular_acrylic_stays_inside_all_four_corners() {
        for dpi in [96, 108, 120, 144, 168, 192, 240, 288] {
            let scale = f64::from(dpi) / 96.0;
            let width = (296.0 * scale).round() as i32;
            let height = (400.0 * scale).round() as i32;
            let client = RECT {
                left: 0,
                top: 0,
                right: width,
                bottom: height,
            };
            let bounds = Bounds::from_client(POINT::default(), client, dpi, 24.0, 18.0)
                .expect("正常托盘尺寸需要磨砂层");
            let center = (24.0 + 18.0) * scale;
            for x in [bounds.x, width - bounds.x - bounds.width] {
                for y in [bounds.y, height - bounds.y - bounds.height] {
                    let distance = (center - f64::from(x)).hypot(center - f64::from(y));
                    assert!(distance <= 18.0 * scale - 1.0, "DPI {dpi} 的磨砂层超出圆角");
                }
            }
        }
    }

    /// 在具备桌面亚克力的系统验证原生效果可设置，且窗口保持隐藏不可聚焦。
    #[test]
    #[ignore = "需要支持桌面亚克力的 Windows 环境"]
    fn acrylic_creates_a_hidden_unfocusable_window() {
        use windows_sys::Win32::UI::{
            Input::KeyboardAndMouse::IsWindowEnabled,
            WindowsAndMessaging::{GWL_EXSTYLE, GetWindowLongW, IsWindowVisible},
        };

        let backdrop = Backdrop::create().expect("Windows 应接受托盘亚克力效果");
        // 安全：句柄由当前测试线程创建，查询不改变窗口的可见或聚焦状态。
        unsafe {
            assert_eq!(IsWindowVisible(backdrop.hwnd), 0);
            assert_eq!(IsWindowEnabled(backdrop.hwnd), 0);
            assert_ne!(
                GetWindowLongW(backdrop.hwnd, GWL_EXSTYLE) as u32 & WS_EX_NOACTIVATE,
                0
            );
        }
    }
}
