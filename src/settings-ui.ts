import "@fontsource/silkscreen/latin-400.css";
import "./bubbles.css";
import "./settings.css";
import { SPLASH_H, SPLASH_W, drawSplash } from "./splash";
import { TASKBAR_H, drawDesktop, drawMischief } from "./scenes";
import { GLYPH_Z, THEMES, drawAlert, drawGlyph, drawPet, drawTarget, drawThought, themeOf, themePalette, type Pose, type ThemeDef, type ThemeId } from "./art";
import { HEAD_H, HEAD_W, drawHead, type HeadState } from "./heads";
import { icon, type IconName } from "./icons";
import { DEFAULTS, PRESET_COLORS, applyAppearance, isTauri, loadSettings, onSettings, saveSettings, type HooksStatus, type Settings, type UpdateStatus } from "./settings";

type PreviewState = "working" | "thinking" | "waiting" | "attention";

let S: Settings = await loadSettings();
applyAppearance(S.appearance);
let previewState: PreviewState = "working";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const stillMotion = matchMedia("(prefers-reduced-motion: reduce)");

// ---------------------------------------------------------------------------
// Sections (sidebar)
// ---------------------------------------------------------------------------
type Page = "characters" | "conversations" | "dock" | "pets" | "mischief" | "general";
/** Which preview goes with each page. */
const PREVIEW: Record<Page, "pv-dock" | "pv-pets" | "pv-mischief"> = {
  characters: "pv-dock",
  conversations: "pv-dock",
  dock: "pv-dock",
  pets: "pv-pets",
  mischief: "pv-mischief",
  general: "pv-dock",
};
let page: Page = "characters";
function showPage(p: Page) {
  page = p;
  for (const b of $("nav").querySelectorAll<HTMLButtonElement>("button[data-page]")) {
    if (b.dataset.page === p) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  for (const s of document.querySelectorAll<HTMLElement>("section.page")) s.hidden = s.dataset.page !== p;
  for (const id of ["pv-dock", "pv-pets", "pv-mischief"]) $(id).hidden = PREVIEW[p] !== id;
  $("form").scrollTop = 0;
}
for (const el of $("nav").querySelectorAll<HTMLElement>(".nav-icon")) el.innerHTML = icon(el.dataset.icon as IconName);
$("nav").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-page]");
  if (b) showPage(b.dataset.page as Page);
});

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
/** Buttons with data-v, one of them on: segmented controls and option cards. */
function segmented<K extends keyof Settings>(id: string, key: K) {
  const root = $(id);
  root.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (b?.dataset.v) update({ [key]: b.dataset.v } as Partial<Settings>);
  });
  return () =>
    root.querySelectorAll("button").forEach((b) => {
      const on = b.dataset.v === String(S[key]);
      b.classList.toggle("on", on);
      if (b.getAttribute("role") === "radio") b.setAttribute("aria-checked", String(on));
    });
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
  $("color-help").textContent = auto ? "Cada conversación coge el siguiente color de la lista" : "Todas las conversaciones con el mismo color";
  $("swatches-help").textContent = auto ? "Marca los colores que entran en la rotación" : "Elige el color";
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

// ---------------------------------------------------------------------------
// Character picker: splash cards, used for the general look and for mischief.
// ---------------------------------------------------------------------------
interface Choice {
  v: string;
  name: string;
  desc: () => string;
  /** What the card shows: a theme's splash or the mix. */
  scene: () => ThemeId | "mix";
  colors: (i: number) => string[];
}
type Picker = { render: () => void; draw: (t: number) => void };

/** Colour a theme would wear in its card. */
const cardColors = (i: number) => (S.colorMode === "fixed" ? [S.color] : [S.autoColors[i % S.autoColors.length] ?? S.color]);
const allColors = () => (S.colorMode === "fixed" ? [S.color] : S.autoColors.length ? S.autoColors : [S.color]);

function picker<K extends keyof Settings>(id: string, key: K, choices: Choice[]): Picker {
  const root = $(id);
  const cards = choices.map((ch) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "option";
    button.dataset.v = ch.v;
    button.setAttribute("role", "radio");
    const canvas = document.createElement("canvas");
    canvas.width = SPLASH_W;
    canvas.height = SPLASH_H;
    canvas.className = "option-art";
    const name = document.createElement("strong");
    name.textContent = ch.name;
    const desc = document.createElement("span");
    const text = document.createElement("span");
    text.className = "option-text";
    text.append(name, desc);
    button.append(canvas, text);
    button.addEventListener("click", () => update({ [key]: ch.v } as Partial<Settings>));
    root.append(button);
    return { ch, button, canvas, desc };
  });
  return {
    render() {
      for (const { ch, button, desc } of cards) {
        const on = String(S[key]) === ch.v;
        button.classList.toggle("on", on);
        button.setAttribute("aria-checked", String(on));
        desc.textContent = ch.desc();
      }
    },
    draw(t) {
      // Only while its page is on screen; frozen on a good frame if the
      // system asks for less motion.
      if (!root.offsetParent) return;
      const at = stillMotion.matches ? 1.4 : t;
      cards.forEach(({ ch, canvas }, i) => drawSplash(canvas.getContext("2d")!, ch.scene(), at + i * 0.37, ch.colors(i)));
    },
  };
}

