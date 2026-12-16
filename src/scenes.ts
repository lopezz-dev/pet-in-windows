// Backdrops and little stories for the Settings previews, in the same flat
// pixel-art language as the splash scenes (src/splash.ts): bands instead of
// gradients, a dark outline, few colours. The taskbar scene frames the
// walking pet; the mischief scene plays a loop of what the desk pet gets up to.

import { GLYPH_HEART, drawGlyph, drawPet, themePalette, type Look, type ThemeDef } from "./art";

type Ctx = CanvasRenderingContext2D;

/** Screen pixels per backdrop pixel (the pet is drawn at its own scale on top). */
const U = 2;

const R = (c: Ctx, x: number, y: number, w: number, h: number, col: string) => {
  c.fillStyle = col;
  c.fillRect(Math.round(x) * U, Math.round(y) * U, Math.round(w) * U, Math.round(h) * U);
};
const hash = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
function sprite(c: Ctx, rows: string[], x: number, y: number, map: Record<string, string>) {
  rows.forEach((row, r) => [...row].forEach((ch, k) => ch !== "." && R(c, x + k, y + r, 1, 1, map[ch])));
}

/** Height of the taskbar strip, in screen pixels. */
export const TASKBAR_H = 28;

const DAY = ["#2d4c7c", "#355a8c", "#3e689b", "#4a77a9", "#5684b4"];
const NIGHT = ["#141a33", "#18203d", "#1c2647", "#212c52", "#26335c"];
const CLOUD = ["..WWW.....", ".WWWWWW...", "WWWWWWWWW.", ".SSSSSSS.."];

/** Wallpaper (day, or night while the pet sleeps), hills and a taskbar. */
export function drawDesktop(c: Ctx, w: number, h: number, t: number, opts: { night?: boolean; flash?: boolean; palette?: string[] } = {}) {
  const gw = Math.ceil(w / U);
  const gh = Math.ceil(h / U);
  const bar = TASKBAR_H / U;
  const sky = opts.palette ?? (opts.night ? NIGHT : DAY);
  const skyH = gh - bar;
  sky.forEach((col, i) => R(c, 0, Math.round((i * skyH) / sky.length), gw, Math.ceil(skyH / sky.length) + 1, col));
  if (opts.night) {
    for (let i = 0; i < 22; i++) if ((Math.floor(t * 2) + i) % 7) R(c, Math.round(hash(i) * gw), Math.round(hash(i + 50) * skyH * 0.6), 1, 1, i % 4 ? "#7f8bd0" : "#ffffff");
    const mx = gw - 22;
    for (let y = -5; y < 5; y++) {
      const hw = Math.round(Math.sqrt(25 - (y + 0.5) ** 2));
      R(c, mx - hw, 14 + y, hw * 2, 1, "#f6ecc6");
    }
    R(c, mx - 2, 12, 2, 2, "#e3d6a6");
    R(c, mx + 2, 16, 1, 1, "#e3d6a6");
  } else {
    for (let i = 0; i < 3; i++) {
      const x = (((hash(i + 3) * gw + t * (2 + i)) % (gw + 20)) + gw + 20) % (gw + 20) - 10;
      sprite(c, CLOUD, Math.round(x), 8 + i * 13, { W: "#dbe8f6", S: "#b9cde6" });
    }
  }
  // Two rows of hills in front of the sky.
  for (let x = 0; x < gw; x++) {
    const far = Math.round(8 + Math.sin(x * 0.09) * 3 + Math.sin(x * 0.031 + 2) * 4);
    const near = Math.round(4 + Math.sin(x * 0.14 + 1) * 2 + Math.sin(x * 0.05) * 2);
    R(c, x, skyH - far, 1, far, opts.night ? "#1a2244" : "#3a6a8e");
    R(c, x, skyH - near, 1, near, opts.night ? "#121833" : "#2f5a78");
  }
  // Taskbar: a strip with centred app icons and a tray.
  const ty = skyH;
  R(c, 0, ty, gw, bar, "#1b1a22");
  R(c, 0, ty, gw, 1, "#33313d");
  const icons = ["#4f9cf0", "#f2b53a", "#3fbf8f", "#9a7cf0", "#2b2b33"];
  const ix = Math.round(gw / 2 - (icons.length * 9) / 2);
  icons.forEach((col, i) => {
    const x = ix + i * 9;
    const y = ty + 3;
    if (i === 4) {
      // The terminal the agent runs in: it flashes when it needs you.
      const lit = opts.flash && Math.floor(t * 3) % 2 === 0;
      R(c, x - 1, y - 1, 9, 9, lit ? "#ff9a3c" : "#26252e");
      R(c, x, y, 7, 7, "#2b2b33");
      R(c, x + 1, y + 2, 2, 1, "#c9c8d2");
      R(c, x + 2, y + 3, 1, 1, "#c9c8d2");
      R(c, x + 1, y + 4, 2, 1, "#c9c8d2");
      R(c, x + 4, y + 4, 2, 1, "#c9c8d2");
      R(c, x + 2, ty + bar - 2, 3, 1, opts.flash ? "#ff9a3c" : "#8d8d99");
      return;
    }
    if (i === 0) {
      // Start: four tiles.
      for (const [dx, dy] of [[0, 0], [4, 0], [0, 4], [4, 4]]) R(c, x + dx, y + dy, 3, 3, col);
      return;
    }
    R(c, x + 1, y, 5, 7, col);
    R(c, x, y + 1, 7, 5, col);
    R(c, x + 2, y + 2, 3, 3, "#1b1a22");
  });
  // Tray: two tiny icons and a clock.
  const rx = gw - 22;
  R(c, rx, ty + 5, 3, 3, "#8d8d99");
  R(c, rx + 5, ty + 5, 3, 3, "#8d8d99");
  R(c, rx + 11, ty + 4, 8, 2, "#c9c8d2");
  R(c, rx + 12, ty + 7, 6, 1, "#8d8d99");
}

