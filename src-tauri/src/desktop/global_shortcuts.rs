use serde::Deserialize;
use tauri::WebviewWindow;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ShortcutConfig {
    enabled: bool,
    toggle: String,
    previous: String,
    next: String,
    show: String,
}

/// 仅对主窗口和设置窗公布当前桌面构建的全局按键能力。
#[tauri::command]
pub(crate) fn global_shortcuts_supported(window: WebviewWindow) -> bool {
    cfg!(target_os = "windows") && matches!(window.label(), "main" | "settings")
}

/// 应用整份快捷键草稿，拒绝来源不明的设置请求。
#[tauri::command]
pub(crate) async fn configure_global_shortcuts(
    window: WebviewWindow,
    config: ShortcutConfig,
) -> Result<(), String> {
    if !global_shortcuts_supported(window.clone()) {
        return Err("当前环境无法注册全局快捷键。".to_owned());
    }
    #[cfg(target_os = "windows")]
    return windows_shortcuts::configure(window, config).await;
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (
            config.enabled,
            config.toggle,
            config.previous,
            config.next,
            config.show,
        );
        Err("当前环境无法注册全局快捷键。".to_owned())
    }
}

#[cfg(target_os = "windows")]
pub(crate) use windows_shortcuts::{ShortcutState, plugin};

