//! Transport between `pet-in-windows.exe --hook` (run by the agent for every
//! hook event) and the running app.
//!
//! The app listens on a random TCP port on 127.0.0.1 and writes the port and a
//! random token to `<config dir>/hook-endpoint.json` (only readable by the
//! current user). The relay sends one line of JSON:
//! `{"token":…,"agent":"codex"|null,"payload":<the hook input>}` and reads one
//! line back: `{"output":<hook output JSON or null>}`. Requests without the
//! right token are dropped.
//!
//! The relay must never get in the agent's way: if the app isn't running, the
//! token is wrong or nobody answers in time, it exits 0 without printing, which
//! means "no decision" to Claude Code.

use crate::hooks::{self, Hub, Kind, Reply};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// How long a permission prompt or question waits for the dock before the
/// relay gives up and Claude Code asks in the terminal as usual.
pub const ANSWER_WAIT: Duration = Duration::from_secs(45);
/// Largest hook input we accept (tool inputs can hold whole files).
const MAX_LINE: u64 = 8 * 1024 * 1024;
const ENDPOINT_FILE: &str = "hook-endpoint.json";
const APP_ID: &str = "dev.petinwindows.app";

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Random hex string. `RandomState` is seeded from the OS random generator,
/// so its SipHash output is unpredictable; that's enough for a local token.
pub fn random_hex(bytes: usize) -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    let mut out = String::with_capacity(bytes * 2 + 16);
    let mut i = 0u64;
    while out.len() < bytes * 2 {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(i);
        h.write_u128(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        h.write_u32(std::process::id());
        out.push_str(&format!("{:016x}", h.finish()));
        i += 1;
    }
    out.truncate(bytes * 2);
    out
}

/// Same folder as Tauri's `app_config_dir()`, computed without a running app
/// so the relay can find the endpoint.
pub fn config_dir() -> Option<PathBuf> {
    let base = if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support"))
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
    };
    base.map(|b| b.join(APP_ID))
}

fn same_token(a: &str, b: &str) -> bool {
    // Constant time, so the token can't be guessed byte by byte.
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// ---------------------------------------------------------------------------
// Server (inside the app)
// ---------------------------------------------------------------------------

/// Starts listening and returns the port. `wake` is poked after every event so the UI updates at
/// once; `can_wait` says whether there's a dock to answer prompts right now.
pub fn start(
    hub: Arc<Mutex<Hub>>,
    wake: Sender<()>,
    can_wait: Arc<dyn Fn() -> bool + Send + Sync>,
) -> std::io::Result<u16> {
    let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))?;
    let port = listener.local_addr()?.port();
    let token = random_hex(32);
    write_endpoint(port, &token)?;
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let (hub, wake, can_wait, token) = (hub.clone(), wake.clone(), can_wait.clone(), token.clone());
            std::thread::spawn(move || {
                let _ = handle(stream, &hub, &wake, can_wait.as_ref(), &token);
            });
        }
    });
    Ok(port)
}

fn write_endpoint(port: u16, token: &str) -> std::io::Result<()> {
    let dir = config_dir().ok_or_else(|| std::io::Error::other("no config dir"))?;
    std::fs::create_dir_all(&dir)?;
    let path = dir.join(ENDPOINT_FILE);
    let text = json!({ "port": port, "token": token, "pid": std::process::id() }).to_string();
    // %APPDATA% is already private to the user on Windows; elsewhere make it 0600.
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&path)?;
        f.write_all(text.as_bytes())
    }
    #[cfg(not(unix))]
    {
        std::fs::write(&path, text)
    }
}

pub fn remove_endpoint() {
    if let Some(dir) = config_dir() {
        let _ = std::fs::remove_file(dir.join(ENDPOINT_FILE));
    }
}

fn handle(
    stream: TcpStream,
    hub: &Mutex<Hub>,
    wake: &Sender<()>,
    can_wait: &(dyn Fn() -> bool + Send + Sync),
    token: &str,
) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut line = String::new();
    BufReader::new((&stream).take(MAX_LINE)).read_line(&mut line)?;
    let Ok(msg) = serde_json::from_str::<Value>(&line) else { return Ok(()) };
    if !same_token(msg.get("token").and_then(Value::as_str).unwrap_or(""), token) {
        return Ok(()); // not ours: close without a word
    }
    let source = hooks::source_of_agent(msg.get("agent").and_then(Value::as_str));
    let reply = match msg.get("payload").and_then(|p| hooks::parse(p, source)) {
        Some(ev) => dispatch(&ev, hub, wake, can_wait),
        None => None,
    };
    let mut out = &stream;
    out.write_all(format!("{}\n", json!({ "output": reply })).as_bytes())?;
    out.flush()
}

