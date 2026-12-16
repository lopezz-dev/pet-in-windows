//! Live events from agent hooks, merged with what `sessions.rs` reads from disk.
//!
//! Claude Code (and, with less detail, Gemini CLI and Codex) run
//! `pet-in-windows.exe --hook` on every lifecycle event; the relay forwards the
//! event JSON to the app (see `hook_ipc.rs`). Here those events become a small
//! per-session state that wins over the transcript guesses whenever it is
//! newer, and that can carry a pending permission prompt or question the dock
//! can answer.
//!
//! Privacy: prompts and replies are only kept in memory (clipped, like the
//! scanner does) and are never logged.

use crate::sessions::{clip, describe, project_name, source_of_entrypoint, Agent, Pending, Question};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::mpsc::Sender;

/// Working/thinking with no events for this long: the agent probably died.
const STALE_MS: u64 = 10 * 60 * 1000;
/// Sessions with no events for this long are forgotten (and ended tombstones too).
const FORGET_MS: u64 = 6 * 3600 * 1000;
/// Hook-only agents that the file scanner can't see are dropped after this.
const OTHER_WINDOW_MS: u64 = 3 * 3600 * 1000;
/// A Claude session reported by hooks but not (yet) by the process registry
/// stays visible this long: the registry can lag a little behind the hooks.
const REGISTRY_LAG_MS: u64 = 2 * 60 * 1000;

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    SessionStart,
    Prompt,
    ToolStart,
    ToolEnd,
    Permission,
    /// The agent shows a prompt we can't answer (notification only).
    Attention,
    Idle,
    Stop,
    SessionEnd,
    SubagentStart,
    SubagentStop,
    Other,
}

#[derive(Clone, Debug)]
pub struct Event {
    pub source: &'static str,
    pub kind: Kind,
    pub session_id: String,
    pub cwd: String,
    pub tool: String,
    pub tool_input: Value,
    pub suggestions: Value,
    pub agent_id: String,
    pub prompt: String,
    pub last_text: String,
    pub title: String,
}

/// `--agent <name>` → `source`. No name means Claude Code.
pub fn source_of_agent(agent: Option<&str>) -> &'static str {
    match agent.map(|a| a.trim().to_ascii_lowercase()).as_deref() {
        None | Some("") | Some("claude") | Some("claude-code") => "claude-code",
        Some("claude-desktop") => "claude-desktop",
        Some("codex") => "codex",
        Some("gemini") => "gemini",
        Some(_) => "other",
    }
}

/// Normalises a hook payload from Claude Code, Gemini CLI or Codex `notify`.
pub fn parse(raw: &Value, source: &'static str) -> Option<Event> {
    let s = |k: &str| raw.get(k).and_then(Value::as_str).unwrap_or("").to_string();

    // Codex `notify`: {"type":"agent-turn-complete","thread-id":…,"cwd":…,"last-assistant-message":…}
    if raw.get("hook_event_name").is_none() {
        if s("type") != "agent-turn-complete" {
            return None;
        }
        let session_id = s("thread-id");
        if session_id.is_empty() {
            return None;
        }
        let prompt = raw
            .get("input-messages")
            .and_then(Value::as_array)
            .and_then(|m| m.iter().filter_map(Value::as_str).last())
            .unwrap_or("");
        return Some(Event {
            source,
            kind: Kind::Stop,
            session_id,
            cwd: s("cwd"),
            tool: String::new(),
            tool_input: Value::Null,
            suggestions: Value::Null,
            agent_id: String::new(),
            prompt: clip(prompt, 160),
            last_text: clip(&s("last-assistant-message"), 200),
            title: String::new(),
        });
    }

    let session_id = s("session_id");
    if session_id.is_empty() {
        return None;
    }
    let event = s("hook_event_name");
    let notification = s("notification_type");
    let kind = match event.as_str() {
        "SessionStart" => Kind::SessionStart,
        "UserPromptSubmit" | "BeforeAgent" => Kind::Prompt,
        "PreToolUse" | "BeforeTool" => Kind::ToolStart,
        "PostToolUse" | "PostToolUseFailure" | "PermissionDenied" | "AfterTool" => Kind::ToolEnd,
        "PermissionRequest" => Kind::Permission,
        "Notification" => match notification.as_str() {
            "permission_prompt" | "elicitation_dialog" | "elicitation_url_dialog" | "ToolPermission" => Kind::Attention,
            "idle_prompt" => Kind::Idle,
            _ => Kind::Other,
        },
        "Stop" | "StopFailure" | "AfterAgent" => Kind::Stop,
        "SessionEnd" => Kind::SessionEnd,
        "SubagentStart" => Kind::SubagentStart,
        "SubagentStop" => Kind::SubagentStop,
        _ => Kind::Other,
    };
    let last_text = if !s("last_assistant_message").is_empty() { s("last_assistant_message") } else { s("prompt_response") };
    Some(Event {
        source,
        kind,
        session_id,
        cwd: s("cwd"),
        tool: s("tool_name"),
        tool_input: raw.get("tool_input").cloned().unwrap_or(Value::Null),
        suggestions: raw.get("permission_suggestions").cloned().unwrap_or(Value::Null),
        agent_id: s("agent_id"),
        prompt: if kind == Kind::Prompt { clip(&s("prompt"), 160) } else { String::new() },
        last_text: clip(&last_text, 200),
        title: s("session_title"),
    })
}

