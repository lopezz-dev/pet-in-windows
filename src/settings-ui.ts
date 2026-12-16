import "@fontsource/silkscreen/latin-400.css";
import "./bubbles.css";
import "./settings.css";
import { SPLASH_H, SPLASH_W, drawSplash } from "./splash";
import { GLYPH_Z, THEMES, drawAlert, drawGlyph, drawPet, drawTarget, drawThought, themeOf, themePalette, type Pose, type ThemeDef } from "./art";
import { HEAD_H, HEAD_W, drawHead, type HeadState } from "./heads";
import { icon, type IconName } from "./icons";
import { DEFAULTS, PRESET_COLORS, applyAppearance, isTauri, loadSettings, onSettings, saveSettings, type HooksStatus, type Settings, type UpdateStatus } from "./settings";

type PreviewState = "working" | "thinking" | "waiting" | "attention";

let S: Settings = await loadSettings();
applyAppearance(S.appearance);
let previewState: PreviewState = "working";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------------------
// Sections (sidebar). The dock comes first; with "Solo mascotas" we open there.
// ---------------------------------------------------------------------------
type Page = "dock" | "characters" | "pets" | "mischief" | "general";
let page: Page = S.view === "pets" ? "pets" : "dock";
function showPage(p: Page) {
  page = p;
  for (const b of $("nav").querySelectorAll<HTMLButtonElement>("button[data-page]")) {
    if (b.dataset.page === p) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  for (const s of document.querySelectorAll<HTMLElement>("section.page")) s.hidden = s.dataset.page !== p;
  $("pv-dock").hidden = p === "pets";
  $("pv-pets").hidden = p !== "pets";
  $("form").scrollTop = 0;
}
for (const el of $("nav").querySelectorAll<HTMLElement>(".nav-icon")) el.innerHTML = icon(el.dataset.icon as IconName);
$("nav").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-page]");
  if (b) showPage(b.dataset.page as Page);
});
$("pets-on").addEventListener("click", () => update({ view: "both" }));
function renderPetsOff() {
  const off = S.view === "dock";
  $("pets-off").hidden = !off;
  $("pets-badge").hidden = !off;
}

// ---------------------------------------------------------------------------
// Saving (debounced) + "Guardado" flash
// ---------------------------------------------------------------------------
let saveTimer = 0;
/** Keys changed here and not saved yet. Every save comes back as a "settings"
 *  event; an echo of an older save landing while a newer change waited for
 *  its own save used to overwrite it (switching "show all" off didn't stick). */
const dirty = new Map<keyof Settings, number>();
let editSeq = 0;
function update(patch: Partial<Settings>) {
  S = { ...S, ...patch };
  const seq = ++editSeq;
  for (const k of Object.keys(patch) as (keyof Settings)[]) dirty.set(k, seq);
  render();
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(async () => {
    const saving = editSeq;
    await saveSettings(S);
    for (const [k, v] of dirty) if (v <= saving) dirty.delete(k);
    const el = $("saved");
    el.classList.add("on");
    setTimeout(() => el.classList.remove("on"), 1200);
  }, 150);
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------
function segmented<K extends keyof Settings>(id: string, key: K) {
  const root = $(id);
  root.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (b?.dataset.v) update({ [key]: b.dataset.v } as Partial<Settings>);
  });
  return () => root.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === String(S[key])));
}

function range<K extends keyof Settings>(id: string, key: K, fmt: (v: number) => string) {
  const input = $<HTMLInputElement>(id);
  const out = input.parentElement!.querySelector("output")!;
  input.addEventListener("input", () => update({ [key]: Number(input.value) } as Partial<Settings>));
  return () => {
    input.value = String(S[key]);
    out.textContent = fmt(Number(S[key]));
  };
}

function toggle<K extends keyof Settings>(id: string, key: K) {
  const input = $<HTMLInputElement>(id);
  input.addEventListener("change", () => update({ [key]: input.checked } as Partial<Settings>));
  return () => (input.checked = Boolean(S[key]));
}

function swatch(color: string, on: boolean, onClick: () => void) {
  const b = document.createElement("button");
  b.className = "swatch" + (on ? " on" : "");
  b.style.setProperty("--c", color);
  b.title = color;
  b.setAttribute("aria-pressed", String(on));
  b.addEventListener("click", onClick);
  return b;
}

