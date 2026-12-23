use serde::{Deserialize, Serialize};
use tauri::Manager;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackCredential {
    user_id: String,
    token: String,
}

// 限定为主窗口、当前应用标识和音乐服务，隔离开发版的设备授权。
fn credential_target(window: &tauri::WebviewWindow, server: &str) -> Result<String, String> {
    if window.label() != "main" || server.len() > 512 || server.chars().any(char::is_control) {
        return Err("无法访问网易云播放授权".into());
    }
    Ok(format!("{}/netease/{server}", window.config().identifier))
}

// 启动时只读取本应用的设备授权，普通应用设置中不包含凭证。
#[tauri::command]
pub fn read_playback_credential(
    window: tauri::WebviewWindow,
    server: String,
) -> Result<Option<PlaybackCredential>, String> {
    let target = credential_target(&window, &server)?;
    #[cfg(windows)]
    return crate::credential_vault::read(&target);
    #[cfg(not(windows))]
    {
        let _ = target;
        Ok(None)
    }
}

// 扫码后原子替换系统凭据，解除关联时删除对应服务的记录。
#[tauri::command]
pub fn write_playback_credential(
    window: tauri::WebviewWindow,
    server: String,
    credential: Option<PlaybackCredential>,
) -> Result<(), String> {
    let target = credential_target(&window, &server)?;
    #[cfg(windows)]
    {
        if let Some(credential) = &credential {
            if credential.user_id.is_empty()
                || credential.user_id.len() > 20
                || !credential.user_id.bytes().all(|c| c.is_ascii_digit())
                || credential.token.len() != 43
                || !credential
                    .token
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            {
                return Err("播放授权格式无效".into());
            }
        }
        return crate::credential_vault::write(&target, credential.as_ref());
    }
    #[cfg(not(windows))]
    {
        let _ = (target, credential);
        Err("当前系统不支持保存桌面播放授权".into())
    }
}