impl Event {
    fn asks(&self) -> bool {
        self.tool == "AskUserQuestion"
    }

    /// An AskUserQuestion call the dock can answer: one or more questions, each
    /// with options to pick one from. Multiple choice stays in the app.
    pub fn questions(&self) -> Option<Vec<Question>> {
        if self.kind != Kind::ToolStart || !self.asks() {
            return None;
        }
        let qs = self.tool_input.get("questions")?.as_array()?;
        if qs.is_empty() {
            return None;
        }
        qs.iter()
            .map(|q| {
                if q.get("multiSelect").and_then(Value::as_bool) == Some(true) {
                    return None;
                }
                let options = labels(q);
                if options.is_empty() {
                    return None;
                }
                Some(Question {
                    question: q.get("question")?.as_str()?.to_string(),
                    header: q.get("header").and_then(Value::as_str).unwrap_or("").to_string(),
                    options,
                })
            })
            .collect()
    }

    /// Whether the dock can answer this event: a permission prompt, or questions.
    /// AskUserQuestion also comes as a permission prompt when the hook let it
    /// through (multiple choice…); "Permitir" there would answer nothing, so
    /// the app keeps that one.
    pub fn dock_can_answer(&self) -> bool {
        match self.kind {
            Kind::Permission => !self.asks(),
            _ => self.questions().is_some(),
        }
    }
}

fn labels(q: &Value) -> Vec<String> {
    q.get("options")
        .and_then(Value::as_array)
        .map(|os| os.iter().filter_map(|o| o.get("label").and_then(Value::as_str).map(str::to_string)).collect())
        .unwrap_or_default()
}

/// The questions as the dock shows them, answerable or not.
pub(crate) fn questions_of(input: &Value) -> Vec<Question> {
    input
        .get("questions")
        .and_then(Value::as_array)
        .map(|qs| {
            qs.iter()
                .map(|q| Question {
                    question: q.get("question").and_then(Value::as_str).unwrap_or("").to_string(),
                    header: q.get("header").and_then(Value::as_str).unwrap_or("").to_string(),
                    options: labels(q),
                })
                .collect()
        })
        .unwrap_or_default()
}

