use tauri::WebviewWindow;

/// 只允许已安装的 Windows 客户端设置其当前用户的登录启动项。
fn supported(window: &WebviewWindow) -> bool {
    cfg!(target_os = "windows") && !tauri::is_dev() && window.label() == "settings"
}

/// 读取系统登录启动许可，空值表示当前运行环境没有此能力。
#[tauri::command]
pub(crate) fn windows_autostart_status(window: WebviewWindow) -> Result<Option<bool>, String> {
    if !supported(&window) {
        return Ok(None);
    }
    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_autostart::ManagerExt;
        return window
            .autolaunch()
            .is_enabled()
            .map(Some)
            .map_err(|_| "无法读取 Windows 开机启动状态。".to_owned());
    }
    #[cfg(not(target_os = "windows"))]
    Ok(None)
}

/// 只有已提交的改变才写入系统，成功后重新读取当前生效状态。
#[cfg(any(target_os = "windows", test))]
fn apply_verified(
    enabled: bool,
    read: impl Fn() -> Result<bool, String>,
    apply: impl FnOnce(bool) -> Result<(), String>,
) -> Result<bool, String> {
    if read()? != enabled {
        apply(enabled)?;
        if read()? != enabled {
            return Err("Windows 尚未确认开机启动设置。".to_owned());
        }
    }
    Ok(enabled)
}

/// 从设置窗提交本应用的唯一启动项，应用前保持系统状态。
#[tauri::command]
pub(crate) fn set_windows_autostart(window: WebviewWindow, enabled: bool) -> Result<bool, String> {
    if !supported(&window) {
        return Err("当前环境无法设置 Windows 开机启动。".to_owned());
    }
    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_autostart::ManagerExt;
        let startup = window.autolaunch();
        return apply_verified(
            enabled,
            || {
                startup
                    .is_enabled()
                    .map_err(|_| "无法读取 Windows 开机启动状态。".to_owned())
            },
            |enable| {
                let result = if enable {
                    startup.enable()
                } else {
                    startup.disable()
                };
                result.map_err(|_| "Windows 拒绝了开机启动设置。".to_owned())
            },
        );
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
        Err("当前环境无法设置 Windows 开机启动。".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn confirmed_state_skips_writes_and_changes_are_read_back() {
        let enabled = Cell::new(false);
        let writes = Cell::new(0);
        let read = || Ok(enabled.get());
        let write = |value| {
            writes.set(writes.get() + 1);
            enabled.set(value);
            Ok(())
        };
        assert_eq!(apply_verified(false, read, write), Ok(false));
        assert_eq!(writes.get(), 0);
        assert_eq!(apply_verified(true, read, write), Ok(true));
        assert!(enabled.get());
        assert_eq!(apply_verified(false, read, write), Ok(false));
        assert_eq!(writes.get(), 2);
    }

    #[test]
    fn refused_or_unconfirmed_changes_never_report_success() {
        assert_eq!(
            apply_verified(true, || Ok(false), |_| Err("denied".into())),
            Err("denied".into())
        );
        assert!(apply_verified(true, || Ok(false), |_| Ok(())).is_err());
        assert!(
            apply_verified(
                true,
                || Err("offline".into()),
                |_| panic!("unexpected write")
            )
            .is_err()
        );
    }
}