#[cfg(target_os = "windows")]
mod windows_shortcuts {
    use super::ShortcutConfig;
    use std::{collections::BTreeMap, sync::Mutex};
    use tauri::{AppHandle, Emitter, Manager, WebviewWindow, Wry, plugin::TauriPlugin};
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState as KeyState};

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Action {
        Toggle,
        Previous,
        Next,
        Show,
    }

    impl Action {
        /// 沿用托盘和系统媒体会话的动作名称。
        fn event(self) -> Option<&'static str> {
            match self {
                Self::Toggle => Some("toggle"),
                Self::Previous => Some("previous"),
                Self::Next => Some("next"),
                Self::Show => None,
            }
        }
    }

    type Bindings = BTreeMap<u32, (Shortcut, Action)>;

    #[derive(Default)]
    pub(crate) struct ShortcutState {
        /// 快捷键事件只短暂读取已提交的动作表。
        active: Mutex<Bindings>,
        /// 系统注册会去 UI 线程执行，提交串行化与动作表分别加锁。
        update: tokio::sync::Mutex<()>,
    }

    /// 绑定监听只响应首次按下，并共享当前主播放器而不是启动第二套播放逻辑。
    pub(crate) fn plugin() -> TauriPlugin<Wry> {
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(|app, shortcut, event| {
                if event.state == KeyState::Pressed {
                    dispatch(app, shortcut.id());
                }
            })
            .build()
    }

    /// 设置窗在前台编辑按键时忽略全局播放事件。
    fn dispatch(app: &AppHandle, id: u32) {
        if app
            .get_webview_window("settings")
            .is_some_and(|window| window.is_focused().unwrap_or(false))
        {
            return;
        }
        let state = app.state::<ShortcutState>();
        let action = state
            .active
            .lock()
            .ok()
            .and_then(|map| map.get(&id).map(|(_, action)| *action));
        match action {
            Some(Action::Show) => {
                let _ = super::super::tray::focus_main(app);
            }
            Some(action) => {
                if let Some(event) = action.event() {
                    let _ = app.emit_to(
                        "main",
                        "player-action",
                        serde_json::json!({ "type": event }),
                    );
                }
            }
            None => {}
        }
    }

    /// 普通字符或单独的修饰键不可注册，限制到当前录入器支持的组合。
    fn parse_shortcut(raw: &str) -> Result<Shortcut, String> {
        let error = || "全局快捷键须用 Ctrl 或 Alt 加字母、数字或 F1–F12。".to_owned();
        let (prefix, key) = raw.rsplit_once('+').ok_or_else(error)?;
        let standard_key = matches!(key.as_bytes(), [b'A'..=b'Z' | b'0'..=b'9']);
        let function_key = key
            .strip_prefix('F')
            .and_then(|value| value.parse::<u8>().ok())
            .is_some_and(|number| {
                (1..=12).contains(&number) && key.len() == if number < 10 { 2 } else { 3 }
            });
        if !matches!(
            prefix,
            "Ctrl" | "Alt" | "Ctrl+Alt" | "Ctrl+Shift" | "Alt+Shift" | "Ctrl+Alt+Shift"
        ) || !(standard_key || function_key)
        {
            return Err(error());
        }
        raw.parse().map_err(|_| error())
    }

    /// 按系统规范编号校验重复组合，关闭时仍保留用户下一次可用的配置。
    fn bindings(config: ShortcutConfig) -> Result<Bindings, String> {
        let mut result = Bindings::new();
        for (text, action) in [
            (config.toggle, Action::Toggle),
            (config.previous, Action::Previous),
            (config.next, Action::Next),
            (config.show, Action::Show),
        ] {
            if text.is_empty() {
                continue;
            }
            let shortcut = parse_shortcut(&text)?;
            if result.insert(shortcut.id(), (shortcut, action)).is_some() {
                return Err("一个组合键只能绑定一项全局操作。".to_owned());
            }
        }
        if !config.enabled {
            return Ok(Bindings::new());
        }
        if result.is_empty() {
            return Err("请先录入至少一个全局快捷键。".to_owned());
        }
        Ok(result)
    }

    /// 新绑定全部注册成功后才移除旧绑定，冲突时撤销本次变更。
    fn replace(
        previous: &Bindings,
        next: &Bindings,
        register: impl Fn(Shortcut) -> Result<(), String>,
        unregister: impl Fn(Shortcut) -> Result<(), String>,
    ) -> Result<(), String> {
        let mut added = Vec::new();
        let mut removed = Vec::new();
        let result = (|| {
            for (id, (shortcut, _)) in next {
                if !previous.contains_key(id) {
                    register(*shortcut)?;
                    added.push(*shortcut);
                }
            }
            for (id, (shortcut, _)) in previous {
                if !next.contains_key(id) {
                    unregister(*shortcut)?;
                    removed.push(*shortcut);
                }
            }
            Ok(())
        })();
        if result.is_err() {
            for shortcut in added.into_iter().rev() {
                let _ = unregister(shortcut);
            }
            for shortcut in removed.into_iter().rev() {
                let _ = register(shortcut);
            }
        }
        result
    }

    /// 读取验证后的配置，直到注册和回退完成才替换事件目标。
    pub(super) async fn configure(
        window: WebviewWindow,
        config: ShortcutConfig,
    ) -> Result<(), String> {
        let next = bindings(config)?;
        let state = window.state::<ShortcutState>();
        let _update = state.update.lock().await;
        let busy = || "无法读取活动的全局快捷键。".to_owned();
        let previous = state.active.lock().map_err(|_| busy())?.clone();
        let manager = window.global_shortcut();
        let result = replace(
            &previous,
            &next,
            |shortcut| {
                manager.register(shortcut).map_err(|_| {
                    format!("组合键 {shortcut} 无法注册，可能已被系统或其他应用使用。")
                })
            },
            |shortcut| {
                manager
                    .unregister(shortcut)
                    .map_err(|_| format!("无法释放组合键 {shortcut}。"))
            },
        );
        let mut active = state.active.lock().map_err(|_| busy())?;
        if result.is_ok() {
            *active = next;
        } else {
            active.retain(|_, (shortcut, _)| manager.is_registered(*shortcut));
        }
        result
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::{cell::RefCell, collections::BTreeSet};

        #[test]
        fn registered_binding_conflict_preserves_previous_actions() {
            let old = parse_shortcut("Ctrl+Alt+J").unwrap();
            let first = parse_shortcut("Ctrl+Alt+K").unwrap();
            let second = parse_shortcut("Ctrl+Alt+L").unwrap();
            let before = Bindings::from([(old.id(), (old, Action::Previous))]);
            let after = Bindings::from([
                (first.id(), (first, Action::Toggle)),
                (second.id(), (second, Action::Next)),
            ]);
            let registered = RefCell::new(BTreeSet::from([old.id()]));
            let conflict = Ord::max(first.id(), second.id());
            let outcome = replace(
                &before,
                &after,
                |shortcut| {
                    if shortcut.id() == conflict {
                        return Err("conflict".into());
                    }
                    registered.borrow_mut().insert(shortcut.id());
                    Ok(())
                },
                |shortcut| {
                    registered.borrow_mut().remove(&shortcut.id());
                    Ok(())
                },
            );
            assert_eq!(outcome, Err("conflict".into()));
            assert_eq!(*registered.borrow(), BTreeSet::from([old.id()]));
        }

        #[test]
        fn hotkey_input_requires_a_supported_modifier_and_key() {
            assert!(parse_shortcut("Ctrl+Shift+F12").is_ok());
            for invalid in ["A", "Shift+A", "Ctrl+F13", "Ctrl+A+Alt", "Ctrl+Alt+Delete"] {
                assert!(parse_shortcut(invalid).is_err());
            }
        }
    }
}
