//! The desktop owns the editor. The non-activating edge window only receives
//! a short summary and never moves or resizes the desktop window.
use hopper_core::panel::{Event, Focus, Mode, PanelState};
use hopper_core::userdata::Theme;
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "panel";

pub const EDGE: &str = "edge";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    title: String,
    detail: String,
    request_id: Option<String>,
    history_id: Option<String>,
    count: usize,
    serial: u64,
}

/// What the edge shows while agent prompts wait for the user: the newest one and how many there are.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalNotice {
    detail: String,
    count: usize,
}

/// The expanded edge handle and its resting grip, in logical pixels.
const TAB: (f64, f64) = (52.0, 64.0);
#[cfg(windows)]
const GRIP: (f64, f64) = (12.0, 52.0);
/// Gap between the pill or the open panel and the screen edge.
const MARGIN: f64 = 16.0;
/// The notice pill at the top corner. Narrow on purpose: the transparent rest of the window still takes clicks.
const COMPACT: (f64, f64) = (372.0, 70.0);
/// How far a press has to move to count as a drag and not a click, in physical pixels.
const DRAG_SLOP: i32 = 4;
/// Which edge the panel is stuck to, and where the handle sits along it. Kept between runs.
#[derive(Clone, Copy, Serialize, Deserialize)]
struct Dock {
    right: bool,
    /// Vertical centre of the handle, as a fraction of the work area's height.
    tab: f64,
}

pub struct Panel {
    state: Mutex<PanelState>,
    theme: Mutex<Theme>,
    dock: Mutex<Dock>,
    dock_file: Option<PathBuf>,
    notice: Mutex<Option<Notice>>,
    /// Prompts waiting for the user, oldest first: (approval id, one-line summary).
    approvals: Mutex<Vec<(String, String)>>,
    serial: std::sync::atomic::AtomicU64,
    /// A fullscreen app is in front on the panel's monitor: the window stays hidden whatever the mode.
    suppressed: AtomicBool,
}

impl Panel {
    pub fn new(always_show_tab: bool, theme: Theme) -> Self {
        Self {
            state: Mutex::new(PanelState::new(always_show_tab, false)),
            theme: Mutex::new(theme),
            dock: Mutex::new(Dock {
                right: true,
                tab: 0.5,
            }),
            dock_file: None,
            notice: Mutex::new(None),
            approvals: Mutex::new(Vec::new()),
            serial: std::sync::atomic::AtomicU64::new(0),
            suppressed: AtomicBool::new(false),
        }
    }

    /// Restores the edge saved in `file` (else `default_right`) and keeps saving there.
    pub fn with_dock_file(mut self, file: PathBuf, default_right: bool) -> Self {
        let saved = std::fs::read_to_string(&file)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok());
        *self.dock.lock().unwrap() = saved.unwrap_or(Dock {
            right: default_right,
            tab: 0.5,
        });
        self.dock_file = Some(file);
        self
    }

    fn set_dock(&self, dock: Dock) {
        *self.dock.lock().unwrap() = dock;
        let Some(file) = &self.dock_file else {
            return;
        };
        if let Ok(text) = serde_json::to_string(&dock) {
            let _ = std::fs::write(file, text);
        }
    }
}

/// The current visibility mode (hidden, tab, compact, open).
pub fn mode(app: &AppHandle) -> Mode {
    app.try_state::<Panel>()
        .map_or(Mode::Hidden, |p| p.state.lock().unwrap().mode())
}

pub fn notice(
    app: &AppHandle,
    title: &str,
    detail: &str,
    request_id: Option<String>,
    history_id: Option<String>,
) {
    let handle = app.clone();
    let (title, detail) = (title.to_owned(), detail.to_owned());
    let _ = app.run_on_main_thread(move || {
        let Some(panel) = handle.try_state::<Panel>() else {
            return;
        };
        if mode(&handle) == Mode::Open {
            return;
        }
        let mut current = panel.notice.lock().unwrap();
        *current = Some(Notice {
            title,
            detail,
            request_id,
            history_id,
            count: current.as_ref().map_or(1, |n| n.count + 1),
            serial: panel.serial.fetch_add(1, Ordering::Relaxed) + 1,
        });
        drop(current);
        dispatch(&handle, Event::Activity);
    });
}

