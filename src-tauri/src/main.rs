// Hide the console window in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod claude_settings;
mod dock;
mod focus;
mod hook_ipc;
mod hooks;
mod sessions;
mod updates;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewWindow, WindowEvent};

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

/// `view` decides which windows are on screen: the dock, the pets or both;
/// `mischief` adds the mischievous pet loose on the whole screen.
fn apply_view(app: &AppHandle) {
    let settings = load_settings(app.clone());
    let view = settings.get("view").and_then(|v| v.as_str()).unwrap_or("dock");
    let mischief = settings.get("mischief").and_then(|v| v.as_bool()).unwrap_or(false);
    let hidden = HIDDEN.load(Ordering::Relaxed);
    for (label, wanted) in [("pet", view != "dock"), ("dock", view != "pets"), ("desk", mischief)] {
        if let Some(w) = app.get_webview_window(label) {
            let show = wanted && !hidden;
            if w.is_visible().unwrap_or(!show) != show {
                let _ = if show { w.show() } else { w.hide() };
            }
        }
    }
}

/// Windows that show agents (and get the tray's demo/dismiss events).
const AGENT_WINDOWS: [&str; 3] = ["pet", "dock", "desk"];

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

/// Mischief mode: the pet grabbed the pointer and drags it. `x`, `y` are
/// logical pixels relative to the calling window (the full-screen desk).
#[tauri::command]
fn desk_cursor(window: WebviewWindow, x: f64, y: f64) -> Result<(), String> {
    if window.label() != "desk" {
        return Err("solo la ventana del modo travieso".into());
    }
    // The page of a hidden window keeps running: only move the real pointer
    // while the mode is on, its window shown and its cursor option enabled.
    let s = load_settings(window.app_handle().clone());
    let on = s.get("mischief").and_then(|v| v.as_bool()).unwrap_or(false);
    let cursor = s.get("mischiefCursor").and_then(|v| v.as_bool()).unwrap_or(true);
    if !on || !cursor || !window.is_visible().unwrap_or(false) || HIDDEN.load(Ordering::Relaxed) {
        return Err("modo travieso apagado".into());
    }
    window.set_cursor_position(tauri::LogicalPosition::new(x, y)).map_err(|e| e.to_string())
}

/// Turns mischief mode on or off from the tray (saved like any setting).
fn toggle_mischief(app: &AppHandle) {
    let mut s = load_settings(app.clone());
    if !s.is_object() {
        s = serde_json::json!({});
    }
    let on = s.get("mischief").and_then(|v| v.as_bool()).unwrap_or(false);
    s["mischief"] = (!on).into();
    if let Err(e) = save_settings(app.clone(), s) {
        eprintln!("mischief: {e}");
    }
}

/// The desk window covers the whole primary monitor (taskbar included: the
/// pet may walk over it). Re-placed now and then, like the others.
fn place_desk(win: &WebviewWindow) -> tauri::Result<()> {
    let Some(monitor) = win.primary_monitor()? else {
        return Ok(());
    };
    let (pos, size) = (*monitor.position(), *monitor.size());
    if win.outer_size()? != size {
        win.set_size(size)?;
    }
    if win.outer_position()? != pos {
        win.set_position(pos)?;
    }
    win.set_always_on_top(true)?;
    Ok(())
}

/// Whether the left mouse button is down right now (anywhere on screen): the
/// mischievous pet never grabs the pointer from a drag in progress.
#[cfg(windows)]
fn mouse_down() -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    unsafe { (GetAsyncKeyState(VK_LBUTTON as i32) as u16 & 0x8000) != 0 }
}
#[cfg(not(windows))]
fn mouse_down() -> bool {
    false
}

/// Frontend diagnostics end up in the terminal running the app.
#[tauri::command]
fn log_js(msg: String) {
    eprintln!("[web] {msg}");
}

// --- Hooks: live agent events and answers from the dock --------------------

