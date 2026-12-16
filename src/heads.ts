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
  /** A 1-px sticker rim around the outline, for dark backgrounds. */
  rim?: string;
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

// Legend: o outline · b body (shaded automatically: light on the top-left
// rim, shadow on the bottom-right and under hats) · h shine · x/z/v ornament
// (mid/light/dark) · c gold band · i inner ear · k whisker · y status light.
// "." is transparent. Every row is 14 wide; the body sits on rows 4–11, the
// face on rows 7–10 (eyes 7–8, mouth and cheeks 9–10).
type Px = [row: number, col: number];
interface HeadDef {
  rows: string[];
  /** Ornament colours (x mid, z light, v dark). */
  steel?: { x: string; z: string; v: string };
  /** Alternate last row, swapped in on a slow beat (the ghost's hem). */
  hem?: string;
}

const ROUND_BODY = [
  "...oooooooo...",
  "..obbbbbbbbo..",
  ".obhbbbbbbbbo.",
  ".obbbbbbbbbbo.",
  ".obbbbbbbbbbo.",
  ".obbbbbbbbbbo.",
  "..obbbbbbbbo..",
  "...oooooooo...",
];

const HEADS: Record<string, HeadDef> = {
  classic: {
    rows: ["...y......y...", "...o......o...", "....o....o....", "....o....o....", ...ROUND_BODY],
  },
  cat: {
    rows: [
      "..............",
      "..oo......oo..",
      "..obo....obo..",
      "..oibo..obio..",
      "..obboooobbo..",
      "..obbbbbbbbo..",
      ".obhbbbbbbbbo.",
      "kobbbbbbbbbbok",
      ".obbbbbbbbbbo.",
      "kobbbbbbbbbbok",
      "..obbbbbbbbo..",
      "...oooyyooo...",
    ],
  },
  slime: {
    rows: [
      "..............",
      "..............",
      ".....oooo.....",
      "...oobbbboo...",
      "..obhbbbbbbo..",
      ".obhbbbbbyybo.",
      ".obbbbbbbyybo.",
      "obbbbbbbbbbbbo",
      "obbbbbbbbbbbbo",
      "obbbbbbbbbbbbo",
      "obbbbbbbbbbbbo",
      ".oooooooooooo.",
    ],
  },
  ghost: {
    rows: [
      "...........y..",
      "..........yy..",
      "..............",
      ".....oooo.....",
      "...oobbbboo...",
      "..obhbbbbbbo..",
      ".obhbbbbbbbbo.",
      ".obbbbbbbbbbo.",
      ".obbbbbbbbbbo.",
      ".obbbbbbbbbbo.",
      ".obbbbbbbbbbo.",
      ".obo.obbo.obo.",
    ],
    hem: ".ob.obbo.obbo.",
  },
  knight: {
    rows: [
      ".......yy.....",
      "......yyy.....",
      "......yo......",
      "....ozzxxo....",
      "...ozxxxxxo...",
      "..ozxxxxxxxo..",
      ".ovvvvvvvvvvo.",
      ".obbbbbbbbbbo.",
      ".obbbbbbbbbbo.",
      ".obbbbbbbbbbo.",
      "..obbbbbbbbo..",
      "...oooooooo...",
    ],
    steel: { x: "#aab2bf", z: "#e8edf3", v: "#6c7483" },
  },
  wizard: {
    rows: [
      ".........o....",
      "........oxo...",
      ".......oxxo...",
      "......oxyxo...",
      ".....ozxxxxo..",
      "....occcccco..",
      "ozzxxxxxxxxxvo",
      ".obbbbbbbbbbo.",
      ".obbbbbbbbbbo.",
      ".obbbbbbbbbbo.",
      "..obbbbbbbbo..",
      "...oooooooo...",
    ],
    steel: { x: "#5b4bb7", z: "#7d6ad8", v: "#3b2f86" },
  },
};
// Unknown themes get just the body so a new theme never breaks the dock.
const GENERIC: HeadDef = { rows: ["..............", "..............", "..............", "..............", ...ROUND_BODY] };

