// The dock: a small pill that gathers every agent conversation. Hover to
// expand it into a list (a click on the pill keeps it open); permission
// requests, questions and "finished" open it on their own as notices.
//
// The window is click-through except over the visible pill/panel/notices, like
// the pet window. Rust places it (src-tauri/src/dock.rs); in a plain browser
// the placement is simulated over the page (npm run dev → /dock.html).
import "./dock.css";
import { THEMES, themeOf } from "../art";
import { DEAD_COLOR, HEAD_H, HEAD_W, REACT_TIME, STATE_COLORS, drawHead } from "../heads";
import { DEFAULTS, applyAppearance, isTauri, loadSettings, nextAppearance, onSettings, saveSettings, type Appearance, type Settings } from "../settings";
import { Demo } from "./demo";
import { anchorFor, placeRect, type Anchor, type Rect } from "./layout";
import { morph } from "./morph";
import { icon } from "../icons";
import { sourceOf, type Agent, type AgentState, type Question, type Source } from "./types";

let S: Settings = await loadSettings();
applyAppearance(S.appearance);

const $win = document.getElementById("win")!;
const $dock = document.getElementById("dock")!;
const $stack = document.getElementById("stack")!;
const $fx = document.getElementById("fx") as HTMLCanvasElement;
const fx = $fx.getContext("2d")!;

// ---------------------------------------------------------------------------
// Look
// ---------------------------------------------------------------------------
const STATE_COLOR = STATE_COLORS;
const QUESTION_COLOR = STATE_COLORS.thinking;

const SOURCES: { id: Source; label: string; always: boolean }[] = [
  { id: "claude-code", label: "Claude Code", always: true },
  { id: "claude-desktop", label: "Claude Desktop", always: true },
  { id: "codex", label: "Codex", always: true },
  { id: "gemini", label: "Gemini", always: false },
  { id: "other", label: "Otros", always: false },
];