/// An agent prompt is waiting: keep a notice up on the edge until it is answered.
pub fn approval_waiting(app: &AppHandle, id: String, detail: String) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(panel) = handle.try_state::<Panel>() else {
            return;
        };
        let mut list = panel.approvals.lock().unwrap();
        if list.iter().any(|(known, _)| *known == id) {
            return;
        }
        list.push((id, detail));
        drop(list);
        dispatch(&handle, Event::ApprovalNeeded);
    });
}

/// A prompt was answered, expired or closed.
pub fn approval_done(app: &AppHandle, id: String) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(panel) = handle.try_state::<Panel>() else {
            return;
        };
        let mut list = panel.approvals.lock().unwrap();
        let before = list.len();
        list.retain(|(known, _)| *known != id);
        let removed = list.len() != before;
        drop(list);
        if removed {
            dispatch(&handle, Event::ApprovalResolved);
        }
    });
}

pub fn dispatch(app: &AppHandle, event: Event) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(panel) = handle.try_state::<Panel>() else {
            return;
        };
        let outcome = panel.state.lock().unwrap().step(event);
        if outcome.mode != Mode::Compact || event == Event::Idle {
            panel.notice.lock().unwrap().take();
        }
        if outcome.mode_changed
            || matches!(
                event,
                Event::Activity | Event::Idle | Event::ApprovalNeeded | Event::ApprovalResolved
            )
        {
            refresh_edge(&handle);
        }
        let Some(desktop) = handle.get_webview_window(LABEL) else {
            return;
        };
        if outcome.focus == Focus::Take {
            let _ = desktop.unminimize();
            let _ = desktop.show();
            let _ = desktop.set_focus();
            let _ = desktop.emit_to(LABEL, "panel://summon", ());
        } else if matches!(event, Event::ApprovalNeeded | Event::ShowRequest) {
            // An agent can draw attention to the desktop without taking keyboard focus.
            if !desktop.is_visible().unwrap_or(false) {
                set_visible(&desktop, true);
            }
            let _ = desktop.request_user_attention(Some(tauri::UserAttentionType::Critical));
        } else if outcome.mode != Mode::Open && matches!(event, Event::Dismiss | Event::Summon) {
            let _ = desktop.hide();
        }
    });
}

pub fn set_theme(app: &AppHandle, theme: Theme) {
    *app.state::<Panel>().theme.lock().unwrap() = theme;
    if let Some(window) = app.get_webview_window(EDGE) {
        emit_mode(app, &window, mode(app));
    }
}

pub fn set_suppressed(app: &AppHandle, on: bool) {
    let Some(panel) = app.try_state::<Panel>() else {
        return;
    };
    if panel.suppressed.swap(on, Ordering::Relaxed) != on {
        refresh_edge(app);
    }
}

fn refresh_edge(app: &AppHandle) {
    let Some(window) = app.get_webview_window(EDGE) else {
        return;
    };
    let mode = mode(app);
    let visible = matches!(mode, Mode::Tab | Mode::Compact)
        && !app.state::<Panel>().suppressed.load(Ordering::Relaxed);
    if visible {
        dock(&window, mode);
    }
    emit_mode(app, &window, mode);
    set_visible(&window, visible);
}