const themeChoices: Choice[] = [
  ...THEMES.map((th, i) => ({ v: th.id, name: th.name, desc: () => th.desc, scene: () => th.id, colors: () => cardColors(i) })),
  { v: "mix", name: "Mezcla", desc: () => "Un personaje distinto por conversación", scene: () => "mix" as const, colors: allColors },
];
/** The mischief pet's own pick; "auto" follows Personajes (the first theme for Mezcla). */
const mischiefBase = () => (S.theme === "mix" ? THEMES[0] : themeOf(S.theme));
const mischiefColor = () => (S.colorMode === "fixed" ? S.color : (S.autoColors.length ? S.autoColors : DEFAULTS.autoColors)[0]);
const mischiefChoices: Choice[] = [
  { v: "auto", name: "El de siempre", desc: () => `El de Personajes: ${mischiefBase().name}`, scene: () => mischiefBase().id, colors: () => [mischiefColor()] },
  ...THEMES.map((th) => ({ v: th.id, name: th.name, desc: () => th.desc, scene: () => th.id, colors: () => [mischiefColor()] })),
];
const pickers = [picker("themes", "theme", themeChoices), picker("mischiefTheme", "mischiefTheme", mischiefChoices)];

// ---------------------------------------------------------------------------
// Where agents show up: dock, pets (both stored in `view`) and mischief.
// ---------------------------------------------------------------------------
const dockOn = () => S.view !== "pets";
const petsOn = () => S.view !== "dock";
function setView(dock: boolean, pets: boolean) {
  // With both off you couldn't see your agents at all: the UI never allows it.
  if (!dock && !pets) return;
  update({ view: dock && pets ? "both" : pets ? "pets" : "dock" });
}
$("dockOn").addEventListener("change", (e) => setView((e.target as HTMLInputElement).checked, petsOn()));
$("petsOn").addEventListener("change", (e) => setView(dockOn(), (e.target as HTMLInputElement).checked));

function renderFeatures() {
  const state = { dock: dockOn(), pets: petsOn(), mischief: S.mischief };
  const dock = $<HTMLInputElement>("dockOn");
  const pets = $<HTMLInputElement>("petsOn");
  dock.checked = state.dock;
  pets.checked = state.pets;
  // The only view left on can't be switched off.
  dock.disabled = state.dock && !state.pets;
  pets.disabled = state.pets && !state.dock;
  $("dockOn-help").textContent = dock.disabled ? "Para ocultarlo, activa antes las mascotas: sin ninguno no verías a tus agentes" : "Junto a la barra de tareas";
  $("petsOn-help").textContent = pets.disabled ? "Para ocultarlas, activa antes el dock: sin ninguno no verías a tus agentes" : state.pets ? "Una por conversación" : "Ahora mismo tus agentes solo están en el dock";
  for (const [k, on] of Object.entries(state)) {
    const body = document.querySelector<HTMLElement>(`[data-body="${k}"]`)!;
    body.classList.toggle("off", !on);
    document.querySelector(`[data-feature="${k}"]`)!.classList.toggle("on", on);
    const dot = document.querySelector<HTMLElement>(`[data-state-of="${k}"]`)!;
    dot.classList.toggle("on", on);
    dot.title = on ? "Activado" : "Desactivado";
  }
}

const LEVEL_HELP: Record<Settings["mischiefLevel"], string> = {
  calm: "Casi siempre paseando o echándose la siesta",
  normal: "Alguna travesura de vez en cuando",
  chaos: "No para quieta y se enfada enseguida",
};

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
  ...pickers.map((p) => p.render),
  renderFeatures,
  segmented("appearance", "appearance"),
  () => applyAppearance(S.appearance),
  renderDockPosition,
  segmented("colorMode", "colorMode"),
  segmented("bubbleStyle", "bubbleStyle"),
  segmented("bubbleSize", "bubbleSize"),
  segmented("zone", "zone"),
  segmented("mischiefLevel", "mischiefLevel"),
  () => ($("mischiefLevel-help").textContent = LEVEL_HELP[S.mischiefLevel] ?? ""),
  toggle("mischief", "mischief"),
  toggle("mischiefCursor", "mischiefCursor"),
  toggle("mischiefNotes", "mischiefNotes"),
  toggle("mischiefAgents", "mischiefAgents"),
  toggle("mischiefTracks", "mischiefTracks"),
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

$("reset").addEventListener("click", () => {
  if (confirm("¿Restablecer todos los ajustes? Los hooks de Claude Code no se tocan.")) update({ ...DEFAULTS, autoColors: [...DEFAULTS.autoColors], hooksEnabled: S.hooksEnabled });
});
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

