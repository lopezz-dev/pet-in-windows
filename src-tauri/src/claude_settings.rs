//! Adds and removes our hooks in Claude Code's user settings
//! (`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR/settings.json`).
//!
//! Rules: never lose anything the user wrote (keys keep their order), back the
//! file up before changing it, do nothing when it's already right, and on
//! uninstall remove only our own handlers. A handler is ours when it runs a
//! `pet-in-windows` (or `Pet in Windows`) executable with `--hook`.

use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

/// Events we listen to, with the handler timeout in seconds. Prompts wait for
/// the dock (see `hook_ipc::ANSWER_WAIT`), so they get more room; SessionEnd
/// shares a short budget, so keep it small.
pub const EVENTS: &[(&str, u64)] = &[
    ("SessionStart", 10),
    ("UserPromptSubmit", 10),
    ("PreToolUse", 120),
    ("PostToolUse", 10),
    ("PostToolUseFailure", 10),
    ("PermissionRequest", 120),
    ("Notification", 10),
    ("Stop", 10),
    ("StopFailure", 10),
    ("SubagentStart", 10),
    ("SubagentStop", 10),
    ("SessionEnd", 2),
];

pub fn settings_path() -> PathBuf {
    crate::sessions::claude_dir().join("settings.json")
}

fn exe_stem(command: &str) -> String {
    let file = command.rsplit(['\\', '/']).next().unwrap_or(command);
    let file = file.trim_matches('"').to_ascii_lowercase().replace([' ', '_'], "-");
    file.strip_suffix(".exe").unwrap_or(&file).to_string()
}

/// One of our handlers (any install location, so a moved exe is still ours).
pub fn is_ours(handler: &Value) -> bool {
    let command = handler.get("command").and_then(Value::as_str).unwrap_or("");
    let has_flag = handler
        .get("args")
        .and_then(Value::as_array)
        .is_some_and(|a| a.iter().any(|x| x.as_str() == Some("--hook")));
    has_flag && exe_stem(command) == "pet-in-windows"
}

fn handler(exe: &str, timeout: u64) -> Value {
    // Exec form (`args`, Claude Code 2.1.139+): no shell, so paths with spaces
    // work the same under Git Bash and PowerShell.
    json!({ "type": "command", "command": exe, "args": ["--hook"], "timeout": timeout })
}

/// Removes our handlers, plus any group/event/`hooks` left empty because of it.
/// Returns whether anything changed.
pub fn strip(settings: &mut Value) -> bool {
    let Some(hooks) = settings.get_mut("hooks").and_then(Value::as_object_mut) else { return false };
    let mut changed = false;
    let mut empty_events = Vec::new();
    for (event, groups) in hooks.iter_mut() {
        let Some(groups) = groups.as_array_mut() else { continue };
        let before = groups.len();
        let mut touched = false;
        groups.retain_mut(|group| {
            let Some(list) = group.get_mut("hooks").and_then(Value::as_array_mut) else { return true };
            let n = list.len();
            list.retain(|h| !is_ours(h));
            if list.len() == n {
                return true;
            }
            touched = true;
            !list.is_empty()
        });
        if touched {
            changed = true;
            if groups.is_empty() && before > 0 {
                empty_events.push(event.clone());
            }
        }
    }
    for e in empty_events {
        hooks.remove(&e);
    }
    if changed && hooks.is_empty() {
        if let Some(obj) = settings.as_object_mut() {
            obj.remove("hooks");
        }
    }
    changed
}

/// Our hooks, pointing at `exe`, on top of whatever the user has.
pub fn add(settings: &mut Value, exe: &str) -> Result<(), String> {
    if settings.is_null() {
        *settings = Value::Object(Map::new());
    }
    let root = settings.as_object_mut().ok_or("settings.json no es un objeto JSON")?;
    let hooks = root.entry("hooks").or_insert_with(|| Value::Object(Map::new()));
    let hooks = hooks.as_object_mut().ok_or("\"hooks\" en settings.json no es un objeto")?;
    for (event, timeout) in EVENTS {
        let groups = hooks.entry(event.to_string()).or_insert_with(|| Value::Array(Vec::new()));
        let groups = groups.as_array_mut().ok_or_else(|| format!("\"hooks.{event}\" no es una lista"))?;
        groups.push(json!({ "hooks": [handler(exe, *timeout)] }));
    }
    Ok(())
}

/// Every event has our handler pointing at `exe`.
pub fn installed(settings: &Value, exe: &str) -> bool {
    EVENTS.iter().all(|(event, _)| {
        settings
            .pointer(&format!("/hooks/{event}"))
            .and_then(Value::as_array)
            .is_some_and(|groups| {
                groups.iter().any(|g| {
                    g.get("hooks").and_then(Value::as_array).is_some_and(|l| {
                        l.iter().any(|h| is_ours(h) && h.get("command").and_then(Value::as_str) == Some(exe))
                    })
                })
            })
    })
}

/// Desired settings after installing (idempotent: re-running changes nothing).
pub fn with_hooks(settings: &Value, exe: &str) -> Result<Value, String> {
    let mut next = settings.clone();
    if installed(&next, exe) {
        return Ok(next);
    }
    strip(&mut next);
    add(&mut next, exe)?;
    Ok(next)
}

