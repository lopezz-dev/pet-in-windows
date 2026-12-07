// Tiny pixel-art heads for the dock view: a 14×12 sprite per theme, coloured
// with the same hue-shifted palettes as the big pets (art.ts), so any colour
// works. Pure drawing: the only DOM it touches is the context it is given.

import { themePalette, type ThemeDef } from "./art";

export type AgentState = "working" | "thinking" | "waiting" | "attention" | "idle";
export type HeadState = AgentState | "sleep";

/** The sprite itself. */
const SPRITE_W = 14;
const SPRITE_H = 12;
/** One transparent pixel around it, so heads can hop and shake without being cut. */
const PAD = 1;
export const HEAD_W = SPRITE_W + 2 * PAD;
export const HEAD_H = SPRITE_H + 2 * PAD;

/** Status colours shared by the dock (dots, lights, text). */
export const STATE_COLORS: Record<HeadState, string> = {
  working: "#f5c542",
  thinking: "#a78bfa",
  waiting: "#4ade80",
  attention: "#ff5a5f",
  idle: "#6b7280",
  sleep: "#6b7280",
};

export interface HeadOpts {
  theme: ThemeDef;
  /** Body colour (hex), as used for the big pet. */
  color: string;
  state: HeadState;
  /** Canvas pixels per sprite pixel. */
  scale: number;
  /** Top-left corner, in canvas pixels. */
  x: number;
  y: number;
  /** Seconds; drives blinking, the status light and the idle motion. */
  t: number;
  /** A short one-off reaction: a hop when it finishes, a shake when it needs you.
   *  `age` is seconds since it started; it ends on its own. */
  react?: { kind: "done" | "alert"; age: number } | null;
  /** The turn died (out of usage, API error): a skull instead of the head. */
  dead?: boolean;
}

/** Dot and label colour of a dead session. */
export const DEAD_COLOR = "#a8a29e";

// Legend: o outline · w bone · s bone shadow · k sockets/nose · t teeth.
const SKULL = [
  "....oooooo....",
  "..oowwwwwwoo..",
  ".owwwwwwwwwso.",
  ".owwwwwwwwwso.",
  "owwwwwwwwwwwso",
  "owwkkkwwkkkwso",
  "owwkkkwwkkkwso",
  "owwwwwkkwwwwso",
  ".owwwwwwwwwso.",
  "..oswtwtwtsso.",
  "..owtwtwtwso..",
  "...oooooooo...",
];
const BONE = "#ece6d6";
const BONE_SHADOW = "#b8ad97";

function drawSkull(ctx: CanvasRenderingContext2D, o: HeadOpts) {
  const sc = Math.max(1, Math.round(o.scale));
  // Slow float, and the sockets glow red now and then.
  const dy = o.t % 2.8 < 1.4 ? 0 : 1;
  const glow = o.t % 4.5 > 4.1;
  const ox = Math.round(o.x) + PAD * sc;
  const oy = Math.round(o.y) + (PAD + dy) * sc;
  const fill: Record<string, string> = { o: OUTLINE, w: BONE, s: BONE_SHADOW, k: OUTLINE, t: BONE };
  for (let r = 0; r < SKULL.length; r++) {
    for (let c = 0; c < SKULL[r].length; c++) {
      const code = SKULL[r][c];
      if (code === ".") continue;
      ctx.fillStyle = code === "k" && glow && r < 7 && (c === 4 || c === 9) ? "#ff5a5f" : fill[code];
      ctx.fillRect(ox + c * sc, oy + r * sc, sc, sc);
    }
  }
}

/** How long each reaction lasts (s); callers can drop it afterwards. */
export const REACT_TIME = { done: 0.9, alert: 0.8 } as const;

