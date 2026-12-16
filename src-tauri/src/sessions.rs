//! Reads Claude Code transcripts (`~/.claude/projects/<project>/<session>.jsonl`)
//! and turns each live session (and each running subagent) into an `Agent`
//! with a simple state the pets can act out.
//!
//! Which sessions exist comes from Claude Code's own process registry,
//! `~/.claude/sessions/<pid>.json` (one file per running `claude` process, with
//! its session id, name and `busy`/`idle` status). Transcripts add the details.
//! Older Claude Code versions without the registry fall back to "recently
//! modified transcripts".
//!
//! This is purely passive: we only read files Claude Code already writes.

use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Main sessions touched within this window get a pet.
const MAIN_WINDOW: Duration = Duration::from_secs(3 * 3600);
/// Subagents only appear while they're actively writing.
const SUB_WINDOW: Duration = Duration::from_secs(90);
/// A tool call with no result after this long is probably a permission prompt.
const PERMISSION_GUESS: Duration = Duration::from_secs(25);
/// Working/thinking with no writes for this long: the session likely died.
const STALE: Duration = Duration::from_secs(10 * 60);
/// Finished sessions ("waiting" for you) stay visible this long.
const WAITING_WINDOW: Duration = Duration::from_secs(45 * 60);
/// Max main pets on screen.
const MAX_PETS: usize = 8;
/// Only the end of each transcript matters.
const TAIL_BYTES: u64 = 512 * 1024;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    pub id: String,
    pub parent_id: Option<String>,
    pub kind: &'static str, // "main" | "sub"
    pub project: String,
    pub cwd: String,
    pub branch: String,
    pub state: &'static str, // working | thinking | waiting | attention | idle
    pub activity: String,
    pub last_text: String,
    pub last_prompt: String,
    pub agent_type: String,
    pub description: String,
    /// Conversation title (from the registry), empty if unknown.
    pub name: String,
    /// Raw registry status (`busy`, `idle`, …), empty in fallback mode.
    pub status: String,
    /// Where the session runs (`cli`, `claude-desktop`, `remote`…), empty if unknown.
    pub entrypoint: String,
    /// Time since the session last did anything: the transcript's age, or since
    /// the registry says it went idle, whichever is longer.
    pub idle_ms: u64,
    /// Which agent runs the session: claude-code | claude-desktop | codex | gemini | other.
    pub source: &'static str,
    /// A question or permission prompt the dock can answer (filled from hooks).
    pub pending: Option<Pending>,
    /// Why the last turn died, if it did: `rate_limit` (out of usage) or another
    /// API error. Empty otherwise. The text is in `last_text`.
    pub failure: String,
    /// A nested session (created by another one, e.g. with Mage's
    /// `mage_create_session`) that asked its creator something and waits for
    /// the answer: the question. Empty otherwise. The creator is `parent_id`.
    pub asking: String,
}

/// Something the agent is waiting on that the dock can answer.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    pub kind: &'static str, // "permission" | "question"
    pub request_id: String,
    pub tool: String,
    pub summary: String,
    /// The first question's options (empty: the dock can't answer it, only tell).
    pub options: Vec<String>,
    /// Every question of an AskUserQuestion call, asked one after another.
    pub questions: Vec<Question>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub question: String,
    pub header: String,
    pub options: Vec<String>,
}

/// `source` from the registry's `entrypoint`.
pub fn source_of_entrypoint(entrypoint: &str) -> &'static str {
    if entrypoint == "claude-desktop" {
        "claude-desktop"
    } else {
        "claude-code"
    }
}

/// One entry of `~/.claude/sessions/<pid>.json`.
struct Live {
    session_id: String,
    /// The running `claude` process.
    pid: u32,
    name: String,
    status: String,
    entrypoint: String,
    /// When this `claude` process started (ms since epoch).
    started_at: u64,
    /// When `status` last changed (ms since epoch), 0 if unknown.
    status_updated_at: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum Last {
    #[default]
    Nothing,
    UserPrompt,
    ToolResult,
    AssistantTool,
    AssistantThinking,
    AssistantDone,
    Stopped,
    Interrupted,
}

#[derive(Clone, Debug, Default)]
struct Facts {
    cwd: String,
    branch: String,
    permission_mode: String,
    last_prompt: String,
    last_text: String,
    activity: String,
    pending_tool: String,
    /// The waiting tool call's id and input (to tell what an AskUserQuestion asks).
    pending_id: String,
    pending_input: Value,
    last: Last,
    failure: String,
    /// The last question sent to the creator session (`*ask_creator` tool),
    /// until a new prompt (its answer) arrives.
    asking: String,
}

struct Cached {
    mtime: SystemTime,
    len: u64,
    facts: Facts,
}

/// Sessions a transcript created (Mage's `mage_create_session` and the like),
/// read incrementally: creating happens anywhere in a long conversation, far
/// before the tail `parse_tail` looks at.
#[derive(Default)]
struct Links {
    /// Bytes already read.
    offset: u64,
    /// Ids of create calls still waiting for their result.
    calls: Vec<String>,
    /// Created session ids, oldest first.
    children: Vec<String>,
}

pub struct Scanner {
    claude: PathBuf,
    root: PathBuf,
    cache: HashMap<PathBuf, Cached>,
    links: HashMap<PathBuf, Links>,
    /// session id -> transcript path
    paths: HashMap<String, PathBuf>,
}

impl Scanner {
    pub fn new() -> Self {
        let claude = claude_dir();
        Self { root: claude.join("projects"), claude, cache: HashMap::new(), links: HashMap::new(), paths: HashMap::new() }
    }