pub fn init(app: &AppHandle) -> tauri::Result<()> {
    let edge = WebviewWindowBuilder::new(app, EDGE, WebviewUrl::App("index.html".into()))
        .title("Hopper activity")
        .inner_size(TAB.0, TAB.1)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .visible(false)
        .build()?;
    hide_from_alt_tab(&edge);

    let foreground = !std::env::args().any(|arg| arg == "--background");
    let mut builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("Hopper")
        .decorations(false)
        .inner_size(1320., 860.)
        .min_inner_size(720., 510.)
        .resizable(true)
        .focused(foreground)
        .visible(foreground)
        .center();
    if let Some(monitor) = app.primary_monitor()? {
        let area = monitor
            .work_area()
            .size
            .to_logical::<f64>(monitor.scale_factor());
        builder = builder.inner_size(
            1320_f64.min(area.width * 0.94),
            860_f64.min(area.height * 0.90),
        );
    }
    builder.build()?;
    // A captionless window is square by default; ask Windows 11 for the same corners as every other window.
    if let Some(desktop) = app.get_webview_window(LABEL) {
        round_corners(&desktop);
    }
    refresh_edge(app);
    Ok(())
}

#[cfg(windows)]
fn round_corners(window: &WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::{
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DwmSetWindowAttribute,
    };
    if let Ok(hwnd) = window.hwnd() {
        let preference = DWMWCP_ROUND;
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0,
                DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                &preference as *const _ as *const _,
                std::mem::size_of_val(&preference) as u32,
            );
        }
    }
}

#[cfg(not(windows))]
fn round_corners(_window: &WebviewWindow) {}

type Area = tauri::PhysicalRect<i32, u32>;

fn current_dock(window: &WebviewWindow) -> Dock {
    window.app_handle().try_state::<Panel>().map_or(
        Dock {
            right: true,
            tab: 0.5,
        },
        |p| *p.dock.lock().unwrap(),
    )
}

/// The work area of the monitor under `point` (physical pixels), else the window's own or the primary one.
fn work_area(window: &WebviewWindow, point: Option<(i32, i32)>) -> Option<(Area, f64)> {
    let under = point.and_then(|(x, y)| {
        window.available_monitors().ok()?.into_iter().find(|m| {
            let r = m.work_area();
            x >= r.position.x
                && y >= r.position.y
                && x < r.position.x + r.size.width as i32
                && y < r.position.y + r.size.height as i32
        })
    });
    let monitor = under.or_else(|| {
        window
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| window.primary_monitor().ok().flatten())
    })?;
    Some((*monitor.work_area(), monitor.scale_factor()))
}

/// Keep the handle flush with the docked edge and inset the notice at the top corner.
fn dock(window: &WebviewWindow, mode: Mode) {
    let Some((area, scale)) = work_area(window, None) else {
        return;
    };
    let edge = current_dock(window);
    let phys = |logical: f64| (logical * scale).round() as i32;
    let margin = phys(MARGIN);
    let (left, top) = (area.position.x, area.position.y);
    let (right, bottom) = (left + area.size.width as i32, top + area.size.height as i32);
    let handle = matches!(mode, Mode::Tab | Mode::Hidden);
    let (w, h) = match mode {
        Mode::Tab | Mode::Hidden => (phys(TAB.0), phys(TAB.1)),
        Mode::Compact => (phys(COMPACT.0), phys(COMPACT.1)),
        Mode::Open => return,
    };
    let inset = if handle { 0 } else { margin };
    let x = if edge.right {
        right - inset - w
    } else {
        left + inset
    };
    let y = if handle {
        top + (edge.tab * f64::from(area.size.height)).round() as i32 - h / 2
    } else {
        top + margin
    };
    let x = x.clamp(left, (right - w).max(left));
    let y = y.clamp(top, (bottom - h).max(top));
    place(window, x, y, w.max(1) as u32, h.max(1) as u32);
    set_grip_region(window, mode != Mode::Tab);
}

/// The resting grip only occupies the visible strip, so the transparent area cannot intercept desktop clicks.
#[cfg(windows)]
fn set_grip_region(window: &WebviewWindow, expanded: bool) {
    use windows_sys::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, SetWindowRgn};

    let Ok(hwnd) = window.hwnd() else { return };
    if expanded {
        unsafe { SetWindowRgn(hwnd.0, std::ptr::null_mut(), 1) };
        return;
    }
    let (Ok(size), Ok(scale)) = (window.outer_size(), window.scale_factor()) else {
        return;
    };
    let width = (GRIP.0 * scale).round() as i32;
    let height = (GRIP.1 * scale).round() as i32;
    let top = (size.height as i32 - height).max(0) / 2;
    let left = if current_dock(window).right {
        (size.width as i32 - width).max(0)
    } else {
        0
    };
    unsafe {
        let region = CreateRectRgn(left, top, left + width, top + height);
        // Windows owns a successfully applied region.
        if !region.is_null() && SetWindowRgn(hwnd.0, region, 1) == 0 {
            DeleteObject(region);
        }
    }
}