function customColor(value: string, onPick: (c: string) => void) {
  const label = document.createElement("label");
  label.className = "swatch custom";
  label.title = "Color personalizado";
  const input = document.createElement("input");
  input.type = "color";
  input.value = value;
  input.addEventListener("input", () => onPick(input.value));
  label.append(input);
  return label;
}

/** Pet colours: in auto mode they're a multi-select rotation, in fixed mode a single pick. */
function renderSwatches() {
  const root = $("swatches");
  root.replaceChildren();
  const auto = S.colorMode === "auto";
  $("color-help").textContent = auto ? "Colores en rotación" : "Color de todas";
  const all = [...new Set([...PRESET_COLORS, ...S.autoColors, S.color])];
  for (const c of all) {
    const on = auto ? S.autoColors.includes(c) : S.color === c;
    root.append(
      swatch(c, on, () => {
        if (!auto) return update({ color: c });
        const next = on ? S.autoColors.filter((x) => x !== c) : [...S.autoColors, c];
        if (next.length) update({ autoColors: next });
      }),
    );
  }
  root.append(customColor(S.color, (c) => (auto ? update({ autoColors: [...new Set([...S.autoColors, c])] }) : update({ color: c }))));
}

function renderAccent() {
  const root = $("accent");
  root.replaceChildren();
  for (const c of PRESET_COLORS) root.append(swatch(c, S.bubbleAccent === c, () => update({ bubbleAccent: c })));
  root.append(customColor(S.bubbleAccent, (c) => update({ bubbleAccent: c })));
}

// Theme cards: each has its own tiny animated canvas.
const themeCards: { def: ThemeDef | null; canvas: HTMLCanvasElement; button: HTMLButtonElement }[] = [];
{
  const root = $("themes");
  for (const def of [...THEMES, null]) {
    const button = document.createElement("button");
    button.className = "theme";
    button.dataset.v = def?.id ?? "mix";
    button.setAttribute("role", "radio");
    const canvas = document.createElement("canvas");
    canvas.width = SPLASH_W;
    canvas.height = SPLASH_H;
    const name = document.createElement("strong");
    name.textContent = def?.name ?? "Mezcla";
    const desc = document.createElement("span");
    desc.textContent = def?.desc ?? "Un tema distinto por conversación";
    const text = document.createElement("div");
    text.className = "theme-text";
    text.append(name, desc);
    button.append(canvas, text);
    button.addEventListener("click", () => update({ theme: button.dataset.v! }));
    root.append(button);
    themeCards.push({ def, canvas, button });
  }
}
const renderThemes = () =>
  themeCards.forEach(({ button }) => {
    const on = button.dataset.v === S.theme;
    button.classList.toggle("on", on);
    button.setAttribute("aria-checked", String(on));
  });

const stillMotion = matchMedia("(prefers-reduced-motion: reduce)");
function drawThemeCards() {
  // Only while the Personajes page is on screen; frozen on a good frame if
  // the system asks for less motion.
  if (!document.getElementById("themes")?.offsetParent) return;
  const at = stillMotion.matches ? 1.4 : t;
  for (const [i, { def, canvas }] of themeCards.entries()) {
    const c = canvas.getContext("2d")!;
    // Mix gets the whole rotation; a theme, the colour it would wear.
    const colors = S.colorMode === "fixed" ? [S.color] : def ? [S.autoColors[i % S.autoColors.length] ?? S.color] : S.autoColors.length ? S.autoColors : [S.color];
    drawSplash(c, def?.id ?? "mix", at + i * 0.37, colors);
  }
}

// Dock position: five spots on a tiny screen, plus "custom" (set by dragging the dock).
{
  $("dockpos").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button.spot");
    if (b?.dataset.v) update({ dockPosition: b.dataset.v as Settings["dockPosition"] });
  });
  // Without a saved spot yet, "custom" behaves like bottom-right until you drag the dock.
  $("dockpos-custom-btn").addEventListener("click", () => update({ dockPosition: "custom" }));
}
function renderDockPosition() {
  const custom = S.dockPosition === "custom";
  $("dockpos-row").classList.toggle("off", S.view === "pets");
  // "Custom" with nothing saved yet behaves like bottom-right.
  const shown = custom && !S.dockOffset ? "bottom-right" : S.dockPosition;
  for (const b of $("dockpos").querySelectorAll<HTMLButtonElement>("button.spot")) {
    const on = b.dataset.v === shown;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", String(on));
  }
  const btn = $("dockpos-custom-btn");
  btn.classList.toggle("on", custom);
  btn.setAttribute("aria-pressed", String(custom));
  const mark = $("dockpos-custom");
  const o = custom ? S.dockOffset : null;
  mark.hidden = !o;
  if (o) {
    // Preview of the saved spot (the screen's size is close enough to the work area).
    mark.style.left = `${Math.max(14, Math.min(86, (o.x / screen.availWidth) * 100))}%`;
    mark.style.top = `${Math.max(8, Math.min(80, (o.y / screen.availHeight) * 100))}%`;
  }
  $("dockpos-help").textContent = custom
    ? S.dockOffset
      ? "Donde lo soltaste. Arrástralo para moverlo otra vez"
      : "Arrastra el dock por la píldora y suéltalo donde quieras"
    : "También puedes arrastrarlo: se queda donde lo sueltes";
}