struct HookCtx {
    hub: Arc<Mutex<hooks::Hub>>,
    /// Pokes the agents loop so changes reach the UI at once.
    wake: Sender<()>,
    listening: bool,
}

#[tauri::command]
fn respond_permission(ctx: State<HookCtx>, request_id: String, decision: String) -> Result<(), String> {
    let res = ctx.hub.lock().map_err(|e| e.to_string())?.respond_permission(&request_id, &decision);
    let _ = ctx.wake.send(());
    res
}

#[tauri::command]
/// `answers`: one per question of the AskUserQuestion call, in order.
fn answer_question(ctx: State<HookCtx>, request_id: String, answers: Vec<String>) -> Result<(), String> {
    let res = ctx.hub.lock().map_err(|e| e.to_string())?.answer_question(&request_id, &answers);
    let _ = ctx.wake.send(());
    res
}

#[tauri::command]
fn open_conversation(id: String) -> Result<String, String> {
    // Only Claude Code sessions are in the registry (with their PID).
    let pid = sessions::pid_of(&id).ok_or("Disponible pronto para este agente")?;
    focus::focus_session_window(pid)
}

#[tauri::command]
fn dismiss_session(ctx: State<HookCtx>, id: String) -> Result<(), String> {
    ctx.hub.lock().map_err(|e| e.to_string())?.dismiss(&id, hook_ipc::now_ms());
    let _ = ctx.wake.send(());
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct HooksStatus {
    installed: bool,
    listening: bool,
    settings_path: String,
    exe_path: String,
    error: Option<String>,
}

fn exe_path() -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(exe.to_string_lossy().to_string())
}

fn hooks_status_with(ctx: &HookCtx, error: Option<String>) -> HooksStatus {
    let path = claude_settings::settings_path();
    let exe = exe_path().unwrap_or_default();
    HooksStatus {
        installed: !exe.is_empty() && claude_settings::is_installed(&path, &exe),
        listening: ctx.listening,
        settings_path: path.to_string_lossy().to_string(),
        exe_path: exe,
        error,
    }
}

#[tauri::command]
fn hooks_status(ctx: State<HookCtx>) -> HooksStatus {
    hooks_status_with(&ctx, None)
}

#[tauri::command]
fn install_hooks(ctx: State<HookCtx>) -> HooksStatus {
    let res = exe_path().and_then(|exe| claude_settings::install(&claude_settings::settings_path(), &exe));
    hooks_status_with(&ctx, res.err())
}