/** Idle motion per state, in sprite pixels: small, on whole pixels, never smooth. */
function motion(o: HeadOpts, asleep: boolean) {
  let dx = 0;
  let dy = 0;
  let look = 0; // pupils: -1 left, 1 right
  const r = o.react;
  if (r && r.kind === "done" && r.age < REACT_TIME.done) {
    // Two little hops.
    dy = r.age < 0.25 || (r.age > 0.4 && r.age < 0.6) ? -1 : 0;
  } else if (r && r.kind === "alert" && r.age < REACT_TIME.alert) {
    dx = Math.floor(r.age * 22) % 2 ? 1 : -1;
  } else if (asleep) {
    dy = o.t % 3.2 < 1.6 ? 0 : 1; // slow breathing
  } else if (o.state === "working") {
    dy = o.t % 0.6 < 0.12 ? 1 : 0; // a nod on every beat
  } else if (o.state === "thinking") {
    const s = Math.sin(o.t * 0.9);
    look = s > 0.45 ? 1 : s < -0.45 ? -1 : 0; // looks around
  } else if (o.state === "attention") {
    // Bursts of shaking, then a pause.
    dx = o.t % 1.4 < 0.35 ? (Math.floor(o.t * 20) % 2 ? 1 : -1) : 0;
  }
  return { dx, dy, look };
}

// Legend: o outline · b body · h shine · s shadow · e eyes · x theme ornament
// y status light · p cheek. "." is transparent.
const BODY = [
  "...oooooooo...",
  "..obbbbbbbbo..",
  ".obhbbbbbbbbo.",
  ".obbbbbbbbbbo.",
  ".obbbbbbbbbbo.",
  ".obbbbbbbbbso.",
  "..obbbbbbbso..",
  "...oooooooo...",
];
const EMPTY = "..............";

type Px = [row: number, col: number];
interface HeadDef {
  top: string[];
  /** Extra pixels painted over the body: [row, col, code]. */
  extra?: [number, number, string][];
  /** Row overrides for the body (absolute row index). */
  rows?: Record<number, string>;
  ornament?: string;
}

const ANTENNAE = ["...y......y...", "...o......o...", "....o....o....", "....o....o...."];

const HEADS: Record<string, HeadDef> = {
  classic: { top: ANTENNAE },
  cat: { top: [EMPTY, "..o........o..", "..oo......oo..", "..obo....obo.."] },
  slime: {
    top: [EMPTY, ".......o......", "......obo.....", ".....obbbo...."],
    extra: [
      [9, 6, "y"],
      [9, 7, "y"],
    ],
  },
  ghost: {
    top: ["...........y..", "..........yy..", EMPTY, EMPTY],
    rows: { 10: "..obbbbbbbbo..", 11: "..o.oo..oo.o.." },
  },
  knight: {
    top: ["......yy......", ".....yy.......", "......o.......", "....oxxxxo...."],
    rows: { 5: "..oxxxxxxxxo.." },
    extra: [
      [6, 6, "x"],
      [6, 7, "x"],
    ],
    ornament: "#9aa0ad",
  },
  wizard: {
    top: [".......o......", "......oxo.....", ".....oxyxo....", "...ooxxxxxoo.."],
    ornament: "#5b4bb7",
  },
};
// Unknown themes get just the body so a new theme never breaks the dock.
const GENERIC: HeadDef = { top: [EMPTY, EMPTY, EMPTY, EMPTY] };

const EYES: Record<"open" | "closed" | "wide" | "happy", Px[]> = {
  open: [[7, 4], [8, 4], [7, 9], [8, 9]],
  closed: [[8, 3], [8, 4], [8, 9], [8, 10]],
  wide: [[7, 3], [7, 4], [8, 3], [8, 4], [7, 9], [7, 10], [8, 9], [8, 10]],
  happy: [[8, 3], [7, 4], [8, 5], [8, 8], [7, 9], [8, 10]],
};
const CHEEKS: Px[] = [[9, 2], [9, 11]];

const OUTLINE = "#1b1a22";
const LIGHT_OFF = "#3a3a44";