    pub fn scan(&mut self) -> Vec<Agent> {
        let mut seen = Vec::new();
        let mut agents = match read_registry(&self.claude) {
            Some(live) => self.scan_live(&live, &mut seen),
            None => self.scan_recent(&mut seen),
        };
        self.cache.retain(|p, _| seen.contains(p));
        self.links.retain(|p, _| seen.contains(p));
        self.nest(&mut agents);
        // Stable order so pets keep their spot on the taskbar.
        agents.sort_by(|a, b| a.id.cmp(&b.id));
        agents
    }

    /// Registry mode: exactly the sessions whose `claude` process is running.
    fn scan_live(&mut self, live: &[Live], seen: &mut Vec<PathBuf>) -> Vec<Agent> {
        let now = SystemTime::now();
        let now_ms = now.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let mut agents = Vec::new();
        for l in live {
            let path = self.find_transcript(&l.session_id);
            let (facts, age, project_dir, written_ms) = match &path {
                Some(p) => match stat(p) {
                    Some((mtime, len)) => {
                        seen.push(p.clone());
                        let f = self.facts(p, mtime, len);
                        let written = mtime.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
                        (f, now.duration_since(mtime).unwrap_or_default(), p.parent().unwrap_or(p).to_path_buf(), written)
                    }
                    None => (Facts::default(), Duration::ZERO, PathBuf::new(), 0),
                },
                None => (Facts::default(), Duration::ZERO, PathBuf::new(), 0),
            };
            // The desktop app spawns a process (briefly "busy") just by opening a
            // conversation. Only count it as active once it has written something.
            let resumed_only = l.started_at > 0 && written_ms + 2000 < l.started_at;
            let mut a = build_agent(&l.session_id, None, "main", &facts, age, &project_dir);
            a.name = l.name.clone();
            a.status = l.status.clone();
            a.entrypoint = l.entrypoint.clone();
            a.source = source_of_entrypoint(&l.entrypoint);
            // A conversation that just reopened (desktop app) has an old transcript;
            // one that went idle long ago may still get a stray write. Either way the
            // longer of the two is how long it has really been resting.
            if l.status != "busy" && l.status_updated_at > 0 {
                a.idle_ms = a.idle_ms.max(now_ms.saturating_sub(l.status_updated_at));
            }
            a.state = match l.status.as_str() {
                _ if resumed_only => "waiting",
                // The process says it's working: trust it over transcript guesses.
                "busy" => match a.state {
                    "working" | "attention" => "working",
                    _ => "thinking",
                },
                // Idle with a tool call that never got a result = permission prompt.
                "idle" => {
                    if facts.last == Last::AssistantTool {
                        "attention"
                    } else {
                        "waiting"
                    }
                }
                s if ["wait", "permission", "input", "block"].iter().any(|k| s.contains(k)) => "attention",
                _ => a.state,
            };
            a.pending = if a.state == "attention" { question_pending(&facts) } else { None };
            a.asking = if matches!(a.state, "waiting" | "idle") { facts.asking.clone() } else { String::new() };
            if let Some(p) = &path {
                self.links(p, stat(p).map(|(_, len)| len).unwrap_or(0));
            }
            if !project_dir.as_os_str().is_empty() {
                self.subagents(&project_dir, &l.session_id, &a.project, now, seen, &mut agents);
            }
            agents.push(a);
        }
        agents
    }

