// Mischief mode: one of our pets loose on the whole primary screen.
//
// It wanders, naps, leaves footprints, chases the mouse pointer and drags it
// around for a moment, and walks off the edge of the screen to come back
// dragging a note or an (original, pixel) meme. Grab it and it struggles; let
// it go and it's angry for a while. Close or move its notes and it complains,
// and may bring them back. With "agent notes" on, it also fetches a note when
// one of your conversations needs you.
//
// The window covers the screen and is click-through except over the pet (after
// a short rest of the cursor on it, so crossing it never steals a click) and
// over its notes. Rust places it and moves the real cursor (desk_cursor); in a
// plain browser (npm run dev → /desk.html) the page is the screen and a drawn
// pointer stands in for the real one while it's being dragged.
import "@fontsource/silkscreen/latin-400.css";
import "./desk.css";
import { GLYPH_Z, THEMES, drawGlyph, drawPet, themeOf, themePalette, type Eyes, type Mouth, type Pose, type ThemeDef } from "../art";
import { DEFAULTS, isTauri, loadSettings, onSettings, type MischiefLevel, type Settings } from "../settings";
import { MEME_COUNT, MEME_H, MEME_W, NOTES, drawMeme, memeCaption } from "./memes";

let S: Settings = await loadSettings();

const canvas = document.getElementById("stage") as HTMLCanvasElement;
const ctx = canvas.getContext("2d")!;
const $notes = document.getElementById("notes")!;
const $say = document.getElementById("say")!;
let W = 0;
let H = 0;

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const dist = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by);
const now = () => performance.now() / 1000;

// ---------------------------------------------------------------------------
// Look
// ---------------------------------------------------------------------------
function theme(): ThemeDef {
  if (S.mischiefTheme && S.mischiefTheme !== "auto") return themeOf(S.mischiefTheme);
  return S.theme === "mix" ? THEMES[0] : themeOf(S.theme);
}
function color() {
  if (S.colorMode === "fixed") return S.color;
  return (S.autoColors.length ? S.autoColors : DEFAULTS.autoColors)[0];
}
const scale = () => Math.max(3, S.scale + 1);
/** Waits are multiplied by this: calm is lazy, chaos never stops. */
const LEVEL: Record<MischiefLevel, { wait: number; chase: number; fetch: number; revenge: number }> = {
  calm: { wait: 2.2, chase: 0.35, fetch: 0.6, revenge: 0.2 },
  normal: { wait: 1, chase: 1, fetch: 1, revenge: 0.55 },
  chaos: { wait: 0.45, chase: 2.6, fetch: 2, revenge: 1 },
};
const lv = () => LEVEL[S.mischiefLevel] ?? LEVEL.normal;

// ---------------------------------------------------------------------------
// Cursor (logical px relative to the window) and the mouse button
// ---------------------------------------------------------------------------
const cursor = { x: -999, y: -999, down: false };
/** A script (dev tests) drives `cursor`: real mouse events are ignored. */
let scripted = false;
/** The pointer is on this screen (with several monitors it often isn't). */
const cursorHere = () => cursor.x >= 0 && cursor.y >= 0 && cursor.x <= W && cursor.y <= H;
let prevCursor = { x: -999, y: -999 };

/** Mischief mode is on (in a plain browser it is, unless a test turns it off). */
let devOff = false;
const enabled = () => (isTauri ? S.mischief : !devOff);