/// What the permission prompt is about, in one line.
fn permission_summary(tool: &str, input: &Value) -> String {
    let cmd = input.get("command").and_then(Value::as_str).unwrap_or("");
    if matches!(tool, "Bash" | "PowerShell") && !cmd.is_empty() {
        clip(cmd, 200)
    } else {
        describe(tool, input)
    }
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/// A hook's answer for Claude Code, or `None` to leave the decision to it.
pub type Reply = Option<Value>;

struct Request {
    info: Pending,
    created_ms: u64,
    input: Value,
    suggestions: Value,
    waiter: Option<Sender<Reply>>,
}

#[derive(Default)]
struct Session {
    source: &'static str,
    state: &'static str,
    activity: String,
    cwd: String,
    title: String,
    last_prompt: String,
    last_text: String,
    last_ms: u64,
    /// The last event that was real work (a prompt, a tool, a request, a
    /// stop), not housekeeping: the desktop app starts a process (SessionStart)
    /// for every conversation it reopens, and Claude Code sends `idle_prompt`
    /// a minute after finishing. Counting those made long-idle conversations
    /// look fresh, so they stayed on screen with "show all" off.
    active_ms: u64,
    ended_ms: Option<u64>,
    pending: Option<Request>,
    finished_subs: Vec<String>,
}

#[derive(Default)]
pub struct Hub {
    sessions: HashMap<String, Session>,
    /// session id → when it was dismissed.
    dismissed: HashMap<String, u64>,
}

impl Hub {
    pub fn new() -> Self {
        Self::default()
    }

    /// Records an event that doesn't need an answer.
    pub fn apply(&mut self, ev: &Event, now: u64) {
        let s = self.sessions.entry(ev.session_id.clone()).or_default();
        if s.source.is_empty() || ev.source != "claude-code" {
            s.source = ev.source;
        }
        s.last_ms = now;
        if matches!(ev.kind, Kind::Prompt | Kind::ToolStart | Kind::ToolEnd | Kind::Permission | Kind::Attention | Kind::Stop) {
            s.active_ms = now;
        }
        if !ev.cwd.is_empty() {
            s.cwd = ev.cwd.clone();
        }
        if !ev.title.is_empty() {
            s.title = ev.title.clone();
        }
        if !ev.prompt.is_empty() {
            s.last_prompt = ev.prompt.clone();
        }
        if !ev.last_text.is_empty() {
            s.last_text = ev.last_text.clone();
        }
        let resolves = matches!(ev.kind, Kind::Prompt | Kind::ToolEnd | Kind::Stop | Kind::SessionEnd | Kind::SessionStart);
        if resolves {
            // Answered in the terminal (or the turn moved on): nothing left to ask.
            if let Some(req) = s.pending.take() {
                if let Some(w) = req.waiter {
                    let _ = w.send(None);
                }
            }
        }
        match ev.kind {
            Kind::SessionStart => {
                s.ended_ms = None;
                s.state = "idle";
            }
            Kind::Prompt => {
                s.state = "thinking";
                s.activity.clear();
            }
            Kind::ToolStart => {
                s.state = "working";
                s.activity = describe(&ev.tool, &ev.tool_input);
            }
            Kind::ToolEnd => s.state = "thinking",
            Kind::Permission | Kind::Attention => s.state = "attention",
            Kind::Idle | Kind::Stop => s.state = "waiting",
            Kind::SessionEnd => s.ended_ms = Some(now),
            Kind::SubagentStop => {
                if !ev.agent_id.is_empty() && !s.finished_subs.contains(&ev.agent_id) {
                    s.finished_subs.push(ev.agent_id.clone());
                    if s.finished_subs.len() > 64 {
                        s.finished_subs.remove(0);
                    }
                }
            }
            Kind::SubagentStart | Kind::Other => {}
        }
        // A question the dock can't answer (multiple choice…) is still worth a
        // notice: say what it asks, and that it's answered in the app.
        if matches!(ev.kind, Kind::ToolStart | Kind::Permission) && ev.asks() {
            let qs = questions_of(&ev.tool_input);
            let already = s.pending.as_ref().is_some_and(|r| r.info.kind == "question" && r.waiter.is_none());
            if !qs.is_empty() && !already {
                s.state = "attention";
                s.pending = Some(Request {
                    info: Pending {
                        kind: "question",
                        request_id: crate::hook_ipc::random_hex(8),
                        tool: ev.tool.clone(),
                        summary: clip(&qs[0].question, 200),
                        options: Vec::new(),
                        questions: qs,
                    },
                    created_ms: now,
                    input: ev.tool_input.clone(),
                    suggestions: Value::Null,
                    waiter: None,
                });
            }
        }
        if s.state.is_empty() {
            s.state = "idle";
        }
    }

    /// Records a permission request or a single question and returns its id.
    /// `waiter` receives the answer (or `None` if it's settled elsewhere).
    pub fn open_request(&mut self, ev: &Event, now: u64, waiter: Sender<Reply>) -> Option<String> {
        if !ev.dock_can_answer() {
            return None;
        }
        let (kind, summary, options, questions) = match (ev.kind, ev.questions()) {
            (Kind::Permission, _) => (
                "permission",
                permission_summary(&ev.tool, &ev.tool_input),
                vec!["allow".to_string(), "always".to_string(), "deny".to_string()],
                Vec::new(),
            ),
            (_, Some(qs)) => ("question", clip(&qs[0].question, 200), qs[0].options.clone(), qs),
            _ => return None,
        };
        self.apply(ev, now);
        let s = self.sessions.get_mut(&ev.session_id)?;
        if let Some(old) = s.pending.take() {
            if let Some(w) = old.waiter {
                let _ = w.send(None);
            }
        }
        let request_id = crate::hook_ipc::random_hex(8);
        s.state = "attention";
        s.pending = Some(Request {
            info: Pending { kind, request_id: request_id.clone(), tool: ev.tool.clone(), summary, options, questions },
            created_ms: now,
            input: ev.tool_input.clone(),
            suggestions: ev.suggestions.clone(),
            waiter: Some(waiter),
        });
        Some(request_id)
    }

    /// The relay stopped waiting: forget the request (Claude Code asks itself).
    pub fn cancel_request(&mut self, request_id: &str) {
        for s in self.sessions.values_mut() {
            let Some(r) = s.pending.as_mut().filter(|r| r.info.request_id == request_id) else { continue };
            if r.info.kind == "question" {
                // Still asked, now in the app: keep telling, without buttons.
                r.waiter = None;
                r.info.options.clear();
            } else {
                s.pending = None;
            }
        }
    }

    /// `next`: the state once answered (the tool runs, or Claude rethinks).
    fn take_request(&mut self, request_id: &str, kind: &str, next: &'static str) -> Result<Request, String> {
        for s in self.sessions.values_mut() {
            if s.pending.as_ref().is_some_and(|r| r.info.request_id == request_id && r.info.kind == kind) {
                s.state = next;
                return Ok(s.pending.take().expect("checked above"));
            }
        }
        Err("Esa petición ya no está pendiente".into())
    }

    /// `decision`: allow | deny | always.
    pub fn respond_permission(&mut self, request_id: &str, decision: &str) -> Result<(), String> {
        if !matches!(decision, "allow" | "deny" | "always") {
            return Err(format!("decisión no válida: {decision}"));
        }
        let next = if decision == "deny" { "thinking" } else { "working" };
        let req = self.take_request(request_id, "permission", next)?;
        let out = permission_reply(&req.info.tool, &req.input, &req.suggestions, decision);
        deliver(req, out)
    }

    /// `answers`: one per question, in order.
    pub fn answer_question(&mut self, request_id: &str, answers: &[String]) -> Result<(), String> {
        // Checked before taking it: a bad answer leaves the request for the app.
        let valid = self.sessions.values().any(|s| {
            s.pending.as_ref().is_some_and(|r| {
                r.info.request_id == request_id && r.waiter.is_some() && question_reply(&r.input, answers).is_some()
            })
        });
        if !valid {
            return Err("Esa pregunta hay que contestarla en la app".into());
        }
        let req = self.take_request(request_id, "question", "thinking")?;
        let out = question_reply(&req.input, answers).ok_or("pregunta no válida")?;
        deliver(req, out)
    }

    /// Hides a session until it starts working again.
    pub fn dismiss(&mut self, id: &str, now: u64) {
        self.dismissed.insert(id.to_string(), now);
    }

    /// Hook state on top of the scanner's view. Hooks win when they're newer;
    /// the transcripts stay as the fallback (and catch what hooks never report,
    /// like an interrupted turn).
    pub fn merge(&mut self, scanned: Vec<Agent>, now: u64) -> Vec<Agent> {
        self.sessions.retain(|_, s| now.saturating_sub(s.last_ms) < FORGET_MS || s.pending.is_some());
        let mut out = Vec::with_capacity(scanned.len());
        let mut hidden: Vec<String> = Vec::new();
        let mut listed: Vec<String> = Vec::new();

        let (mains, subs): (Vec<Agent>, Vec<Agent>) = scanned.into_iter().partition(|a| a.kind == "main");
        for mut a in mains {
            listed.push(a.id.clone());
            let written_ms = now.saturating_sub(a.idle_ms);
            if let Some(s) = self.sessions.get_mut(&a.id) {
                if let Some(ended) = s.ended_ms {
                    if written_ms <= ended {
                        hidden.push(a.id.clone());
                        continue; // SessionEnd: gone right away, even if its process lingers
                    }
                    s.ended_ms = None; // written after it ended: it was resumed
                }
                if s.source != "claude-code" && !s.source.is_empty() {
                    a.source = s.source;
                }
                // The transcript moved on after the prompt (answered or denied in
                // the terminal, or interrupted): the request is stale.
                let settled = matches!(a.state, "thinking" | "waiting" | "idle");
                if s.pending.as_ref().is_some_and(|r| settled && written_ms > r.created_ms + 1500) {
                    if let Some(w) = s.pending.take().and_then(|r| r.waiter) {
                        let _ = w.send(None);
                    }
                }
                if let Some(req) = &s.pending {
                    a.state = "attention";
                    a.pending = Some(req.info.clone());
                } else if s.active_ms > 0 && s.active_ms + 1000 >= written_ms {
                    a.state = s.state;
                    if s.state == "working" && !s.activity.is_empty() {
                        a.activity = s.activity.clone();
                    }
                    if a.state != "attention" {
                        a.pending = None; // the transcript's guess is older than the hooks
                    }
                }
                if a.name.is_empty() {
                    a.name = s.title.clone();
                }
                if s.active_ms > 0 {
                    a.idle_ms = a.idle_ms.min(now.saturating_sub(s.active_ms));
                }
            }
            if self.is_dismissed(&a, now) {
                hidden.push(a.id.clone());
                continue;
            }
            out.push(a);
        }

        // Sessions only hooks know about.
        for (id, s) in &self.sessions {
            if listed.contains(id) || s.ended_ms.is_some() {
                continue;
            }
            let age = now.saturating_sub(s.last_ms);
            let claude = matches!(s.source, "claude-code" | "claude-desktop");
            if age >= if claude { REGISTRY_LAG_MS } else { OTHER_WINDOW_MS } {
                continue;
            }
            let mut a = hook_agent(id, s, now);
            if matches!(a.state, "working" | "thinking") && age > STALE_MS {
                a.state = "idle";
            }
            out.push(a);
        }
        let extra: Vec<Agent> = out.iter().filter(|a| !listed.contains(&a.id)).cloned().collect();
        for a in extra {
            if self.is_dismissed(&a, now) {
                hidden.push(a.id.clone());
                out.retain(|b| b.id != a.id);
            }
        }

        for a in subs {
            let parent = a.parent_id.clone().unwrap_or_default();
            if hidden.contains(&parent) || self.dismissed.contains_key(&a.id) {
                continue;
            }
            let done = self.sessions.get(&parent).is_some_and(|s| {
                s.finished_subs.iter().any(|f| *f == a.id || format!("agent-{f}") == a.id)
            });
            if !done {
                out.push(a);
            }
        }
        out.sort_by(|a, b| a.id.cmp(&b.id));
        out
    }

    /// Dismissed and not back at work since. Going back to work clears it.
    fn is_dismissed(&mut self, a: &Agent, now: u64) -> bool {
        let Some(&at) = self.dismissed.get(&a.id) else { return false };
        let active_ms = now.saturating_sub(a.idle_ms);
        if matches!(a.state, "working" | "thinking" | "attention") && active_ms > at {
            self.dismissed.remove(&a.id);
            return false;
        }
        true
    }
}

fn deliver(req: Request, out: Value) -> Result<(), String> {
    match req.waiter {
        Some(w) if w.send(Some(out)).is_ok() => Ok(()),
        _ => Err("El agente ya no espera respuesta".into()),
    }
}

fn hook_agent(id: &str, s: &Session, now: u64) -> Agent {
    Agent {
        id: id.to_string(),
        parent_id: None,
        kind: "main",
        project: project_name(&s.cwd).unwrap_or_default(),
        cwd: s.cwd.clone(),
        branch: String::new(),
        state: if s.pending.is_some() { "attention" } else { s.state },
        activity: s.activity.clone(),
        last_text: s.last_text.clone(),
        last_prompt: s.last_prompt.clone(),
        agent_type: String::new(),
        description: String::new(),
        name: s.title.clone(),
        status: String::new(),
        entrypoint: String::new(),
        idle_ms: now.saturating_sub(if s.active_ms > 0 { s.active_ms } else { s.last_ms }),
        source: if s.source.is_empty() { source_of_entrypoint("") } else { s.source },
        pending: s.pending.as_ref().map(|r| r.info.clone()),
        failure: String::new(),
        asking: String::new(),
    }
}

/// PermissionRequest output (https://code.claude.com/docs/en/hooks#permissionrequest-decision-control).
pub fn permission_reply(tool: &str, input: &Value, suggestions: &Value, decision: &str) -> Value {
    let decision = match decision {
        "deny" => json!({ "behavior": "deny", "message": "Denegado desde Pet in Windows" }),
        "always" => {
            let updates = match suggestions.as_array() {
                Some(list) if !list.is_empty() => Value::Array(list.clone()),
                _ => {
                    // No suggestion from Claude Code: allow this exact command, or
                    // the tool, for the rest of the session only.
                    let mut rule = json!({ "toolName": tool });
                    if let Some(cmd) = input.get("command").and_then(Value::as_str) {
                        if matches!(tool, "Bash" | "PowerShell") {
                            rule["ruleContent"] = json!(cmd);
                        }
                    }
                    json!([{ "type": "addRules", "rules": [rule], "behavior": "allow", "destination": "session" }])
                }
            };
            json!({ "behavior": "allow", "updatedPermissions": updates })
        }
        _ => json!({ "behavior": "allow" }),
    };
    json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": decision } })
}

/// PreToolUse output that answers an AskUserQuestion call
/// (https://code.claude.com/docs/en/hooks#tools-that-require-user-interaction).
/// `answers` holds one answer per question, in order: `answers` maps each
/// question's text to its answer.
pub fn question_reply(input: &Value, answers: &[String]) -> Option<Value> {
    let qs = input.get("questions")?.as_array()?;
    if qs.is_empty() || qs.len() != answers.len() {
        return None;
    }
    let mut map = serde_json::Map::new();
    for (q, a) in qs.iter().zip(answers) {
        map.insert(q.get("question")?.as_str()?.to_string(), json!(a));
    }
    let mut updated = input.clone();
    updated.as_object_mut()?.insert("answers".into(), Value::Object(map));
    Some(json!({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "allow",
            "updatedInput": updated
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;

    fn ev(v: Value) -> Event {
        parse(&v, "claude-code").expect("parses")
    }

    fn scanned(id: &str, state: &'static str, idle_ms: u64) -> Agent {
        Agent {
            id: id.into(),
            parent_id: None,
            kind: "main",
            project: "app".into(),
            cwd: "/x/app".into(),
            branch: "main".into(),
            state,
            activity: "Read a.rs".into(),
            last_text: String::new(),
            last_prompt: String::new(),
            agent_type: String::new(),
            description: String::new(),
            name: String::new(),
            status: "busy".into(),
            entrypoint: "cli".into(),
            idle_ms,
            source: "claude-code",
            pending: None,
            failure: String::new(),
            asking: String::new(),
        }
    }

    #[test]
    fn parses_claude_events() {
        let e = ev(json!({
            "session_id": "s1", "cwd": "/x/app", "hook_event_name": "PreToolUse",
            "tool_name": "Bash", "tool_input": {"command": "npm test", "description": "Run tests"}
        }));
        assert_eq!(e.kind, Kind::ToolStart);
        assert_eq!(e.tool, "Bash");
        let e = ev(json!({"session_id": "s1", "hook_event_name": "Notification", "notification_type": "idle_prompt"}));
        assert_eq!(e.kind, Kind::Idle);
        let e = ev(json!({"session_id": "s1", "hook_event_name": "SessionEnd", "reason": "other"}));
        assert_eq!(e.kind, Kind::SessionEnd);
        let e = ev(json!({"session_id": "s1", "hook_event_name": "Stop", "last_assistant_message": "Hecho"}));
        assert_eq!((e.kind, e.last_text.as_str()), (Kind::Stop, "Hecho"));
        // The prompt is kept (clipped) only for UserPromptSubmit.
        let e = ev(json!({"session_id": "s1", "hook_event_name": "UserPromptSubmit", "prompt": "a\nb"}));
        assert_eq!((e.kind, e.prompt.as_str()), (Kind::Prompt, "a b"));
        assert!(parse(&json!({"hook_event_name": "Stop"}), "claude-code").is_none(), "no session id");
        assert!(parse(&json!("nope"), "claude-code").is_none());
    }

    #[test]
    fn parses_gemini_and_codex() {
        let e = parse(&json!({"session_id": "g", "hook_event_name": "BeforeTool", "tool_name": "run_shell_command"}), "gemini").unwrap();
        assert_eq!((e.kind, e.source), (Kind::ToolStart, "gemini"));
        let e = parse(&json!({"session_id": "g", "hook_event_name": "AfterAgent", "prompt_response": "ok"}), "gemini").unwrap();
        assert_eq!((e.kind, e.last_text.as_str()), (Kind::Stop, "ok"));
        let e = parse(
            &json!({"type": "agent-turn-complete", "thread-id": "t1", "cwd": "/w", "input-messages": ["hola"], "last-assistant-message": "listo"}),
            "codex",
        )
        .unwrap();
        assert_eq!((e.kind, e.session_id.as_str(), e.prompt.as_str()), (Kind::Stop, "t1", "hola"));
        assert!(parse(&json!({"type": "something-else"}), "codex").is_none());
        assert_eq!(source_of_agent(Some("Codex")), "codex");
        assert_eq!(source_of_agent(Some("aider")), "other");
        assert_eq!(source_of_agent(None), "claude-code");
    }

    #[test]
    fn hooks_win_when_newer_and_transcripts_otherwise() {
        let mut hub = Hub::new();
        let now = 1_000_000;
        hub.apply(&ev(json!({"session_id": "s1", "hook_event_name": "Stop"})), now);
        // Transcript written 5 s ago says "working"; the Stop hook just fired.
        let out = hub.merge(vec![scanned("s1", "working", 5_000)], now);
        assert_eq!(out[0].state, "waiting");
        assert_eq!(out[0].idle_ms, 0);
        // Later the transcript moves on (e.g. a new prompt typed): it wins.
        let out = hub.merge(vec![scanned("s1", "thinking", 100)], now + 60_000);
        assert_eq!(out[0].state, "thinking");
    }

    #[test]
    fn session_end_removes_at_once_until_resumed() {
        let mut hub = Hub::new();
        let now = 2_000_000;
        hub.apply(&ev(json!({"session_id": "s1", "hook_event_name": "SessionEnd"})), now);
        assert!(hub.merge(vec![scanned("s1", "waiting", 3_000)], now + 1_000).is_empty());
        // Written after it ended: resumed, back on screen.
        assert_eq!(hub.merge(vec![scanned("s1", "thinking", 0)], now + 9_000).len(), 1);
    }

    #[test]
    fn permission_round_trip() {
        let mut hub = Hub::new();
        let now = 3_000_000;
        let (tx, rx) = channel();
        let e = ev(json!({
            "session_id": "s1", "hook_event_name": "PermissionRequest", "tool_name": "Bash",
            "tool_input": {"command": "rm -rf node_modules"},
            "permission_suggestions": [{"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "rm -rf node_modules"}], "behavior": "allow", "destination": "localSettings"}]
        }));
        let id = hub.open_request(&e, now, tx).unwrap();
        let out = hub.merge(vec![scanned("s1", "working", 0)], now);
        let p = out[0].pending.as_ref().unwrap();
        assert_eq!((out[0].state, p.kind, p.summary.as_str()), ("attention", "permission", "rm -rf node_modules"));
        hub.respond_permission(&id, "always").unwrap();
        let reply = rx.recv().unwrap().unwrap();
        assert_eq!(reply.pointer("/hookSpecificOutput/decision/behavior"), Some(&json!("allow")));
        assert_eq!(
            reply.pointer("/hookSpecificOutput/decision/updatedPermissions/0/destination"),
            Some(&json!("localSettings"))
        );
        assert!(hub.respond_permission(&id, "allow").is_err(), "answered only once");
        assert!(hub.merge(vec![scanned("s1", "working", 0)], now).first().unwrap().pending.is_none());
    }

    #[test]
    fn answered_in_terminal_clears_pending() {
        let mut hub = Hub::new();
        let now = 4_000_000;
        let (tx, rx) = channel();
        let e = ev(json!({"session_id": "s1", "hook_event_name": "PermissionRequest", "tool_name": "Write", "tool_input": {"file_path": "/a/b.txt"}}));
        hub.open_request(&e, now, tx).unwrap();
        // The tool result shows up in the transcript 10 s later.
        let out = hub.merge(vec![scanned("s1", "thinking", 0)], now + 10_000);
        assert!(out[0].pending.is_none());
        assert_eq!(rx.recv().unwrap(), None, "relay is released without a decision");
    }

    #[test]
    fn question_answer_echoes_input() {
        let mut hub = Hub::new();
        let (tx, rx) = channel();
        let input = json!({"questions": [{"question": "¿Qué framework?", "header": "FW", "options": [{"label": "React"}, {"label": "Vue"}], "multiSelect": false}]});
        let e = ev(json!({"session_id": "s1", "hook_event_name": "PreToolUse", "tool_name": "AskUserQuestion", "tool_input": input}));
        let id = hub.open_request(&e, 10, tx).unwrap();
        let out = hub.merge(vec![], 10);
        assert_eq!(out[0].pending.as_ref().unwrap().options, vec!["React", "Vue"]);
        hub.answer_question(&id, &["Vue".into()]).unwrap();
        let reply = rx.recv().unwrap().unwrap();
        assert_eq!(reply.pointer("/hookSpecificOutput/permissionDecision"), Some(&json!("allow")));
        assert_eq!(reply.pointer("/hookSpecificOutput/updatedInput/answers/¿Qué framework?"), Some(&json!("Vue")));
        assert_eq!(reply.pointer("/hookSpecificOutput/updatedInput/questions/0/header"), Some(&json!("FW")));
    }

    fn ask(input: Value, event: &str) -> Event {
        ev(json!({"session_id": "s1", "hook_event_name": event, "tool_name": "AskUserQuestion", "tool_input": input}))
    }

    #[test]
    fn several_questions_are_answered_together() {
        let mut hub = Hub::new();
        let (tx, rx) = channel();
        let e = ask(json!({"questions": [{"question": "a", "header": "A", "options": [{"label": "x"}, {"label": "z"}]}, {"question": "b", "options": [{"label": "y"}]}]}), "PreToolUse");
        assert!(e.dock_can_answer());
        let id = hub.open_request(&e, 10, tx).unwrap();
        let p = hub.merge(vec![], 10)[0].pending.clone().unwrap();
        assert_eq!(p.questions.len(), 2);
        assert_eq!(p.questions[1].options, vec!["y"]);
        // One answer short: refused, and the request is still there.
        assert!(hub.answer_question(&id, &["z".into()]).is_err());
        hub.answer_question(&id, &["z".into(), "y".into()]).unwrap();
        let reply = rx.recv().unwrap().unwrap();
        assert_eq!(reply.pointer("/hookSpecificOutput/updatedInput/answers"), Some(&json!({"a": "z", "b": "y"})));
    }

    #[test]
    fn a_question_the_dock_cant_answer_is_only_told() {
        let mut hub = Hub::new();
        let multi = json!({"questions": [{"question": "¿Cuáles?", "multiSelect": true, "options": [{"label": "x"}, {"label": "y"}]}]});
        // Multiple choice: not answered from the dock…
        let pre = ask(multi.clone(), "PreToolUse");
        assert!(!pre.dock_can_answer());
        hub.apply(&pre, 10);
        // …and its permission prompt isn't shown as "Permitir / Denegar" either.
        let perm = ask(multi, "PermissionRequest");
        assert!(!perm.dock_can_answer());
        let (tx, _rx) = channel();
        assert!(hub.open_request(&perm, 11, tx).is_none());
        hub.apply(&perm, 11);
        let a = &hub.merge(vec![], 12)[0];
        let p = a.pending.as_ref().unwrap();
        assert_eq!((p.kind, p.summary.as_str()), ("question", "¿Cuáles?"));
        assert!(p.options.is_empty(), "no buttons: answered in the app");
        assert_eq!(a.state, "attention");
        // Answered in the app: gone.
        hub.apply(&ev(json!({"session_id": "s1", "hook_event_name": "PostToolUse", "tool_name": "AskUserQuestion"})), 13);
        assert!(hub.merge(vec![], 14)[0].pending.is_none());
    }

    #[test]
    fn an_unanswered_question_stays_told_after_the_wait() {
        let mut hub = Hub::new();
        let (tx, _rx) = channel();
        let e = ask(json!({"questions": [{"question": "a", "options": [{"label": "x"}]}]}), "PreToolUse");
        let id = hub.open_request(&e, 10, tx).unwrap();
        hub.cancel_request(&id);
        let p = hub.merge(vec![], 11)[0].pending.clone().unwrap();
        assert_eq!(p.kind, "question");
        assert!(p.options.is_empty());
        assert!(hub.answer_question(&id, &["x".into()]).is_err(), "the app has it now");
    }

    #[test]
    fn dismiss_hides_until_back_at_work() {
        let mut hub = Hub::new();
        let now = 5_000_000;
        hub.dismiss("s1", now);
        assert!(hub.merge(vec![scanned("s1", "waiting", 10_000)], now + 1_000).is_empty());
        assert_eq!(hub.merge(vec![scanned("s1", "working", 0)], now + 20_000).len(), 1);
        // Cleared: resting again stays visible.
        assert_eq!(hub.merge(vec![scanned("s1", "waiting", 0)], now + 30_000).len(), 1);
    }

    #[test]
    fn hook_only_agents() {
        let mut hub = Hub::new();
        let now = 6_000_000;
        hub.apply(&parse(&json!({"type": "agent-turn-complete", "thread-id": "c1", "cwd": "/w/api"}), "codex").unwrap(), now);
        hub.apply(&ev(json!({"session_id": "cc", "cwd": "/w/web", "hook_event_name": "UserPromptSubmit", "prompt": "hi"})), now);
        let out = hub.merge(vec![], now + 1_000);
        assert_eq!(out.len(), 2);
        let codex = out.iter().find(|a| a.id == "c1").unwrap();
        assert_eq!((codex.source, codex.state, codex.project.as_str()), ("codex", "waiting", "api"));
        // Five minutes on, the Claude session must show up in the registry or go.
        let out = hub.merge(vec![], now + 5 * 60_000);
        assert_eq!(out.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), vec!["c1"]);
    }

    #[test]
    fn reopening_an_old_conversation_does_not_make_it_fresh() {
        // The desktop app starts a process for every conversation it reopens:
        // its SessionStart (and a later idle_prompt) are not work. They used to
        // reset idle_ms to 0, so a 12 h old conversation looked "just finished"
        // and stayed on screen with "show all" off.
        let mut hub = Hub::new();
        let now = 7_000_000_000;
        let twelve_h = 12 * 3600 * 1000;
        hub.apply(&ev(json!({"session_id": "old", "hook_event_name": "SessionStart"})), now);
        hub.apply(&ev(json!({"session_id": "old", "hook_event_name": "Notification", "notification_type": "idle_prompt"})), now);
        let out = hub.merge(vec![scanned("old", "waiting", twelve_h)], now + 1_000);
        assert_eq!((out[0].state, out[0].idle_ms), ("waiting", twelve_h));
        // Real work does count.
        hub.apply(&ev(json!({"session_id": "old", "hook_event_name": "UserPromptSubmit", "prompt": "sigue"})), now + 2_000);
        let out = hub.merge(vec![scanned("old", "waiting", twelve_h)], now + 2_000);
        assert_eq!((out[0].state, out[0].idle_ms), ("thinking", 0));
    }

    #[test]
    fn finished_subagents_disappear() {
        let mut hub = Hub::new();
        hub.apply(&ev(json!({"session_id": "s1", "hook_event_name": "SubagentStop", "agent_id": "def456"})), 10);
        let mut sub = scanned("agent-def456", "working", 0);
        sub.kind = "sub";
        sub.parent_id = Some("s1".into());
        let out = hub.merge(vec![scanned("s1", "working", 0), sub], 10);
        assert_eq!(out.len(), 1);
    }
}
