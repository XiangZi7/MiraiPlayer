//! 自定义托盘菜单：缓存透明 WebView、最小 IPC、工作区定位和原生菜单回退。

use super::tray;
use serde::Deserialize;
use std::sync::{
    Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalRect, PhysicalSize,
    WebviewWindow, Window, WindowEvent, Wry, menu::Menu,
};
#[cfg(target_os = "windows")]
use tauri::{Rect, WebviewUrl, WebviewWindowBuilder, utils::config::Color, webview::PageLoadEvent};

pub(crate) const TRAY_LABEL: &str = "tray";
const CONTENT_WIDTH: f64 = 248.0;
const INITIAL_HEIGHT: f64 = 352.0;
const SURFACE_INSET: f64 = 24.0;
#[cfg(target_os = "windows")]
const CORNER_RADIUS: f64 = 18.0;
const MENU_GAP: f64 = 4.0;
#[cfg(target_os = "windows")]
const READY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(8);
// 与桌面卡片一样，短时重开复用窗口，持续隐藏一分钟后归还 WebView。
const IDLE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

pub(crate) struct TrayMenuState {
    ready: AtomicBool,
    #[cfg(target_os = "windows")]
    creating: AtomicBool,
    // destroy 投递后等待 Destroyed，把这段时间的右键交给新页面。
    releasing: AtomicBool,
    idle_task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    shown: AtomicBool,
    wanted: AtomicBool,
    generation: AtomicU64,
    opening: AtomicU64,
    acting: AtomicBool,
    // 只在后台命令/纠偏任务中取得；UI 回调永不等待此锁。
    placement: Mutex<()>,
    height: Mutex<f64>,
    anchor: Mutex<Option<PhysicalRect<f64, u32>>>,
    fallback: Mutex<Option<Menu<Wry>>>,
    native_menu_active: AtomicBool,
}
impl Default for TrayMenuState {
    /// 首次右键前仅保留菜单尺寸和开合状态。
    fn default() -> Self {
        Self {
            ready: AtomicBool::new(false),
            #[cfg(target_os = "windows")]
            creating: AtomicBool::new(false),
            releasing: AtomicBool::new(false),
            idle_task: Mutex::new(None),
            shown: AtomicBool::new(false),
            wanted: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            opening: AtomicU64::new(0),
            acting: AtomicBool::new(false),
            placement: Mutex::new(()),
            height: Mutex::new(INITIAL_HEIGHT),
            anchor: Mutex::new(None),
            fallback: Mutex::new(None),
            native_menu_active: AtomicBool::new(false),
        }
    }
}
struct AtomicGuard<'a>(&'a AtomicBool);
impl<'a> AtomicGuard<'a> {
    fn acquire(flag: &'a AtomicBool) -> Option<Self> {
        flag.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self(flag))
    }
}
impl Drop for AtomicGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// 页面代号和开合代号相互独立，正常收起不会使缓存 Vue 的尺寸 session 失效。
#[derive(Clone, Copy)]
struct OpenRequest {
    generation: u64,
    opening: u64,
}
/// 每次右键取消旧回收任务，已进 UI 队列的任务还会核对开合代号。
fn new_request(state: &TrayMenuState) -> OpenRequest {
    cancel_idle_release(state);
    state.wanted.store(true, Ordering::Release);
    OpenRequest {
        generation: state.generation.load(Ordering::Acquire),
        opening: state.opening.fetch_add(1, Ordering::AcqRel) + 1,
    }
}
/// 首次尺寸握手只接续仍未取消的最新右键，后续尺寸变化不会重复弹出。
fn finish_loading(state: &TrayMenuState) -> Option<OpenRequest> {
    if state.ready.swap(true, Ordering::AcqRel) || !state.wanted.load(Ordering::Acquire) {
        return None;
    }
    Some(OpenRequest {
        generation: state.generation.load(Ordering::Acquire),
        opening: state.opening.load(Ordering::Acquire),
    })
}
/// 仅让当前已就绪且未开始销毁的页面显示最新一次右键请求。
fn valid_request(state: &TrayMenuState, request: OpenRequest) -> bool {
    state.ready.load(Ordering::Acquire)
        && !state.releasing.load(Ordering::Acquire)
        && state.wanted.load(Ordering::Acquire)
        && state.generation.load(Ordering::Acquire) == request.generation
        && state.opening.load(Ordering::Acquire) == request.opening
}
fn invalidate_visibility(state: &TrayMenuState) -> bool {
    state.opening.fetch_add(1, Ordering::AcqRel);
    state.wanted.store(false, Ordering::Release);
    state.shown.swap(false, Ordering::AcqRel)
}