#[cfg(not(windows))]
fn set_grip_region(_window: &WebviewWindow, _expanded: bool) {}

#[tauri::command]
pub fn panel_grip(app: AppHandle, expanded: bool) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        // A late pointer event must not clip the open panel or the compact notice.
        if mode(&handle) == Mode::Tab
            && let Some(window) = handle.get_webview_window(EDGE)
        {
            set_grip_region(&window, expanded);
        }
    });
}

/// The mode and edge as the page needs them: `panel://mode` and the `panel_mode` command.
#[derive(Clone, Serialize)]
pub struct ModeInfo {
    theme: Theme,
    notice: Option<Notice>,
    approval: Option<ApprovalNotice>,
    mode: String,
    right: bool,
}

fn mode_info(window: &WebviewWindow, mode: Mode) -> ModeInfo {
    let panel = window.app_handle().state::<Panel>();
    let approvals = panel.approvals.lock().unwrap();
    ModeInfo {
        theme: *panel.theme.lock().unwrap(),
        notice: panel.notice.lock().unwrap().clone(),
        approval: approvals.last().map(|(_, detail)| ApprovalNotice {
            detail: detail.clone(),
            count: approvals.len(),
        }),
        mode: format!("{mode:?}").to_lowercase(),
        right: current_dock(window).right,
    }
}

fn emit_mode(app: &AppHandle, window: &WebviewWindow, mode: Mode) {
    let _ = app.emit_to(EDGE, "panel://mode", mode_info(window, mode));
}

/// What the page renders at startup: it may have missed the first `panel://mode`.
#[tauri::command]
pub fn panel_mode(app: AppHandle) -> Option<ModeInfo> {
    let window = app.get_webview_window(EDGE)?;
    Some(mode_info(&window, mode(&app)))
}

/// Shown without activating, so the window the user is typing in keeps focus. Tauri's `show` activates the
/// window, and its hidden flag would go stale after a raw show, so both directions go through Win32 here.
#[cfg(windows)]
fn set_visible(window: &WebviewWindow, show: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SW_HIDE, SW_SHOWNOACTIVATE, ShowWindow};
    if let Ok(hwnd) = window.hwnd() {
        unsafe { ShowWindow(hwnd.0, if show { SW_SHOWNOACTIVATE } else { SW_HIDE }) };
    }
}

#[cfg(not(windows))]
fn set_visible(window: &WebviewWindow, show: bool) {
    let _ = if show { window.show() } else { window.hide() };
}

#[cfg(windows)]
fn place(window: &WebviewWindow, x: i32, y: i32, width: u32, height: u32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER, SetWindowPos,
    };
    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            SetWindowPos(
                hwnd.0,
                std::ptr::null_mut(),
                x,
                y,
                width as i32,
                height as i32,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER,
            )
        };
    }
}

#[cfg(not(windows))]
fn place(window: &WebviewWindow, x: i32, y: i32, width: u32, height: u32) {
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    let _ = window.set_size(tauri::PhysicalSize::new(width, height));
}

/// Lets the user drag the panel off its edge and returns once they let go, with whether it actually moved (a press
/// that did not move is a click). On release it snaps to the nearest screen edge and the new edge is remembered.
#[tauri::command]
pub async fn panel_drag(app: AppHandle) -> bool {
    let (done, dropped) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let moved = handle
            .get_webview_window(EDGE)
            .is_some_and(|window| drag_and_snap(&handle, &window));
        let _ = done.send(moved);
    });
    dropped.await.unwrap_or(false)
}

