// Hide the console window in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod dock;
mod sessions;
mod updates;

use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

/// Height of the strip that sits on top of the taskbar, in logical pixels.
const STRIP_HEIGHT: f64 = 200.0;

// --- Settings ---------------------------------------------------------------
// The schema lives in the frontend (src/settings.ts); Rust only stores the JSON
// and broadcasts changes so the pets update live.

fn settings_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

#[tauri::command]
fn load_settings(app: AppHandle) -> serde_json::Value {
    settings_path(&app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(serde_json::Value::Null)
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: serde_json::Value) -> Result<(), String> {
    let path = settings_path(&app).ok_or("no config dir")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    apply_view(&app);
    dock::place(&app);
    app.emit("settings", &settings).map_err(|e| e.to_string())
}

/// Set from the tray ("Mostrar / ocultar"): hides every window `view` shows.
static HIDDEN: AtomicBool = AtomicBool::new(false);

/// `view` decides which windows are on screen: the dock, the pets or both.
fn apply_view(app: &AppHandle) {
    let settings = load_settings(app.clone());
    let view = settings.get("view").and_then(|v| v.as_str()).unwrap_or("dock");
    let hidden = HIDDEN.load(Ordering::Relaxed);
    for (label, wanted) in [("pet", view != "dock"), ("dock", view != "pets")] {
        if let Some(w) = app.get_webview_window(label) {
            let show = wanted && !hidden;
            if w.is_visible().unwrap_or(!show) != show {
                let _ = if show { w.show() } else { w.hide() };
            }
        }
    }
}

/// Windows that show agents (and get the tray's demo/dismiss events).
const AGENT_WINDOWS: [&str; 2] = ["pet", "dock"];

#[tauri::command]
fn open_settings(app: AppHandle) {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// The frontend calls this when the cursor enters/leaves something visible (a
/// pet, a bubble, the dock): the calling window ignores the mouse everywhere
/// else so it never blocks your desktop.
#[tauri::command]
fn set_click_through(window: WebviewWindow, ignore: bool) {
    let _ = window.set_ignore_cursor_events(ignore);
}

/// Frontend diagnostics end up in the terminal running the app.
#[tauri::command]
fn log_js(msg: String) {
    eprintln!("[web] {msg}");
}

/// Stretch the window over the full width of the primary monitor, with its
/// bottom edge touching the top of the taskbar (the bottom of the work area).
fn place_window(win: &WebviewWindow) -> tauri::Result<()> {
    let Some(monitor) = win.primary_monitor()? else {
        return Ok(());
    };
    let area = monitor.work_area();
    let height = (STRIP_HEIGHT * monitor.scale_factor()).round() as u32;
    let size = PhysicalSize::new(area.size.width, height);
    let pos = PhysicalPosition::new(
        area.position.x,
        area.position.y + area.size.height as i32 - height as i32,
    );
    if win.outer_size()? != size {
        win.set_size(size)?;
    }
    if win.outer_position()? != pos {
        win.set_position(pos)?;
    }
    // Other topmost windows (e.g. the taskbar itself) can push us down; re-assert.
    win.set_always_on_top(true)?;
    Ok(())
}

/// Polls the global cursor and sends it to `win` as a `cursor` event, in logical
/// pixels relative to the window. `on_tick` runs every ~33 ms (re-placing the
/// window now and then, following a drag…).
fn track_cursor(win: WebviewWindow, on_tick: impl Fn(&WebviewWindow, u32) + Send + 'static) {
    thread::spawn(move || {
        let label = win.label().to_string();
        let mut last = (f64::NAN, f64::NAN);
        let mut tick: u32 = 0;
        loop {
            thread::sleep(Duration::from_millis(33));
            tick = tick.wrapping_add(1);
            on_tick(&win, tick);
            let (Ok(c), Ok(pos), Ok(scale)) = (win.cursor_position(), win.outer_position(), win.scale_factor()) else {
                continue;
            };
            let x = (c.x - pos.x as f64) / scale;
            let y = (c.y - pos.y as f64) / scale;
            if (x, y) != last {
                last = (x, y);
                if std::env::var("PET_DEBUG").is_ok() {
                    eprintln!("[{label}] cursor raw=({:.0},{:.0}) win=({},{}) rel=({x:.0},{y:.0})", c.x, c.y, pos.x, pos.y);
                }
                let _ = win.emit_to(label.as_str(), "cursor", serde_json::json!({ "x": x, "y": y }));
            }
        }
    });
}

fn main() {
    // `pet-in-windows --dump` prints what the pets would see and exits.
    if std::env::args().any(|a| a == "--dump") {
        let agents = sessions::Scanner::new().scan();
        println!("{}", serde_json::to_string_pretty(&agents).unwrap_or_default());
        return;
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            set_click_through,
            log_js,
            load_settings,
            save_settings,
            open_settings,
            updates::update_status,
            updates::check_update,
            updates::install_update,
            dock::dock_resize,
            dock::dock_drag
        ])
        .manage(dock::Dock::default())
        .on_window_event(|w, e| {
            // Closing the settings window just hides it.
            if let WindowEvent::CloseRequested { api, .. } = e {
                if w.label() == "settings" {
                    api.prevent_close();
                    let _ = w.hide();
                }
            }
        })
        .setup(|app| {
            let win = app
                .get_webview_window("pet")
                .expect("window 'pet' is defined in tauri.conf.json");
            place_window(&win)?;
            win.set_ignore_cursor_events(true)?;
            let dock_win = app
                .get_webview_window("dock")
                .expect("window 'dock' is defined in tauri.conf.json");
            dock_win.set_ignore_cursor_events(true)?;
            dock::place(app.handle());
            apply_view(app.handle());

            // --- Tray icon -------------------------------------------------
            let settings = MenuItem::with_id(app, "settings", "Ajustes…", true, None::<&str>)?;
            let toggle = MenuItem::with_id(app, "toggle", "Mostrar / ocultar", true, None::<&str>)?;
            let dismiss = MenuItem::with_id(app, "dismiss", "Despedir a las dormidas", true, None::<&str>)?;
            let update = MenuItem::with_id(app, "update", "Buscar actualizaciones", true, None::<&str>)?;
            let demo = MenuItem::with_id(app, "demo", "Modo demo", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&settings, &toggle, &dismiss, &update, &demo, &quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().cloned().expect("bundle icon"))
                .tooltip("Pet in Windows")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "quit" => app.exit(0),
                    "settings" => open_settings(app.clone()),
                    "demo" => {
                        for label in AGENT_WINDOWS {
                            let _ = app.emit_to(label, "toggle-demo", ());
                        }
                    }
                    "update" => {
                        // Settings shows the progress and any error.
                        open_settings(app.clone());
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if updates::status(&app).state == "available" {
                                updates::install(&app).await;
                            } else {
                                updates::check(&app).await;
                            }
                        });
                    }
                    "dismiss" => {
                        for label in AGENT_WINDOWS {
                            let _ = app.emit_to(label, "dismiss-resting", ());
                        }
                    }
                    "toggle" => {
                        HIDDEN.fetch_xor(true, Ordering::Relaxed);
                        apply_view(app);
                    }
                    _ => {}
                })
                .build(app)?;

            // --- Updates (GitHub Releases) ------------------------------------
            updates::init(app.handle(), update.clone());
            updates::spawn_checker(app.handle().clone(), |app| {
                load_settings(app.clone()).get("autoUpdate").and_then(|v| v.as_bool()).unwrap_or(true)
            });

            // --- Claude Code session watcher --------------------------------
            let handle = app.handle().clone();
            thread::spawn(move || {
                let mut scanner = sessions::Scanner::new();
                loop {
                    let agents = scanner.scan();
                    for label in AGENT_WINDOWS {
                        let _ = handle.emit_to(label, "agents", &agents);
                    }
                    thread::sleep(Duration::from_millis(1000));
                }
            });

            // --- Cursor tracking (the windows are click-through, so the
            // webviews never see mouse moves; we poll the global cursor) -------
            track_cursor(win, |w, tick| {
                if tick % 90 == 0 {
                    let _ = place_window(w);
                }
            });
            let handle = app.handle().clone();
            track_cursor(dock_win, move |w, tick| dock::tick(&handle, w, tick));

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Pet in Windows");
}