    /// Nested sessions: a main session whose id another live session's
    /// transcript got back from a create call gets that one as `parent_id`.
    /// The newest creator wins (a session can be handed over), and never
    /// itself or one of its own children (no loops).
    fn nest(&mut self, agents: &mut [Agent]) {
        let mains: Vec<String> = agents.iter().filter(|a| a.kind == "main").map(|a| a.id.clone()).collect();
        let mut parent_of: HashMap<String, String> = HashMap::new();
        for id in &mains {
            let Some(path) = self.paths.get(id) else { continue };
            let Some(links) = self.links.get(path) else { continue };
            for child in &links.children {
                if child != id && mains.contains(child) {
                    parent_of.insert(child.clone(), id.clone());
                }
            }
        }
        // Break loops (A created B, B created A): the older link stays.
        let keys: Vec<String> = parent_of.keys().cloned().collect();
        for child in keys {
            let mut seen = vec![child.clone()];
            let mut cur = parent_of.get(&child).cloned();
            while let Some(p) = cur {
                if seen.contains(&p) {
                    parent_of.remove(&child);
                    break;
                }
                seen.push(p.clone());
                cur = parent_of.get(&p).cloned();
            }
        }
        for a in agents.iter_mut().filter(|a| a.kind == "main") {
            if let Some(p) = parent_of.get(&a.id) {
                a.parent_id = Some(p.clone());
            }
        }
    }

    /// Reads what's new in a transcript since last time and collects the
    /// sessions it created.
    fn links(&mut self, path: &Path, len: u64) {
        let l = self.links.entry(path.to_path_buf()).or_default();
        if len < l.offset {
            *l = Links::default(); // rewritten (compacted?): start over
        }
        if len == l.offset {
            return;
        }
        let Ok(mut file) = File::open(path) else { return };
        if file.seek(SeekFrom::Start(l.offset)).is_err() {
            return;
        }
        let mut buf = Vec::new();
        if file.take(len - l.offset).read_to_end(&mut buf).is_err() {
            return;
        }
        // Only whole lines: the last one may still be being written.
        let Some(end) = buf.iter().rposition(|&b| b == b'\n') else { return };
        l.offset += end as u64 + 1;
        for line in String::from_utf8_lossy(&buf[..end]).lines() {
            if line.contains("create_session") || (!l.calls.is_empty() && line.contains("tool_result")) {
                if let Ok(v) = serde_json::from_str::<Value>(line) {
                    created(&v, &mut l.calls, &mut l.children);
                }
            }
        }
    }

    fn find_transcript(&mut self, session_id: &str) -> Option<PathBuf> {
        if let Some(p) = self.paths.get(session_id) {
            if p.exists() {
                return Some(p.clone());
            }
        }
        let file = format!("{session_id}.jsonl");
        for dir in fs::read_dir(&self.root).ok()?.flatten() {
            let candidate = dir.path().join(&file);
            if candidate.exists() {
                self.paths.insert(session_id.to_string(), candidate.clone());
                return Some(candidate);
            }
        }
        None
    }

    /// Running subagents live in <project>/<session>/subagents/agent-*.jsonl
    fn subagents(
        &mut self,
        project_dir: &Path,
        session_id: &str,
        project: &str,
        now: SystemTime,
        seen: &mut Vec<PathBuf>,
        out: &mut Vec<Agent>,
    ) {
        let Ok(subs) = fs::read_dir(project_dir.join(session_id).join("subagents")) else { return };
        for sub in subs.flatten() {
            let sp = sub.path();
            if sp.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Some((smtime, slen)) = stat(&sp) else { continue };
            let sage = now.duration_since(smtime).unwrap_or_default();
            if sage > SUB_WINDOW {
                continue;
            }
            let sfacts = self.facts(&sp, smtime, slen);
            seen.push(sp.clone());
            let mut a = build_agent(&stem(&sp), Some(session_id), "sub", &sfacts, sage, project_dir);
            if matches!(a.state, "waiting" | "idle") {
                continue; // finished subagent: let it vanish
            }
            a.project = project.to_string();
            read_sub_meta(&sp, &mut a);
            out.push(a);
        }
    }

    /// Fallback for Claude Code versions without the process registry.
    fn scan_recent(&mut self, seen: &mut Vec<PathBuf>) -> Vec<Agent> {
        let now = SystemTime::now();
        let mut agents = Vec::new();

        let Ok(projects) = fs::read_dir(&self.root) else { return agents };
        for project in projects.flatten() {
            let project_dir = project.path();
            let Ok(files) = fs::read_dir(&project_dir) else { continue };
            for file in files.flatten() {
                let path = file.path();
                if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                    continue;
                }
                let Some((mtime, len)) = stat(&path) else { continue };
                let age = now.duration_since(mtime).unwrap_or_default();
                if age > MAIN_WINDOW {
                    continue;
                }
                let session_id = stem(&path);
                let facts = self.facts(&path, mtime, len);
                seen.push(path.clone());
                if facts.last == Last::Nothing {
                    continue; // e.g. a file that only holds summaries
                }
                let main = build_agent(&session_id, None, "main", &facts, age, &project_dir);
                self.subagents(&project_dir, &session_id, &main.project.clone(), now, seen, &mut agents);
                agents.push(main);
            }
        }

