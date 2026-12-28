//! 桌面能力：独立窗口的创建、恢复与应用退出行为。

pub(crate) mod appearance;
pub(crate) mod autostart;
pub(crate) mod global_shortcuts;
pub(crate) mod location;
#[cfg(target_os = "windows")]
pub(crate) mod media_session;
pub(crate) mod settings;
#[cfg(target_os = "windows")]
pub(crate) mod shadow_hit_test;
#[cfg(target_os = "windows")]
pub(crate) mod task_switcher;
pub(crate) mod tray;
#[cfg(target_os = "windows")]
mod tray_backdrop;
pub(crate) mod tray_menu;
pub(crate) mod windows;