const renderers = [
  renderThemes,
  segmented("view", "view"),
  segmented("appearance", "appearance"),
  () => applyAppearance(S.appearance),
  renderPetsOff,
  renderDockPosition,
  segmented("colorMode", "colorMode"),
  segmented("bubbleStyle", "bubbleStyle"),
  segmented("bubbleSize", "bubbleSize"),
  segmented("zone", "zone"),
  segmented("mischiefTheme", "mischiefTheme"),
  segmented("mischiefLevel", "mischiefLevel"),
  toggle("mischief", "mischief"),
  toggle("mischiefCursor", "mischiefCursor"),
  toggle("mischiefNotes", "mischiefNotes"),
  toggle("mischiefAgents", "mischiefAgents"),
  toggle("mischiefTracks", "mischiefTracks"),
  () => ($("mischief-badge").hidden = !S.mischief),
  range("scale", "scale", (v) => `x${v}`),
  range("speed", "speed", (v) => `${v}×`),
  range("idleMinutes", "idleMinutes", (v) => (v === 0 ? "Al momento" : `${v} min`)),
  range("maxPets", "maxPets", (v) => String(v)),
  toggle("hat", "hat"),
  toggle("bubbleDetail", "bubbleDetail"),
  toggle("showAllOpen", "showAllOpen"),
  toggle("showSubagents", "showSubagents"),
  toggle("celebrate", "celebrate"),
  toggle("autoUpdate", "autoUpdate"),
];

function render() {
  renderers.forEach((r) => r());
  renderSwatches();
  renderAccent();
  renderBubble();
}

$("reset").addEventListener("click", () => update({ ...DEFAULTS, autoColors: [...DEFAULTS.autoColors] }));
$("preview-states").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (!b?.dataset.state) return;
  previewState = b.dataset.state as PreviewState;
  document.querySelectorAll("#preview-states button").forEach((x) => x.classList.toggle("on", x === b));
  renderBubble();
});
onSettings((s) => {
  // Other windows change settings too (the dock's position and theme): take
  // theirs, but keep what was just changed here and is still on its way.
  const mine = Object.fromEntries([...dirty.keys()].map((k) => [k, S[k]]));
  S = { ...s, ...mine };
  render();
});

// ---------------------------------------------------------------------------
// Integration (Claude Code hooks)
// ---------------------------------------------------------------------------
function renderHooks(h: HooksStatus) {
  const msg = $("hooks-message");
  const action = $<HTMLButtonElement>("hooks-action");
  msg.textContent = h.error
    ? h.error
    : h.installed
      ? h.listening
        ? "Activados"
        : "Activados, pero la app no pudo abrir el receptor local"
      : "Desactivados: los estados se deducen de los archivos de Claude Code";
  msg.classList.toggle("error", !!h.error || (h.installed && !h.listening));
  msg.title = h.settingsPath;
  action.textContent = h.installed ? "Desactivar" : "Activar";
  action.disabled = false;
}

if (isTauri) {
  const { invoke } = await import("@tauri-apps/api/core");
  renderHooks(await invoke<HooksStatus>("hooks_status"));
  $("hooks-action").addEventListener("click", async () => {
    const action = $<HTMLButtonElement>("hooks-action");
    action.disabled = true;
    const current = await invoke<HooksStatus>("hooks_status");
    const next = await invoke<HooksStatus>(current.installed ? "uninstall_hooks" : "install_hooks");
    renderHooks(next);
    if (!next.error) update({ hooksEnabled: next.installed });
  });
} else {
  $("hooks-message").textContent = "Solo en la app instalada";
  $<HTMLButtonElement>("hooks-action").disabled = true;
}

// ---------------------------------------------------------------------------
// Updates
// ---------------------------------------------------------------------------
let updateState: UpdateStatus | null = null;

