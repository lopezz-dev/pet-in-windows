//! "Abrir conversación": brings the window that hosts a session to the front.
//!
//! A Claude Code session is a `claude` process (its PID is in the session
//! registry). The window you talk to it in belongs to one of its ancestors:
//! the terminal (Windows Terminal, VS Code, Claude Desktop…) that started the
//! shell that started `claude`. So we walk up the parent chain and focus the
//! first process that owns a visible top-level window. Classic consoles
//! (conhost) don't own their window the usual way: for those we ask the
//! console itself.
//!
//! Limits: Windows Terminal is focused as a whole, not the exact tab.

/// Shell and system processes: past them there's nothing of the session.
#[cfg(windows)]
const STOP_AT: [&str; 6] = ["explorer.exe", "sihost.exe", "svchost.exe", "services.exe", "winlogon.exe", "userinit.exe"];

/// What was brought to the front, e.g. "WindowsTerminal.exe".
#[cfg(windows)]
pub fn focus_session_window(pid: u32) -> Result<String, String> {
    let chain = ancestors(pid);
    if chain.is_empty() {
        return Err("La sesión ya no está en marcha".into());
    }
    let windows = top_level_windows();
    let me = std::process::id();
    for (p, exe) in &chain {
        if *p == me {
            continue;
        }
        // Past the shell's launcher there's nothing of this session: don't
        // focus a random Explorer window instead.
        if STOP_AT.iter().any(|s| exe.eq_ignore_ascii_case(s)) {
            break;
        }
        if let Some(&(hwnd, _)) = windows.iter().find(|(_, owner)| owner == p) {
            bring_to_front(hwnd)?;
            return Ok(exe.clone());
        }
    }
    // Classic console window (conhost): ask the console of the session.
    if let Some(hwnd) = console_window_of(pid) {
        bring_to_front(hwnd)?;
        return Ok("Consola".into());
    }
    Err("No encuentro la ventana de esta conversación".into())
}

#[cfg(not(windows))]
pub fn focus_session_window(_pid: u32) -> Result<String, String> {
    Err("Solo disponible en Windows".into())
}

/// `pid` and its ancestors (closest first), with their executable names.
#[cfg(windows)]
fn ancestors(pid: u32) -> Vec<(u32, String)> {
    use std::collections::HashMap;
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    let mut procs: HashMap<u32, (u32, String)> = HashMap::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return Vec::new();
        }
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut e) != 0 {
            loop {
                let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
                procs.insert(e.th32ProcessID, (e.th32ParentProcessID, String::from_utf16_lossy(&e.szExeFile[..len])));
                if Process32NextW(snap, &mut e) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
    }
    let mut out = Vec::new();
    let mut cur = pid;
    // A short chain is all we need; the guard also stops PID-reuse cycles.
    while cur != 0 && out.len() < 12 && !out.iter().any(|(p, _)| *p == cur) {
        let Some((parent, exe)) = procs.get(&cur) else { break };
        out.push((cur, exe.clone()));
        cur = *parent;
    }
    out
}

/// Visible, unowned, titled top-level windows with their process ids, in z-order.
#[cfg(windows)]
fn top_level_windows() -> Vec<(isize, u32)> {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindow, GetWindowTextLengthW, GetWindowThreadProcessId, IsWindowVisible, GW_OWNER,
    };
    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> i32 {
        let out = &mut *(lparam as *mut Vec<(isize, u32)>);
        if IsWindowVisible(hwnd) != 0 && GetWindow(hwnd, GW_OWNER).is_null() && GetWindowTextLengthW(hwnd) > 0 {
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            out.push((hwnd as isize, pid));
        }
        1
    }
    let mut out: Vec<(isize, u32)> = Vec::new();
    unsafe {
        EnumWindows(Some(each), &mut out as *mut _ as LPARAM);
    }
    out
}

/// The console window `pid` is attached to, if it's a real (visible) one.
#[cfg(windows)]
fn console_window_of(pid: u32) -> Option<isize> {
    use windows_sys::Win32::System::Console::{AttachConsole, FreeConsole, GetConsoleWindow};
    use windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible;
    unsafe {
        // Never detach a console we already have (the dev build runs in one).
        if !GetConsoleWindow().is_null() {
            return None;
        }
        if AttachConsole(pid) == 0 {
            return None;
        }
        let hwnd = GetConsoleWindow();
        FreeConsole();
        (!hwnd.is_null() && IsWindowVisible(hwnd) != 0).then_some(hwnd as isize)
    }
}

#[cfg(windows)]
fn bring_to_front(hwnd: isize) -> Result<(), String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{IsIconic, SetForegroundWindow, ShowWindow, SW_RESTORE};
    let h = hwnd as windows_sys::Win32::Foundation::HWND;
    unsafe {
        if IsIconic(h) != 0 {
            ShowWindow(h, SW_RESTORE);
        }
        // Allowed: we're handling the user's click in our own window.
        if SetForegroundWindow(h) == 0 {
            return Err("Windows no dejó traer la ventana al frente".into());
        }
    }
    Ok(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn walks_up_from_the_current_process() {
        let chain = ancestors(std::process::id());
        assert!(chain.len() >= 2, "expected at least the test and its launcher: {chain:?}");
        assert_eq!(chain[0].0, std::process::id());
        assert!(chain[0].1.to_lowercase().ends_with(".exe"));
        println!("chain: {chain:?}");
    }

    #[test]
    fn finds_some_top_level_windows_or_none_without_desktop() {
        // Just must not crash; on a desktop session there are always some.
        let w = top_level_windows();
        println!("{} visible top-level windows", w.len());
    }

    #[test]
    fn dead_pid_is_an_error() {
        assert!(focus_session_window(u32::MAX - 3).is_err());
    }
}