        // Keep the screen readable: finished sessions fade out after a while,
        // and at most MAX_PETS main pets are shown (most urgent / recent first).
        agents.retain(|a| {
            a.kind == "sub"
                || !matches!(a.state, "waiting" | "idle")
                || a.idle_ms < WAITING_WINDOW.as_millis() as u64
        });
        let mut mains: Vec<&Agent> = agents.iter().filter(|a| a.kind == "main").collect();
        mains.sort_by_key(|a| (priority(a.state), a.idle_ms));
        let keep: Vec<String> = mains.iter().take(MAX_PETS).map(|a| a.id.clone()).collect();
        agents.retain(|a| match &a.parent_id {
            None => keep.contains(&a.id),
            Some(p) => keep.contains(p),
        });
        agents
    }

    fn facts(&mut self, path: &Path, mtime: SystemTime, len: u64) -> Facts {
        if let Some(c) = self.cache.get(path) {
            if c.mtime == mtime && c.len == len {
                return c.facts.clone();
            }
        }
        let facts = parse_tail(path, len).unwrap_or_default();
        self.cache.insert(path.to_path_buf(), Cached { mtime, len, facts: facts.clone() });
        facts
    }
}

fn priority(state: &str) -> u8 {
    match state {
        "attention" => 0,
        "working" | "thinking" => 1,
        "waiting" => 2,
        _ => 3,
    }
}

fn build_agent(
    id: &str,
    parent: Option<&str>,
    kind: &'static str,
    f: &Facts,
    age: Duration,
    project_dir: &Path,
) -> Agent {
    let state = match f.last {
        Last::AssistantTool => {
            let long_running = matches!(f.pending_tool.as_str(), "Task" | "Agent");
            let bypass = f.permission_mode == "bypassPermissions";
            if age > Duration::from_secs(3600) {
                "idle"
            } else if !long_running && !bypass && kind == "main" && age > PERMISSION_GUESS {
                "attention"
            } else {
                "working"
            }
        }
        Last::UserPrompt | Last::ToolResult | Last::AssistantThinking => "thinking",
        Last::AssistantDone | Last::Stopped | Last::Interrupted => "waiting",
        Last::Nothing => "idle",
    };
    let state = if matches!(state, "working" | "thinking") && age > STALE { "idle" } else { state };

    let project = project_name(&f.cwd).unwrap_or_else(|| stem(project_dir));

    Agent {
        id: id.to_string(),
        parent_id: parent.map(str::to_string),
        kind,
        project,
        cwd: f.cwd.clone(),
        branch: f.branch.clone(),
        state,
        activity: f.activity.clone(),
        last_text: f.last_text.clone(),
        last_prompt: f.last_prompt.clone(),
        agent_type: String::new(),
        description: String::new(),
        name: String::new(),
        status: String::new(),
        entrypoint: String::new(),
        idle_ms: age.as_millis() as u64,
        source: "claude-code",
        pending: if state == "attention" { question_pending(f) } else { None },
        failure: f.failure.clone(),
        asking: if matches!(state, "waiting" | "idle") { f.asking.clone() } else { String::new() },
    }
}

/// Waiting on an AskUserQuestion (seen in the transcript, without hooks): a
/// question the dock can tell but not answer. Keyed by the tool call, so a
/// notice the user hid stays hidden while the same question waits.
fn question_pending(f: &Facts) -> Option<Pending> {
    if f.last != Last::AssistantTool || f.pending_tool != "AskUserQuestion" {
        return None;
    }
    let questions = crate::hooks::questions_of(&f.pending_input);
    let first = questions.first()?;
    Some(Pending {
        kind: "question",
        request_id: if f.pending_id.is_empty() { "transcript".into() } else { f.pending_id.clone() },
        tool: f.pending_tool.clone(),
        summary: clip(&first.question, 200),
        options: Vec::new(),
        questions,
    })
}

/// Reads the end of a transcript and replays it to find out where it stands.
fn parse_tail(path: &Path, len: u64) -> Option<Facts> {
    let mut file = File::open(path).ok()?;
    let start = len.saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    let mut lines = text.lines();
    if start > 0 {
        lines.next(); // probably cut in half
    }

    let mut f = Facts::default();
    for line in lines {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        apply(&mut f, &v);
    }
    Some(f)
}

