// Tiny pixel-art heads for the dock view: a 14×12 sprite per theme, coloured
// with the same hue-shifted palettes as the big pets (art.ts), so any colour
// works. Pure drawing: the only DOM it touches is the context it is given.

import { themePalette, type ThemeDef } from "./art";

export type AgentState = "working" | "thinking" | "waiting" | "attention" | "idle";
export type HeadState = AgentState | "sleep";

export const HEAD_W = 14;
export const HEAD_H = 12;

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
  /** Seconds; drives blinking and the status light. */
  t: number;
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
  const id = o.theme?.id ?? "";
  let grid = spriteCache.get(id);
  if (!grid) {
    grid = sprite(HEADS[id] ?? GENERIC);
    spriteCache.set(id, grid);
  }
  const def = HEADS[id] ?? GENERIC;
  const p = themePalette(o.theme, o.color);
  const sc = Math.max(1, Math.round(o.scale));
  const ox = Math.round(o.x);
  const oy = Math.round(o.y);
  const asleep = o.state === "idle" || o.state === "sleep";

  // Expression. Awake heads blink for ~0.13 s every few seconds.
  const blink = !asleep && (o.t % 3.7) > 3.57;
  let eyes: keyof typeof EYES = "open";
  if (asleep || blink) eyes = "closed";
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
  for (const [r, c] of EYES[eyes]) cell(r, c, color.e);
}