#[derive(Clone, Copy, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TrayAction {
    Main,
    Mini,
    Lyrics,
    Media,
    Settings,
    Exit,
    Prev,
    Toggle,
    Next,
}

impl TrayAction {
    /// 播放控制沿用主窗口事件值，执行时保持菜单展开。
    fn player_action(self) -> Option<&'static str> {
        match self {
            Self::Prev => Some("previous"),
            Self::Toggle => Some("toggle"),
            Self::Next => Some("next"),
            _ => None,
        }
    }
}
fn ensure_tray(label: &str) -> Result<(), String> {
    if label == TRAY_LABEL {
        Ok(())
    } else {
        Err("此操作只允许托盘菜单窗口调用".into())
    }
}
fn ensure_generation(current: u64, requested: u64) -> Result<(), String> {
    if current == requested {
        Ok(())
    } else {
        Err("托盘页面已更新，旧请求已取消".into())
    }
}

/// 只允许已显示菜单的当前页面发出操作。
fn ensure_open_session(state: &TrayMenuState, generation: u64) -> Result<(), String> {
    ensure_generation(state.generation.load(Ordering::Acquire), generation)?;
    if !state.shown.load(Ordering::Acquire) {
        return Err("请先打开托盘菜单".into());
    }
    Ok(())
}

/// 验证音量百分比，拒绝越界值和非有限数值。
fn valid_volume(volume: f64) -> bool {
    (0.0..=100.0).contains(&volume)
}

fn valid_height(height: f64) -> bool {
    height.is_finite() && (220.0..=640.0).contains(&height)
}

/// 将状态、原生 show/hide/menu 和事件通知放到同一 UI 执行序列。
/// 不持有 placement 锁跨越此 await，也不阻塞 UI 线程等待后台任务。
async fn on_ui_thread<T, F>(app: &AppHandle, task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
{
    let (sender, receiver) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = sender.send(task(&handle));
    })
    .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        receiver
            .recv()
            .unwrap_or_else(|_| Err("托盘 UI 任务已取消".into()))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// 保存 Windows 自定义菜单失败时使用的原生菜单。
#[cfg(target_os = "windows")]
pub(crate) fn remember_native_menu(app: &AppHandle, menu: &Menu<Wry>) -> Result<(), String> {
    *app.state::<TrayMenuState>()
        .fallback
        .lock()
        .map_err(|_| "托盘回退菜单不可用")? = Some(menu.clone());
    Ok(())
}

/// 首次右键或回收后的右键按需创建菜单，重复请求共用一个创建任务。
#[cfg(target_os = "windows")]
fn prepare_window(app: &AppHandle) {
    if app.state::<TrayMenuState>().releasing.load(Ordering::Acquire)
        || app.get_webview_window(TRAY_LABEL).is_some()
    {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<TrayMenuState>();
        let Some(_guard) = AtomicGuard::acquire(&state.creating) else {
            return;
        };
        if app.get_webview_window(TRAY_LABEL).is_none() {
            watch_readiness(&app, state.generation.load(Ordering::Acquire));
            if let Err(error) = create_window(&app) {
                eprintln!("{error}；继续使用原生托盘菜单");
                let _ = app.run_on_main_thread({
                    let app = app.clone();
                    move || restore_native_menu(&app)
                });
            }
        }
    });
}

/// 在后台工作线程创建隐藏菜单，等待页面就绪和首次尺寸测量。
#[cfg(target_os = "windows")]
fn create_window(app: &AppHandle) -> Result<(), String> {
    let window = super::appearance::configure_webview(WebviewWindowBuilder::new(
        app,
        TRAY_LABEL,
        WebviewUrl::App("index.html#/desktop/tray".into()),
    ))
    .title("MiraiPlayer · 托盘菜单")
    .inner_size(
        CONTENT_WIDTH + SURFACE_INSET * 2.0,
        INITIAL_HEIGHT + SURFACE_INSET * 2.0,
    )
    .decorations(false)
    .transparent(true)
    .background_color(Color(0, 0, 0, 0))
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .visible(false)
    .focused(false)
    .on_page_load(|window, payload| {
        if matches!(payload.event(), PageLoadEvent::Started) {
            begin_page(window.app_handle());
        }
    })
    .build()
    .map_err(|error| format!("创建托盘菜单失败：{error}"))?;
    super::shadow_hit_test::add_surface_window(&window, SURFACE_INSET, CORNER_RADIUS)
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// 重载时作废旧页，同时保留新页面加载期间收到的右键。
#[cfg(target_os = "windows")]
fn begin_page(app: &AppHandle) {
    let state = app.state::<TrayMenuState>();
    let generation = state.generation.fetch_add(1, Ordering::AcqRel) + 1;
    if state.ready.swap(false, Ordering::AcqRel) {
        cancel_pending(app);
    }
    watch_readiness(app, generation);
}

/// 窗口创建或页面加载一直无响应时恢复原生菜单，旧页面的计时器不能影响新页面。
#[cfg(target_os = "windows")]
fn watch_readiness(app: &AppHandle, generation: u64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(READY_TIMEOUT).await;
        let _ = on_ui_thread(&app, move |app| {
            let state = app.state::<TrayMenuState>();
            if !state.ready.load(Ordering::Acquire)
                && !state.native_menu_active.load(Ordering::Acquire)
                && state.generation.load(Ordering::Acquire) == generation
            {
                eprintln!("等待自定义托盘菜单就绪超时；继续使用原生托盘菜单");
                enable_native_menu(app);
                cancel_pending(app);
            }
            Ok(())
        })
        .await;
    });
}