fn read(path: &Path) -> Result<Value, String> {
    match std::fs::read_to_string(path) {
        Ok(t) if t.trim().is_empty() => Ok(Value::Null),
        // Never overwrite a file we can't parse: the user would lose it.
        Ok(t) => serde_json::from_str(&t).map_err(|e| format!("No se puede leer {}: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
        Err(e) => Err(format!("No se puede leer {}: {e}", path.display())),
    }
}

fn write(path: &Path, value: &Value) -> Result<(), String> {
    let err = |e: std::io::Error| format!("No se puede escribir {}: {e}", path.display());
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(err)?;
    }
    if path.exists() {
        let stamp = crate::hook_ipc::now_ms() / 1000;
        let backup = path.with_file_name(format!("settings.json.pet-in-windows-{stamp}.bak"));
        std::fs::copy(path, backup).map_err(err)?;
    }
    let mut text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    text.push('\n');
    let tmp = path.with_extension("json.pet-in-windows.tmp");
    std::fs::write(&tmp, text).map_err(err)?;
    std::fs::rename(&tmp, path).map_err(err)
}

/// Returns whether the file changed.
pub fn install(path: &Path, exe: &str) -> Result<bool, String> {
    let current = read(path)?;
    let next = with_hooks(&current, exe)?;
    if next == current {
        return Ok(false);
    }
    write(path, &next).map(|_| true)
}

pub fn uninstall(path: &Path) -> Result<bool, String> {
    let mut current = read(path)?;
    if !strip(&mut current) {
        return Ok(false);
    }
    write(path, &current).map(|_| true)
}

pub fn is_installed(path: &Path, exe: &str) -> bool {
    read(path).map(|v| installed(&v, exe)).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXE: &str = r"C:\Program Files\Pet in Windows\pet-in-windows.exe";

    fn user_settings() -> Value {
        serde_json::from_str(
            r#"{
              "model": "opus",
              "permissions": { "allow": ["Bash(npm test)"] },
              "hooks": {
                "PreToolUse": [
                  { "matcher": "Bash", "hooks": [{ "type": "command", "command": "~/check.sh" }] }
                ],
                "Stop": [
                  { "hooks": [
                    { "type": "command", "command": "notify-send done" },
                    { "type": "command", "command": "C:/old/place/pet-in-windows.exe", "args": ["--hook"] }
                  ] }
                ]
              },
              "zzz": 1
            }"#,
        )
        .unwrap()
    }

    #[test]
    fn install_keeps_user_settings_and_is_idempotent() {
        let before = user_settings();
        let after = with_hooks(&before, EXE).unwrap();
        assert!(installed(&after, EXE));
        // Everything of the user's survives, in the same order.
        assert_eq!(after["model"], "opus");
        assert_eq!(after["permissions"], before["permissions"]);
        let keys: Vec<&String> = after.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["model", "permissions", "hooks", "zzz"]);
        assert_eq!(after.pointer("/hooks/PreToolUse/0"), before.pointer("/hooks/PreToolUse/0"));
        assert_eq!(after.pointer("/hooks/Stop/0/hooks/0/command"), Some(&json!("notify-send done")));
        // The stale handler from an old install location was replaced, not duplicated.
        let ours: usize = after["hooks"]
            .as_object()
            .unwrap()
            .values()
            .flat_map(|g| g.as_array().unwrap())
            .flat_map(|g| g["hooks"].as_array().unwrap())
            .filter(|h| is_ours(h))
            .count();
        assert_eq!(ours, EVENTS.len());
        assert_eq!(with_hooks(&after, EXE).unwrap(), after, "second install changes nothing");
    }

    #[test]
    fn uninstall_removes_only_ours() {
        let mut v = with_hooks(&user_settings(), EXE).unwrap();
        assert!(strip(&mut v));
        assert!(!strip(&mut v.clone()), "nothing left to remove");
        let mut expected = user_settings();
        // The old handler in the user's Stop group goes too; their own one stays.
        expected["hooks"]["Stop"][0]["hooks"].as_array_mut().unwrap().pop();
        assert_eq!(v, expected);
    }

    #[test]
    fn empty_or_missing_file() {
        let v = with_hooks(&Value::Null, EXE).unwrap();
        assert!(installed(&v, EXE));
        let mut v2 = v.clone();
        strip(&mut v2);
        assert_eq!(v2, json!({}));
        assert!(with_hooks(&json!([1, 2]), EXE).is_err(), "never clobber odd files");
        assert!(with_hooks(&json!({"hooks": "nope"}), EXE).is_err());
    }

    #[test]
    fn ownership_check() {
        assert!(is_ours(&json!({"command": "/opt/pet-in-windows", "args": ["--hook"]})));
        assert!(is_ours(&json!({"command": r"C:\x\Pet-In-Windows.EXE", "args": ["--hook", "--agent", "x"]})));
        assert!(is_ours(&json!({"command": r"C:\Users\a\AppData\Local\Pet in Windows\Pet in Windows.exe", "args": ["--hook"]})));
        assert!(!is_ours(&json!({"command": "/opt/pet-in-windows"})));
        assert!(!is_ours(&json!({"command": "/opt/other.exe", "args": ["--hook"]})));
    }

    #[test]
    fn files_round_trip_with_backup() {
        let dir = std::env::temp_dir().join(format!("pet-hooks-test-{}", crate::hook_ipc::random_hex(4)));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        std::fs::write(&path, serde_json::to_string_pretty(&user_settings()).unwrap()).unwrap();
        assert!(install(&path, EXE).unwrap());
        assert!(!install(&path, EXE).unwrap(), "idempotent");
        assert!(is_installed(&path, EXE));
        let backups = std::fs::read_dir(&dir).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".bak")).count();
        assert_eq!(backups, 1);
        assert!(uninstall(&path).unwrap());
        assert!(!is_installed(&path, EXE));
        std::fs::write(&path, "{ broken").unwrap();
        assert!(install(&path, EXE).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ broken", "broken file left alone");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