// ---------------------------------------------------------------------------
// Mischief preview: a short loop of the desk pet's antics.
// ---------------------------------------------------------------------------
const POINTER = [
  "K.......",
  "KK......",
  "KWK.....",
  "KWWK....",
  "KWWWK...",
  "KWWWWK..",
  "KWWWWWK.",
  "KWWKKKK.",
  "KWK.....",
  "KK......",
];
const MISCHIEF_SKY = ["#3b2f6b", "#463878", "#524285", "#5e4c91", "#6b579d"];

export interface MischiefLook {
  theme: ThemeDef;
  color: string;
  /** calm 0.75, normal 1, chaos 1.4: how lively the loop is. */
  pace: number;
  chaos: boolean;
  scale: number;
}

function look(L: MischiefLook, t: number, extra: Partial<Look>): Look {
  return {
    theme: L.theme,
    palette: themePalette(L.theme, L.color),
    scale: L.scale,
    dir: 1,
    pose: "stand",
    eyes: "open",
    mouth: "smile",
    walkPhase: Math.floor(t * 8) % 4,
    breathe: Math.sin(t * 2.4) > 0.5,
    bulb: "#7be0a4",
    bulbOn: true,
    hat: false,
    swing: 0,
    lift: 0,
    frame: Math.floor(t * 60),
    ...extra,
  };
}

/** The note it brought you: a little pixel window. */
function note(c: Ctx, x: number, y: number) {
  const w = 30;
  const h = 20;
  R(c, x + 1, y + 1, w, h, "rgba(0,0,0,0.25)");
  R(c, x - 1, y - 1, w + 2, h + 2, "#1b1a22");
  R(c, x, y, w, h, "#fff7e0");
  R(c, x, y, w, 5, "#f5c542");
  R(c, x + w - 4, y + 1, 3, 3, "#1b1a22");
  R(c, x + 2, y + 2, 10, 1, "#7a5a12");
  [20, 14, 24].forEach((lw, i) => R(c, x + 3, y + 8 + i * 4, lw, 1, "#c8b88f"));
}

const ease = (k: number) => k * k * (3 - 2 * k);