/// 窗口销毁或打开失败时作废旧页，恢复原生菜单。
fn restore_native_menu(app: &AppHandle) {
    let state = app.state::<TrayMenuState>();
    state.generation.fetch_add(1, Ordering::AcqRel);
    state.ready.store(false, Ordering::Release);
    enable_native_menu(app);
    cancel_pending(app);
}

/// 在 UI 线程启用原生菜单，避免同一次点击同时打开两种菜单。
fn enable_native_menu(app: &AppHandle) {
    let state = app.state::<TrayMenuState>();
    if state.native_menu_active.load(Ordering::Acquire) {
        return;
    }
    let menu = state.fallback.lock().ok().and_then(|menu| menu.clone());
    if let (Some(icon), Some(menu)) = (app.tray_by_id(tray::TRAY_ICON_ID), menu) {
        match icon.set_menu(Some(menu)) {
            Ok(()) => state.native_menu_active.store(true, Ordering::Release),
            Err(error) => eprintln!("恢复原生托盘菜单失败：{error}"),
        }
    }
}

/// 停止上次隐藏的倒计时，反复收起不会累积后台任务。
fn cancel_idle_release(state: &TrayMenuState) {
    if let Some(task) = state.idle_task.lock().unwrap().take() {
        task.abort();
    }
}

/// 只回收同一页面上仍然隐藏的那一次会话，排队中的右键和加载中的页面优先。
fn can_release(state: &TrayMenuState, hidden: OpenRequest) -> bool {
    state.generation.load(Ordering::Acquire) == hidden.generation
        && state.opening.load(Ordering::Acquire) == hidden.opening
        && state.ready.load(Ordering::Acquire)
        && !state.shown.load(Ordering::Acquire)
        && !state.wanted.load(Ordering::Acquire)
        && !state.releasing.load(Ordering::Acquire)
        && !state.native_menu_active.load(Ordering::Acquire)
}

/// 由 UI 线程确认隐藏和销毁，失败时继续复用原窗口，不影响原生菜单回退。
fn schedule_idle_release(app: &AppHandle) {
    let state = app.state::<TrayMenuState>();
    let hidden = OpenRequest {
        generation: state.generation.load(Ordering::Acquire),
        opening: state.opening.load(Ordering::Acquire),
    };
    if !can_release(&state, hidden) {
        return;
    }
    cancel_idle_release(&state);
    let handle = app.clone();
    *state.idle_task.lock().unwrap() = Some(tauri::async_runtime::spawn(async move {
        tokio::time::sleep(IDLE_TIMEOUT).await;
        let app = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            let state = app.state::<TrayMenuState>();
            if !can_release(&state, hidden) {
                return;
            }
            let Some(window) = app.get_webview_window(TRAY_LABEL) else {
                return;
            };
            if !matches!(window.is_visible(), Ok(false)) {
                return;
            }
            state.releasing.store(true, Ordering::Release);
            if let Err(error) = window.destroy() {
                state.releasing.store(false, Ordering::Release);
                eprintln!("回收隐藏的托盘菜单失败：{error}");
            }
        });
    }));
}

/// 左键托盘和原生关闭也作废在途显示，即使窗口尚未真正 show。
/// 此函数只由 UI 事件或 on_ui_thread 调用。
pub(crate) fn cancel_pending(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(TRAY_LABEL) {
        let _ = hide_popup(&window);
    } else {
        invalidate_visibility(&app.state::<TrayMenuState>());
    }
}
/// 收起菜单后保留短时缓存，连续打开时取消回收。
fn hide_popup(window: &WebviewWindow) -> Result<(), String> {
    let app = window.app_handle();
    let was_shown = invalidate_visibility(&app.state::<TrayMenuState>());
    #[cfg(target_os = "windows")]
    super::tray_backdrop::hide();
    window.hide().map_err(|error| error.to_string())?;
    if was_shown {
        let _ = app.emit_to(TRAY_LABEL, "tray-closed", ());
    }
    schedule_idle_release(app);
    Ok(())
}