function hash(s: string) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
/** Same theme and colour as the agent's pet (src/main.ts). */
/** Subagents look like their parent (as the small pets do). */
const lookKey = (a: Agent) => (a.kind === "sub" ? (a.parentId ?? a.id) : a.id);
const themeFor = (a: Agent) => (S.theme === "mix" ? THEMES[(hash(lookKey(a)) >>> 3) % THEMES.length] : themeOf(S.theme));
function colorFor(a: Agent) {
  if (S.colorMode === "fixed") return S.color;
  const list = S.autoColors.length ? S.autoColors : DEFAULTS.autoColors;
  return list[hash(lookKey(a)) % list.length];
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

function originLabel(a: Agent) {
  switch (sourceOf(a)) {
    case "claude-desktop":
      return "Claude Desktop";
    case "codex":
      return "Codex";
    case "gemini":
      return "Gemini CLI";
    case "other":
      return "Otro agente";
    default: {
      const e = a.entrypoint;
      if (e === "cli") return "Claude Code · terminal";
      return e && e !== "claude-desktop" ? `Claude Code · ${e}` : "Claude Code";
    }
  }
}

const needsYou = (a: Agent) => a.state === "attention" || !!a.pending;
/** A nested session waiting for its creator's answer (not yours). */
const asks = (a: Agent) => !!a.asking && !needsYou(a) && (a.state === "waiting" || a.state === "idle");
const isSub = (a: Agent) => a.kind === "sub";
function parentName(a: Agent) {
  const p = input.find((x) => x.id === a.parentId);
  return p ? clip(p.name || p.project || "su creadora", 28) : "su creadora";
}
const resting = (a: Agent) => !needsYou(a) && !asks(a) && (a.state === "waiting" || a.state === "idle");
/** The last turn died (out of usage, API error) and nothing is asked: a skull. */
const dead = (a: Agent) => !!a.failure && !needsYou(a) && (a.state === "waiting" || a.state === "idle");
const dotColor = (a: Agent) =>
  a.pending?.kind === "question" || asks(a) ? QUESTION_COLOR : needsYou(a) ? STATE_COLOR.attention : dead(a) ? DEAD_COLOR : STATE_COLOR[a.state];

function statusOf(a: Agent): [string, string] {
  if (dead(a)) {
    // "You've hit your 5-hour limit · resets 4pm (Europe/Madrid)" → "Vuelve a las 4pm (…)".
    const resets = /resets\s+(?:at\s+)?(.+)$/i.exec(a.lastText)?.[1];
    if (a.failure === "rate_limit") return ["Sin uso", resets ? `Vuelve a las ${resets}` : a.lastText];
    return ["Error de la API", a.lastText];
  }
  if (a.pending?.kind === "question") return ["Te pregunta", currentQuestion(a).q?.question ?? a.pending.summary];
  if (asks(a)) return ["Le pregunta", `«${clip(a.asking!, 110)}»`];
  if (a.pending) return ["Necesita permiso", [a.pending.tool, a.pending.summary].filter(Boolean).join(" ")];
  switch (a.state) {
    case "attention":
      return ["Necesita permiso", a.activity];
    case "working":
      return ["Trabajando", a.activity || "…"];
    case "thinking":
      return ["Pensando", "…"];
    case "waiting":
      return ["Terminado", a.lastText ? `«${clip(a.lastText, 90)}»` : ""];
    case "idle":
      return ["Durmiendo", ""];
  }
}

function ago(a: Agent) {
  if (!resting(a)) return "ahora";
  const min = Math.floor(a.idleMs / 60_000);
  if (min < 1) return "hace un momento";
  if (min < 60) return `hace ${min} min`;
  return `hace ${Math.floor(min / 60)} h`;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let demo: Demo | null = isTauri ? null : new Demo();
let input: Agent[] = [];
/** Sessions you sent away; they come back if they start working again. */
const dismissed = new Set<string>();
let filter: Source | "all" = "all";
let hover = false;
let pinned = false;
let anchor: Anchor = guessAnchor();
/** "Finished" notices: agent id → until (ms). */
const doneUntil = new Map<string, number>();
const prevState = new Map<string, AgentState>();
const prevNeed = new Map<string, boolean>();
/** One-off head reactions: agent id → what and when (performance.now()). */
const reactions = new Map<string, { kind: "done" | "alert"; at: number }>();
/** Notices closed with ×: `${id}|${requestId or kind}`. */
const hiddenNotices = new Set<string>();
/** Request ids already answered (hidden until the backend catches up). */
const answered = new Set<string>();
/** Short inline messages ("Disponible pronto") per agent id. */
const notes = new Map<string, { text: string; until: number }>();

const PRIORITY = (a: Agent) => (needsYou(a) ? 0 : a.state === "working" || a.state === "thinking" ? 1 : a.state === "waiting" ? 2 : 3);

/** Same rules as the pets: active ones, plus finished ones for `idleMinutes`.
 *  `shown` is every visible conversation, nested ones included; `top` the
 *  ones listed at the top level (a nested one whose creator is visible goes
 *  under it, in `kids`). */
function lists() {
  const all = input.filter((a) => a.kind === "main");
  for (const a of all) if (a.state === "working" || a.state === "thinking" || needsYou(a) || asks(a)) dismissed.delete(a.id);
  const keepFor = Math.max(12_000, S.idleMinutes * 60_000);
  const shown: Agent[] = [];
  let hidden = 0;
  for (const a of all) {
    if (dismissed.has(a.id)) continue;
    if (!resting(a) || S.showAllOpen || a.idleMs < keepFor) shown.push(a);
    else hidden++;
  }
  // A creator that is resting still shows while one of its children is busy:
  // the family stays together.
  for (const a of [...shown]) {
    const p = a.parentId ? all.find((x) => x.id === a.parentId) : undefined;
    if (p && !shown.includes(p) && !dismissed.has(p.id) && !resting(a)) {
      shown.push(p);
      hidden = Math.max(0, hidden - 1);
    }
  }
  const order = (a: Agent, b: Agent) => PRIORITY(a) - PRIORITY(b) || a.idleMs - b.idleMs || a.id.localeCompare(b.id);
  shown.sort(order);
  const ids = new Set(shown.map((a) => a.id));
  const kids = new Map<string, Agent[]>();
  const top: Agent[] = [];
  for (const a of shown) {
    if (a.parentId && ids.has(a.parentId) && rootOf(a, ids) !== a.id) {
      const list = kids.get(a.parentId) ?? [];
      list.push(a);
      kids.set(a.parentId, list);
    } else top.push(a);
  }
  // A family sorts by its most urgent member.
  const rank = (a: Agent): number => Math.min(PRIORITY(a), ...(kids.get(a.id) ?? []).map(rank));
  top.sort((a, b) => rank(a) - rank(b) || order(a, b));
  return { shown, top, kids, hidden };
}

/** The top-most visible ancestor (guards against loops). */
function rootOf(a: Agent, ids: Set<string>) {
  let cur = a;
  const seen = new Set([a.id]);
  for (;;) {
    const p = cur.parentId && ids.has(cur.parentId) ? input.find((x) => x.id === cur.parentId) : undefined;
    if (!p || seen.has(p.id)) return cur.id;
    seen.add(p.id);
    cur = p;
  }
}

/** A child asked, and its creator isn't working on it: it's waiting for you
 *  (Mage hands the question to the creator, which may be sitting idle). */
function creatorStuck(a: Agent) {
  const p = input.find((x) => x.id === a.parentId);
  return !p || p.state === "waiting" || p.state === "idle";
}

const subsOf = (id: string) => (S.showSubagents ? input.filter((a) => isSub(a) && a.parentId === id) : []);

type Notice = { kind: "permission" | "question" | "asks" | "done"; agent: Agent; key: string };
function notices(shown: Agent[]): Notice[] {
  const out: Notice[] = [];
  const now = performance.now();
  for (const a of shown) {
    if (a.pending && !answered.has(a.pending.requestId)) out.push({ kind: a.pending.kind, agent: a, key: `${a.id}|${a.pending.requestId}` });
    else if (a.state === "attention" && !a.pending) out.push({ kind: "permission", agent: a, key: `${a.id}|attention` });
    else if (asks(a) && creatorStuck(a)) out.push({ kind: "asks", agent: a, key: `${a.id}|asks|${hash(a.asking!)}` });
    else if ((doneUntil.get(a.id) ?? 0) > now && a.state === "waiting") out.push({ kind: "done", agent: a, key: `${a.id}|done` });
  }
  const rank = { permission: 0, question: 1, asks: 2, done: 3 };
  return out.filter((n) => !hiddenNotices.has(n.key)).sort((a, b) => rank[a.kind] - rank[b.kind]);
}

function setAgents(next: Agent[]) {
  input = next;
  for (const a of next) {
    if (a.kind !== "main") continue;
    const prev = prevState.get(a.id);
    // Dying isn't finishing: no confetti, no hop, no "Terminado" notice.
    const finished = !!prev && prev !== a.state && a.state === "waiting" && (prev === "working" || prev === "thinking") && !a.failure && !a.asking;
    if (finished && S.celebrate) {
      doneUntil.set(a.id, performance.now() + 6000);
      celebrateSoon.add(a.id);
      setTimeout(render, 6050);
    }
    if (a.state !== "waiting") doneUntil.delete(a.id);
    // Heads react to the moments that matter: finishing and needing you.
    if (finished) reactions.set(a.id, { kind: "done", at: performance.now() });
    const need = needsYou(a);
    if (need && prevNeed.get(a.id) === false) reactions.set(a.id, { kind: "alert", at: performance.now() });
    prevNeed.set(a.id, need);
    prevState.set(a.id, a.state);
  }
  // A new request (or the old one gone) un-hides its notice.
  const live = new Set(next.map((a) => (a.pending ? `${a.id}|${a.pending.requestId}` : a.state === "attention" ? `${a.id}|attention` : a.asking ? `${a.id}|asks|${hash(a.asking)}` : "")));
  for (const k of hiddenNotices) if (!k.endsWith("|done") && !live.has(k)) hiddenNotices.delete(k);
  for (const id of answered) if (!next.some((a) => a.pending?.requestId === id)) answered.delete(id);
  for (const id of steps.keys()) if (!next.some((a) => a.pending?.requestId === id)) steps.delete(id);
  render();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
const head = (a: Agent | null, scale: number) =>
  `<canvas class="head" data-head="${a ? esc(a.id) : ""}" data-scale="${scale}" width="${HEAD_W * scale}" height="${HEAD_H * scale}" style="width:${HEAD_W * scale}px;height:${HEAD_H * scale}px" aria-hidden="true"></canvas>`;

const btn = (label: string, act: string, id: string, cls = "", arg = "", busy = false) =>
  `<button type="button" class="btn ${cls}" data-act="${act}" data-id="${esc(id)}"${arg ? ` data-arg="${esc(arg)}"` : ""}${busy ? ` disabled aria-busy="true"` : ""}>${esc(label)}</button>`;

/** Requests being answered: their buttons stay disabled so a double click can't send twice. */
const sending = new Set<string>();
const isSending = (a: Agent) => !!a.pending && sending.has(a.pending.requestId);

function noteFor(id: string) {
  const n = notes.get(id);
  return n && n.until > Date.now() ? `<span class="note" role="status">${esc(n.text)}</span>` : "";
}

function permissionButtons(a: Agent) {
  if (!a.pending || a.pending.kind !== "permission") return btn("Ir a la conversación", "open", a.id, "primary");
  const b = isSending(a);
  return btn("Permitir", "allow", a.id, "primary", "", b) + btn("Siempre", "always", a.id, "", "", b) + btn("Denegar", "deny", a.id, "danger", "", b);
}

/** Answers picked so far for a multi-question request (request id → answers). */
const steps = new Map<string, string[]>();

function questionsOf(a: Agent): Question[] {
  const p = a.pending;
  if (!p) return [];
  if (p.questions?.length) return p.questions;
  return [{ question: p.summary, header: "", options: p.options }];
}

/** The question on screen: the first one not answered yet. */
function currentQuestion(a: Agent) {
  const qs = questionsOf(a);
  const i = Math.min(steps.get(a.pending?.requestId ?? "")?.length ?? 0, Math.max(0, qs.length - 1));
  return { q: qs[i], i, n: qs.length };
}

function questionButtons(a: Agent) {
  const { q, i, n } = currentQuestion(a);
  // Empty options: multiple choice, or the dock already gave it back. The app has it.
  const live = !!a.pending?.options.length && !!q?.options.length;
  if (!live) return btn("Responder en la app", "open", a.id, "primary");
  const b = isSending(a);
  const step = n > 1 ? `<span class="step">${i + 1} de ${n}</span>` : "";
  const back = i > 0 ? btn("Atrás", "back", a.id, "", "", b) : "";
  return step + q.options.map((o, k) => btn(o, "answer", a.id, k === 0 ? "primary" : "", o, b)).join("") + back + btn("Responder en la app", "open", a.id);
}

/** Requests and finished ones always show their buttons (as in the mockups);
 *  busy rows get "open" on hover only, floating, so rows never change height. */
function actionsFor(a: Agent) {
  if (a.pending?.kind === "question") return `<div class="actions">${questionButtons(a)}${noteFor(a.id)}</div>`;
  if (needsYou(a)) return `<div class="actions">${permissionButtons(a)}${noteFor(a.id)}</div>`;
  if (asks(a)) return `<div class="actions">${btn("Ir a la conversación", "open", a.parentId ?? a.id, "primary")}${btn("Ver la hija", "open", a.id)}${noteFor(a.id)}${a.parentId ? noteFor(a.parentId) : ""}</div>`;
  if (resting(a)) return `<div class="actions">${btn("Abrir conversación", "open", a.id)}${btn("Despedir", "dismiss", a.id)}${noteFor(a.id)}</div>`;
  const note = noteFor(a.id);
  return `<div class="quick${note ? " show" : ""}">${note || btn("Abrir conversación", "open", a.id, "small")}</div>`;
}

/** Subagents (Agent tool) as a strip of tiny heads, each with its own light. */
function subStrip(a: Agent) {
  const subs = subsOf(a.id);
  if (!subs.length) return "";
  const shownSubs = subs.slice(0, 6);
  const more = subs.length - shownSubs.length;
  const items = shownSubs
    .map((s) => `<span class="sub-item" data-key="${esc(s.id)}" title="${esc([s.agentType || "Subagente", s.description || s.activity].filter(Boolean).join(" · "))}">${head(s, 1)}<span class="pdot" style="--c:${dotColor(s)}"></span></span>`)
    .join("");
  return `<div class="subs" aria-label="${subs.length} subagente${subs.length > 1 ? "s" : ""}">${items}${more > 0 ? `<span class="more">+${more}</span>` : ""}<span class="subs-label">${subs.length} subagente${subs.length > 1 ? "s" : ""}</span></div>`;
}

function row(a: Agent, kids: Map<string, Agent[]>, depth = 0): string {
  const [label, detail] = statusOf(a);
  const color = dotColor(a);
  const sub = [a.project, a.branch].filter(Boolean).map(esc).join(" · ");
  const alert = needsYou(a);
  const children = kids.get(a.id) ?? [];
  const nested = depth > 0;
  const family = children.length ? `<ul class="kids" aria-label="Sesiones hijas">${children.map((k) => row(k, kids, depth + 1)).join("")}</ul>` : "";
  return `<li class="row${alert ? " alert" : ""}${asks(a) ? " asks" : ""}${nested ? " kid" : ""}" data-row="${esc(a.id)}">
    <div class="avatar${nested ? " small" : ""}">${head(a, 2)}<span class="dot" style="--c:${color}"></span></div>
    <div class="body">
      <div class="line1"><span class="title">${esc(a.name || a.project || "Conversación")}</span><span class="time">${esc(ago(a))}</span></div>
      <div class="meta">${nested ? `<span class="kin">hija de ${esc(parentName(a))}</span> · ` : sub ? sub + " · " : ""}<span class="origin">${esc(originLabel(a))}</span>${children.length ? ` · ${children.length} hija${children.length > 1 ? "s" : ""}` : ""}</div>
      <div class="status" style="--c:${color}"><span class="label">${esc(label)}</span>${detail ? `<span class="detail">${esc(detail)}</span>` : ""}</div>
      ${subStrip(a)}
      ${actionsFor(a)}
    </div>
  </li>${family}`;
}

function noticeCard(n: Notice) {
  const a = n.agent;
  const title = esc(a.name || a.project || "Conversación");
  const meta = [a.project, a.branch].filter(Boolean).map(esc).join(" · ");
  const close = `<button type="button" class="close" data-act="hide" data-id="${esc(n.key)}" aria-label="Ocultar aviso">${icon("close", 16)}</button>`;
  const avatar = (c: string) => `<div class="avatar big">${head(a, 3)}<span class="dot" style="--c:${c}"></span></div>`;
  if (n.kind === "done") {
    return `<article class="notice done" data-notice="${esc(n.key)}">${close}
      <header>${avatar(STATE_COLOR.waiting)}<div><span class="kicker" style="--c:${STATE_COLOR.waiting}">Terminado · hace un momento</span><span class="ntitle">${title}</span></div></header>
      ${a.lastText ? `<p class="text">«${esc(clip(a.lastText, 160))}»</p>` : ""}
      <div class="actions">${btn("Abrir conversación", "open", a.id, "primary")}${btn("Despedir", "dismiss", a.id)}${noteFor(a.id)}</div>
    </article>`;
  }
  if (n.kind === "asks") {
    return `<article class="notice question" data-notice="${esc(n.key)}">${close}
      <header>${avatar(QUESTION_COLOR)}<div><span class="kicker" style="--c:${QUESTION_COLOR}">Pregunta a ${esc(parentName(a))}, que está parada</span><span class="ntitle">${title}</span></div></header>
      <p class="text">«${esc(clip(a.asking ?? "", 220))}»</p>
      <div class="actions">${btn("Ir a la creadora", "open", a.parentId ?? a.id, "primary")}${btn("Ver la hija", "open", a.id)}${noteFor(a.id)}${a.parentId ? noteFor(a.parentId) : ""}</div>
    </article>`;
  }
  if (n.kind === "question") {
    return `<article class="notice question" data-notice="${esc(n.key)}">${close}
      <header>${avatar(QUESTION_COLOR)}<div><span class="kicker" style="--c:${QUESTION_COLOR}">Te hace una pregunta · ${esc(originLabel(a))}</span><span class="ntitle">${title}</span></div></header>
      <p class="text">${esc(currentQuestion(a).q?.question ?? a.pending?.summary ?? "")}</p>
      <div class="actions">${questionButtons(a)}${noteFor(a.id)}</div>
    </article>`;
  }
  const cmd = a.pending ? [a.pending.tool === "Bash" ? "$" : a.pending.tool, a.pending.summary].filter(Boolean).join(" ") : a.activity;
  return `<article class="notice permission" data-notice="${esc(n.key)}">${close}
    <header>${avatar(STATE_COLOR.attention)}<div><span class="kicker" style="--c:${STATE_COLOR.attention}">Necesita tu permiso · ${esc(originLabel(a))}</span><span class="ntitle">${title}</span></div></header>
    ${cmd ? `<div class="cmd">${esc(cmd)}</div>` : ""}
    ${meta ? `<p class="text dim">${meta}</p>` : ""}
    <div class="actions">${permissionButtons(a)}${noteFor(a.id)}</div>
  </article>`;
}

const APPEARANCE_LABEL: Record<Appearance, string> = { system: "Tema: como Windows", light: "Tema: claro", dark: "Tema: oscuro" };
/** Cycles system → light → dark; the icon shows the current choice. */
function themeButton() {
  const a = S.appearance;
  const next = APPEARANCE_LABEL[nextAppearance(a)].replace("Tema: ", "");
  return `<button type="button" class="icon" data-act="theme" aria-label="${APPEARANCE_LABEL[a]}. Cambiar a ${next}" title="${APPEARANCE_LABEL[a]} · clic: ${next}">${icon(a)}</button>`;
}

function panel(shown: Agent[], top: Agent[], kids: Map<string, Agent[]>, hidden: number) {
  const present = new Set(shown.map(sourceOf));
  const chips = [{ id: "all" as const, label: "Todas" }, ...SOURCES.filter((s) => s.always || present.has(s.id))]
    .map((c) => `<button type="button" class="chip${filter === c.id ? " on" : ""}" data-act="filter" data-id="${c.id}" aria-pressed="${filter === c.id}">${c.label}</button>`)
    .join("");
  // Filtering by origin flattens the families (a child may come from elsewhere).
  const rows = filter === "all" ? top : shown.filter((a) => sourceOf(a) === filter);
  const rowKids = filter === "all" ? kids : new Map<string, Agent[]>();
  const count = `${shown.length} activa${shown.length === 1 ? "" : "s"}${hidden ? ` · ${hidden} dormida${hidden === 1 ? "" : "s"} oculta${hidden === 1 ? "" : "s"}` : ""}`;
  return `<section class="panel" aria-label="Agentes">
    <div class="phead"><span class="ptitle">Agentes</span><span class="count">${count}</span>
      ${themeButton()}
      <button type="button" class="icon${pinned ? " on" : ""}" data-act="pin" aria-pressed="${pinned}" aria-label="${pinned ? "Soltar" : "Fijar abierto"}" title="${pinned ? "Soltar" : "Fijar abierto"}">${icon("pin")}</button>
      <button type="button" class="icon" data-act="settings" aria-label="Ajustes" title="Ajustes">${icon("settings")}</button>
    </div>
    <div class="chips" role="group" aria-label="Filtrar por origen">${chips}</div>
    ${rows.length ? `<ul class="rows">${rows.map((a) => row(a, rowKids)).join("")}</ul>` : `<p class="empty">${shown.length ? "Nada con este filtro." : "No hay conversaciones abiertas."}</p>`}
  </section>`;
}

/** Counts cover every conversation; the heads only the families' heads. */
function pill(shown: Agent[], tops: Agent[] = shown) {
  const need = shown.filter(needsYou).length;
  const busy = shown.filter((a) => a.state === "working" || a.state === "thinking" || asks(a)).length;
  const max = anchor.vertical ? 4 : 5;
  const heads = tops.slice(0, max);
  const more = tops.length - heads.length;
  const text = need ? `${need} te necesita${need > 1 ? "n" : ""}` : busy ? `${busy} trabajando` : "Nada pendiente";
  const short = need ? `${need}` : busy ? `${busy}` : "";
  const items = heads.length
    ? // Keyed: heads re-sort as states change; unkeyed, morph swapped in a blank canvas.
      heads.map((a) => `<span class="phead-item" data-key="${esc(a.id)}">${head(a, 2)}<span class="pdot" style="--c:${dotColor(a)}"></span></span>`).join("")
    : `<span class="phead-item">${head(null, 2)}</span>`;
  const label = anchor.vertical ? (short ? `<span class="ptext${need ? " need" : ""}">${short}</span>` : "") : `<span class="ptext${need ? " need" : busy ? " busy" : ""}">${text}</span>`;
  return `<button type="button" class="pill${need ? " need" : ""}${pinned ? " pinned" : ""}" data-act="pill" aria-expanded="${hover || pinned}" aria-label="Agentes: ${esc(text)}">${items}${more > 0 ? `<span class="more">+${more}</span>` : ""}${label}</button>`;
}

let lastHtml = "";
let lastSize = "";
function render() {
  const { shown, top: tops, kids, hidden } = lists();
  const expanded = hover || pinned;
  const ns = expanded ? [] : notices(shown);
  let top = "";
  if (expanded) top = panel(shown, tops, kids, hidden);
  else if (ns.length) top = `<div class="notices">${ns.map(noticeCard).join("")}</div>`;
  const html = top + pill(shown, tops);
  $win.className = `ax-${anchor.ax} ay-${anchor.ay}${anchor.vertical ? " vertical" : ""}${expanded ? " expanded" : ""}`;
  if (html !== lastHtml) {
    // Patch in place: replacing the nodes lost clicks (see morph.ts). It also
    // keeps the list's scroll position, hover and focus across refreshes.
    morph($stack, html);
    lastHtml = html;
    // A new canvas is blank until drawn: draw now, not on the next frame.
    drawHeads(performance.now());
    for (const id of celebrateSoon) confetti(id);
    celebrateSoon.clear();
  }
  report();
}

/** Tell Rust (or the browser simulation) how big we are and where the pill is. */
function report() {
  const r = $dock.getBoundingClientRect();
  const w = $win.getBoundingClientRect();
  const p = $stack.querySelector(".pill")?.getBoundingClientRect();
  if (!p) return;
  const size = { w: Math.ceil(r.width), h: Math.ceil(r.height) };
  // Relative to the window: in the app the window is a bigger, fixed frame.
  const pillRect: Rect = { x: p.left - w.left, y: p.top - w.top, w: p.width, h: p.height };
  const key = JSON.stringify([size, pillRect, S.dockPosition, S.dockOffset]);
  if (key === lastSize) return;
  lastSize = key;
  if (isTauri) {
    // Growing: the new panel/notice would show clipped (and half-animated) in
    // the old, smaller window for a frame or two. Keep it hidden until the
    // window has its new size, then play the entrance from the start.
    const grows = size.w > window.innerWidth + 1 || size.h > window.innerHeight + 1;
    if (grows) $dock.classList.add("sizing");
    const seq = ++resizeSeq;
    import("@tauri-apps/api/core").then(({ invoke }) =>
      invoke<Anchor | null>("dock_resize", { w: size.w, h: size.h, pill: pillRect })
        .then((a) => a && setAnchor(a))
        .finally(() => {
          // Only the latest report decides, and it always clears "sizing" if
          // an earlier one set it: a growing report overtaken by one that
          // doesn't grow used to leave the whole dock hidden for good.
          if (seq !== resizeSeq || !$dock.classList.contains("sizing")) return;
          // One frame for Windows to apply the new bounds to the webview.
          requestAnimationFrame(() => requestAnimationFrame(() => reveal(seq)));
        }),
    );
  } else {
    simulatePlacement(size, pillRect);
  }
}

let resizeSeq = 0;
function reveal(seq: number) {
  if (seq !== resizeSeq) return;
  $dock.classList.remove("sizing");
  for (const el of $stack.querySelectorAll<HTMLElement>(".panel, .notice, .row")) {
    for (const anim of el.getAnimations()) {
      anim.cancel();
      anim.play();
    }
  }
}

function setAnchor(a: Anchor) {
  $dock.style.setProperty("--dx", `${a.dx ?? 0}px`);
  $dock.style.setProperty("--dy", `${a.dy ?? 0}px`);
  if (a.ax === anchor.ax && a.ay === anchor.ay && a.vertical === anchor.vertical) return;
  anchor = a;
  lastHtml = ""; // vertical pill has a different markup
  render();
}

function guessAnchor(): Anchor {
  return anchorFor(S.dockPosition, S.dockOffset, { w: window.screen.availWidth, h: window.screen.availHeight });
}

// --- Browser simulation: the page is the screen, #win is the window ----------
const sim = { x: 0, y: 0, w: 0, h: 0, drag: null as null | { sx: number; sy: number; x: number; y: number } };
function simArea() {
  return { w: window.innerWidth, h: window.innerHeight - 48 }; // a fake taskbar
}
function simulatePlacement(size: { w: number; h: number }, pillRect: Rect) {
  const area = simArea();
  const a = anchorFor(S.dockPosition, S.dockOffset, area);
  if (!sim.drag) {
    const { x, y } = placeRect(S.dockPosition, S.dockOffset, area, size, pillRect);
    Object.assign(sim, { x, y });
  }
  Object.assign(sim, size);
  Object.assign($win.style, { left: `${sim.x}px`, top: `${sim.y}px`, width: `${size.w}px`, height: `${size.h}px` });
  if (a.ax !== anchor.ax || a.ay !== anchor.ay || a.vertical !== anchor.vertical) setAnchor(a);
}

// ---------------------------------------------------------------------------
// Heads + confetti (animated)
// ---------------------------------------------------------------------------
const celebrateSoon = new Set<string>();
interface Bit {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  c: string;
}
const bits: Bit[] = [];
function confetti(id: string) {
  const card = $stack.querySelector<HTMLElement>(`[data-notice="${CSS.escape(id)}|done"]`) ?? $stack.querySelector<HTMLElement>(".pill");
  if (!card) return;
  const s = $stack.getBoundingClientRect();
  const r = card.getBoundingClientRect();
  const colors = ["#f5c542", "#ff5a5f", "#4ade80", "#6a9fe0", "#ffffff", "#a78bfa"];
  for (let i = 0; i < 40; i++) {
    // A short pop from inside the card: the window ends at its edges.
    bits.push({ x: r.left - s.left + 20 + Math.random() * (r.width - 40), y: r.top - s.top + 30 + Math.random() * 20, vx: (Math.random() - 0.5) * 140, vy: -60 - Math.random() * 90, life: 1.2 + Math.random() * 0.8, c: colors[i % colors.length] });
  }
}

let last = performance.now();
function frame(now: number) {
  const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
  last = now;
  const dpr = window.devicePixelRatio || 1;
  drawHeads(now);
  // Confetti over the whole stack.
  drawConfetti(dt, dpr);
  updateHover(dt);
  requestAnimationFrame(frame);
}

function drawHeads(now: number) {
  const t = now / 1000;
  const byId = new Map(input.map((a) => [a.id, a]));
  const dpr = window.devicePixelRatio || 1;
  const rim = getComputedStyle(document.documentElement).getPropertyValue("--head-rim").trim();
  for (const cv of $stack.querySelectorAll<HTMLCanvasElement>("canvas.head")) {
    const sc = Number(cv.dataset.scale);
    const w = Math.round(HEAD_W * sc * dpr);
    const h = Math.round(HEAD_H * sc * dpr);
    if (cv.width !== w) cv.width = w;
    if (cv.height !== h) cv.height = h;
    const c = cv.getContext("2d")!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.imageSmoothingEnabled = false;
    c.clearRect(0, 0, w, h);
    const a = byId.get(cv.dataset.head ?? "");
    const state = !a ? "sleep" : needsYou(a) ? "attention" : asks(a) ? "thinking" : a.state === "idle" ? "sleep" : a.state;
    const r = a ? reactions.get(a.id) : undefined;
    const react = r ? { kind: r.kind, age: (now - r.at) / 1000 } : null;
    if (r && react && react.age > REACT_TIME[r.kind]) reactions.delete(a!.id);
    drawHead(c, { theme: a ? themeFor(a) : themeOf(S.theme === "mix" ? "classic" : S.theme), color: a ? colorFor(a) : S.colorMode === "fixed" ? S.color : "#8d8d99", state, scale: sc, x: 0, y: 0, t: t + (a ? hash(a.id) % 7 : 0), react, dead: !!a && dead(a), rim: sc >= 2 && rim !== "transparent" ? rim : undefined });
  }
}

function drawConfetti(dt: number, dpr: number) {
  const r = $stack.getBoundingClientRect();
  if ($fx.width !== Math.round(r.width * dpr) || $fx.height !== Math.round(r.height * dpr)) {
    $fx.width = Math.round(r.width * dpr);
    $fx.height = Math.round(r.height * dpr);
    $fx.style.width = `${r.width}px`;
    $fx.style.height = `${r.height}px`;
  }
  fx.setTransform(dpr, 0, 0, dpr, 0, 0);
  fx.clearRect(0, 0, r.width, r.height);
  for (let i = bits.length - 1; i >= 0; i--) {
    const b = bits[i];
    b.life -= dt;
    if (b.life <= 0) {
      bits.splice(i, 1);
      continue;
    }
    b.vy += 420 * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    fx.globalAlpha = Math.min(1, b.life * 2);
    fx.fillStyle = b.c;
    fx.fillRect(Math.round(b.x), Math.round(b.y), 4, 4);
  }
  fx.globalAlpha = 1;
}

// ---------------------------------------------------------------------------
// Hover, click-through, pin and drag
// ---------------------------------------------------------------------------
let cursor = { x: -1, y: -1 };
let clickThrough = true;
let overT = 0;
let outT = 0;
let dragging = false;
/** After a click closes the dock, hovering opens it again only once the cursor left. */
let hoverLock = false;

async function setClickThrough(ignore: boolean) {
  if (ignore === clickThrough) return;
  clickThrough = ignore;
  $win.dataset.clickThrough = String(ignore);
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("set_click_through", { ignore });
  }
}

/** What's under the cursor: only the visible shapes, never the empty window. */
function hit(): "pill" | "panel" | null {
  const w = $win.getBoundingClientRect();
  const inside = (el: Element | null) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const x = cursor.x + w.left;
    const y = cursor.y + w.top;
    return x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1;
  };
  if (inside($stack.querySelector(".pill"))) return "pill";
  for (const el of $stack.querySelectorAll(".panel, .notice")) if (inside(el)) return "panel";
  return null;
}

// Expanding needs a short rest on the pill (just crossing it to reach the
// taskbar shouldn't open it); leaving gets a short grace to cross the gap.
const HOVER_IN = 0.18;
const HOVER_OUT = 0.45;

function updateHover(dt: number) {
  const h = hit();
  if (!h) hoverLock = false;
  if (h) {
    outT = 0;
    overT += dt;
  } else {
    overT = 0;
    outT += dt;
  }
  if (!hover && h === "pill" && overT >= HOVER_IN && !dragging && !pressed && !hoverLock) {
    hover = true;
    render();
  } else if (hover && !pinned && !h && outT >= HOVER_OUT && !dragging) {
    hover = false;
    render();
  }
  setClickThrough(!h && !dragging);
}

// Pill: click pins, drag moves (and saves the spot as "custom"). The pointer is
// captured by #win, which is never re-rendered (the pill itself can be).
let pressed: { x: number; y: number; id: number } | null = null;
$stack.addEventListener("pointerdown", (e) => {
  const pillEl = (e.target as HTMLElement).closest(".pill");
  if (!pillEl || e.button !== 0) return;
  pressed = { x: e.screenX, y: e.screenY, id: e.pointerId };
  $win.setPointerCapture(e.pointerId);
  if (!isTauri) sim.drag = { sx: e.clientX, sy: e.clientY, x: sim.x, y: sim.y };
});
window.addEventListener("pointermove", (e) => {
  if (!pressed) return;
  if (!dragging && Math.hypot(e.screenX - pressed.x, e.screenY - pressed.y) > 4) {
    dragging = true;
    hover = false;
    $win.classList.add("dragging");
    render();
    if (isTauri) import("@tauri-apps/api/core").then(({ invoke }) => invoke("dock_drag", { phase: "start" }));
  }
  if (dragging && !isTauri && sim.drag) {
    // Rust moves the real window from the global cursor; here we move #win.
    sim.x = sim.drag.x + e.clientX - sim.drag.sx;
    sim.y = sim.drag.y + e.clientY - sim.drag.sy;
    Object.assign($win.style, { left: `${sim.x}px`, top: `${sim.y}px` });
  }
});
function endPress(e: Event, cancel = false) {
  if (!pressed) return;
  if ($win.hasPointerCapture(pressed.id)) $win.releasePointerCapture(pressed.id);
  pressed = null;
  if (!dragging) {
    sim.drag = null;
    if (!cancel && e.type === "pointerup") {
      pinned = !pinned;
      hover = pinned;
      hoverLock = !pinned;
      render();
    }
    return;
  }
  dragging = false;
  $win.classList.remove("dragging");
  if (isTauri) {
    import("@tauri-apps/api/core").then(({ invoke }) => invoke("dock_drag", { phase: cancel ? "cancel" : "end" }));
  } else {
    const p = $stack.querySelector(".pill")!.getBoundingClientRect();
    sim.drag = null;
    if (!cancel) saveSettings({ ...S, dockPosition: "custom", dockOffset: { x: Math.round(p.left + p.width / 2), y: Math.round(p.top + p.height / 2) } });
  }
}
window.addEventListener("pointerup", (e) => endPress(e));
window.addEventListener("pointercancel", (e) => endPress(e, true));

// Right click on the pill opens Settings, like on a pet.
$stack.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  if ((e.target as HTMLElement).closest(".pill")) openSettings();
});