/** A canvas sized to its box in CSS pixels, crisp on any DPI. */
function stage(id: string) {
  const cv = $<HTMLCanvasElement>(id);
  const c = cv.getContext("2d")!;
  const box = { w: 0, h: 0 };
  new ResizeObserver(() => {
    const r = cv.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    box.w = r.width;
    box.h = r.height;
    cv.width = Math.round(box.w * dpr);
    cv.height = Math.round(box.h * dpr);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.imageSmoothingEnabled = false;
  }).observe(cv);
  return { cv, c, box };
}
const pets = stage("preview");
const mischiefStage = stage("mischief-preview");

let t = 0;
let x = 0;
let dir: 1 | -1 = 1;
let lift = 0;
let vy = 0;
let zT = 0;
const zs: { x: number; y: number; life: number }[] = [];
/** Chips of rock flying off the pick. */
const chips: { x: number; y: number; vx: number; vy: number; life: number; col: string }[] = [];
let lastSwing = 0;
let last = performance.now();

function drawPetsPreview(dt: number, now: number) {
  const { c: ctx, box } = pets;
  const PW = box.w;
  const PH = box.h;
  if (!PW || !$("pv-pets").offsetParent) return;
  const sc = Math.min(5, S.scale + 1); // a bit bigger than on the taskbar, but fits the box
  const ground = PH - TASKBAR_H;
  const st = previewState;
  ctx.clearRect(0, 0, PW, PH);
  drawDesktop(ctx, PW, PH, t, { night: st === "waiting", flash: st === "attention" });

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
  if (pose === "mine") {
    drawTarget(ctx, theme.tool, cx + 18 * sc, ground, sc, swing);
    // Every strike knocks off a few chips.
    if (swing === 3 && lastSwing !== 3) {
      for (let i = 0; i < 4; i++)
        chips.push({ x: cx + 16 * sc, y: ground - 5 * sc, vx: 30 + Math.random() * 70, vy: -(90 + Math.random() * 80), life: 0.7, col: i % 2 ? "#ffd84a" : "#9a948a" });
    }
  }
  lastSwing = swing;
  // Its shadow on the taskbar edge.
  ctx.fillStyle = "rgba(0,0,0,0.28)";
  const sw = Math.max(6, 9 * sc - Math.round(lift / 3));
  ctx.fillRect(Math.round(cx - sw), ground - 1, sw * 2, 2);
  const box2 = drawPet(ctx, cx, ground, {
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
  for (let i = chips.length - 1; i >= 0; i--) {
    const p = chips[i];
    p.life -= dt;
    p.vy += 520 * dt;
    p.x += p.vx * dt;
    p.y = Math.min(ground - 2, p.y + p.vy * dt);
    if (p.life <= 0) {
      chips.splice(i, 1);
      continue;
    }
    ctx.fillStyle = p.col;
    ctx.fillRect(Math.round(p.x / 2) * 2, Math.round(p.y / 2) * 2, 2, 2);
  }
  if (st === "thinking") drawThought(ctx, cx, box2.headY, dir, sc, t);
  if (st === "attention") drawAlert(ctx, cx, box2.headY, sc, now);
  if (st === "waiting") {
    zT -= dt;
    if (zT <= 0) {
      zT = 1.2;
      zs.push({ x: cx + 6 * sc, y: box2.headY, life: 2.4 });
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
}

function drawMischiefPreview() {
  const { c, box } = mischiefStage;
  if (!box.w || !$("pv-mischief").offsetParent) return;
  c.clearRect(0, 0, box.w, box.h);
  const th = S.mischiefTheme && S.mischiefTheme !== "auto" ? themeOf(S.mischiefTheme) : mischiefBase();
  const pace = { calm: 0.75, normal: 1, chaos: 1.4 }[S.mischiefLevel] ?? 1;
  drawMischief(c, box.w, box.h, stillMotion.matches ? 3.6 : t, { theme: th, color: mischiefColor(), pace, chaos: S.mischiefLevel === "chaos", scale: 3 });
}

function frame(now: number) {
  // The first rAF timestamp can be earlier than performance.now(): never go back in time.
  const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
  last = now;
  t += dt;
  drawPetsPreview(dt, now);
  drawMischiefPreview();
  for (const p of pickers) p.draw(t);
  const color = S.colorMode === "fixed" ? S.color : S.autoColors[Math.floor(t / 3) % S.autoColors.length] ?? S.color;
  const theme = S.theme === "mix" ? THEMES[Math.floor(t / 3) % THEMES.length] : themeOf(S.theme);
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

// For scripted checks in development (settings.html?test).
if (import.meta.env.DEV) {
  Object.assign(window, { __settings: { get S() { return S; }, showPage } });
  if (new URLSearchParams(location.search).has("test")) import("./settings-selftest");
}