async function moveRealCursor(x: number, y: number) {
  // Never touch the real pointer once the mode or its cursor option is off,
  // whatever the pet was in the middle of.
  if (!isTauri || !enabled() || !S.mischiefCursor) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("desk_cursor", { x, y }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Particles: steam, Zzz, sparkles. Footprints live on their own.
// ---------------------------------------------------------------------------
interface Bit {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color?: string;
  glyph?: string[];
}
const bits: Bit[] = [];
function emit(b: Partial<Bit> & { x: number; y: number }) {
  if (bits.length > 300) return;
  bits.push({ vx: 0, vy: 0, life: 1, size: 3, ...b, max: b.life ?? 1 });
}

interface Print {
  x: number;
  y: number;
  t: number;
  kind: "foot" | "slime" | "spark";
}
const prints: Print[] = [];
const PRINT_LIFE = 10;

// ---------------------------------------------------------------------------
// Speech
// ---------------------------------------------------------------------------
let sayUntil = 0;
function say(text: string, secs = 2.2) {
  $say.textContent = text;
  $say.classList.add("show");
  sayUntil = now() + secs;
}

// ---------------------------------------------------------------------------
// Notes: the pet's own little windows
// ---------------------------------------------------------------------------
type NoteSpec =
  | { kind: "text"; text: string }
  | { kind: "meme"; meme: number }
  | { kind: "agent"; title: string; text: string; agentId: string; tone: "need" | "done" };

interface Note {
  id: number;
  spec: NoteSpec;
  el: HTMLDivElement;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Where the pet left it; moving it away annoys the pet. */
  home: { x: number; y: number } | null;
  deliveredAt: number;
  carried: boolean;
  meme?: CanvasRenderingContext2D;
}
const notes: Note[] = [];
let noteSeq = 0;
const MAX_NOTES = 4;

function noteTitle(spec: NoteSpec) {
  if (spec.kind === "agent") return spec.tone === "need" ? "¡Aviso!" : "Hecho";
  if (spec.kind === "meme") return "Meme de la casa";
  return "Nota";
}

function makeNote(spec: NoteSpec): Note {
  const el = document.createElement("div");
  el.className = `note ${spec.kind}${spec.kind === "agent" ? ` ${spec.tone}` : ""}`;
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", noteTitle(spec));
  const bar = `<div class="bar"><span class="t">${noteTitle(spec)}</span><button type="button" class="x" aria-label="Cerrar">×</button></div>`;
  let body = "";
  if (spec.kind === "text") body = `<p class="txt">${esc(spec.text)}</p>`;
  if (spec.kind === "meme") body = `<canvas width="${MEME_W * 2}" height="${MEME_H * 2}" style="width:${MEME_W}px;height:${MEME_H}px"></canvas><p class="cap">${esc(memeCaption(spec.meme))}</p>`;
  if (spec.kind === "agent")
    body = `<p class="ttl">${esc(spec.title)}</p><p class="txt">${esc(spec.text)}</p><div class="acts"><button type="button" class="go">Ir a la conversación</button></div>`;
  el.innerHTML = bar + body;
  $notes.appendChild(el);
  const n: Note = { id: ++noteSeq, spec, el, x: -9999, y: -9999, w: el.offsetWidth, h: el.offsetHeight, home: null, deliveredAt: 0, carried: true };
  if (spec.kind === "meme") {
    const c = el.querySelector("canvas")!.getContext("2d")!;
    c.setTransform(2, 0, 0, 2, 0, 0);
    n.meme = c;
  }
  wireNote(n);
  notes.push(n);
  // Too many: the oldest one goes (the pet doesn't mind, it was old news).
  const loose = notes.filter((x) => !x.carried);
  if (loose.length > MAX_NOTES) removeNote(loose[0], false);
  return n;
}

function placeNote(n: Note) {
  n.el.style.transform = `translate(${Math.round(n.x)}px, ${Math.round(n.y)}px) rotate(${n.carried ? (pet.dir > 0 ? -4 : 4) : 0}deg)`;
}

function removeNote(n: Note, byUser: boolean) {
  const i = notes.indexOf(n);
  if (i >= 0) notes.splice(i, 1);
  n.el.classList.add("closing");
  setTimeout(() => n.el.remove(), 180);
  if (pet.carry === n) pet.carry = null;
  if (!byUser || n.spec.kind === "agent") return; // agent notes are for you: close away
  const fresh = now() - n.deliveredAt < 25;
  const near = dist(pet.x, pet.y, n.x + n.w / 2, n.y + n.h / 2) < 360;
  if (fresh || near) {
    annoy(0.45, pick(["¡Oye! ¡Era para ti!", "¿Perdona?", "¡Me costó mucho traerla!", "Grrr…"]));
    // Sometimes it just brings it again.
    if (Math.random() < lv().revenge * 0.8) queue.push(n.spec);
  }
}

let noteDrag: { n: Note; dx: number; dy: number; id: number } | null = null;
function wireNote(n: Note) {
  n.el.querySelector(".x")!.addEventListener("click", (e) => {
    e.stopPropagation();
    removeNote(n, true);
  });
  n.el.querySelector(".go")?.addEventListener("click", async () => {
    if (n.spec.kind !== "agent") return;
    if (isTauri) {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_conversation", { id: n.spec.agentId }).catch(() => {});
    }
    removeNote(n, false);
  });
  n.el.querySelector(".bar")!.addEventListener("pointerdown", (e) => {
    const ev = e as PointerEvent;
    if ((ev.target as HTMLElement).closest(".x") || ev.button !== 0) return;
    if (n.carried) {
      // Snatched from its mouth!
      n.carried = false;
      pet.carry = null;
      annoy(0.6, "¡Eh! ¡Eso es mío!");
    }
    noteDrag = { n, dx: ev.clientX - n.x, dy: ev.clientY - n.y, id: ev.pointerId };
    capture(n.el, ev.pointerId);
    n.el.classList.add("held");
  });
  n.el.addEventListener("pointermove", (e) => {
    if (!noteDrag || noteDrag.n !== n) return;
    n.x = clamp(e.clientX - noteDrag.dx, -n.w + 40, W - 40);
    n.y = clamp(e.clientY - noteDrag.dy, 0, H - 30);
    placeNote(n);
  });
  const end = () => {
    if (!noteDrag || noteDrag.n !== n) return;
    noteDrag = null;
    n.el.classList.remove("held");
    // Moved far from where the pet left it: it notices.
    if (n.home && dist(n.x, n.y, n.home.x, n.home.y) > 60 && n.spec.kind !== "agent") {
      if (Math.random() < lv().revenge) {
        say(pick(["¡Ahí no va!", "¿Quién ha movido mi nota?", "Hmpf."]));
        fixQueue.push(n);
      }
    }
  };
  n.el.addEventListener("pointerup", end);
  n.el.addEventListener("pointercancel", end);
}

/** Pointer capture, unless the pointer is already gone (or synthetic). */
function capture(el: Element, id: number) {
  try {
    el.setPointerCapture(id);
  } catch {
    /* the moves still reach us while the cursor stays over it */
  }
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

/** Notes to bring, oldest first (agent notices jump the queue). */
const queue: NoteSpec[] = [];
/** Notes moved by the user that the pet wants back in their place. */
const fixQueue: Note[] = [];

// ---------------------------------------------------------------------------
// The pet
// ---------------------------------------------------------------------------
type Mode = "idle" | "wander" | "nap" | "chase" | "drag" | "exit" | "deliver" | "leave" | "angry" | "held" | "fixnote" | "return";

const pet = {
  x: 0,
  y: 0,
  dir: 1 as 1 | -1,
  lift: 0,
  vy: 0,
  landT: 0,
  mode: "idle" as Mode,
  modeT: 0,
  wait: 2,
  target: { x: 0, y: 0 },
  t: 0,
  blinkT: 3,
  anger: 0,
  carry: null as Note | null,
  box: { x: 0, y: 0, w: 0, h: 0, headY: 0 },
  hoverT: 0,
  lastChase: -999,
  lastFetch: -999,
  grab: null as null | { until: number; dest: { x: number; y: number }; struggle: number; set: { x: number; y: number } },
  held: null as null | { dx: number; dy: number; sx: number; sy: number; moved: boolean; id: number },
  moving: false,
  lastPrint: { x: 0, y: 0 },
  printSide: 0,
  fixing: null as Note | null,
};

/** Where its mouth is: what it holds (the pointer, a note) goes there. */
function mouth() {
  const sc = scale();
  return { x: pet.x + pet.dir * 10 * sc, y: pet.y - 8 * sc - pet.lift };
}

function setMode(m: Mode, secs = 0) {
  pet.mode = m;
  pet.modeT = secs;
}

function annoy(amount: number, text?: string) {
  pet.anger = clamp(pet.anger + amount, 0, 1);
  if (text) say(text, 2.4);
  if (pet.mode !== "held") {
    releaseGrab();
    setMode("angry", 1.6 + pet.anger * 1.8);
    if (pet.carry) dropCarry();
  }
}

function hop(power = 260) {
  if (pet.lift === 0) pet.vy = power;
}

function moveTo(tx: number, ty: number, speed: number, dt: number) {
  const d = dist(pet.x, pet.y, tx, ty);
  if (d < 3) {
    pet.moving = false;
    return true;
  }
  const k = Math.min(d, speed * dt) / d;
  const dx = (tx - pet.x) * k;
  // Carrying a note it walks backwards, facing it, pulling it along.
  if (Math.abs(tx - pet.x) > 2) pet.dir = (tx > pet.x ? 1 : -1) * (pet.carry ? -1 : 1) as 1 | -1;
  pet.x += dx;
  pet.y += (ty - pet.y) * k;
  pet.moving = true;
  return false;
}

const WALK = 80;
const RUN = 210;

/** A random spot on screen, away from the edges. */
function spot() {
  return { x: rand(W * 0.08, W * 0.92), y: rand(H * 0.25, H * 0.9) };
}

/** Just past the nearest side edge. */
function offscreen() {
  const left = pet.x < W / 2;
  return { x: left ? -80 : W + 80, y: clamp(pet.y + rand(-80, 80), H * 0.2, H * 0.9) };
}

/** Off in tests: the pet only does what the test asks (and reacts). */
let autopilot = true;

function nextAction() {
  const L = lv();
  const t = now();
  // Reactions first (they happen even with the autopilot off).
  if (fixQueue.length) {
    pet.fixing = fixQueue.shift()!;
    if (notes.includes(pet.fixing) && pet.fixing.home) return setMode("fixnote");
    pet.fixing = null;
  }
  if (queue.length && S.mischiefNotes) return goFetch();
  if (!autopilot) {
    pet.wait = 0.2; // look again soon
    return;
  }
  const options: [number, () => void][] = [
    [5, () => ((pet.target = spot()), setMode("wander"))],
    [S.mischiefLevel === "calm" ? 3 : 1.4, () => setMode("nap", rand(6, 16) * (S.mischiefLevel === "calm" ? 1.6 : 1))],
    [1, () => (say(pick(["¿Qué haces?", "Mmm…", "¡Hola!", "¿Jugamos?", "Tengo hambre de bugs", "¿Revisas lo que hace la IA?"])), setMode("idle"), (pet.wait = rand(2, 4)))],
  ];
  if (S.mischiefCursor && cursorHere() && t - pet.lastChase > 40 * L.wait) options.push([1.3 * L.chase, () => startChase()]);
  if (S.mischiefNotes && t - pet.lastFetch > 50 * L.wait && notes.length < MAX_NOTES) {
    options.push([1.1 * L.fetch, () => (queue.push(Math.random() < 0.55 ? { kind: "meme", meme: Math.floor(Math.random() * MEME_COUNT) } : { kind: "text", text: pick(NOTES) }), goFetch())]);
  }
  const total = options.reduce((a, [w]) => a + w, 0);
  let r = Math.random() * total;
  for (const [w, act] of options) {
    if ((r -= w) <= 0) return act();
  }
}

function startChase() {
  pet.lastChase = now();
  setMode("chase", 9);
  say(pick(["¡Ese puntero es mío!", "Je, je, je…", "¡Ven aquí!"]), 1.6);
}

function goFetch() {
  pet.lastFetch = now();
  pet.target = offscreen();
  setMode("exit");
}

function releaseGrab() {
  pet.grab = null;
}

function dropCarry() {
  const n = pet.carry;
  if (!n) return;
  pet.carry = null;
  n.carried = false;
  n.home = { x: n.x, y: n.y };
  n.deliveredAt = now();
  placeNote(n);
}

function update(dt: number) {
  pet.t += dt;
  pet.modeT -= dt;
  pet.landT -= dt;
  pet.blinkT -= dt;
  if (pet.blinkT < -0.14) pet.blinkT = rand(2, 5);
  pet.anger = Math.max(0, pet.anger - dt * 0.05);
  pet.moving = false;

  // Hops.
  if (pet.lift > 0 || pet.vy > 0) {
    pet.vy -= 900 * dt;
    pet.lift = Math.max(0, pet.lift + pet.vy * dt);
    if (pet.lift === 0) {
      pet.vy = 0;
      pet.landT = 0.12;
    }
  }

  const L = lv();
  switch (pet.mode) {
    case "idle":
      pet.wait -= dt;
      if (pet.wait <= 0) nextAction();
      break;
    case "wander":
      if (moveTo(pet.target.x, pet.target.y, WALK, dt)) {
        setMode("idle");
        pet.wait = rand(1.5, 5) * L.wait;
      }
      break;
    case "nap":
      if (Math.random() < dt * 0.7) emit({ x: pet.x + pet.dir * 6 * scale(), y: pet.box.headY - 6, vx: pet.dir * 10, vy: -20, life: 2.4, size: Math.max(1, scale() - 1), glyph: GLYPH_Z });
      if (pet.modeT <= 0) {
        setMode("idle");
        pet.wait = rand(1, 3) * L.wait;
        hop(160);
      }
      break;
    case "chase": {
      if (pet.modeT <= 0) {
        say(pick(["Bah, qué rápido eres.", "Me rindo… por ahora."]));
        setMode("idle");
        pet.wait = rand(2, 4) * L.wait;
        break;
      }
      if (!cursorHere()) {
        // Gone to another screen: it waits a bit at the edge, then gives up.
        pet.modeT = Math.min(pet.modeT, 1.5);
        break;
      }
      const m = mouth();
      // Aim so that the mouth (not the feet) reaches the pointer.
      const tx = cursor.x - (m.x - pet.x);
      const ty = cursor.y - (m.y - pet.y);
      moveTo(tx, clamp(ty, 40, H + 20), RUN, dt);
      if (dist(m.x, m.y, cursor.x, cursor.y) < 18 && !cursor.down) {
        const a = Math.random() * Math.PI * 2;
        const r = rand(180, 420);
        pet.grab = {
          until: now() + rand(1.6, 2.8) * (S.mischiefLevel === "chaos" ? 1.4 : 1),
          dest: { x: clamp(pet.x + Math.cos(a) * r, 60, W - 60), y: clamp(pet.y + Math.sin(a) * r, H * 0.2, H - 20) },
          struggle: 0,
          set: { x: m.x, y: m.y },
        };
        setMode("drag");
        say("¡Te pillé!", 1.4);
        hop(120);
      }
      break;
    }
    case "drag": {
      const g = pet.grab;
      if (!g) {
        setMode("idle");
        break;
      }
      // The user fights back: the pointer isn't where we put it.
      const fight = isTauri ? Math.max(0, dist(cursor.x, cursor.y, g.set.x, g.set.y) - 32) : dist(cursor.x, cursor.y, prevCursor.x, prevCursor.y);
      g.struggle += fight;
      const arrived = moveTo(g.dest.x, g.dest.y, RUN * 0.75, dt);
      const m = mouth();
      g.set = { x: m.x, y: m.y };
      if (cursor.down || g.struggle > 900 || !cursorHere()) {
        releaseGrab();
        annoy(0.35, pick(["¡Vale, vale! ¡Quédatelo!", "¡Tramposo!", "Grrr…"]));
        break;
      }
      moveRealCursor(m.x, m.y);
      if (arrived || now() > g.until) {
        releaseGrab();
        say(pick(["¡Je, je!", "Toma, tu puntero.", "Ya está, ya."]), 1.6);
        pet.target = spot();
        setMode("leave", 2);
      }
      break;
    }
    case "exit":
      if (moveTo(pet.target.x, pet.target.y, WALK * 1.4, dt)) {
        const spec = queue.shift();
        if (!spec) {
          pet.target = spot();
          setMode("return");
          break;
        }
        pet.carry = makeNote(spec);
        pet.target = { x: rand(W * 0.2, W * 0.8), y: rand(H * 0.3, H * 0.75) };
        setMode("deliver");
      }
      break;
    case "deliver":
      if (moveTo(pet.target.x, pet.target.y, WALK, dt)) {
        dropCarry();
        say(pick(["¡Para ti!", "Te he traído esto.", "Léelo, ¿eh?"]), 2);
        pet.target = { x: clamp(pet.x + pet.dir * rand(120, 260), 40, W - 40), y: clamp(pet.y + rand(-60, 60), H * 0.25, H - 10) };
        setMode("leave", 3);
      }
      break;
    case "return":
    case "leave":
      if (moveTo(pet.target.x, pet.target.y, WALK, dt) || pet.modeT < -6) {
        setMode("idle");
        pet.wait = rand(2, 5) * L.wait;
      }
      break;
    case "fixnote": {
      const n = pet.fixing;
      if (!n || !notes.includes(n) || !n.home || noteDrag?.n === n) {
        pet.fixing = null;
        setMode("idle");
        pet.wait = 1;
        break;
      }
      if (!n.carried) {
        // Walk to the note's corner and bite it.
        const fromLeft = pet.x < n.x + n.w / 2;
        const tx = fromLeft ? n.x - 10 * scale() : n.x + n.w + 10 * scale();
        if (moveTo(tx, n.y + 11 + 8 * scale(), RUN * 0.7, dt)) {
          pet.dir = fromLeft ? 1 : -1;
          n.carried = true;
          pet.carry = n;
          say("¡Esto va aquí!", 1.6);
        }
        // Where it must stand for the note to land home; a note by the edge
        // would need it off screen, so it stops at the edge and sets it down.
      } else if (moveTo(clamp(pet.dir > 0 ? n.home.x - 10 * scale() + 4 : n.home.x + n.w + 10 * scale() - 4, 20, W - 20), clamp(n.home.y + 11 + 8 * scale(), 40, H), WALK, dt)) {
        const home = n.home;
        dropCarry();
        n.x = home.x;
        n.y = home.y;
        n.home = home;
        placeNote(n);
        pet.fixing = null;
        pet.target = spot();
        setMode("leave", 3);
      }
      break;
    }
    case "angry":
      // Stomps in place, with steam.
      if (pet.lift === 0 && Math.random() < dt * 3) hop(150);
      if (Math.random() < dt * 9) {
        const side = Math.random() < 0.5 ? -1 : 1;
        emit({ x: pet.x + side * 9 * scale(), y: pet.box.headY + 4, vx: side * rand(10, 30), vy: rand(-70, -40), life: 0.9, size: scale(), color: "#e6e9ef" });
      }
      if (pet.modeT <= 0) {
        // Revenge on the pointer, now and then.
        if (S.mischiefCursor && cursorHere() && pet.anger > 0.4 && Math.random() < L.revenge) startChase();
        else {
          pet.target = spot();
          setMode("wander");
        }
      }
      break;
    case "held":
      break;
  }

  // Keep inside the screen (except on the way out and back with a note).
  if (!["exit", "deliver", "return", "held"].includes(pet.mode)) {
    pet.x = clamp(pet.x, 20, W - 20);
    pet.y = clamp(pet.y, 40, H);
  }

  // What it carries follows its mouth.
  if (pet.carry) {
    const m = mouth();
    const n = pet.carry;
    // The note hangs from its mouth on the side it faces, away from its body.
    n.x = pet.dir > 0 ? m.x - 4 : m.x - n.w + 4;
    n.y = m.y - 11;
    placeNote(n);
  }

  // Footprints.
  if (S.mischiefTracks && pet.moving && pet.lift === 0) {
    const sc = scale();
    if (dist(pet.x, pet.y, pet.lastPrint.x, pet.lastPrint.y) > 7 * sc) {
      const th = theme();
      const kind = th.shape === "dome" ? "slime" : th.shape === "ghost" ? "spark" : "foot";
      pet.printSide ^= 1;
      prints.push({ x: pet.x + (pet.printSide ? 4 : -4) * sc, y: pet.y - sc, t: now(), kind });
      if (prints.length > 400) prints.shift();
      pet.lastPrint = { x: pet.x, y: pet.y };
    }
  }
  prevCursor = { x: cursor.x, y: cursor.y };
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------
const ANGER = ["RR.RR", "R...R", ".....", "R...R", "RR.RR"];
const ANGER_COLORS = { R: "#ff3b3b" };
/** The stand-in pointer, drawn while it is "in the mouth" in a browser. */
const POINTER = ["K.........", "KK........", "KWK.......", "KWWK......", "KWWWK.....", "KWWWWK....", "KWWWWWK...", "KWWWWWWK..", "KWWWKKKK..", "KWKWK.....", "KK.KWK....", "K...KWK...", "....KK...."];

function drawPrints(t: number) {
  const sc = Math.max(2, scale() - 1);
  for (let i = prints.length - 1; i >= 0; i--) {
    const p = prints[i];
    const age = t - p.t;
    if (age > PRINT_LIFE) {
      prints.splice(i, 1);
      continue;
    }
    const a = (1 - age / PRINT_LIFE) * 0.5;
    if (p.kind === "foot") {
      ctx.fillStyle = `rgba(70, 48, 32, ${a})`;
      ctx.fillRect(Math.round(p.x), Math.round(p.y), sc * 2, sc);
      ctx.fillRect(Math.round(p.x + sc / 2), Math.round(p.y - sc), sc, sc);
    } else if (p.kind === "slime") {
      ctx.fillStyle = `rgba(110, 220, 120, ${a})`;
      ctx.fillRect(Math.round(p.x), Math.round(p.y), sc * 2, sc);
    } else {
      ctx.fillStyle = `rgba(255, 240, 160, ${a * 1.4})`;
      ctx.fillRect(Math.round(p.x), Math.round(p.y - (age * 6) % 8), sc, sc);
    }
  }
}

function drawBits(dt: number) {
  for (let i = bits.length - 1; i >= 0; i--) {
    const b = bits[i];
    b.life -= dt;
    if (b.life <= 0) {
      bits.splice(i, 1);
      continue;
    }
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    ctx.globalAlpha = Math.min(1, (b.life / b.max) * 2);
    if (b.glyph) drawGlyph(ctx, b.glyph, b.x, b.y, b.size);
    else {
      ctx.fillStyle = b.color ?? "#fff";
      ctx.fillRect(Math.round(b.x), Math.round(b.y), b.size, b.size);
    }
  }
  ctx.globalAlpha = 1;
}

function drawThePet() {
  const sc = scale();
  const m = pet.mode;
  const angry = m === "angry" || m === "held" || pet.anger > 0.55;
  let pose: Pose = "stand";
  if (m === "nap") pose = "sleep";
  else if (pet.lift > 0) pose = "jump";
  else if (pet.landT > 0) pose = "land";
  else if (pet.moving || m === "held") pose = "walk";

  let eyes: Eyes = "open";
  let mouthShape: Mouth = "smile";
  if (pose === "sleep") {
    eyes = "closed";
    mouthShape = Math.sin(pet.t * 2.2) > 0.3 ? "o" : "flat";
  } else if (m === "held") {
    eyes = Math.floor(pet.t * 6) % 2 ? "angry" : "wide";
    mouthShape = "open";
  } else if (angry) {
    eyes = "angry";
    mouthShape = "grr";
  } else if (m === "chase" || m === "drag") {
    eyes = m === "drag" ? "happy" : "wide";
    mouthShape = m === "drag" ? "o" : "open";
  } else if (pet.blinkT < 0) eyes = "blink";

  const shake = m === "angry" ? Math.round(Math.sin(pet.t * 40) * 1.5) : 0;
  // Shadow.
  ctx.fillStyle = "rgba(0,0,0,0.22)";
  const sw = Math.round((18 - Math.min(pet.lift / sc, 10)) * 0.9) * sc;
  ctx.fillRect(Math.round(pet.x - sw / 2), Math.round(pet.y - sc + 1), sw, sc);

  const th = theme();
  pet.box = drawPet(ctx, pet.x + shake, pet.y, {
    theme: th,
    palette: themePalette(th, color()),
    scale: sc,
    dir: pet.dir,
    pose,
    eyes,
    mouth: mouthShape,
    walkPhase: Math.floor(pet.t * (m === "held" ? 16 : pet.mode === "chase" || pet.mode === "drag" ? 12 : 7)) % 4,
    breathe: Math.sin(pet.t * 2.2) > 0.6,
    bulb: angry ? "#ff3b3b" : m === "chase" || m === "drag" ? "#f5c542" : "#4ade80",
    bulbOn: angry ? Math.floor(pet.t * 8) % 2 === 0 : true,
    hat: false,
    swing: 0,
    lift: Math.round(pet.lift / sc) * sc,
    frame: Math.floor(pet.t * 60),
  });
  if (angry && pose !== "sleep") drawGlyph(ctx, ANGER, pet.box.x + (pet.dir > 0 ? pet.box.w - 2 * sc : -3 * sc), pet.box.y - 2 * sc, Math.max(2, sc - 1), ANGER_COLORS);

  // In a browser we can't move the real pointer: draw one in its mouth.
  if (!isTauri && pet.mode === "drag") {
    const mo = mouth();
    drawGlyph(ctx, POINTER, mo.x - 2, mo.y - 2, 2);
  }
}

function placeSay() {
  if (now() > sayUntil) {
    $say.classList.remove("show");
    return;
  }
  const half = $say.offsetWidth / 2;
  $say.style.left = `${clamp(pet.x, half + 6, W - half - 6)}px`;
  $say.style.top = `${Math.max(4, pet.box.y - $say.offsetHeight - 14)}px`;
}

let memeTick = 0;
function drawMemes(t: number) {
  memeTick++;
  if (memeTick % 4) return; // 15 fps is plenty for these
  const th = theme();
  for (const n of notes) if (n.meme && n.spec.kind === "meme") drawMeme(n.meme, n.spec.meme, t, th, color());
}

// ---------------------------------------------------------------------------
// Click-through: only the pet (after a short rest) and the notes take clicks
// ---------------------------------------------------------------------------
let clickThrough = true;
async function setClickThrough(ignore: boolean) {
  if (ignore === clickThrough) return;
  clickThrough = ignore;
  document.body.dataset.clickThrough = String(ignore);
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("set_click_through", { ignore });
  }
}

const inBox = (x: number, y: number, b: { x: number; y: number; w: number; h: number }, pad = 0) => x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad;

function overNote() {
  return notes.some((n) => !n.carried && cursor.x >= n.x && cursor.x <= n.x + n.w && cursor.y >= n.y && cursor.y <= n.y + n.h);
}

function updateHover(dt: number) {
  const busy = pet.mode === "drag" || pet.mode === "chase";
  const onPet = !busy && inBox(cursor.x, cursor.y, pet.box, 4);
  pet.hoverT = onPet ? pet.hoverT + dt : 0;
  const interactive = !!pet.held || !!noteDrag || overNote() || (onPet && pet.hoverT > 0.25);
  setClickThrough(!interactive);
}

// Grab the pet: it struggles while held and is angry once dropped.
canvas.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !inBox(e.clientX, e.clientY, pet.box, 4)) return;
  capture(canvas, e.pointerId);
  pet.held = { dx: pet.x - e.clientX, dy: pet.y - e.clientY, sx: e.clientX, sy: e.clientY, moved: false, id: e.pointerId };
});
canvas.addEventListener("pointermove", (e) => {
  const h = pet.held;
  if (!h) return;
  if (!h.moved && dist(e.clientX, e.clientY, h.sx, h.sy) > 6) {
    h.moved = true;
    releaseGrab();
    if (pet.carry) dropCarry();
    setMode("held");
    say(pick(["¡Suéltame!", "¡Bájame ahora mismo!", "¡Eh, eh, eh!"]), 3);
  }
  if (h.moved) {
    pet.x = e.clientX + h.dx;
    pet.y = e.clientY + h.dy;
    pet.dir = e.movementX > 0 ? 1 : e.movementX < 0 ? -1 : pet.dir;
  }
});
function letGo(e?: PointerEvent) {
  const h = pet.held;
  if (!h) return;
  pet.held = null;
  if (canvas.hasPointerCapture(h.id)) canvas.releasePointerCapture(h.id);
  if (pet.mode === "held") setMode("idle"); // or annoy() below would leave it held for good
  if (!h.moved) {
    // Just a click: a hop and a word.
    hop(220);
    say(pick(["¿Qué?", "¡Cosquillas!", "Estoy ocupada.", "¿Me das un bug?"]), 1.8);
    return;
  }
  pet.lift = 30;
  pet.vy = 0;
  annoy(0.7, pick(["¡¿Pero qué haces?!", "¡Esto no se hace!", "Me las pagarás…"]));
}
canvas.addEventListener("pointerup", (e) => letGo(e));
canvas.addEventListener("pointercancel", (e) => letGo(e));
// The release can get lost (the window turned click-through, focus moved…).
// Rust tells the real button state: no button, no hold.
let upFor = 0;
function checkHold(dt: number) {
  upFor = pet.held && isTauri && !cursor.down ? upFor + dt : 0;
  if (upFor > 0.25) letGo();
}