function renderUpdate(u: UpdateStatus) {
  updateState = u;
  $("app-version").textContent = u.current;
  const msg = $("update-message");
  const action = $<HTMLButtonElement>("update-action");
  const when = u.checkedAt ? new Date(u.checkedAt).toLocaleString("es", { dateStyle: "short", timeStyle: "short" }) : "";
  const text: Record<UpdateStatus["state"], string> = {
    disabled: u.message ?? "Desactivadas",
    idle: "Aún no se ha comprobado",
    checking: "Comprobando…",
    none: `Tienes la última versión${when ? ` · comprobado ${when}` : ""}`,
    available: `Hay una versión nueva: ${u.version}`,
    downloading: u.progress != null ? `Descargando… ${Math.round(u.progress * 100)} %` : "Descargando…",
    error: u.message ?? "Algo ha fallado",
  };
  msg.textContent = text[u.state];
  msg.classList.toggle("error", u.state === "error");
  action.textContent = u.state === "available" ? `Instalar ${u.version} y reiniciar` : "Buscar ahora";
  action.disabled = ["disabled", "checking", "downloading"].includes(u.state);
}

if (isTauri) {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  await listen<UpdateStatus>("update-status", (e) => renderUpdate(e.payload));
  renderUpdate(await invoke<UpdateStatus>("update_status"));
  $("update-action").addEventListener("click", async () => {
    const cmd = updateState?.state === "available" ? "install_update" : "check_update";
    renderUpdate(await invoke<UpdateStatus>(cmd));
  });
} else {
  $("update-message").textContent = "Solo en la app instalada";
  $<HTMLButtonElement>("update-action").disabled = true;
}

// ---------------------------------------------------------------------------
// Live preview
// ---------------------------------------------------------------------------
const SAMPLE: Record<PreviewState, { status: string; detail: string }> = {
  working: { status: "Trabajando · Edit sessions.rs", detail: "Tarea: añade una ventana de ajustes con vista previa" },
  thinking: { status: "Pensando…", detail: "Tarea: añade una ventana de ajustes con vista previa" },
  waiting: { status: "Terminé, esperando tu respuesta", detail: "Listo: la ventana de ajustes guarda y aplica en vivo." },
  attention: { status: "¡Necesito tu permiso! Bash npm run build", detail: "Tarea: compila la app para probarla" },
};

function renderBubble() {
  const el = $("preview-bubble");
  el.className = `bubble show style-${S.bubbleStyle} size-${S.bubbleSize}`;
  el.style.setProperty("--accent", S.bubbleAccent);
  const s = SAMPLE[previewState];
  el.innerHTML =
    `<div class="title">Mascota en la barra de tareas</div><div class="sub">pet_in_windows · main</div>` +
    `<div class="status ${previewState}"><span class="dot"></span></div>` +
    (S.bubbleDetail ? `<div class="detail"></div>` : "");
  el.querySelector(".status")!.append(s.status);
  el.querySelector(".detail")?.append(s.detail);
}