async function openSettings() {
  // The dock is always on top: left open (pinned), it covered the Settings
  // window it had just opened. Fold it; it opens again on the next hover.
  pinned = false;
  hover = false;
  hoverLock = true;
  render();
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    invoke("open_settings");
  } else {
    window.open("/settings.html", "_blank");
  }
}

// ---------------------------------------------------------------------------
// Actions (the backend commands of the dock contract)
// ---------------------------------------------------------------------------
function say(id: string, text: string) {
  notes.set(id, { text, until: Date.now() + 2600 });
  render();
  setTimeout(render, 2700);
}

/** Calls a backend command; missing ones (backend not merged yet) say so. */
async function call(cmd: string, args: Record<string, unknown>, id: string) {
  if (!isTauri) return say(id, "Disponible pronto");
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke(cmd, args);
    return true;
  } catch (err) {
    console.warn(`${cmd}:`, err);
    // Missing command (older backend) vs. the backend's own reason.
    const msg = String(err);
    say(id, /not found|unknown command/i.test(msg) ? "Disponible pronto" : msg);
    return false;
  }
}

$stack.addEventListener("click", async (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!b) return;
  const act = b.dataset.act!;
  const id = b.dataset.id ?? "";
  const a = input.find((x) => x.id === id);
  switch (act) {
    case "pill":
      return; // handled on pointerup (click vs drag)
    case "pin":
      pinned = !pinned;
      if (!pinned) hover = hit() !== null;
      return render();
    case "settings":
      return openSettings();
    case "theme":
      S = { ...S, appearance: nextAppearance(S.appearance) };
      applyAppearance(S.appearance);
      render();
      return saveSettings(S);
    case "filter":
      filter = id as Source | "all";
      return render();
    case "hide":
      hiddenNotices.add(id);
      return render();
    case "open": {
      if (!isTauri || demo) return say(id, "Disponible pronto");
      // Brings the session's terminal (or editor / Claude Desktop) to the front.
      const { invoke } = await import("@tauri-apps/api/core");
      try {
        await invoke<string>("open_conversation", { id });
        // Out of the way, like when opening Settings.
        pinned = false;
        hover = false;
        hoverLock = true;
        return render();
      } catch (err) {
        return say(id, String(err));
      }
    }
    case "dismiss": {
      if (!a || needsYou(a)) return;
      dismissed.add(id);
      doneUntil.delete(id);
      if (demo) demo.dismiss(id);
      else call("dismiss_session", { id }, id); // also hidden locally, like the pets
      return render();
    }
    case "back": {
      const req = a?.pending?.requestId;
      if (req) steps.set(req, (steps.get(req) ?? []).slice(0, -1));
      return render();
    }
    case "allow":
    case "always":
    case "deny":
    case "answer": {
      const req = a?.pending?.requestId;
      if (!a || !req) return;
      const answer = act === "answer" ? (b.dataset.arg ?? "") : act;
      // Several questions: collect one answer per question, send them together.
      const answers = [...(steps.get(req) ?? []), answer];
      if (act === "answer" && answers.length < questionsOf(a).length) {
        steps.set(req, answers);
        return render();
      }
      if (demo) {
        demo.answer(req, answer);
        answered.add(req);
        return setAgents(demo.snapshot());
      }
      if (sending.has(req)) return;
      sending.add(req);
      render();
      const ok = act === "answer" ? await call("answer_question", { requestId: req, answers }, id) : await call("respond_permission", { requestId: req, decision: act }, id);
      sending.delete(req);
      if (ok) answered.add(req);
      steps.delete(req);
      render();
      return;
    }
  }
});

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
onSettings((s) => {
  applyAppearance(s.appearance);
  const moved = s.dockPosition !== S.dockPosition || JSON.stringify(s.dockOffset) !== JSON.stringify(S.dockOffset);
  S = s;
  if (moved && !isTauri) setAnchor(anchorFor(S.dockPosition, S.dockOffset, simArea()));
  lastHtml = "";
  lastSize = "";
  render();
});