// ---------------------------------------------------------------------------
// Agents: it brings a note when a conversation needs you (or finishes)
// ---------------------------------------------------------------------------
interface AgentLite {
  id: string;
  kind: string;
  name: string;
  project: string;
  state: string;
  pending?: { kind: string; summary: string } | null;
  asking?: string;
  failure?: string;
}
const seenNeed = new Map<string, boolean>();
const seenState = new Map<string, string>();
let lastAgentNote = -999;
function onAgents(list: AgentLite[]) {
  for (const a of list) {
    if (a.kind !== "main") continue;
    const need = a.state === "attention" || !!a.pending;
    const was = seenNeed.get(a.id);
    const prev = seenState.get(a.id);
    seenNeed.set(a.id, need);
    seenState.set(a.id, a.state);
    if (!S.mischiefAgents || was === undefined) continue; // the first list is the baseline
    const title = a.name || a.project || "Una conversación";
    if (need && !was && now() - lastAgentNote > 8) {
      lastAgentNote = now();
      const text = a.pending?.kind === "question" ? `Te pregunta: ${a.pending.summary}` : a.pending?.summary ? `Necesita tu permiso: ${a.pending.summary}` : "Necesita tu permiso.";
      queue.unshift({ kind: "agent", title, text, agentId: a.id, tone: "need" });
      wake("¡Corre! ¡Alguien te necesita!");
    } else if (prev && (prev === "working" || prev === "thinking") && a.state === "waiting" && !a.failure && !a.asking && S.celebrate && Math.random() < 0.4) {
      queue.push({ kind: "agent", title, text: "Ha terminado. ¿Le echas un ojo?", agentId: a.id, tone: "done" });
    }
  }
}