fn constrained_size(height: f64, work: PhysicalSize<u32>, scale: f64) -> LogicalSize<f64> {
    LogicalSize::new(
        (CONTENT_WIDTH + SURFACE_INSET * 2.0).min((work.width as f64 / scale - 16.0).max(1.0)),
        (height.ceil() + SURFACE_INSET * 2.0).min((work.height as f64 / scale - 16.0).max(1.0)),
    )
}
/// 按托盘图标和工作区对齐菜单本体，允许可穿透的透明阴影伸到任务栏上。
fn popup_position(
    icon: PhysicalRect<f64, u32>,
    size: PhysicalSize<u32>,
    area: PhysicalRect<i32, u32>,
    scale: f64,
) -> PhysicalPosition<i32> {
    let gap = MENU_GAP * scale;
    let inset = SURFACE_INSET * scale;
    let width = size.width as f64 - 2.0 * inset;
    let height = size.height as f64 - 2.0 * inset;
    let left = area.position.x as f64;
    let top = area.position.y as f64;
    let right = left + area.size.width as f64;
    let bottom = top + area.size.height as f64;
    let min_x = left + gap;
    let min_y = top + gap;
    let max_x = (right - width - gap).max(min_x);
    let max_y = (bottom - height - gap).max(min_y);
    let icon_right = icon.position.x + icon.size.width as f64;
    let icon_bottom = icon.position.y + icon.size.height as f64;
    let icon_center_x = (icon.position.x + icon_right) / 2.0;
    let (x, y) = if icon_center_x < left {
        (min_x, icon_bottom - height)
    } else if icon_center_x >= right {
        (max_x, icon_bottom - height)
    } else {
        let above = icon.position.y - height - gap;
        let y = if above >= min_y || icon.position.y - top >= bottom - icon_bottom {
            above
        } else {
            icon_bottom + gap
        };
        (icon_right - width, y)
    };
    PhysicalPosition::new(
        (x.clamp(min_x, max_x) - inset).round() as i32,
        (y.clamp(min_y, max_y) - inset).round() as i32,
    )
}
fn contains(
    point: PhysicalPosition<f64>,
    origin: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
) -> bool {
    point.x >= origin.x as f64
        && point.y >= origin.y as f64
        && point.x < origin.x as f64 + size.width as f64
        && point.y < origin.y as f64 + size.height as f64
}

fn place_popup(window: &WebviewWindow) -> Result<(), String> {
    update_popup(window, None)
}
/// 所有调用均在后台命令/事件 spawn 内；不丢弃竞争请求，按最新状态串行应用。
fn update_popup(window: &WebviewWindow, update: Option<(f64, u64)>) -> Result<(), String> {
    let app = window.app_handle();
    let state = app.state::<TrayMenuState>();
    let _placement = state.placement.lock().map_err(|_| "托盘定位状态不可用")?;
    if let Some((height, generation)) = update {
        ensure_generation(state.generation.load(Ordering::Acquire), generation)?;
        *state.height.lock().map_err(|_| "托盘尺寸状态不可用")? = height;
    }
    let icon = *state.anchor.lock().map_err(|_| "托盘位置状态不可用")?;
    let center = icon.map(|icon| {
        PhysicalPosition::new(
            icon.position.x + icon.size.width as f64 / 2.0,
            icon.position.y + icon.size.height as f64 / 2.0,
        )
    });
    let monitor = window
        .available_monitors()
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|monitor| {
            center.is_some_and(|point| contains(point, *monitor.position(), *monitor.size()))
        })
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or("找不到托盘所在显示器")?;
    let area = *monitor.work_area();
    let scale = monitor.scale_factor();
    let height = *state.height.lock().map_err(|_| "托盘尺寸状态不可用")?;
    let desired = constrained_size(height, area.size, scale);
    let current_scale = window.scale_factor().map_err(|error| error.to_string())?;
    let actual = window.inner_size().map_err(|error| error.to_string())?;
    let changed = (actual.width as f64 - desired.width * current_scale).abs() > 1.0
        || (actual.height as f64 - desired.height * current_scale).abs() > 1.0;
    if changed {
        // 保留逻辑尺寸；跨屏由 WM_DPICHANGED 缩放，不能先应用目标屏的物理尺寸。
        window
            .set_size(desired)
            .map_err(|error| error.to_string())?;
    }
    let outer = window.outer_size().map_err(|error| error.to_string())?;
    let predicted = if changed {
        PhysicalSize::new(
            (desired.width * scale).round() as u32,
            (desired.height * scale).round() as u32,
        )
    } else {
        PhysicalSize::new(
            (outer.width as f64 / current_scale * scale).round() as u32,
            (outer.height as f64 / current_scale * scale).round() as u32,
        )
    };
    let icon = icon.unwrap_or(PhysicalRect {
        position: PhysicalPosition::new(
            area.position.x as f64 + area.size.width as f64 - 16.0 * scale,
            area.position.y as f64 + area.size.height as f64,
        ),
        size: PhysicalSize::new(0, 0),
    });
    let position = popup_position(icon, predicted, area, scale);
    if window.outer_position().map_err(|error| error.to_string())? != position {
        window
            .set_position(position)
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}
fn request_snapshot(app: &AppHandle) {
    let _ = app.emit_to("main", "player-ready", ());
    let _ = app.emit_to("main", "settings-ready", ());
}