export function drawMischief(c: Ctx, w: number, h: number, time: number, L: MischiefLook) {
  const t = time * L.pace;
  const P = 9;
  const k = t % P;
  drawDesktop(c, w, h, time, { palette: MISCHIEF_SKY });
  const sc = L.scale;
  const ground = h - TASKBAR_H - 30;
  const noteX = Math.round(w / U) - 40;
  note(c, noteX, 10);
  const startX = 40;
  const ptr = { x: w - 60, y: ground - 46 };
  const dragTo = 70;
  let x = startX;
  let dir: 1 | -1 = 1;
  let pose: Look["pose"] = "stand";
  let lift = 0;
  let eyes: Look["eyes"] = "open";
  let mouth: Look["mouth"] = "smile";
  let cursor = { ...ptr };
  if (k < 2.4) {
    // Runs at the pointer.
    const q = ease(k / 2.4);
    x = startX + (ptr.x - 10 * sc - startX) * q;
    pose = "walk";
    eyes = "wide";
    mouth = "open";
  } else if (k < 5) {
    // Bites it and drags it away, walking backwards.
    const q = ease((k - 2.4) / 2.6);
    x = ptr.x - 10 * sc + (dragTo - (ptr.x - 10 * sc)) * q;
    dir = 1;
    pose = "walk";
    eyes = L.chaos ? "angry" : "happy";
    mouth = L.chaos ? "grr" : "open";
  } else if (k < 6.2) {
    // Lets go and hops, pleased with itself.
    x = dragTo;
    const q = (k - 5) / 1.2;
    lift = Math.round(Math.sin(q * Math.PI * 2) > 0 ? Math.sin(q * Math.PI * 2) * 8 : 0);
    pose = lift > 0 ? "jump" : "stand";
    eyes = "happy";
    mouth = "open";
  } else {
    // Walks back to the note it brought and shows it off.
    const q = ease(Math.min(1, (k - 6.2) / 1.6));
    x = dragTo + (noteX * U - 16 * sc - dragTo) * q;
    pose = q < 1 ? "walk" : "stand";
    eyes = q < 1 ? "open" : "happy";
  }
  const y = ground;
  const mouthAt = { x: x + dir * 10 * sc, y: y - 8 * sc - lift };
  if (k >= 2.4 && k < 5) cursor = { x: mouthAt.x - 2, y: mouthAt.y - 4 };
  else if (k >= 5) cursor = { x: dragTo + 10 * sc - 2, y: ground - 8 * sc - 4 };
  // Footprints left on the way.
  for (let i = 0; i < 6; i++) {
    const fx = startX + i * 34;
    if (fx < x - 20 || k > 6.2) continue;
    R(c, Math.round(fx / U), Math.round((ground + 2) / U), 2, 1, "rgba(255,255,255,0.18)");
  }
  drawPet(c, Math.round(x), ground, look(L, time, { dir, pose, eyes, mouth, lift }));
  if (L.chaos && k >= 2.4 && k < 5 && Math.floor(time * 6) % 2) {
    // Steam puffs when it's in a mood.
    R(c, Math.round((x - 4 * sc) / U), Math.round((ground - 18 * sc) / U), 2, 2, "#ffffff");
    R(c, Math.round((x + 2 * sc) / U), Math.round((ground - 20 * sc) / U), 2, 2, "#e8e8f0");
  }
  if (k > 7.8) drawGlyph(c, GLYPH_HEART, Math.round(x + 4 * sc), ground - 22 * sc - Math.round((k - 7.8) * 10), Math.max(2, sc - 1));
  // The pointer, on top of everything.
  c.save();
  c.translate(Math.round(cursor.x / U) * U, Math.round(cursor.y / U) * U);
  for (let r = 0; r < POINTER.length; r++)
    for (let q = 0; q < POINTER[r].length; q++) {
      const ch = POINTER[r][q];
      if (ch === ".") continue;
      c.fillStyle = ch === "K" ? "#1b1a22" : "#ffffff";
      c.fillRect(q * U, r * U, U, U);
    }
  c.restore();
}