type Eyes = "open" | "closed" | "wide" | "happy";
type Mouth = "smile" | "open" | "o" | "flat" | "dot";
/** Eye pixels: [row, col, glint?]. Two 2×2 eyes with a white glint. */
function eyePixels(eyes: Eyes, look: number): [number, number, boolean][] {
  const both = (f: (x: number) => [number, number, boolean][]) => [...f(3 + look), ...f(9 + look)];
  switch (eyes) {
    case "open":
      return both((x) => [[7, x, false], [7, x + 1, true], [8, x, false], [8, x + 1, false]]);
    case "wide":
      return both((x) => [[6, x, false], [6, x + 1, true], [7, x, false], [7, x + 1, false], [8, x, false], [8, x + 1, false]]);
    case "happy":
      return both((x) => [[8, x - 1, false], [7, x, false], [7, x + 1, false], [8, x + 2, false]]);
    case "closed":
      return both((x) => [[8, x, false], [8, x + 1, false]]);
  }
}
const MOUTHS: Record<Mouth, [number, number, "m" | "t"][]> = {
  smile: [[9, 6, "m"], [9, 7, "m"]],
  flat: [[10, 6, "m"], [10, 7, "m"]],
  dot: [[10, 7, "m"]],
  open: [[9, 6, "m"], [9, 7, "m"], [10, 6, "t"], [10, 7, "t"]],
  o: [[9, 6, "m"], [9, 7, "m"], [10, 6, "m"], [10, 7, "m"]],
};
const CHEEKS: Px[] = [[9, 2], [9, 11]];

const OUTLINE = "#1b1a22";
const LIGHT_OFF = "#3a3a44";
const GLINT = "#ffffff";
const SWEAT = "#8fd3ff";
const ZZZ = "#b8bfcc";

const ORNAMENT = new Set(["x", "z", "v", "c"]);
/** Turns plain body pixels into a 3-tone body lit from the top-left. */
function shade(rows: string[]) {
  const g = rows.map((r) => [...r]);
  const H = g.length;
  const W = g[0].length;
  const out = (r: number, c: number) => r < 0 || c < 0 || r >= H || c >= W || g[r][c] === "." || g[r][c] === "o" || g[r][c] === "k";
  return g.map((row, r) =>
    row.map((code, c) => {
      if (code !== "b") return code;
      if (r > 0 && ORNAMENT.has(g[r - 1][c])) return "s"; // under a hat or helmet
      if (out(r + 1, c)) return "s";
      if (out(r, c + 1) && r >= 7) return "s";
      if (out(r - 1, c) && c <= 8) return "l";
      if (out(r, c - 1) && r <= 8) return "l";
      return "b";
    }),
  );
}

const spriteCache = new Map<string, string[][]>();
function spriteFor(id: string, def: HeadDef, alt: boolean) {
  const key = id + (alt ? ":alt" : "");
  let g = spriteCache.get(key);
  if (!g) {
    const rows = [...def.rows];
    if (alt && def.hem) rows[rows.length - 1] = def.hem;
    g = shade(rows);
    spriteCache.set(key, g);
  }
  return g;
}