/// 从托盘右键记录打开意图，页面加载期间由首次尺寸握手接续。
#[cfg(target_os = "windows")]
pub(crate) fn open_at(app: &AppHandle, pointer: PhysicalPosition<f64>, rect: Rect) {
    match request_open(app, pointer, rect) {
        Ok(Some(request)) => queue_show(app, request),
        Ok(None) => prepare_window(app),
        Err(error) => {
            eprintln!("记录托盘菜单位置失败：{error}");
            restore_native_menu(app);
        }
    }
}

/// 在原生右键 Up 回调内记录图标边界和开合代号，图标无有效尺寸时沿用点击坐标。
#[cfg(target_os = "windows")]
fn request_open(
    app: &AppHandle,
    pointer: PhysicalPosition<f64>,
    rect: Rect,
) -> Result<Option<OpenRequest>, String> {
    let state = app.state::<TrayMenuState>();
    if state.native_menu_active.load(Ordering::Acquire) {
        return Ok(None);
    }
    if !pointer.x.is_finite() || !pointer.y.is_finite() {
        return Err("托盘位置无效".into());
    }
    let position = rect.position.to_physical::<f64>(1.0);
    let size = rect.size.to_physical::<u32>(1.0);
    let anchor =
        if size.width > 0 && size.height > 0 && position.x.is_finite() && position.y.is_finite() {
            PhysicalRect { position, size }
        } else {
            PhysicalRect {
                position: pointer,
                size: PhysicalSize::new(0, 0),
            }
        };
    *state.anchor.lock().map_err(|_| "托盘位置状态不可用")? = Some(anchor);
    let request = new_request(&state);
    Ok(valid_request(&state, request).then_some(request))
}

/// 在后台定位并打开当前菜单，避免在托盘回调里等待窗口调用。
fn queue_show(app: &AppHandle, request: OpenRequest) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = show(&app, request).await {
            eprintln!("打开自定义托盘菜单失败：{error}");
        }
    });
}

/// 完成定位后重新确认开合代号，只有当前请求失败时才恢复原生菜单。
async fn show(app: &AppHandle, request: OpenRequest) -> Result<(), String> {
    if !valid_request(&app.state::<TrayMenuState>(), request) {
        return Ok(());
    }
    let placement = app
        .get_webview_window(TRAY_LABEL)
        .ok_or_else(|| "托盘菜单窗口不可用".to_string())
        .and_then(|window| place_popup(&window));
    // 定位可能等待 UI/DPI；取消、重载或较新的右键已经让旧请求失效。
    on_ui_thread(app, move |app| {
        let state = app.state::<TrayMenuState>();
        if !valid_request(&state, request) {
            return Ok(());
        }
        let result = (|| {
            placement?;
            let window = app
                .get_webview_window(TRAY_LABEL)
                .ok_or("托盘菜单窗口不可用")?;
            state.shown.store(true, Ordering::Release);
            window.show().map_err(|error| error.to_string())?;
            if !valid_request(&state, request) {
                return Ok(());
            }
            window.set_focus().map_err(|error| error.to_string())?;
            if !valid_request(&state, request) {
                return Ok(());
            }
            #[cfg(target_os = "windows")]
            let native_backdrop = window.hwnd().ok().is_some_and(|hwnd| {
                super::tray_backdrop::show(hwnd.0, SURFACE_INSET, CORNER_RADIUS)
            });
            #[cfg(not(target_os = "windows"))]
            let native_backdrop = false;
            app.emit_to(
                TRAY_LABEL,
                "tray-opened",
                serde_json::json!({
                    "miniEnabled": app.state::<tray::TrayPreferences>().enabled(),
                    "nativeBackdrop": native_backdrop,
                }),
            )
            .map_err(|error| error.to_string())?;
            request_snapshot(app);
            Ok(())
        })();
        if result.is_err() && valid_request(&state, request) {
            restore_native_menu(app);
        }
        result
    })
    .await
}