fn apply(f: &mut Facts, v: &Value) {
    let s = |k: &str| v.get(k).and_then(Value::as_str);
    if let Some(cwd) = s("cwd") {
        f.cwd = cwd.to_string();
    }
    if let Some(b) = s("gitBranch") {
        f.branch = b.to_string();
    }
    if let Some(p) = s("permissionMode") {
        f.permission_mode = p.to_string();
    }

    match s("type").unwrap_or("") {
        "last-prompt" => {
            if let Some(p) = s("lastPrompt") {
                f.last_prompt = clip(p, 160);
            }
        }
        "system" if s("subtype") == Some("stop_hook_summary") => f.last = Last::Stopped,
        "user" => {
            if v.get("isMeta").and_then(Value::as_bool) == Some(true) {
                return;
            }
            let content = v.pointer("/message/content");
            match content {
                Some(Value::String(t)) => user_text(f, t),
                Some(Value::Array(blocks)) => {
                    if blocks.iter().any(|b| b.get("type").and_then(Value::as_str) == Some("tool_result")) {
                        f.last = Last::ToolResult;
                    } else if let Some(t) = blocks
                        .iter()
                        .filter_map(|b| b.get("text").and_then(Value::as_str))
                        .last()
                    {
                        user_text(f, t);
                    }
                }
                _ => {}
            }
        }
        "assistant" => {
            // Out of usage (or another API error): Claude Code writes a synthetic
            // message, "You've hit your 5-hour limit · resets 4pm", and the turn ends.
            if v.get("isApiErrorMessage").and_then(Value::as_bool) == Some(true) {
                f.failure = s("error").filter(|e| !e.is_empty()).unwrap_or("api_error").to_string();
                if let Some(t) = v.pointer("/message/content/0/text").and_then(Value::as_str) {
                    f.last_text = clip(t, 200);
                }
                f.last = Last::Stopped;
                return;
            }
            f.failure.clear();
            let stop = v.pointer("/message/stop_reason").and_then(Value::as_str);
            let Some(Value::Array(blocks)) = v.pointer("/message/content") else { return };
            let Some(last) = blocks.last() else { return };
            match last.get("type").and_then(Value::as_str) {
                Some("tool_use") => {
                    let name = last.get("name").and_then(Value::as_str).unwrap_or("tool");
                    let input = last.get("input").cloned().unwrap_or(Value::Null);
                    f.pending_tool = name.to_string();
                    f.pending_id = last.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                    f.pending_input = input.clone();
                    f.activity = describe(name, &input);
                    f.last = Last::AssistantTool;
                    // Nested sessions ask their creator with a tool that returns
                    // at once ("accepted"): the turn ends and the answer comes
                    // later as a new prompt. Without this it looked finished.
                    if name.ends_with("ask_creator") {
                        let q = ["text", "question", "message"].iter().find_map(|k| input.get(*k).and_then(Value::as_str)).unwrap_or("");
                        f.asking = clip(if q.is_empty() { "…" } else { q }, 200);
                    }
                }
                Some("text") => {
                    if let Some(t) = last.get("text").and_then(Value::as_str) {
                        f.last_text = clip(t, 200);
                    }
                    f.last = if stop == Some("end_turn") { Last::AssistantDone } else { Last::AssistantThinking };
                }
                _ => f.last = Last::AssistantThinking,
            }
        }
        _ => {}
    }
}

