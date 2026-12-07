//! The dock window: a small panel that gathers every agent conversation.
//!
//! The frontend (src/dock/) lays itself out and reports its size and where the
//! pill sits inside it (`dock_resize`). Rust owns the placement: it reads
//! `dockPosition` / `dockOffset` from the settings, sticks the window to that
//! spot of the primary monitor's work area and tells the frontend which way to
//! grow (`Anchor`). The window itself is a fixed frame (`FRAME`) that never
//! resizes on hover; the dock moves inside it. Dragging the pill moves the window from here too, using the
//! global cursor, and the drop is saved as `dockPosition: "custom"`.
//!
//! Keep `anchor_for` / `place_rect` in sync with src/dock/layout.ts, which
//! simulates the same placement in a plain browser.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

/// Distance between the dock and the edge of the work area, in logical pixels.
const MARGIN: f64 = 12.0;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Which side of the window stays put. `start` = left/top, `end` = right/bottom.
#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Anchor {
    pub ax: &'static str,
    pub ay: &'static str,
    /// Side positions: the pill is a column and the panel opens beside it.
    pub vertical: bool,
    /// How far the dock is moved from its anchored corner of the window, when
    /// the window (a fixed frame) had to be pulled back inside the screen.
    pub dx: f64,
    pub dy: f64,
}

/// The window is a fixed, transparent frame with room for the open panel, so
/// expanding and folding never resize it: WebView2 repaints a transparent
/// window a frame late after a resize, and the dock flickered every time.
/// Clicks pass through the empty part (see `set_click_through`).
const FRAME: (f64, f64) = (480.0, 680.0);
/// Side positions: the panel opens beside the pill column.
const FRAME_VERTICAL: (f64, f64) = (560.0, 680.0);

#[derive(Clone, Copy, Debug)]
struct Drag {
    cursor: (f64, f64),
    win: (i32, i32),
}

#[derive(Default)]
struct Layout {
    /// Window size requested by the frontend (logical px).
    size: (f64, f64),
    /// The pill, relative to the window's top-left (logical px).
    pill: Rect,
    drag: Option<Drag>,
}

#[derive(Default)]
pub struct Dock(Mutex<Layout>);

/// Which way the dock grows. `area` is the logical size (w, h) of the work area.
pub fn anchor_for(position: &str, offset: Option<(f64, f64)>, area: (f64, f64)) -> Anchor {
    let a = |ax, ay, vertical| Anchor { ax, ay, vertical, dx: 0.0, dy: 0.0 };
    match position {
        "bottom-left" => a("start", "end", false),
        "top-center" => a("center", "start", false),
        "left" => a("start", "center", true),
        "right" => a("end", "center", true),
        "custom" => match offset {
            // Grow away from the nearest edges.
            Some((x, y)) => a(
                if x > area.0 / 2.0 { "end" } else { "start" },
                if y > area.1 / 2.0 { "end" } else { "start" },
                false,
            ),
            None => a("end", "end", false),
        },
        _ => a("end", "end", false), // bottom-right
    }
}

/// Top-left of the window, relative to the work area (logical px).
pub fn place_rect(position: &str, offset: Option<(f64, f64)>, area: (f64, f64), size: (f64, f64), pill: Rect) -> (f64, f64) {
    let anchor = anchor_for(position, offset, area);
    let (w, h) = size;
    let (x, y) = match (position, offset) {
        ("custom", Some((cx, cy))) => (
            // The pill's centre is the saved point; the window hangs off it.
            match anchor.ax {
                "end" => cx + pill.w / 2.0 - w,
                _ => cx - pill.w / 2.0,
            },
            match anchor.ay {
                "end" => cy + pill.h / 2.0 - h,
                _ => cy - pill.h / 2.0,
            },
        ),
        _ => (
            match anchor.ax {
                "start" => MARGIN,
                "end" => area.0 - MARGIN - w,
                _ => (area.0 - w) / 2.0,
            },
            match anchor.ay {
                "start" => MARGIN,
                "end" => area.1 - MARGIN - h,
                _ => (area.1 - h) / 2.0,
            },
        ),
    };
    // Never off screen, whatever was saved (monitor changes, bigger panel…).
    (x.min(area.0 - w).max(0.0), y.min(area.1 - h).max(0.0))
}