if (isTauri) {
  const { invoke } = await import("@tauri-apps/api/core");
  const log = (msg: string) => invoke("log_js", { msg: `dock: ${msg}` }).catch(() => {});
  window.addEventListener("error", (e) => log(`error: ${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener("unhandledrejection", (e) => log(`rejection: ${String(e.reason)}`));
  const { listen } = await import("@tauri-apps/api/event");
  await listen<Agent[]>("agents", (e) => {
    if (!demo) setAgents(e.payload);
  });
  // Only this window's cursor. Rust sends one "cursor" stream per window (pets
  // and dock, each relative to its own window), but the global listen() of
  // Tauri v2 receives events for every target: the other window's positions
  // made this one think the mouse had left, so it flickered and lost clicks.
  const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  await getCurrentWebviewWindow().listen<{ x: number; y: number }>("cursor", (e) => {
    cursor = e.payload;
  });
  await listen("dismiss-resting", () => {
    for (const a of input) if (a.kind === "main" && resting(a)) dismissed.add(a.id);
    render();
  });
  await listen("toggle-demo", () => {
    demo = demo ? null : new Demo();
    prevState.clear();
    setAgents(demo ? demo.snapshot() : []);
  });
  window.addEventListener("blur", () => {
    // The mouse button can be released outside the window mid-drag.
    if (dragging) endPress(new Event("blur"));
  });
} else {
  document.body.classList.add("browser");
  window.addEventListener("mousemove", (e) => {
    const r = $win.getBoundingClientRect();
    cursor = { x: e.clientX - r.left, y: e.clientY - r.top };
  });
  window.addEventListener("resize", () => {
    lastSize = "";
    render();
  });
}

setInterval(() => {
  if (demo) setAgents(demo.step());
  else render(); // refreshes "hace N min" and expired notes
}, 3000);
if (demo) setAgents(demo.snapshot());
else render();
requestAnimationFrame(frame);

// For scripted checks (Playwright) in development.
if (import.meta.env.DEV) {
  Object.assign(window, {
    __dock: {
      get state() {
        return { hover, pinned, anchor, clickThrough, dragging, notices: notices(lists().shown).map((n) => n.kind) };
      },
      demo: () => demo,
      stopDemo: () => (demo = null),
      lists,
      setAgents,
      pin: (on: boolean) => {
        pinned = on;
        hover = on;
        hoverLock = !on;
        render();
      },
      settings: (patch: Partial<Settings>) => saveSettings({ ...S, ...patch }),
      finish: (id: string) => {
        const a = demo?.find(id);
        if (!a || !demo) return;
        a.state = "working";
        setAgents(demo.snapshot());
        a.state = "waiting";
        a.idleMs = 0;
        setAgents(demo.snapshot());
      },
    },
  });
}

if (import.meta.env.DEV && new URLSearchParams(location.search).has("test")) import("./selftest");