#[tauri::command]
fn uninstall_hooks(ctx: State<HookCtx>) -> HooksStatus {
    let res = claude_settings::uninstall(&claude_settings::settings_path());
    hooks_status_with(&ctx, res.err())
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
        let mut last_down = false;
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
            let down = mouse_down();
            if (x, y, down) != (last.0, last.1, last_down) {
                last = (x, y);
                last_down = down;
                if std::env::var("PET_DEBUG").is_ok() {
                    eprintln!("[{label}] cursor raw=({:.0},{:.0}) win=({},{}) rel=({x:.0},{y:.0})", c.x, c.y, pos.x, pos.y);
                }
                let _ = win.emit_to(label.as_str(), "cursor", serde_json::json!({ "x": x, "y": y, "down": down }));
            }
        }
    });
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // `pet-in-windows --hook [--agent <name>]`: relay one hook event to the
    // running app (see hook_ipc.rs) and exit. Never opens a window.
    if args.iter().any(|a| a == "--hook") {
        std::process::exit(hook_ipc::run_relay(&args));
    }
    // `pet-in-windows --dump` prints what the pets would see and exits.
    if args.iter().any(|a| a == "--dump") {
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
            respond_permission,
            answer_question,
            dismiss_session,
            open_conversation,
            hooks_status,
            install_hooks,
            uninstall_hooks,
            updates::update_status,
            updates::check_update,
            updates::install_update,
            dock::dock_resize,
            dock::dock_drag,
            desk_cursor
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
            let desk_win = app
                .get_webview_window("desk")
                .expect("window 'desk' is defined in tauri.conf.json");
            place_desk(&desk_win)?;
            desk_win.set_ignore_cursor_events(true)?;
            apply_view(app.handle());

            // --- Tray icon -------------------------------------------------
            let settings = MenuItem::with_id(app, "settings", "Ajustes…", true, None::<&str>)?;
            let toggle = MenuItem::with_id(app, "toggle", "Mostrar / ocultar", true, None::<&str>)?;
            let dismiss = MenuItem::with_id(app, "dismiss", "Despedir a las dormidas", true, None::<&str>)?;
            let mischief = MenuItem::with_id(app, "mischief", "Modo travieso: activar / desactivar", true, None::<&str>)?;
            let calm = MenuItem::with_id(app, "calm", "¡Quieta! (siesta de 10 min)", true, None::<&str>)?;
            let update = MenuItem::with_id(app, "update", "Buscar actualizaciones", true, None::<&str>)?;
            let demo = MenuItem::with_id(app, "demo", "Modo demo", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&settings, &toggle, &dismiss, &mischief, &calm, &update, &demo, &quit])?;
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
                    "mischief" => toggle_mischief(app),
                    "calm" => {
                        let _ = app.emit_to("desk", "desk-calm", ());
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

            // --- Hook receiver (127.0.0.1 + token) ----------------------------
            let hub = Arc::new(Mutex::new(hooks::Hub::new()));
            let (wake, woken) = channel::<()>();
            let settings_app = app.handle().clone();
            // Prompts only wait for an answer while a dock can show them.
            let can_wait = Arc::new(move || {
                load_settings(settings_app.clone()).get("view").and_then(|v| v.as_str()).unwrap_or("dock") != "pets"
            });
            let listening = match hook_ipc::start(hub.clone(), wake.clone(), can_wait) {
                Ok(_) => true,
                Err(e) => {
                    eprintln!("hooks: receiver not started: {e}");
                    false
                }
            };
            // Keep our entries in ~/.claude/settings.json pointing at this exe
            // (its path changes when the app is reinstalled elsewhere).
            // Not from a debug build (unless PET_DEV_HOOKS is set): it shares the
            // settings of the installed app and would point every hook at
            // target\debug, which then can't be rebuilt while a hook waits.
            let dev_build_keeps_hooks = cfg!(debug_assertions) && std::env::var_os("PET_DEV_HOOKS").is_none();
            if !dev_build_keeps_hooks && load_settings(app.handle().clone()).get("hooksEnabled").and_then(|v| v.as_bool()) == Some(true) {
                if let Ok(exe) = exe_path() {
                    if let Err(e) = claude_settings::install(&claude_settings::settings_path(), &exe) {
                        eprintln!("hooks: {e}");
                    }
                }
            }
            app.manage(HookCtx { hub: hub.clone(), wake, listening });

            // --- Agent sessions: files on disk + hook events -------------------
            let handle = app.handle().clone();
            thread::spawn(move || {
                let mut scanner = sessions::Scanner::new();
                loop {
                    let scanned = scanner.scan();
                    let agents = match hub.lock() {
                        Ok(mut h) => h.merge(scanned, hook_ipc::now_ms()),
                        Err(_) => scanned,
                    };
                    // Pets and dock get the same list.
                    for label in AGENT_WINDOWS {
                        let _ = handle.emit_to(label, "agents", &agents);
                    }
                    // Next scan in a second, or right away when a hook event arrives.
                    let _ = woken.recv_timeout(Duration::from_millis(1000));
                    while woken.try_recv().is_ok() {}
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
            track_cursor(desk_win, |w, tick| {
                if tick % 90 == 0 {
                    let _ = place_desk(w);
                }
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running Pet in Windows")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                hook_ipc::remove_endpoint();
            }
        });
}