/** Something important: drop what it's doing (unless it's being held). */
function wake(text: string) {
  if (pet.mode === "held") return;
  releaseGrab();
  if (pet.mode === "nap" || pet.mode === "idle" || pet.mode === "wander") {
    say(text, 2);
    hop(200);
    goFetch();
  }
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
function resize() {
  const dpr = window.devicePixelRatio || 1;
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;
  if (pet.x === 0) {
    pet.x = W * 0.7;
    pet.y = H * 0.8;
  }
}
window.addEventListener("resize", resize);
resize();

let last = performance.now();
let running = true;
/** Turned off (or its cursor option): let go of everything and stand still. */
function applyEnabled() {
  const on = enabled();
  if (!on || !S.mischiefCursor) {
    if (pet.grab || pet.mode === "chase" || pet.mode === "drag") {
      releaseGrab();
      setMode("idle");
      pet.wait = 2;
    }
  }
  if (!on && running) {
    if (pet.carry) dropCarry();
    queue.length = 0;
    fixQueue.length = 0;
    pet.anger = 0;
    ctx.clearRect(0, 0, W, H);
  }
  running = on;
}

function frame(t: number) {
  const dt = Math.max(0, Math.min(0.05, (t - last) / 1000));
  last = t;
  // Switched off: the window is hidden, but its page keeps running, so the
  // loop must stop on its own (it used to keep dragging the pointer).
  if (!running) {
    requestAnimationFrame(frame);
    return;
  }
  ctx.clearRect(0, 0, W, H);
  const s = t / 1000;
  update(dt);
  drawPrints(s);
  drawThePet();
  drawBits(dt);
  drawMemes(s);
  placeSay();
  checkHold(dt);
  updateHover(dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
say("¡Hola! Vengo a hacer de las mías.", 3);

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
onSettings((s) => {
  S = s;
  applyEnabled();
});
applyEnabled();

if (isTauri) {
  const { invoke } = await import("@tauri-apps/api/core");
  const log = (msg: string) => invoke("log_js", { msg: `desk: ${msg}` }).catch(() => {});
  window.addEventListener("error", (e) => log(`error: ${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener("unhandledrejection", (e) => log(`rejection: ${String(e.reason)}`));
  const { listen } = await import("@tauri-apps/api/event");
  const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  await getCurrentWebviewWindow().listen<{ x: number; y: number; down?: boolean }>("cursor", (e) => {
    cursor.x = e.payload.x;
    cursor.y = e.payload.y;
    cursor.down = !!e.payload.down;
  });
  await listen<AgentLite[]>("agents", (e) => onAgents(e.payload));
  // Tray → "¡Quieta!": stops what it's doing and naps for a good while.
  await listen("desk-calm", () => {
    releaseGrab();
    if (pet.carry) dropCarry();
    queue.length = 0;
    fixQueue.length = 0;
    pet.anger = 0;
    say("Vaaale… me echo una siesta.", 2.5);
    setMode("nap", 600);
  });
} else {
  document.body.classList.add("browser");
  // Once a script drives the pointer (tests), the real mouse passing over
  // the page must not take it back.
  const real = (e: PointerEvent) => !(scripted && e.isTrusted);
  window.addEventListener("pointermove", (e) => {
    if (!real(e)) return;
    cursor.x = e.clientX;
    cursor.y = e.clientY;
  });
  window.addEventListener("pointerdown", (e) => real(e) && (cursor.down = true));
  window.addEventListener("pointerup", (e) => real(e) && (cursor.down = false));
}

// For scripted checks and screenshots in development.
if (import.meta.env.DEV) {
  Object.assign(window, {
    __desk: {
      pet,
      notes,
      bring: (spec: NoteSpec) => (queue.push(spec), goFetch()),
      drop: (spec: NoteSpec, x: number, y: number) => {
        const n = makeNote(spec);
        n.carried = false;
        n.x = x;
        n.y = y;
        n.home = { x, y };
        n.deliveredAt = now();
        placeNote(n);
        return n.id;
      },
      chase: startChase,
      annoy: (text: string) => annoy(0.8, text),
      nap: () => setMode("nap", 30),
      say,
      agents: onAgents,
      enable: (on: boolean) => {
        devOff = !on;
        applyEnabled();
      },
      get running() {
        return running;
      },
      setCursor: (x: number, y: number, down = false) => ((scripted = true), Object.assign(cursor, { x, y, down })),
      settings: (patch: Partial<Settings>) => (S = { ...S, ...patch }),
      autopilot: (on: boolean) => (autopilot = on),
      queue,
      reset: () => {
        releaseGrab();
        pet.held = null;
        pet.carry = null;
        pet.anger = 0;
        pet.fixing = null;
        queue.length = 0;
        fixQueue.length = 0;
        for (const n of [...notes]) n.el.remove();
        notes.length = 0;
        Object.assign(pet, { x: W / 2, y: H * 0.7, lift: 0, vy: 0 });
        setMode("idle", 0);
        pet.wait = 0.2; // with the autopilot off it only reacts
      },
      at: (x: number, y: number) => Object.assign(pet, { x, y }),
      mode: (m: Mode, secs = 30) => setMode(m, secs),
    },
  });
}

if (import.meta.env.DEV && new URLSearchParams(location.search).has("test")) import("./selftest");