/// 订阅完成立即索取外观和播放状态，让首次右键在定位和测量期间就能接收快照。
#[tauri::command]
pub(crate) async fn start_tray_session(window: WebviewWindow) -> Result<u64, String> {
    ensure_tray(window.label())?;
    on_ui_thread(window.app_handle(), |app| {
        request_snapshot(app);
        Ok(app
            .state::<TrayMenuState>()
            .generation
            .load(Ordering::Acquire))
    })
    .await
}

/// 订阅/尺寸握手携带页面代号，旧页在途请求不能撤销新页的原生回退。
#[tauri::command]
pub(crate) async fn resize_tray_menu(
    window: WebviewWindow,
    content_height: f64,
    generation: u64,
) -> Result<(), String> {
    ensure_tray(window.label())?;
    if !valid_height(content_height) {
        return Err("托盘菜单高度无效".into());
    }
    update_popup(&window, Some((content_height, generation)))?;
    let app = window.app_handle();
    // placement 已释放；同一 UI 事务内核对代号并消费加载期间的打开意图。
    let request = on_ui_thread(app, move |app| {
        let state = app.state::<TrayMenuState>();
        ensure_generation(state.generation.load(Ordering::Acquire), generation)?;
        if state.ready.load(Ordering::Acquire) {
            return Ok(None);
        }
        if state.native_menu_active.load(Ordering::Acquire) {
            let icon = app
                .tray_by_id(tray::TRAY_ICON_ID)
                .ok_or("系统托盘尚未就绪")?;
            icon.set_menu(None::<Menu<Wry>>)
                .map_err(|error| error.to_string())?;
            state.native_menu_active.store(false, Ordering::Release);
        }
        let request = finish_loading(&state);
        // 首次加载期间用户可能已左键取消，此时没有显示过，也需要回收。
        if request.is_none() {
            schedule_idle_release(app);
        }
        Ok(request)
    })
    .await?;
    if let Some(request) = request {
        queue_show(app, request);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn dismiss_tray_menu(
    window: WebviewWindow,
    generation: u64,
) -> Result<(), String> {
    ensure_tray(window.label())?;
    on_ui_thread(window.app_handle(), move |app| {
        ensure_generation(
            app.state::<TrayMenuState>()
                .generation
                .load(Ordering::Acquire),
            generation,
        )?;
        cancel_pending(app);
        Ok(())
    })
    .await
}

/// 在当前托盘页面调整主播放器音量，及时收起菜单也保留拖动的最终值。
#[tauri::command]
pub(crate) fn set_tray_volume(
    window: WebviewWindow,
    volume: f64,
    generation: u64,
) -> Result<(), String> {
    ensure_tray(window.label())?;
    if !valid_volume(volume) {
        return Err("托盘音量无效".into());
    }
    let app = window.app_handle();
    ensure_generation(
        app.state::<TrayMenuState>()
            .generation
            .load(Ordering::Acquire),
        generation,
    )?;
    app.emit_to(
        "main",
        "player-action",
        serde_json::json!({ "type": "volume", "value": volume }),
    )
    .map_err(|error| error.to_string())
}

/// 在当前托盘会话执行播放控制，或先收起菜单再打开所选窗口。
#[tauri::command]
pub(crate) async fn run_tray_action(
    window: WebviewWindow,
    action: TrayAction,
    generation: u64,
) -> Result<(), String> {
    ensure_tray(window.label())?;
    let app = window.app_handle();
    let state = app.state::<TrayMenuState>();
    ensure_generation(state.generation.load(Ordering::Acquire), generation)?;
    let _guard = AtomicGuard::acquire(&state.acting).ok_or("托盘操作正在处理中")?;
    let revision = on_ui_thread(app, move |app| {
        let state = app.state::<TrayMenuState>();
        ensure_open_session(&state, generation)?;
        if action == TrayAction::Mini && !app.state::<tray::TrayPreferences>().enabled() {
            return Err("迷你播放器已在设置中关闭。".into());
        }
        if let Some(player_action) = action.player_action() {
            app.emit_to(
                "main",
                "player-action",
                serde_json::json!({ "type": player_action }),
            )
            .map_err(|error| error.to_string())?;
            return Ok(None);
        }
        // 先在 UI 线程真正收起，再创建/聚焦目标，避免 menu/mini 互抢焦点。
        let popup = app
            .get_webview_window(TRAY_LABEL)
            .ok_or("托盘菜单窗口不可用")?;
        hide_popup(&popup)?;
        Ok(Some(state.opening.load(Ordering::Acquire)))
    })
    .await?;
    let Some(revision) = revision else {
        return Ok(());
    };
    let anchor = app.state::<tray::TrayPreferences>().anchor();
    let result = match action {
        TrayAction::Main => tray::focus_main(app),
        TrayAction::Mini => {
            super::windows::show_desktop_window(
                app,
                super::windows::DesktopWindowKind::Mini,
                anchor,
            )
            .await
        }
        TrayAction::Lyrics => {
            super::windows::show_desktop_window(
                app,
                super::windows::DesktopWindowKind::Lyrics,
                anchor,
            )
            .await
        }
        TrayAction::Media => {
            super::windows::show_desktop_window(
                app,
                super::windows::DesktopWindowKind::Media,
                anchor,
            )
            .await
        }
        TrayAction::Settings => super::settings::open_settings_window(app.clone()).await,
        TrayAction::Exit => {
            app.exit(0);
            Ok(())
        }
        TrayAction::Prev | TrayAction::Toggle | TrayAction::Next => unreachable!(),
    };
    if result.is_err() {
        // 若用户已收起/左键恢复/再次右键，不因旧操作失败重新抢回菜单焦点。
        let request = on_ui_thread(app, move |app| {
            let state = app.state::<TrayMenuState>();
            if state.ready.load(Ordering::Acquire)
                && state.generation.load(Ordering::Acquire) == generation
                && state.opening.load(Ordering::Acquire) == revision
            {
                Ok(Some(new_request(&state)))
            } else {
                Ok(None)
            }
        })
        .await;
        if let Ok(Some(request)) = request {
            let _ = show(app, request).await;
        }
    }
    result
}

/// 区分空闲回收与意外销毁，旧页面的 IPC 失效，销毁期间的最后一次右键继续有效。
fn finish_idle_release(state: &TrayMenuState) -> bool {
    if !state.releasing.swap(false, Ordering::AcqRel) {
        return false;
    }
    state.ready.store(false, Ordering::Release);
    state.generation.fetch_add(1, Ordering::AcqRel);
    true
}

/// 处理失焦、正常回收与异常回退，旧窗口真正销毁后才能重建同名窗口。
pub(crate) fn handle_window_event(window: &Window, event: &WindowEvent) {
    if window.label() != TRAY_LABEL {
        return;
    }
    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
    }
    match event {
        WindowEvent::Focused(false) => {
            let state = window.app_handle().state::<TrayMenuState>();
            // 加载中的隐藏窗口从未取得焦点，不能取消等待页面的首次右键。
            if state.shown.load(Ordering::Acquire) {
                cancel_pending(window.app_handle());
            }
        }
        WindowEvent::CloseRequested { .. } => cancel_pending(window.app_handle()),
        WindowEvent::Destroyed => {
            #[cfg(target_os = "windows")]
            super::tray_backdrop::destroy();
            let app = window.app_handle();
            let state = app.state::<TrayMenuState>();
            cancel_idle_release(&state);
            if finish_idle_release(&state) {
                #[cfg(target_os = "windows")]
                if state.wanted.load(Ordering::Acquire) {
                    prepare_window(app);
                }
            } else {
                restore_native_menu(app);
            }
        }
        WindowEvent::Resized(_)
        | WindowEvent::ScaleFactorChanged { .. }
        | WindowEvent::Moved(_)
        | WindowEvent::Focused(true) => {
            if window
                .app_handle()
                .state::<TrayMenuState>()
                .shown
                .load(Ordering::Acquire)
            {
                #[cfg(target_os = "windows")]
                if window.hwnd().ok().is_some_and(|hwnd| {
                    super::tray_backdrop::sync(hwnd.0, SURFACE_INSET, CORNER_RADIUS) == Some(false)
                }) {
                    let _ = window
                        .app_handle()
                        .emit_to(TRAY_LABEL, "tray-backdrop-changed", false);
                }
                if let Some(popup) = window.app_handle().get_webview_window(TRAY_LABEL) {
                    tauri::async_runtime::spawn(async move {
                        if let Err(error) = place_popup(&popup) {
                            eprintln!("校准托盘菜单位置失败：{error}");
                        }
                    });
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 页面启动前的右键由首次尺寸握手接续，后续尺寸变更不重复打开。
    #[test]
    fn first_right_click_survives_initial_page_load() {
        let state = TrayMenuState::default();
        let early = new_request(&state);
        assert!(!valid_request(&state, early));

        state.generation.fetch_add(1, Ordering::AcqRel);
        let request = finish_loading(&state).expect("应接续首次右键");
        assert_eq!(request.opening, early.opening);
        assert!(valid_request(&state, request));
        assert!(finish_loading(&state).is_none());
    }

    /// 握手前多次右键只打开最新请求，左键收起可取消之后的等待。
    #[test]
    fn pending_right_clicks_keep_only_the_latest_intent() {
        let state = TrayMenuState::default();
        let first = new_request(&state);
        let latest = new_request(&state);
        let request = finish_loading(&state).expect("应接续最新右键");
        assert_eq!(request.opening, latest.opening);
        assert!(!valid_request(&state, first));

        let waiting = TrayMenuState::default();
        new_request(&waiting);
        invalidate_visibility(&waiting);
        assert!(finish_loading(&waiting).is_none());
    }

    /// 首次加载途中取消也应回收；快速重开、再次收起或重载后旧倒计时不能销毁新窗口。
    #[test]
    fn idle_release_only_matches_the_last_hidden_session() {
        let state = TrayMenuState::default();
        new_request(&state);
        invalidate_visibility(&state);
        let hidden = OpenRequest {
            generation: 0,
            opening: 2,
        };
        assert!(!can_release(&state, hidden));
        assert!(finish_loading(&state).is_none());
        assert!(can_release(&state, hidden));
        let reopened = new_request(&state);
        assert!(valid_request(&state, reopened));
        assert!(!can_release(&state, hidden));
        state.shown.store(true, Ordering::Release);
        assert!(invalidate_visibility(&state));
        assert!(!can_release(&state, hidden));
        let latest = OpenRequest {
            generation: 0,
            opening: 4,
        };
        assert!(can_release(&state, latest));
        state.generation.fetch_add(1, Ordering::AcqRel);
        assert!(!can_release(&state, latest));
        assert!(!finish_idle_release(&state), "意外销毁应走原生回退");
    }

    /// 销毁请求和系统确认之间的右键必须等新页面握手，旧 IPC 不能再控制菜单。
    #[test]
    fn right_click_during_idle_release_survives_recreation() {
        let state = TrayMenuState::default();
        finish_loading(&state);
        state.releasing.store(true, Ordering::Release);
        let delayed = new_request(&state);
        assert!(!valid_request(&state, delayed));
        assert!(finish_idle_release(&state));
        assert!(state.wanted.load(Ordering::Acquire));
        assert!(!state.ready.load(Ordering::Acquire));
        assert!(
            ensure_generation(state.generation.load(Ordering::Acquire), delayed.generation).is_err()
        );
        state.generation.fetch_add(1, Ordering::AcqRel);
        let request = finish_loading(&state).unwrap();
        assert_eq!(request.opening, delayed.opening);
        assert!(valid_request(&state, request));
        assert!(!valid_request(&state, delayed));
    }

    /// 紧凑菜单的可交互边界留在工作区，透明外缘可以覆盖任务栏。
    #[test]
    fn compact_popup_stays_above_a_bottom_taskbar() {
        let work = PhysicalRect {
            position: PhysicalPosition::new(0, 0),
            size: PhysicalSize::new(1920, 1040),
        };
        let icon = PhysicalRect {
            position: PhysicalPosition::new(1900.0, 1060.0),
            size: PhysicalSize::new(16, 16),
        };
        let size = constrained_size(INITIAL_HEIGHT, work.size, 1.0);
        assert_eq!(size, LogicalSize::new(296.0, 400.0));
        assert_eq!(
            popup_position(icon, size.to_physical(1.0), work, 1.0),
            PhysicalPosition::new(1644, 660)
        );
    }

    /// 托盘上、下首沿用主播放器事件名称，音量滑块仅接受有效百分比。
    #[test]
    fn playback_controls_use_player_events_and_finite_percentages() {
        let prev: TrayAction = serde_json::from_str("\"prev\"").expect("上一首托盘动作");
        let next: TrayAction = serde_json::from_str("\"next\"").expect("下一首托盘动作");
        assert_eq!(prev.player_action(), Some("previous"));
        assert_eq!(next.player_action(), Some("next"));
        assert_eq!(TrayAction::Toggle.player_action(), Some("toggle"));
        assert_eq!(TrayAction::Main.player_action(), None);
        for volume in [0.0, 48.5, 100.0] {
            assert!(valid_volume(volume));
        }
        for volume in [-1.0, 101.0, f64::NAN, f64::INFINITY] {
            assert!(!valid_volume(volume));
        }
    }
}