fn drag_and_snap(app: &AppHandle, window: &WebviewWindow) -> bool {
    let Ok(from) = window.outer_position() else {
        return false;
    };
    let panel = app.try_state::<Panel>();
    drag(window);
    let mode = mode(app);
    let moved = match (window.outer_position(), window.outer_size()) {
        (Ok(to), Ok(size)) if (to.x - from.x).abs().max((to.y - from.y).abs()) > DRAG_SLOP => {
            if let Some(panel) = &panel {
                snap(panel, window, mode, to, size);
            }
            true
        }
        _ => false,
    };
    dock(window, mode);
    emit_mode(app, window, mode);
    moved
}

/// Sticks the window, dropped at `to`, to the edge of the monitor it is mostly on that is nearest to it.
fn snap(
    panel: &Panel,
    window: &WebviewWindow,
    mode: Mode,
    to: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
) {
    let centre = (to.x + size.width as i32 / 2, to.y + size.height as i32 / 2);
    let Some((area, _)) = work_area(window, Some(centre)) else {
        return;
    };
    let mut edge = current_dock(window);
    edge.right = centre.0 > area.position.x + area.size.width as i32 / 2;
    if matches!(mode, Mode::Tab | Mode::Hidden) {
        let along = f64::from(centre.1 - area.position.y) / f64::from(area.size.height.max(1));
        edge.tab = along.clamp(0.06, 0.94);
    }
    panel.set_dock(edge);
}

/// Tauri's `start_dragging` posts the message and returns at once. Sent instead, the OS move loop runs inside the
/// call, which returns when the mouse button is released.
#[cfg(windows)]
fn drag(window: &WebviewWindow) {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::ReleaseCapture;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetCursorPos, HTCAPTION, SendMessageW, WM_NCLBUTTONDOWN,
    };
    if let Ok(hwnd) = window.hwnd() {
        let mut at = POINT { x: 0, y: 0 };
        unsafe {
            GetCursorPos(&mut at);
            ReleaseCapture();
            let point = ((at.y as u16 as u32) << 16 | at.x as u16 as u32) as isize;
            SendMessageW(hwnd.0, WM_NCLBUTTONDOWN, HTCAPTION as usize, point);
        }
    }
}

#[cfg(not(windows))]
fn drag(window: &WebviewWindow) {
    let _ = window.start_dragging();
}

/// A tool window is left out of Alt+Tab, which `skip_taskbar` alone does not do.
#[cfg(windows)]
fn hide_from_alt_tab(window: &WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetWindowLongPtrW, SetWindowLongPtrW, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    };
    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            let style = GetWindowLongPtrW(hwnd.0, GWL_EXSTYLE);
            SetWindowLongPtrW(
                hwnd.0,
                GWL_EXSTYLE,
                (style | WS_EX_TOOLWINDOW as isize) & !(WS_EX_APPWINDOW as isize),
            );
        }
    }
}

#[cfg(not(windows))]
fn hide_from_alt_tab(_window: &WebviewWindow) {}

/// Events the page may raise: only user gestures inside the panel, never a way to take focus on its own.
#[tauri::command]
pub fn panel_event(app: AppHandle, name: String, serial: Option<u64>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || edge_action(handle, name, serial));
}

fn edge_action(app: AppHandle, name: String, serial: Option<u64>) {
    if name == "approval" {
        // The desktop shows the prompt itself; the edge only brings it forward.
        dispatch(&app, Event::Open);
        return;
    }
    let notice = app.state::<Panel>().notice.lock().unwrap().clone();
    // A delayed timeout or click from an older notice must not affect its replacement.
    if serial != notice.as_ref().map(|n| n.serial) {
        return;
    }
    let event = match name.as_str() {
        "idle" => Event::Idle,
        "open" => {
            dispatch(&app, Event::Open);
            if let Some(n) = notice {
                let _ = app.emit_to(LABEL, "panel://open-notice", n);
            }
            return;
        }
        _ => return,
    };
    dispatch(&app, event);
}