/** Draws one head. Returns nothing; sizes are HEAD_W × HEAD_H × scale. */
export function drawHead(ctx: CanvasRenderingContext2D, o: HeadOpts) {
  if (o.dead) return drawSkull(ctx, o);
  const id = o.theme?.id ?? "";
  const def = HEADS[id] ?? GENERIC;
  const grid = spriteFor(id, def, Math.floor(o.t * 2.5) % 2 === 1);
  const p = themePalette(o.theme, o.color);
  const sc = Math.max(1, Math.round(o.scale));
  const asleep = o.state === "idle" || o.state === "sleep";
  const m = motion(o, asleep);
  const ox = Math.round(o.x) + (PAD + m.dx) * sc;
  const oy = Math.round(o.y) + (PAD + m.dy) * sc;
  const reacting = (k: "done" | "alert") => o.react?.kind === k && o.react.age < REACT_TIME[k];

  // Expression. Awake heads blink for ~0.13 s every few seconds.
  const blink = !asleep && o.t % 3.7 > 3.57;
  let eyes: Eyes = "open";
  let mouth: Mouth = "smile";
  if (reacting("alert")) [eyes, mouth] = ["wide", "o"];
  else if (reacting("done")) [eyes, mouth] = ["happy", "open"];
  else if (asleep) [eyes, mouth] = ["closed", "dot"];
  else if (o.state === "waiting") [eyes, mouth] = ["happy", "smile"];
  else if (o.state === "attention") [eyes, mouth] = ["wide", "o"];
  else if (o.state === "working") mouth = "flat";
  else if (o.state === "thinking") mouth = "dot";
  if (blink && eyes === "open") eyes = "closed";

  // Status light: colour + intensity (0 = off, 1 = full).
  const lightColor = STATE_COLORS[o.state];
  let k = 1;
  if (asleep) k = 0;
  else if (o.state === "working") k = Math.floor(o.t * 2.5) % 2 ? 0.25 : 1;
  else if (o.state === "thinking") k = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(o.t * 2.4));
  else if (o.state === "attention") k = Math.floor(o.t * 7) % 2 ? 0.15 : 1;

  const st = def.steel;
  const color: Record<string, string> = {
    o: OUTLINE,
    b: p.base,
    l: p.light,
    s: p.shadow,
    h: p.shine,
    x: st?.x ?? p.light,
    z: st?.z ?? p.shine,
    v: st?.v ?? p.shadow,
    c: "#f2c230",
    i: p.cheek,
    k: p.belly,
    m: OUTLINE,
    t: p.cheek,
  };

  const cell = (r: number, c: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.fillRect(ox + c * sc, oy + r * sc, sc, sc);
  };

  if (o.rim) {
    // Every empty pixel touching the sprite, including just outside the grid.
    const filled = (r: number, c: number) => r >= 0 && c >= 0 && r < grid.length && c < grid[0].length && grid[r][c] !== ".";
    for (let r = -1; r <= grid.length; r++)
      for (let c = -1; c <= grid[0].length; c++)
        if (!filled(r, c) && (filled(r - 1, c) || filled(r + 1, c) || filled(r, c - 1) || filled(r, c + 1))) cell(r, c, o.rim);
  }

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

  // Face.
  if (eyes !== "closed" || !asleep) for (const [r, c] of CHEEKS) cell(r, c, p.cheek);
  for (const [r, c, glint] of eyePixels(eyes, eyes === "open" ? m.look : 0)) cell(r, c, glint ? GLINT : OUTLINE);
  for (const [r, c, code] of MOUTHS[mouth]) cell(r, c, color[code]);

  // State props, kept to the corners (they may use the padding).
  const corner = (r: number, c: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.fillRect(Math.round(o.x) + c * sc, Math.round(o.y) + r * sc, sc, sc);
  };
  if (reacting("done")) {
    // Finishing: two sparkles blink in the corners while it hops.
    if (Math.floor(o.react!.age * 10) % 2 === 0) {
      corner(2, 0, STATE_COLORS.working);
      corner(1, HEAD_W - 1, STATE_COLORS.working);
    }
  } else if (asleep && sc >= 2) {
    // A small "z" drifting up in the top-left corner.
    const y0 = 2 - (Math.floor(o.t * 0.8) % 3);
    for (const [r, c] of [[0, 0], [0, 1], [0, 2], [0, 3], [1, 2], [2, 1], [3, 0], [3, 1], [3, 2], [3, 3]] as Px[]) corner(y0 + r, c, ZZZ);
  } else if (o.state === "working" && o.t % 2.4 < 1.2 && sc >= 2) {
    // A drop of sweat on the right temple.
    corner(6, 13, SWEAT);
    corner(7, 13, SWEAT);
    corner(7, 14, "#d8f1ff");
  } else if (o.state === "attention" && sc >= 2) {
    // "!" beside the head.
    for (const r of [4, 5, 6, 8]) corner(r, HEAD_W - 1, STATE_COLORS.attention);
  }
}
