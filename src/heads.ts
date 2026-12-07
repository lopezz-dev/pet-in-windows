// TEMPORARY STAND-IN for the real pixel-art heads (branch `claude/dock-heads`).
// Same signature as the contract so the dock can use it today; that branch
// replaces this whole file when it's merged.

import { themePalette, type ThemeDef } from "./art";

export type AgentState = "working" | "thinking" | "waiting" | "attention" | "idle";

export interface HeadLook {
  theme: ThemeDef;
  color: string;
  state: AgentState | "sleep";
  /** Screen pixels per sprite pixel. */
  scale: number;
  /** Top-left corner, in canvas pixels. */
  x: number;
  y: number;
  /** Seconds, free running (blinks, bulb pulses). */
  t: number;
}

/** Head size in sprite pixels. */
export const HEAD_W = 14;
export const HEAD_H = 12;

const LAMP: Record<AgentState | "sleep", string> = {
  working: "#f5c542",
  thinking: "#a78bfa",
  waiting: "#4ade80",
  attention: "#ff5a5f",
  idle: "#6b7280",
  sleep: "#6b7280",
};

// K outline, B base, L light, D shadow, W shine, E eye, C cheek, M mouth, S lamp.
const FACE = [
  "......SS......",
  "......KK......",
  "...KKKKKKKK...",
  "..KLLLBBBBBK..",
  ".KLWBBBBBBBBK.",
  ".KBBBBBBBBBBK.",
  ".KBEBBBBBBEBK.",
  ".KBEBBBBBBEBK.",
  ".KBCBBMMBBCBK.",
  ".KDBBBBBBBBDK.",
  "..KDDDDDDDDK..",
  "...KKKKKKKK...",
];

export function drawHead(ctx: CanvasRenderingContext2D, L: HeadLook) {
  const p = themePalette(L.theme, L.color);
  const asleep = L.state === "sleep" || L.state === "idle";
  const blink = !asleep && L.t % 4 < 0.14;
  const bob = L.state === "attention" && Math.floor(L.t * 4) % 2 ? -1 : 0;
  const lampOn = asleep
    ? false
    : L.state === "waiting"
      ? true
      : L.state === "thinking"
        ? Math.sin(L.t * 4) > -0.3
        : Math.floor(L.t * (L.state === "attention" ? 6 : 2) * 2) % 2 === 0;
  const color: Record<string, string> = {
    K: p.outline,
    B: p.base,
    L: p.light,
    D: p.shadow,
    W: p.shine,
    C: p.cheek,
    E: p.outline,
    M: L.state === "attention" ? p.outline : p.base,
    S: lampOn ? LAMP[L.state] : "#3a3a44",
  };
  const s = L.scale;
  FACE.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      let c = row[x];
      if (c === ".") continue;
      // Eyes: closed (one line) while asleep or blinking.
      if (c === "E" && (asleep || blink) && y === 6) c = "B";
      if (L.theme.id === "cat" && y < 2) {
        // Ears instead of the antenna.
        continue;
      }
      ctx.fillStyle = color[c] ?? p.base;
      ctx.fillRect(L.x + x * s, L.y + (y + bob) * s, s, s);
    }
  });
  if (L.theme.id === "cat") {
    ctx.fillStyle = p.outline;
    for (const [x, y] of [[3, 1], [4, 1], [9, 1], [10, 1], [3, 0], [10, 0]]) ctx.fillRect(L.x + x * s, L.y + (y + bob) * s, s, s);
    ctx.fillStyle = color.S;
    ctx.fillRect(L.x + 6 * s, L.y + (9 + bob) * s, 2 * s, s); // bell
  }
}