const canvas = $<HTMLCanvasElement>("preview");
const ctx = canvas.getContext("2d")!;
let PW = 0;
let PH = 0;
new ResizeObserver(() => {
  const r = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  PW = r.width;
  PH = r.height;
  canvas.width = Math.round(PW * dpr);
  canvas.height = Math.round(PH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;
}).observe(canvas);

let t = 0;
let x = 0;
let dir: 1 | -1 = 1;
let lift = 0;
let vy = 0;
let zT = 0;
const zs: { x: number; y: number; life: number }[] = [];
let last = performance.now();

function frame(now: number) {
  // The first rAF timestamp can be earlier than performance.now(): never go back in time.
  const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
  last = now;
  t += dt;
  const sc = Math.min(5, S.scale + 1); // a bit bigger than on the taskbar, but fits the box
  const ground = PH - 28;
  ctx.clearRect(0, 0, PW, PH);

  // Ground: a strip of "taskbar".
  ctx.fillStyle = "#1c1a22";
  ctx.fillRect(0, ground, PW, PH - ground);
  ctx.fillStyle = "#2a2733";
  ctx.fillRect(0, ground, PW, 2);

  const st = previewState;
  // Simple motion: thinking paces, attention hops, others stay put.
  if (st === "thinking") {
    x += dir * 26 * S.speed * dt;
    if (Math.abs(x) > 50) dir = x > 0 ? -1 : 1;
  } else {
    x += (0 - x) * Math.min(1, dt * 4);
    if (st === "working") dir = 1;
  }
  if (st === "attention" && lift === 0 && Math.floor(t / 0.9) !== Math.floor((t - dt) / 0.9)) vy = 230;
  if (lift > 0 || vy > 0) {
    vy -= 900 * dt;
    lift = Math.max(0, lift + vy * dt);
    if (lift === 0) vy = 0;
  }

  const cx = PW / 2 - (st === "working" ? 9 * sc : 0) + x;
  const swing = Math.floor(t * 6) % 4;
  let pose: Pose = "stand";
  if (st === "waiting") pose = "sleep";
  else if (lift > 0) pose = "jump";
  else if (st === "working") pose = "mine";
  else if (st === "thinking") pose = "walk";

  const color = S.colorMode === "fixed" ? S.color : S.autoColors[Math.floor(t / 3) % S.autoColors.length] ?? S.color;
  const theme = S.theme === "mix" ? THEMES[Math.floor(t / 3) % THEMES.length] : themeOf(S.theme);
  if (pose === "mine") drawTarget(ctx, theme.tool, cx + 18 * sc, ground, sc, swing);
  const box = drawPet(ctx, cx, ground, {
    theme,
    frame: Math.floor(t * 60),
    palette: themePalette(theme, color),
    scale: sc,
    dir,
    pose,
    eyes: st === "waiting" ? "closed" : st === "attention" ? "wide" : Math.sin(t * 1.3) > 0.97 ? "blink" : "open",
    mouth: st === "attention" ? "open" : st === "waiting" ? "o" : st === "working" ? "flat" : "smile",
    walkPhase: Math.floor(t * 6) % 4,
    breathe: Math.sin(t * 2.2) > 0.6,
    bulb: { working: "#ffd84a", thinking: "#b892ff", waiting: "#7be0a4", attention: "#ff4d5e" }[st],
    bulbOn: st === "waiting" || Math.floor(t * 4) % 2 === 0,
    hat: S.hat && st === "working",
    swing,
    lift: Math.round(lift / sc) * sc,
  });
  if (st === "thinking") drawThought(ctx, cx, box.headY, dir, sc, t);
  if (st === "attention") drawAlert(ctx, cx, box.headY, sc, now);
  if (st === "waiting") {
    zT -= dt;
    if (zT <= 0) {
      zT = 1.2;
      zs.push({ x: cx + 6 * sc, y: box.headY, life: 2.4 });
    }
  } else zs.length = 0;
  for (let i = zs.length - 1; i >= 0; i--) {
    const z = zs[i];
    z.life -= dt;
    z.y -= 22 * dt;
    z.x += 10 * dt;
    if (z.life <= 0) {
      zs.splice(i, 1);
      continue;
    }
    ctx.globalAlpha = Math.min(1, z.life);
    drawGlyph(ctx, GLYPH_Z, z.x, z.y, Math.max(1, sc - 1));
    ctx.globalAlpha = 1;
  }
  drawThemeCards();
  drawHeadsPreview(theme, color);
  requestAnimationFrame(frame);
}

// Dock heads: the five states side by side, at 3×, with the current theme and colour.
const headsCanvas = $<HTMLCanvasElement>("heads-preview");
const hctx = headsCanvas.getContext("2d")!;
const HEAD_STATES: HeadState[] = ["working", "thinking", "waiting", "attention", "sleep"];
function drawHeadsPreview(theme: ThemeDef, color: string) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(headsCanvas.clientWidth * dpr);
  const h = Math.round(headsCanvas.clientHeight * dpr);
  if (!w || !h) return;
  if (headsCanvas.width !== w || headsCanvas.height !== h) {
    headsCanvas.width = w;
    headsCanvas.height = h;
  }
  hctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  hctx.imageSmoothingEnabled = false;
  hctx.clearRect(0, 0, w, h);
  const sc = 3;
  const cw = headsCanvas.clientWidth / HEAD_STATES.length;
  for (const [i, state] of HEAD_STATES.entries()) {
    drawHead(hctx, {
      theme,
      color,
      state,
      scale: sc,
      x: cw * i + (cw - HEAD_W * sc) / 2,
      y: (headsCanvas.clientHeight - HEAD_H * sc) / 2,
      t: t + i * 0.9,
      rim: document.documentElement.dataset.theme === "dark" ? "#3b3b47" : undefined,
    });
  }
}

render();
showPage(page);
requestAnimationFrame(frame);