/// Create calls (`mage_create_session`, or any `*create_session` tool) and
/// their results: the id of each session created, unless it was opened as an
/// independent conversation (`detached`).
fn created(v: &Value, calls: &mut Vec<String>, children: &mut Vec<String>) {
    let Some(Value::Array(blocks)) = v.pointer("/message/content") else { return };
    for b in blocks {
        match b.get("type").and_then(Value::as_str) {
            Some("tool_use") => {
                let name = b.get("name").and_then(Value::as_str).unwrap_or("");
                let detached = b.pointer("/input/detached").and_then(Value::as_bool) == Some(true);
                if name.ends_with("create_session") && !detached {
                    if let Some(id) = b.get("id").and_then(Value::as_str) {
                        calls.push(id.to_string());
                    }
                }
            }
            Some("tool_result") => {
                let Some(id) = b.get("tool_use_id").and_then(Value::as_str) else { continue };
                let Some(i) = calls.iter().position(|c| c == id) else { continue };
                calls.remove(i);
                let text = match b.get("content") {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Array(parts)) => parts.iter().filter_map(|p| p.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"),
                    _ => continue,
                };
                let Ok(r) = serde_json::from_str::<Value>(text.trim()) else { continue };
                let child = r.get("conversationId").or_else(|| r.get("sessionId")).and_then(Value::as_str);
                if let Some(child) = child.filter(|c| !c.is_empty()) {
                    if !children.iter().any(|c| c == child) {
                        children.push(child.to_string());
                        if children.len() > 200 {
                            children.remove(0);
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

fn user_text(f: &mut Facts, t: &str) {
    let t = t.trim();
    if t.starts_with("[Request interrupted") {
        f.last = Last::Interrupted;
    } else if !t.is_empty() && !t.starts_with('<') {
        // Lines starting with '<' are slash-command echoes / local output.
        f.last_prompt = clip(t, 160);
        f.last = Last::UserPrompt;
        f.failure.clear(); // tried again
        f.asking.clear(); // the creator answered (or someone wrote anyway)
    }
}

/// Short human description of a tool call, e.g. "Edit main.rs".
pub(crate) fn describe(name: &str, input: &Value) -> String {
    let s = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
    let base = |p: &str| {
        Path::new(p).file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default()
    };
    let detail = match name {
        "Bash" | "PowerShell" => {
            if s("description").is_empty() { s("command").to_string() } else { s("description").to_string() }
        }
        "Read" | "Edit" | "Write" | "MultiEdit" => base(s("file_path")),
        "NotebookEdit" => base(s("notebook_path")),
        "Grep" | "Glob" => s("pattern").to_string(),
        "WebFetch" => s("url").to_string(),
        "WebSearch" => s("query").to_string(),
        "Task" | "Agent" => s("description").to_string(),
        _ => String::new(),
    };
    let short = name.rsplit("__").next().unwrap_or(name); // mcp__server__tool -> tool
    clip(&format!("{short} {detail}"), 70)
}

/// Repo folder name; for worktrees (`<repo>/.claude/worktrees/<name>`) the repo
/// name is far more useful than the random worktree name (the branch shows anyway).
pub(crate) fn project_name(cwd: &str) -> Option<String> {
    let parts: Vec<&str> = cwd.split(['\\', '/']).filter(|p| !p.is_empty()).collect();
    if let Some(i) = parts.windows(2).position(|w| w[0] == ".claude" && w[1] == "worktrees") {
        if i > 0 {
            return Some(parts[i - 1].to_string());
        }
    }
    parts.last().map(|s| s.to_string())
}

fn read_sub_meta(jsonl: &Path, a: &mut Agent) {
    let meta = jsonl.with_extension("meta.json");
    let Ok(text) = fs::read_to_string(meta) else { return };
    let Ok(v) = serde_json::from_str::<Value>(&text) else { return };
    if let Some(t) = v.get("agentType").and_then(Value::as_str) {
        a.agent_type = t.to_string();
    }
    if let Some(d) = v.get("description").and_then(Value::as_str) {
        a.description = clip(d, 100);
    }
}

/// PID of the running `claude` process of a session, if it's in the registry.
pub fn pid_of(session_id: &str) -> Option<u32> {
    read_registry(&claude_dir())?.into_iter().find(|l| l.session_id == session_id).map(|l| l.pid)
}

/// Running sessions from `~/.claude/sessions/*.json`. `None` if the registry
/// doesn't exist (old Claude Code), so the caller can fall back.
fn read_registry(claude: &Path) -> Option<Vec<Live>> {
    let dir = fs::read_dir(claude.join("sessions")).ok()?;
    let mut out = Vec::new();
    for entry in dir.flatten() {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(text) = fs::read_to_string(&p) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
        let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let Some(pid) = v.get("pid").and_then(Value::as_u64) else { continue };
        let session_id = s("sessionId");
        let started_at = v.get("startedAt").and_then(Value::as_u64).unwrap_or(0);
        // A crashed process leaves its file behind, and Windows hands its PID to
        // the next process that starts: then the file looks alive forever. That
        // was one source of pets that never went away.
        if session_id.is_empty() || !pid_alive(pid as u32, started_at, &s("procStart")) {
            continue;
        }
        let status_updated_at = v.get("statusUpdatedAt").and_then(Value::as_u64).unwrap_or(0);
        out.push(Live {
            session_id,
            pid: pid as u32,
            name: s("name"),
            status: s("status"),
            entrypoint: s("entrypoint"),
            started_at,
            status_updated_at,
        });
    }
    Some(out)
}

/// A process created this long after the registry file says its session
/// started is not that session: the PID was reused.
#[cfg(any(windows, test))]
const PID_REUSE_SLACK_MS: u64 = 5_000;

#[cfg(any(windows, test))]
fn pid_reused(created_ms: u64, started_at: u64) -> bool {
    started_at > 0 && created_ms > started_at + PID_REUSE_SLACK_MS
}

#[cfg(windows)]
fn pid_alive(pid: u32, started_at: u64, _proc_start: &str) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return false;
        }
        let mut code = 0u32;
        let alive = GetExitCodeProcess(h, &mut code) != 0 && code == STILL_ACTIVE as u32;
        let zero = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
        let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
        let have_times = GetProcessTimes(h, &mut created, &mut exited, &mut kernel, &mut user) != 0;
        CloseHandle(h);
        if !alive {
            return false;
        }
        if !have_times {
            return true;
        }
        // FILETIME: 100 ns ticks since 1601-01-01.
        let ticks = ((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64;
        let created_ms = ticks.saturating_sub(116_444_736_000_000_000) / 10_000;
        !pid_reused(created_ms, started_at)
    }
}

#[cfg(target_os = "linux")]
fn pid_alive(pid: u32, _started_at: u64, proc_start: &str) -> bool {
    let Ok(stat) = fs::read_to_string(format!("/proc/{pid}/stat")) else { return false };
    // Claude Code stores the process start time (field 22 of /proc/<pid>/stat).
    proc_start.is_empty() || linux_start_time(&stat) == Some(proc_start)
}

/// Field 22 (`starttime`) of /proc/<pid>/stat. The command name (field 2) can
/// hold spaces and parentheses, so count from the last `)`.
#[cfg(any(target_os = "linux", test))]
fn linux_start_time(stat: &str) -> Option<&str> {
    stat.rsplit_once(')')?.1.split_whitespace().nth(19)
}

#[cfg(not(any(windows, target_os = "linux")))]
fn pid_alive(_pid: u32, _started_at: u64, _proc_start: &str) -> bool {
    true
}

pub(crate) fn claude_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("CLAUDE_CONFIG_DIR") {
        return PathBuf::from(dir);
    }
    let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_default();
    PathBuf::from(home).join(".claude")
}

fn stat(p: &Path) -> Option<(SystemTime, u64)> {
    let m = fs::metadata(p).ok()?;
    Some((m.modified().ok()?, m.len()))
}

fn stem(p: &Path) -> String {
    p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
}

pub(crate) fn clip(s: &str, max: usize) -> String {
    let one_line = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if one_line.chars().count() <= max {
        one_line
    } else {
        let mut out: String = one_line.chars().take(max - 1).collect();
        out.push('…');
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_waiting_ask_user_question_is_a_question_not_a_permission() {
        let mut f = Facts::default();
        apply(&mut f, &serde_json::json!({"type": "assistant", "message": {"stop_reason": "tool_use", "content": [{"type": "tool_use", "id": "toolu_1", "name": "AskUserQuestion",
            "input": {"questions": [{"question": "¿Cómo lo resolvemos?", "options": [{"label": "A"}, {"label": "B"}]}, {"question": "¿Y la fase 1?", "options": [{"label": "Sí"}]}]}}]}}));
        let a = build_agent("s1", None, "main", &f, PERMISSION_GUESS + Duration::from_secs(1), Path::new("/x/app"));
        assert_eq!(a.state, "attention");
        let p = a.pending.expect("told as a question");
        assert_eq!((p.kind, p.request_id.as_str(), p.summary.as_str()), ("question", "toolu_1", "¿Cómo lo resolvemos?"));
        assert_eq!(p.questions.len(), 2);
        assert!(p.options.is_empty(), "answered in the app");
    }

    #[test]
    fn out_of_usage_is_a_failure_until_tried_again() {
        let mut f = Facts::default();
        apply(&mut f, &serde_json::json!({"type": "user", "message": {"content": "haz los tests"}}));
        apply(&mut f, &serde_json::json!({"type": "assistant", "isApiErrorMessage": true, "error": "rate_limit",
            "message": {"model": "<synthetic>", "stop_reason": "stop_sequence", "content": [{"type": "text", "text": "You've hit your 5-hour limit · resets 4pm (Europe/Madrid)"}]}}));
        assert_eq!(f.failure, "rate_limit");
        assert_eq!(f.last, Last::Stopped);
        let a = build_agent("s1", None, "main", &f, Duration::from_secs(5), Path::new("/x/app"));
        assert_eq!((a.state, a.failure.as_str()), ("waiting", "rate_limit"));
        assert!(a.last_text.starts_with("You've hit your 5-hour limit"));
        // The next prompt clears it.
        apply(&mut f, &serde_json::json!({"type": "user", "message": {"content": "sigue"}}));
        assert!(f.failure.is_empty());
    }

    #[test]
    fn asking_the_creator_is_not_finishing() {
        // As written by a Mage nested session (seen 2026-12-16): the tool
        // returns "accepted" at once and the turn ends.
        let mut f = Facts::default();
        apply(&mut f, &serde_json::json!({"type": "user", "message": {"content": "Haz la prueba"}}));
        apply(&mut f, &serde_json::json!({"type": "assistant", "message": {"stop_reason": "tool_use", "content": [{"type": "tool_use", "id": "t1", "name": "mcp__mage__mage_ask_creator",
            "input": {"requestId": "r1", "text": "¿Color favorito para la mascota hija? (rojo/azul)"}}]}}));
        apply(&mut f, &serde_json::json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "{\"receipt\":\"accepted\"}"}]}}));
        apply(&mut f, &serde_json::json!({"type": "assistant", "message": {"stop_reason": "end_turn", "content": [{"type": "text", "text": "Pregunta enviada."}]}}));
        let a = build_agent("child", None, "main", &f, Duration::from_secs(3), Path::new("/x/app"));
        assert_eq!((a.state, a.asking.as_str()), ("waiting", "¿Color favorito para la mascota hija? (rojo/azul)"));
        // The answer comes in as a prompt.
        apply(&mut f, &serde_json::json!({"type": "user", "message": {"content": "azul"}}));
        assert!(f.asking.is_empty());
    }

    #[test]
    fn create_calls_give_children_but_not_detached_ones() {
        let (mut calls, mut children) = (Vec::new(), Vec::new());
        let call = |id: &str, detached: bool| serde_json::json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": id, "name": "mcp__mage__mage_create_session",
            "input": {"requestId": "x", "provider": "claude", "cwd": "D:\\a", "prompt": "hola", "detached": detached}}]}});
        let result = |id: &str, child: &str| serde_json::json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": id,
            "content": [{"type": "text", "text": format!("{{\"conversationId\":\"{child}\",\"state\":\"running\"}}")}]}]}});
        created(&call("t1", false), &mut calls, &mut children);
        created(&call("t2", true), &mut calls, &mut children);
        assert_eq!(calls, vec!["t1"]);
        created(&result("t1", "cc653d5a-1ae1-45b0-bf1f-a46799488242"), &mut calls, &mut children);
        created(&result("t2", "dddddddd-0000-0000-0000-000000000000"), &mut calls, &mut children);
        assert_eq!(children, vec!["cc653d5a-1ae1-45b0-bf1f-a46799488242"]);
        assert!(calls.is_empty());
    }

    #[test]
    fn nesting_follows_links_and_breaks_loops() {
        let dir = std::env::temp_dir().join(format!("pet-nest-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let mut sc = Scanner::new();
        let mk = |id: &str| build_agent(id, None, "main", &Facts::default(), Duration::ZERO, &dir);
        let mut agents = vec![mk("a"), mk("b"), mk("c"), mk("d")];
        for (id, kids) in [("a", vec!["b"]), ("c", vec!["d"]), ("d", vec!["c"])] {
            let p = dir.join(format!("{id}.jsonl"));
            sc.paths.insert(id.into(), p.clone());
            sc.links.insert(p, Links { offset: 0, calls: vec![], children: kids.into_iter().map(String::from).collect() });
        }
        sc.nest(&mut agents);
        let parent = |id: &str| agents.iter().find(|a| a.id == id).unwrap().parent_id.clone();
        assert_eq!(parent("b").as_deref(), Some("a"));
        assert_eq!(parent("a"), None);
        assert!(parent("c").is_none() || parent("d").is_none(), "no loops");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn links_are_read_incrementally() {
        let dir = std::env::temp_dir().join(format!("pet-links-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join("parent.jsonl");
        let call = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t9","name":"mcp__mage__mage_create_session","input":{"prompt":"x"}}]}}"#;
        let res = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t9","content":"{\"conversationId\":\"kid\"}"}]}}"#;
        fs::write(&p, format!("{call}\n")).unwrap();
        let mut sc = Scanner::new();
        sc.links(&p, fs::metadata(&p).unwrap().len());
        fs::write(&p, format!("{call}\n{res}\n{{\"type\":\"user\"")).unwrap(); // last line half written
        sc.links(&p, fs::metadata(&p).unwrap().len());
        assert_eq!(sc.links[&p].children, vec!["kid"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reused_pid_is_detected() {
        let started = 1_796_643_358_701;
        assert!(!pid_reused(started - 1_500, started), "process started just before its file");
        assert!(!pid_reused(started + 2_000, started), "small clock skew is fine");
        assert!(pid_reused(started + 60_000, started), "a newer process got the PID");
        assert!(!pid_reused(started + 60_000, 0), "no startedAt: can't tell");
    }

    #[test]
    fn linux_start_time_survives_odd_names() {
        let stat = "129 (my (weird) proc) S 1 129 129 0 -1 4194304 1 2 3 4 5 6 7 8 20 0 10 0 107 5911302144";
        assert_eq!(linux_start_time(stat), Some("107"));
    }

    #[test]
    fn project_names() {
        assert_eq!(project_name(r"C:\dev\pet-in-windows").as_deref(), Some("pet-in-windows"));
        assert_eq!(project_name("/home/a/app/.claude/worktrees/brave-fox").as_deref(), Some("app"));
    }
}