function sprite(def: HeadDef) {
  const rows = [...def.top, ...BODY];
  for (const [i, r] of Object.entries(def.rows ?? {})) rows[Number(i)] = r;
  const grid = rows.map((r) => [...r]);
  for (const [r, c, code] of def.extra ?? []) grid[r][c] = code;
  return grid;
}
const spriteCache = new Map<string, string[][]>();

/** Draws one head. Returns nothing; sizes are HEAD_W × HEAD_H × scale. */
export function drawHead(ctx: CanvasRenderingContext2D, o: HeadOpts) {
  if (o.dead) return drawSkull(ctx, o);
  const id = o.theme?.id ?? "";
  let grid = spriteCache.get(id);
  if (!grid) {
    grid = sprite(HEADS[id] ?? GENERIC);
    spriteCache.set(id, grid);
  }
  const def = HEADS[id] ?? GENERIC;
  const p = themePalette(o.theme, o.color);
  const sc = Math.max(1, Math.round(o.scale));
  const asleep = o.state === "idle" || o.state === "sleep";
  const m = motion(o, asleep);
  const ox = Math.round(o.x) + (PAD + m.dx) * sc;
  const oy = Math.round(o.y) + (PAD + m.dy) * sc;

  // Expression. Awake heads blink for ~0.13 s every few seconds.
  const blink = !asleep && (o.t % 3.7) > 3.57;
  let eyes: keyof typeof EYES = "open";
  if (o.react?.kind === "alert" && o.react.age < REACT_TIME.alert) eyes = "wide";
  else if (o.react?.kind === "done" && o.react.age < REACT_TIME.done) eyes = "happy";
  else if (asleep || blink) eyes = "closed";
  else if (o.state === "waiting") eyes = "happy";
  else if (o.state === "attention") eyes = "wide";

  // Status light: colour + intensity (0 = off, 1 = full).
  const lightColor = STATE_COLORS[o.state];
  let k = 1;
  if (asleep) k = 0;
  else if (o.state === "working") k = Math.floor(o.t * 2.5) % 2 ? 0.25 : 1;
  else if (o.state === "thinking") k = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(o.t * 2.4));
  else if (o.state === "attention") k = Math.floor(o.t * 7) % 2 ? 0.15 : 1;

  const color: Record<string, string> = {
    o: OUTLINE,
    b: p.base,
    h: p.shine,
    s: p.shadow,
    e: OUTLINE,
    x: def.ornament ?? p.light,
    p: p.belly,
  };

  const cell = (r: number, c: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.fillRect(ox + c * sc, oy + r * sc, sc, sc);
  };

  const prevAlpha = ctx.globalAlpha;
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < grid[r].length; c++) {
      const code = grid[r][c];
      if (code === ".") continue;
      if (code === "y") {
        cell(r, c, LIGHT_OFF);
        if (k > 0) {
          ctx.globalAlpha = prevAlpha * k;
          cell(r, c, lightColor);
          ctx.globalAlpha = prevAlpha;
        }
        continue;
      }
      cell(r, c, color[code] ?? p.base);
    }
  }
  if (eyes === "open" || eyes === "happy") for (const [r, c] of CHEEKS) cell(r, c, color.p);
  const shift = eyes === "open" ? m.look : 0;
  for (const [r, c] of EYES[eyes]) cell(r, c + shift, color.e);

  // Finishing: two sparkles blink in the corners while it hops.
  if (o.react?.kind === "done" && o.react.age < REACT_TIME.done && Math.floor(o.react.age * 10) % 2 === 0) {
    const sparkle = (c: number, r: number) => {
      ctx.fillStyle = STATE_COLORS.working;
      ctx.fillRect(Math.round(o.x) + c * sc, Math.round(o.y) + r * sc, sc, sc);
    };
    sparkle(0, 2);
    sparkle(HEAD_W - 1, 1);
  }
}