fn dispatch(ev: &hooks::Event, hub: &Mutex<Hub>, wake: &Sender<()>, can_wait: &(dyn Fn() -> bool + Send + Sync)) -> Reply {
    // Permission answers only for Claude Code (its output format is the one we know).
    let claude = matches!(ev.source, "claude-code" | "claude-desktop");
    let answerable = claude && (ev.kind == Kind::Permission || ev.single_question().is_some());
    if !(answerable && can_wait()) {
        if let Ok(mut h) = hub.lock() {
            h.apply(ev, now_ms());
        }
        let _ = wake.send(());
        return None;
    }
    let (tx, rx) = channel();
    let id = hub.lock().ok().and_then(|mut h| h.open_request(ev, now_ms(), tx));
    let _ = wake.send(());
    let Some(id) = id else { return None };
    let reply = rx.recv_timeout(ANSWER_WAIT).unwrap_or(None);
    if reply.is_none() {
        if let Ok(mut h) = hub.lock() {
            h.cancel_request(&id);
        }
        let _ = wake.send(());
    }
    reply
}

// ---------------------------------------------------------------------------
// Relay (`pet-in-windows.exe --hook [--agent <name>] [<json>]`)
// ---------------------------------------------------------------------------

/// Runs the relay and returns the process exit code (always 0: a failing
/// relay must never block or break the agent).
pub fn run_relay(args: &[String]) -> i32 {
    let _ = relay(args);
    0
}

fn relay(args: &[String]) -> Option<()> {
    let mut agent: Option<String> = None;
    let mut inline: Option<String> = None;
    let mut it = args.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--agent" => agent = it.next().cloned(),
            // Codex `notify` passes the event as the last argument.
            s if s.trim_start().starts_with('{') => inline = Some(s.to_string()),
            _ => {}
        }
    }
    let raw = match inline {
        Some(s) => s,
        None => {
            let mut s = String::new();
            std::io::stdin().take(MAX_LINE).read_to_string(&mut s).ok()?;
            s
        }
    };
    let payload: Value = serde_json::from_str(raw.trim()).ok()?;

    let endpoint: Value = serde_json::from_str(&std::fs::read_to_string(config_dir()?.join(ENDPOINT_FILE)).ok()?).ok()?;
    let port = u16::try_from(endpoint.get("port")?.as_u64()?).ok()?;
    let token = endpoint.get("token")?.as_str()?;

    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(500)).ok()?;
    stream.set_write_timeout(Some(Duration::from_secs(5))).ok()?;
    stream.set_read_timeout(Some(ANSWER_WAIT + Duration::from_secs(10))).ok()?;
    let msg = json!({ "token": token, "agent": agent, "payload": payload });
    stream.write_all(format!("{msg}\n").as_bytes()).ok()?;

    let mut line = String::new();
    BufReader::new(stream.take(MAX_LINE)).read_line(&mut line).ok()?;
    let reply: Value = serde_json::from_str(&line).ok()?;
    let output = reply.get("output").filter(|o| o.is_object())?;
    // Only the JSON on stdout: anything else would make Claude Code ignore it.
    let mut stdout = std::io::stdout();
    stdout.write_all(output.to_string().as_bytes()).ok()?;
    stdout.flush().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_random_hex() {
        let (a, b) = (random_hex(32), random_hex(32));
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
        assert!(same_token(&a, &a.clone()));
        assert!(!same_token(&a, &b));
        assert!(!same_token(&a, &a[..10]));
    }

    #[test]
    fn server_round_trip_and_token_check() {
        let hub = Arc::new(Mutex::new(Hub::new()));
        let (wake, _rx) = channel();
        let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0))).unwrap();
        let addr = listener.local_addr().unwrap();
        let h = hub.clone();
        std::thread::spawn(move || {
            for s in listener.incoming().flatten() {
                let (h, w) = (h.clone(), wake.clone());
                std::thread::spawn(move || {
                    let _ = handle(s, &h, &w, &|| false, "secret");
                });
            }
        });
        let send = |token: &str| -> String {
            let mut s = TcpStream::connect(addr).unwrap();
            let payload = json!({"session_id": "s1", "hook_event_name": "UserPromptSubmit", "prompt": "hola"});
            s.write_all(format!("{}\n", json!({"token": token, "agent": null, "payload": payload})).as_bytes()).unwrap();
            let mut line = String::new();
            let _ = BufReader::new(s).read_line(&mut line);
            line
        };
        assert_eq!(send("wrong"), "", "bad token: no reply, nothing recorded");
        assert!(hub.lock().unwrap().merge(vec![], now_ms()).is_empty());
        assert_eq!(send("secret").trim(), r#"{"output":null}"#);
        let agents = hub.lock().unwrap().merge(vec![], now_ms());
        assert_eq!(agents[0].state, "thinking");
    }
}