/// The window frame around the dock: its top-left (work-area logical px) and
/// the shift of the dock from its anchored spot inside it. `dock` is the
/// top-left `place_rect` gave for a window of the dock's own `size`.
pub fn frame_rect(anchor: Anchor, area: (f64, f64), dock: (f64, f64), size: (f64, f64), frame: (f64, f64)) -> ((f64, f64), (f64, f64)) {
    // Where the CSS puts the dock inside the frame (see dock.css, #dock).
    let inner = |align: &str, extent: f64, content: f64| match align {
        "start" => 0.0,
        "end" => extent - content,
        _ => (extent - content) / 2.0,
    };
    let (ix, iy) = (inner(anchor.ax, frame.0, size.0), inner(anchor.ay, frame.1, size.1));
    let fx = (dock.0 - ix).min(area.0 - frame.0).max(0.0);
    let fy = (dock.1 - iy).min(area.1 - frame.1).max(0.0);
    ((fx, fy), (dock.0 - fx - ix, dock.1 - fy - iy))
}

fn dock_settings(app: &AppHandle) -> (String, Option<(f64, f64)>) {
    let s = crate::load_settings(app.clone());
    let position = s.get("dockPosition").and_then(|v| v.as_str()).unwrap_or("bottom-right").to_string();
    let offset = s.get("dockOffset").and_then(|o| Some((o.get("x")?.as_f64()?, o.get("y")?.as_f64()?)));
    (position, offset)
}

/// Moves and resizes the dock window. Returns which way it grows, or `None`
/// while the user is dragging it (we don't fight the mouse) or without a monitor.
pub fn place(app: &AppHandle) -> Option<Anchor> {
    let win = app.get_webview_window("dock")?;
    let state = app.state::<Dock>();
    let (size, pill) = {
        let l = state.0.lock().ok()?;
        if l.drag.is_some() {
            return None;
        }
        (l.size, l.pill)
    };
    let monitor = win.primary_monitor().ok()??;
    let sf = monitor.scale_factor();
    let area = monitor.work_area();
    let area_l = (area.size.width as f64 / sf, area.size.height as f64 / sf);
    let (position, offset) = dock_settings(app);
    let anchor = anchor_for(&position, offset, area_l);
    // Before the frontend's first report, a pill-sized placeholder.
    let size = (size.0.max(48.0).min(area_l.0), size.1.max(40.0).min(area_l.1));
    let dock = place_rect(&position, offset, area_l, size, pill);
    let base = if anchor.vertical { FRAME_VERTICAL } else { FRAME };
    // Bigger than the frame only if the content ever outgrows it.
    let frame = (base.0.max(size.0).min(area_l.0), base.1.max(size.1).min(area_l.1));
    let ((x, y), (dx, dy)) = frame_rect(anchor, area_l, dock, size, frame);

    let phys_size = PhysicalSize::new((frame.0 * sf).round() as u32, (frame.1 * sf).round() as u32);
    let phys_pos = PhysicalPosition::new(area.position.x + (x * sf).round() as i32, area.position.y + (y * sf).round() as i32);
    if win.outer_size().ok() != Some(phys_size) || win.outer_position().ok() != Some(phys_pos) {
        set_bounds(&win, phys_pos, phys_size);
    }
    let _ = win.set_always_on_top(true);
    Some(Anchor { dx, dy, ..anchor })
}

