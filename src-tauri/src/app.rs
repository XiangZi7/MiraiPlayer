use crate::desktop::{appearance, settings, tray, tray_menu, windows};
use crate::storage;

// 组装应用插件、命令、托盘和窗口生命周期，业务实现留在各自模块。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    #[cfg(target_os = "windows")]
    crate::desktop::media_session::set_app_identity(&context.config().identifier);
    context.set_default_window_icon(Some(tauri::include_image!("./icons/128x128.png")));
    let builder = tauri::Builder::default();
    // 单实例最先注册，重复启动只恢复已有窗口及其正在播放的会话。
    #[cfg(any(target_os = "macos", windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        if let Err(error) = tray::focus_main(app) {
            eprintln!("无法恢复主播放器窗口：{error}");
        }
    }));
    builder
        .manage(tray::TrayPreferences::default())
        .manage(tray_menu::TrayMenuState::default())
        .manage(storage::StorageState::default())
        .manage(storage::local_audio::LocalAudioState::default())
        .manage(crate::tuneweave::Accounts::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_asynchronous_uri_scheme_protocol(
            "mirai-audio-cache",
            storage::playback_cache::serve,
        )
        .register_asynchronous_uri_scheme_protocol(
            "mirai-local-audio",
            storage::local_audio::serve,
        )
        .invoke_handler(tauri::generate_handler![
            crate::netease_mv::netease_mv_detail,
            crate::netease_mv::netease_mv_playback,
            crate::tuneweave::tuneweave_begin_login,
            crate::tuneweave_catalog::tuneweave_kugou_search_hash,
            crate::tuneweave::tuneweave_finish_login,
            crate::tuneweave::tuneweave_cancel_login,
            crate::tuneweave::tuneweave_logout,
            crate::tuneweave::tuneweave_account,
            crate::tuneweave::tuneweave_playback,
            crate::tuneweave::tuneweave_favorites,
            crate::tuneweave::account_playlists::tuneweave_kugou_account_playlists,
            crate::tuneweave::account_playlists::tuneweave_kugou_account_playlist_tracks,
            crate::tuneweave::tuneweave_kugou_track_hash,
            crate::tuneweave::tuneweave_set_favorite,
            crate::updater::updater_check_source,
            crate::updater::updater_can_install,
            crate::updater::updater_restart,
            crate::playback_credential::read_playback_credential,
            crate::playback_credential::write_playback_credential,
            windows::open_desktop_window,
            windows::resize_desktop_surface,
            windows::set_desktop_lock,
            windows::set_lyric_island,
            tray::set_tray_mini,
            tray::set_close_to_tray,
            tray_menu::start_tray_session,
            tray_menu::resize_tray_menu,
            tray_menu::dismiss_tray_menu,
            tray_menu::run_tray_action,
            tray_menu::set_tray_volume,
            settings::open_settings_window,
            #[cfg(target_os = "windows")]
            crate::desktop::media_session::update_system_media_session,
            crate::desktop::location::reset_location_permission,
            storage::get_storage_info,
            storage::update_storage_config,
            storage::choose_storage_directory,
            storage::open_storage_directory,
            storage::clear_audio_cache,
            storage::playback_cache::find_playback_cache,
            storage::playback_cache::cache_playback_audio,
            storage::local_audio::list_local_audio_tracks,
            storage::local_audio::pick_local_audio_tracks,
            storage::local_audio::register_downloaded_local_audio,
            storage::local_audio::open_local_audio,
            storage::list_downloads,
            storage::download_catalog_track,
            storage::cancel_catalog_download
        ])
        .setup(|app| {
            let _main_window = appearance::create_main_window(app.handle())?;
            #[cfg(target_os = "windows")]
            crate::desktop::media_session::install(&_main_window);
            #[cfg(desktop)]
            tray::create(app)?;
            Ok(())
        })
        .on_window_event(windows::handle_window_event)
        .run(context)
        .expect("启动 MiraiPlayer 失败");
}
