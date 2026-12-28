//! 保留主播放器的系统预览，辅助窗口不单独占用 Alt+Tab。

use tauri::{Window, Wry, plugin::TauriPlugin};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            GWL_EXSTYLE, GetWindowLongW, IsWindowVisible, STYLESTRUCT, SetWindowLongW,
            WM_NCDESTROY, WM_STYLECHANGING, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
        },
    },
};

/// 仅在关闭到托盘后撤销主窗的强制显示标记。最小化仍是可见窗口，不能移除其预览。
pub(crate) fn main_hidden(window: &Window) {
    if let Ok(hwnd) = window.hwnd() {
        // 安全：在关闭事件的 UI 线程上复核可见性。下次 show 时 Tao 会重建主窗口样式。
        unsafe {
            if IsWindowVisible(hwnd.0) == 0 {
                let current = GetWindowLongW(hwnd.0, GWL_EXSTYLE) as u32;
                SetWindowLongW(hwnd.0, GWL_EXSTYLE, (current & !WS_EX_APPWINDOW) as i32);
            }
        }
    }
}

/// 仅调整任务切换属性，保留原生置顶、透明、鼠标穿透和键盘聚焦行为。
fn tool_style(style: u32) -> u32 {
    (style & !WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW
}

/// Tao 显隐窗口时会重写扩展样式，在写入前修正，避免每次打开都短暂注册应用窗口。
unsafe extern "system" fn tool_window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    if message == WM_STYLECHANGING && wparam as i32 == GWL_EXSTYLE && lparam != 0 {
        // 安全：系统在 WM_STYLECHANGING 期间提供可修改的 STYLESTRUCT，不保留指针。
        let change = unsafe { &mut *(lparam as *mut STYLESTRUCT) };
        change.styleNew = tool_style(change.styleNew);
    } else if message == WM_NCDESTROY {
        // 安全：仅撤销当前窗口上本模块安装的回调。
        unsafe { RemoveWindowSubclass(hwnd, Some(tool_window_proc), id) };
    }
    // 安全：原样交还消息链，焦点、快捷键及 WebView 绘制继续由框架处理。
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

/// 在所属 UI 线程安装一次，兼顾已打开的窗口和预热后反复使用的隐藏窗口。
fn mark_tool_window(hwnd: HWND) -> bool {
    // 安全：调用方持有同线程的有效窗口，回调不引用外部状态。
    unsafe {
        let installed = SetWindowSubclass(hwnd, Some(tool_window_proc), 1, 0);
        let current = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        SetWindowLongW(hwnd, GWL_EXSTYLE, tool_style(current) as i32);
        installed != 0 && GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 == tool_style(current)
    }
}

/// 只处理应用明确设为跳过任务栏的窗口，主窗口交给系统生成真实缩略图。
pub(crate) fn plugin() -> TauriPlugin<Wry> {
    tauri::plugin::Builder::new("task-switcher")
        .on_window_ready(|window: Window| {
            if matches!(
                window.label(),
                super::tray_menu::TRAY_LABEL | "mini" | "lyrics" | "media" | "island" | "settings"
            ) && !window.hwnd().is_ok_and(|hwnd| mark_tool_window(hwnd.0))
            {
                eprintln!("设置辅助窗口任务切换样式失败：{}", window.label());
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ptr;
    use windows_sys::{
        Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOPMOST,
            WS_EX_TRANSPARENT, WS_POPUP,
        },
        core::w,
    };

    /// 用真实隐藏窗口模拟 Tao 重写样式，检查每轮显隐和歌词穿透都不会恢复独立入口。
    #[test]
    fn auxiliary_window_resists_repeated_style_resets() {
        // 安全：测试线程只创建和销毁自己的不可见系统控件，不改变桌面焦点。
        unsafe {
            let hwnd = CreateWindowExW(
                WS_EX_APPWINDOW | WS_EX_TOPMOST,
                w!("STATIC"),
                ptr::null(),
                WS_POPUP,
                0,
                0,
                64,
                64,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null(),
            );
            assert!(!hwnd.is_null());
            assert!(mark_tool_window(hwnd));
            for flags in [0, WS_EX_LAYERED | WS_EX_TRANSPARENT, 0] {
                // 置顶由创建时的参数设定，SetWindowLongW 本身不能改变 Z 序。
                let flags = flags | WS_EX_TOPMOST;
                SetWindowLongW(hwnd, GWL_EXSTYLE, (WS_EX_APPWINDOW | flags) as i32);
                let style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
                assert_eq!(style & (WS_EX_APPWINDOW | WS_EX_NOACTIVATE), 0);
                assert_eq!(style & WS_EX_TOOLWINDOW, WS_EX_TOOLWINDOW);
                assert_eq!(style & flags, flags);
            }
            assert_ne!(DestroyWindow(hwnd), 0);
        }
    }

    /// 使用独立的 Tauri 原生窗口验证最小化、收起、恢复以及 DWM 缩略图源，不加载播放数据。
    #[test]
    #[ignore = "需要 Windows 桌面和独立的 Tauri 事件循环"]
    fn main_preview_survives_tray_cycles() {
        use tauri::{WebviewUrl, WebviewWindowBuilder};
        use windows_sys::Win32::{
            Foundation::SIZE,
            Graphics::Dwm::{
                DwmQueryThumbnailSourceSize, DwmRegisterThumbnail, DwmUnregisterThumbnail,
            },
        };
        let app = tauri::Builder::default()
            .any_thread()
            .plugin(plugin())
            .build(tauri::generate_context!())
            .unwrap();
        // 两个空白 WebView 共用隔离的测试目录，不读取用户配置或连接播放器服务。
        let test_window = |label| {
            WebviewWindowBuilder::new(&app, label, WebviewUrl::External("about:blank".parse().unwrap()))
                .data_directory(std::env::temp_dir().join("MiraiPlayer-task-switcher-test"))
                .additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,HardwareMediaKeyHandling,AutofillAiWalletPrivatePasses,AutofillAmbientAutofill")
                .visible(false)
                .focused(false)
                .decorations(false)
                .position(-16000.0, -16000.0)
        };
        let main = test_window("main")
            .inner_size(960.0, 620.0)
            .build()
            .unwrap();
        let menu = test_window("tray").skip_taskbar(true).build().unwrap();
        let source = main.hwnd().unwrap().0;
        let destination = menu.hwnd().unwrap().0;
        // 安全：只查询本测试创建的窗口和缩略图，注册后立即释放缩略图。
        unsafe {
            for _ in 0..2 {
                main.show().unwrap();
                menu.show().unwrap();
                assert_eq!(
                    GetWindowLongW(destination, GWL_EXSTYLE) as u32
                        & (WS_EX_APPWINDOW | WS_EX_TOOLWINDOW),
                    WS_EX_TOOLWINDOW
                );
                menu.hide().unwrap();
                assert_ne!(
                    GetWindowLongW(source, GWL_EXSTYLE) as u32 & WS_EX_APPWINDOW,
                    0
                );
                main.minimize().unwrap();
                assert_ne!(IsWindowVisible(source), 0);
                let mut thumbnail = 0;
                assert_eq!(DwmRegisterThumbnail(destination, source, &mut thumbnail), 0);
                let mut size = SIZE::default();
                let result = DwmQueryThumbnailSourceSize(thumbnail, &mut size);
                DwmUnregisterThumbnail(thumbnail);
                assert_eq!(result, 0);
                assert!(
                    size.cx >= 900 && size.cy >= 600,
                    "预览源 {} × {}",
                    size.cx,
                    size.cy
                );
                main.unminimize().unwrap();
                main.hide().unwrap();
                main_hidden(&main.as_ref().window());
                assert_eq!(
                    GetWindowLongW(source, GWL_EXSTYLE) as u32 & WS_EX_APPWINDOW,
                    0
                );
            }
        }
        menu.destroy().unwrap();
        main.destroy().unwrap();
    }
}
