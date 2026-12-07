//! Self-update from GitHub Releases (tauri-plugin-updater).
//!
//! The release workflow uploads a signed installer plus `latest.json`; the app
//! checks that file now and then, tells you (tray, settings, a pet) and
//! installs on your click. Updates are only accepted if they're signed with
//! the key whose public half is in `tauri.conf.json` → `plugins.updater.pubkey`.
//!
//! Off in debug builds (a dev build would "update" itself to the release) and
//! while no public key is configured.

use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::menu::MenuItem;
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_updater::{Update, UpdaterExt};

/// First check shortly after start, then this often.
const FIRST_CHECK: Duration = Duration::from_secs(20);
const EVERY: Duration = Duration::from_secs(6 * 3600);

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Installed version.
    pub current: String,
    /// disabled | idle | checking | none | available | downloading | error
    pub state: &'static str,
    /// Why it's disabled, or what went wrong.
    pub message: Option<String>,
    /// The new version, when there is one.
    pub version: Option<String>,
    pub notes: Option<String>,
    /// 0..1 while downloading, if the size is known.
    pub progress: Option<f64>,
    /// Last successful check (ms since epoch).
    pub checked_at: Option<u64>,
}

#[derive(Default)]
pub struct Updates {
    status: Mutex<Status>,
    pending: Mutex<Option<Update>>,
    tray_item: Mutex<Option<MenuItem<Wry>>>,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// `None` when updates can run, otherwise the reason they can't.
fn disabled_reason(app: &AppHandle) -> Option<&'static str> {
    if cfg!(debug_assertions) && std::env::var_os("PET_UPDATER_DEBUG").is_none() {
        return Some("Desactivadas en la versión de desarrollo");
    }
    let pubkey = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .unwrap_or("");
    if pubkey.trim().is_empty() {
        return Some("Esta compilación no trae clave de actualizaciones");
    }
    None
}

pub fn init(app: &AppHandle, tray_item: MenuItem<Wry>) {
    let state = Updates::default();
    {
        let mut s = state.status.lock().unwrap();
        s.current = app.package_info().version.to_string();
        match disabled_reason(app) {
            Some(why) => {
                s.state = "disabled";
                s.message = Some(why.into());
            }
            None => s.state = "idle",
        }
    }
    *state.tray_item.lock().unwrap() = Some(tray_item);
    app.manage(state);
}

fn set(app: &AppHandle, f: impl FnOnce(&mut Status)) -> Status {
    let st = app.state::<Updates>();
    let snapshot = {
        let mut s = st.status.lock().unwrap();
        f(&mut s);
        s.clone()
    };
    if let Some(item) = st.tray_item.lock().unwrap().as_ref() {
        let text = match (snapshot.state, &snapshot.version) {
            ("available", Some(v)) => format!("Instalar la versión {v} y reiniciar"),
            ("downloading", _) => "Descargando actualización…".to_string(),
            _ => "Buscar actualizaciones".to_string(),
        };
        let _ = item.set_text(text);
        let _ = item.set_enabled(!matches!(snapshot.state, "downloading" | "checking"));
    }
    let _ = app.emit("update-status", &snapshot);
    snapshot
}

pub fn status(app: &AppHandle) -> Status {
    app.state::<Updates>().status.lock().unwrap().clone()
}

/// Asks GitHub whether there's something newer.
pub async fn check(app: &AppHandle) -> Status {
    if let Some(why) = disabled_reason(app) {
        return set(app, |s| {
            s.state = "disabled";
            s.message = Some(why.into());
        });
    }
    if matches!(status(app).state, "downloading" | "checking") {
        return status(app);
    }
    set(app, |s| {
        s.state = "checking";
        s.message = None;
    });
    let result = match app.updater() {
        Ok(updater) => updater.check().await,
        Err(e) => Err(e),
    };
    match result {
        Ok(Some(update)) => {
            let (version, notes) = (update.version.clone(), update.body.clone());
            *app.state::<Updates>().pending.lock().unwrap() = Some(update);
            set(app, |s| {
                s.state = "available";
                s.version = Some(version);
                s.notes = notes;
                s.checked_at = Some(now_ms());
            })
        }
        Ok(None) => set(app, |s| {
            s.state = "none";
            s.version = None;
            s.notes = None;
            s.checked_at = Some(now_ms());
        }),
        Err(e) => set(app, |s| {
            s.state = "error";
            s.message = Some(format!("No se pudo comprobar: {e}"));
        }),
    }
}

/// Downloads, verifies the signature and runs the installer. On Windows the
/// installer closes this app and opens the new version when it's done.
pub async fn install(app: &AppHandle) -> Status {
    let pending = app.state::<Updates>().pending.lock().unwrap().take();
    let update = match pending {
        Some(u) => u,
        None => {
            if check(app).await.state != "available" {
                return status(app);
            }
            match app.state::<Updates>().pending.lock().unwrap().take() {
                Some(u) => u,
                None => return status(app),
            }
        }
    };
    set(app, |s| {
        s.state = "downloading";
        s.progress = Some(0.0);
    });
    let mut got = 0usize;
    let progress_app = app.clone();
    let result = update
        .download_and_install(
            move |chunk, total| {
                got += chunk;
                if let Some(total) = total.filter(|t| *t > 0) {
                    let p = got as f64 / total as f64;
                    set(&progress_app, |s| s.progress = Some(p.min(1.0)));
                }
            },
            || {},
        )
        .await;
    match result {
        // Not reached on Windows (the installer takes over); elsewhere restart.
        Ok(()) => app.restart(),
        Err(e) => {
            // Keep the offer so the user can retry.
            *app.state::<Updates>().pending.lock().unwrap() = Some(update);
            set(app, |s| {
                s.state = "error";
                s.progress = None;
                s.message = Some(format!("No se pudo instalar: {e}"));
            })
        }
    }
}

/// Background checks. `auto` says whether the user wants them (settings).
pub fn spawn_checker(app: AppHandle, auto: impl Fn(&AppHandle) -> bool + Send + 'static) {
    if disabled_reason(&app).is_some() {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_CHECK);
        loop {
            if auto(&app) && status(&app).state != "available" {
                tauri::async_runtime::block_on(check(&app));
            }
            std::thread::sleep(EVERY);
        }
    });
}

// --- Commands for the settings window --------------------------------------

#[tauri::command]
pub fn update_status(app: AppHandle) -> Status {
    status(&app)
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Status {
    check(&app).await
}

#[tauri::command]
pub async fn install_update(app: AppHandle) -> Status {
    install(&app).await
}