/// Moves and resizes in one step. Tauri's `set_size` + `set_position` are two
/// separate (asynchronous) SetWindowPos calls: in between, Windows painted the
/// window with its new size at its old place, and since the content is
/// anchored to the pill's corner, the dock jumped for a frame every time it
/// expanded or folded.
#[cfg(windows)]
fn set_bounds(win: &WebviewWindow, pos: PhysicalPosition<i32>, size: PhysicalSize<u32>) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER};
    let Ok(hwnd) = win.hwnd() else {
        let _ = win.set_size(size);
        let _ = win.set_position(pos);
        return;
    };
    unsafe {
        SetWindowPos(
            hwnd.0 as _,
            std::ptr::null_mut(),
            pos.x,
            pos.y,
            size.width as i32,
            size.height as i32,
            SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_NOACTIVATE,
        );
    }
}

#[cfg(not(windows))]
fn set_bounds(win: &WebviewWindow, pos: PhysicalPosition<i32>, size: PhysicalSize<u32>) {
    let _ = win.set_size(size);
    let _ = win.set_position(pos);
}

/// The frontend reports its laid-out size (and where the pill is inside it).
#[tauri::command]
pub fn dock_resize(app: AppHandle, w: f64, h: f64, pill: Rect) -> Option<Anchor> {
    if let Ok(mut l) = app.state::<Dock>().0.lock() {
        l.size = (w, h);
        l.pill = pill;
    }
    place(&app)
}

/// Dragging the pill: `start` when the mouse moved past a small threshold,
/// `end` on release (saves the spot), `cancel` to snap back.
#[tauri::command]
pub fn dock_drag(app: AppHandle, phase: String) {
    let Some(win) = app.get_webview_window("dock") else { return };
    let state = app.state::<Dock>();
    match phase.as_str() {
        "start" => {
            let (Ok(c), Ok(p)) = (win.cursor_position(), win.outer_position()) else { return };
            if let Ok(mut l) = state.0.lock() {
                l.drag = Some(Drag { cursor: (c.x, c.y), win: (p.x, p.y) });
            }
        }
        "end" => {
            let pill = match state.0.lock() {
                Ok(mut l) => {
                    if l.drag.take().is_none() {
                        return;
                    }
                    l.pill
                }
                Err(_) => return,
            };
            drag_step(&win, &app); // last position
            save_drop(&app, &win, pill);
            place(&app);
        }
        _ => {
            if let Ok(mut l) = state.0.lock() {
                l.drag = None;
            }
            place(&app);
        }
    }
}

/// Follows the cursor while dragging. Called from the cursor-tracking thread.
fn drag_step(win: &WebviewWindow, app: &AppHandle) {
    let state = app.state::<Dock>();
    let Some(d) = state.0.lock().ok().and_then(|l| l.drag) else { return };
    let Ok(c) = win.cursor_position() else { return };
    let pos = PhysicalPosition::new(d.win.0 + (c.x - d.cursor.0).round() as i32, d.win.1 + (c.y - d.cursor.1).round() as i32);
    if win.outer_position().ok() != Some(pos) {
        let _ = win.set_position(pos);
    }
}

/// Stores the pill's centre, relative to the work area, as the custom spot.
fn save_drop(app: &AppHandle, win: &WebviewWindow, pill: Rect) {
    let (Ok(Some(monitor)), Ok(pos)) = (win.primary_monitor(), win.outer_position()) else { return };
    let sf = monitor.scale_factor();
    let area = monitor.work_area();
    let x = (pos.x - area.position.x) as f64 / sf + pill.x + pill.w / 2.0;
    let y = (pos.y - area.position.y) as f64 / sf + pill.y + pill.h / 2.0;
    let mut s = crate::load_settings(app.clone());
    if !s.is_object() {
        s = serde_json::json!({});
    }
    s["dockPosition"] = "custom".into();
    s["dockOffset"] = serde_json::json!({ "x": x.round(), "y": y.round() });
    if let Err(e) = crate::save_settings(app.clone(), s) {
        eprintln!("dock: could not save position: {e}");
    }
}

/// Per-tick work for the dock, from the cursor-tracking thread.
pub fn tick(app: &AppHandle, win: &WebviewWindow, tick: u32) {
    drag_step(win, app);
    // Other topmost windows (the taskbar…) can cover us, and monitors change.
    if tick % 90 == 0 {
        place(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: (f64, f64) = (1920.0, 1032.0);
    const PILL: Rect = Rect { x: 0.0, y: 0.0, w: 200.0, h: 48.0 };

    #[test]
    fn corners_keep_the_margin() {
        assert_eq!(place_rect("bottom-right", None, AREA, (200.0, 48.0), PILL), (1708.0, 972.0));
        assert_eq!(place_rect("bottom-left", None, AREA, (200.0, 48.0), PILL), (12.0, 972.0));
        assert_eq!(place_rect("top-center", None, AREA, (200.0, 48.0), PILL), (860.0, 12.0));
        assert_eq!(place_rect("left", None, AREA, (48.0, 200.0), PILL), (12.0, 416.0));
        assert_eq!(place_rect("right", None, AREA, (48.0, 200.0), PILL), (1860.0, 416.0));
    }

    #[test]
    fn grows_inwards() {
        // Expanded at the bottom: same bottom edge, taller window.
        let (_, y) = place_rect("bottom-right", None, AREA, (450.0, 500.0), PILL);
        assert_eq!(y + 500.0, AREA.1 - MARGIN);
        assert_eq!(anchor_for("top-center", None, AREA).ay, "start");
        assert!(anchor_for("left", None, AREA).vertical);
    }

    #[test]
    fn custom_spot_follows_the_pill_centre() {
        // Upper-left quarter: grows right and down from the pill.
        let pill = Rect { x: 0.0, y: 0.0, w: 200.0, h: 48.0 };
        assert_eq!(place_rect("custom", Some((300.0, 200.0)), AREA, (200.0, 48.0), pill), (200.0, 176.0));
        // Lower-right quarter: pill at the bottom-right of a bigger window.
        let pill = Rect { x: 250.0, y: 452.0, w: 200.0, h: 48.0 };
        let (x, y) = place_rect("custom", Some((1500.0, 900.0)), AREA, (450.0, 500.0), pill);
        assert_eq!((x + 450.0, y + 500.0), (1600.0, 924.0));
        // Saved off screen (other monitor layout): clamped back in.
        assert_eq!(place_rect("custom", Some((5000.0, 5000.0)), AREA, (200.0, 48.0), PILL), (1720.0, 984.0));
        // No offset saved yet: like bottom-right.
        assert_eq!(place_rect("custom", None, AREA, (200.0, 48.0), PILL), (1708.0, 972.0));
    }

    #[test]
    fn the_frame_stays_put_while_the_dock_expands() {
        let anchor = anchor_for("bottom-right", None, AREA);
        let folded = (200.0, 48.0);
        let open = (450.0, 560.0);
        let f1 = frame_rect(anchor, AREA, place_rect("bottom-right", None, AREA, folded, PILL), folded, FRAME);
        let f2 = frame_rect(anchor, AREA, place_rect("bottom-right", None, AREA, open, PILL), open, FRAME);
        assert_eq!(f1, f2);
        assert_eq!(f1, ((1920.0 - MARGIN - FRAME.0, 1032.0 - MARGIN - FRAME.1), (0.0, 0.0)));
    }

    #[test]
    fn a_frame_pulled_inside_shifts_the_dock_back_to_its_spot() {
        // Pill saved high up: the frame can't hang that far down, so it's
        // clamped and the dock moves inside it to stay where it was saved.
        let anchor = anchor_for("custom", Some((300.0, 450.0)), AREA);
        let size = (200.0, 48.0);
        let dock = place_rect("custom", Some((300.0, 450.0)), AREA, size, PILL);
        let ((fx, fy), (dx, dy)) = frame_rect(anchor, AREA, dock, size, FRAME);
        assert_eq!((fx, fy), (200.0, AREA.1 - FRAME.1));
        assert_eq!((fx + dx, fy + dy), dock);
    }
}
