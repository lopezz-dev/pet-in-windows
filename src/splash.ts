// Splash scenes for the character cards: each theme doing its signature thing
// in a tiny flat pixel-art set (a parachute, a cardboard box, a window it
// phases through…). Everything sits on one grid of U×U screen pixels, the pet
// included (drawn at scale U), so props and pet read as the same sprite.
// Backdrops are flat bands, never gradients. All original art.

import { GLYPH_HEART, GLYPH_STAR, THEMES, drawGlyph, drawPet, themeOf, themePalette, type Look, type Palette, type ThemeDef, type ThemeId } from "./art";

/** Screen pixels per art pixel. */
const U = 3;
/** The scene grid, in art pixels. */
const GW = 64;
const GH = 44;
export const SPLASH_W = GW * U;
export const SPLASH_H = GH * U;

type Ctx = CanvasRenderingContext2D;

const R = (c: Ctx, x: number, y: number, w: number, h: number, col: string) => {
  c.fillStyle = col;
  c.fillRect(Math.round(x) * U, Math.round(y) * U, Math.round(w) * U, Math.round(h) * U);
};

/** Flat horizontal bands from `y0` to `y1`, top to bottom. */
function bands(c: Ctx, cols: string[], y0 = 0, y1 = GH) {
  const h = (y1 - y0) / cols.length;
  cols.forEach((col, i) => R(c, 0, y0 + Math.round(i * h), GW, Math.ceil(h) + 1, col));
}

/** A character grid: each letter a colour from `map`, "." transparent. */
function sprite(c: Ctx, rows: string[], x: number, y: number, map: Record<string, string>) {
  rows.forEach((row, r) => [...row].forEach((ch, k) => ch !== "." && R(c, x + k, y + r, 1, 1, map[ch])));
}

/** A stepped line one art pixel wide. */
function line(c: Ctx, x0: number, y0: number, x1: number, y1: number, col: string) {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= n; i++) R(c, x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, 1, 1, col);
}

/** A filled pixel ellipse. */
function oval(c: Ctx, cx: number, cy: number, rx: number, ry: number, col: string) {
  for (let y = -ry; y < ry; y++) {
    const k = (y + 0.5) / ry;
    const hw = Math.round(rx * Math.sqrt(Math.max(0, 1 - k * k)));
    if (hw > 0) R(c, cx - hw, cy + y, hw * 2, 1, col);
  }
}

/** Cheap deterministic noise for particles. */
const hash = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

function look(theme: ThemeDef, palette: Palette, t: number, extra: Partial<Look> = {}): Look {
  return {
    theme,
    palette,
    scale: U,
    dir: 1,
    pose: "stand",
    eyes: (t * 0.7) % 3.1 < 0.12 ? "blink" : "open",
    mouth: "smile",
    walkPhase: 0,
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

const CLOUD = ["...WWW....", ".WWWWWWW..", "WWWWWWWWWW", ".SSSSSSSS."];
const STAR4 = [".Y.", "YWY", ".Y."];
const DOT = ["W"];

// --- Bichito: floating down on a striped parachute ---------------------------
function parachute(c: Ctx, th: ThemeDef, p: Palette, t: number) {
  bands(c, ["#9fdcf7", "#b4e5f9", "#c8edfb", "#dcf4fc"]);
  // Clouds drift up: we are the ones falling.
  for (let i = 0; i < 4; i++) {
    const y = ((((hash(i) * 60 - t * (5 + i * 1.5)) % 60) + 60) % 60) - 8;
    sprite(c, CLOUD, Math.round(hash(i + 9) * 54) - 2, Math.round(y), { W: "#ffffff", S: "#e1f1fb" });
  }
  const sway = Math.sin(t * 1.4);
  const cx = 32 + Math.round(sway * 2);
  const bob = Math.round(Math.sin(t * 2.1));
  // Canopy: a dome of alternating panels, the pet's own colour and cream.
  const top = 3 + bob;
  const half = 15;
  const ch = 9;
  const ccx = cx + Math.round(sway * 1.5);
  for (let r = 0; r < ch; r++) {
    const k = (ch - 1 - r) / ch;
    const hw = Math.round(half * Math.sqrt(1 - k * k));
    for (let x = -hw; x < hw; x++) {
      const edge = x === -hw || x === hw - 1 || r === 0;
      const panel = Math.floor(((x + half) / (half * 2)) * 5) % 2 === 0;
      const lit = r < 3 && x < 0;
      R(c, ccx + x, top + r, 1, 1, edge ? p.outline : panel ? (lit ? p.light : p.base) : lit ? "#ffffff" : "#fff4e2");
    }
  }
  // Scalloped hem.
  for (let x = -half; x < half; x++) if ((x + half) % 6 < 4) R(c, ccx + x, top + ch, 1, 1, (x + half) % 6 === 0 || (x + half) % 6 === 3 ? p.outline : p.shadow);
  // Lines to the pet's shoulders.
  const petTop = top + 17;
  line(c, ccx - half + 1, top + ch + 1, cx - 7, petTop + 2, "#5b4a52");
  line(c, ccx + half - 2, top + ch + 1, cx + 6, petTop + 2, "#5b4a52");
  line(c, ccx - 5, top + ch + 1, cx - 3, petTop, "#7d6a72");
  line(c, ccx + 4, top + ch + 1, cx + 2, petTop, "#7d6a72");
  drawPet(c, cx * U, (petTop + 16) * U, look(th, p, t, { pose: "jump", eyes: "happy", mouth: "open", dir: sway > 0 ? 1 : -1 }));
}

// --- Gatete: peeking out of a cardboard box ----------------------------------
const BOX = { base: "#d39a5b", light: "#e8b878", dark: "#a8713c", inner: "#7d5028", outline: "#4f2d12", tape: "#f1dcae" };
function box(c: Ctx, th: ThemeDef, p: Palette, t: number) {
  bands(c, ["#fbe8c8", "#f7dfba", "#f3d6ac"], 0, 36);
  bands(c, ["#d9a978", "#c99766"], 36, GH);
  // A yarn ball rolled away.
  oval(c, 7, 39, 4, 3, "#8a2f4f");
  oval(c, 7, 39, 3, 2, "#e0668e");
  line(c, 5, 38, 9, 40, "#ffb3c9");
  line(c, 9, 41, 14, 42, "#e0668e");
  const rim = 26;
  // Peek cycle: rise, look around, duck, wait.
  const P = 4.2;
  const ph = (t % P) / P;
  const up = ph < 0.12 ? ph / 0.12 : ph < 0.7 ? 1 : ph < 0.82 ? 1 - (ph - 0.7) / 0.12 : 0;
  const rise = Math.round(up * 12);
  const cx = 32;
  const look2 = ph > 0.3 && ph < 0.5 ? -1 : 1;
  // Back flap, then the pet, then the front of the box over it.
  for (let y = rim - 5; y < rim; y++) R(c, 16 + (rim - y), y, 32 - (rim - y) * 2, 1, y === rim - 5 ? BOX.outline : BOX.dark);
  drawPet(c, cx * U, (rim + 15 - rise) * U, look(th, p, t, { dir: look2 as 1 | -1, eyes: up < 1 ? "wide" : (t * 0.7) % 3.1 < 0.12 ? "blink" : "open", mouth: up < 1 ? "o" : "smile" }));
  R(c, 12, rim, 40, GH - rim, BOX.base);
  R(c, 12, rim, 40, 1, BOX.light);
  R(c, 12, rim, 1, GH - rim, BOX.outline);
  R(c, 51, rim, 1, GH - rim, BOX.outline);
  R(c, 12, rim - 1, 40, 1, BOX.outline);
  R(c, 13, rim + 1, 3, GH - rim - 1, BOX.light);
  R(c, 47, rim + 1, 4, GH - rim - 1, BOX.dark);
  R(c, 29, rim, 6, 9, BOX.tape);
  R(c, 26, rim + 11, 12, 2, BOX.inner);
  // Front flaps fall open outwards.
  for (let i = 0; i < 6; i++) {
    R(c, 12 - i - 1, rim - 1 - i, 12, 1, i === 5 ? BOX.outline : BOX.light);
    R(c, 41 + i + 1, rim - 1 - i, 12, 1, i === 5 ? BOX.outline : BOX.dark);
    R(c, 12 - i - 1, rim - 1 - i, 1, 1, BOX.outline);
    R(c, 52 + i, rim - 1 - i, 1, 1, BOX.outline);
  }
  // Paws on the rim while it looks out.
  if (up > 0.6) {
    for (const px of [cx - 7, cx + 3]) {
      sprite(c, [".OOO.", "OBBBO", "OLBLO"], px, rim - 2, { O: p.outline, B: p.base, L: p.belly });
    }
  }
  if (up === 1 && ph > 0.52 && ph < 0.68) drawGlyph(c, GLYPH_HEART, (cx + 9) * U, (rim - 18 - Math.round((ph - 0.52) * 20)) * U, U);
}

// --- Slime: bouncing, with a splash on every landing ------------------------
function bounce(c: Ctx, th: ThemeDef, p: Palette, t: number) {
  bands(c, ["#c9f3e3", "#b8ecd9", "#a7e4ce"], 0, 34);
  bands(c, ["#5fbf8f", "#4fae7f", "#46a376"], 34, GH);
  for (const [x, y] of [[6, 34], [20, 35], [44, 34], [57, 35]]) sprite(c, ["G.G", ".G."], x, y - 2, { G: "#3f9a6c" });
  const ground = 37;
  const cx = 32;
  const P = 1.15;
  const n = Math.floor(t / P);
  const ph = (t % P) / P;
  const air = ph >= 0.2;
  const u = air ? (ph - 0.2) / 0.8 : 0;
  const lift = Math.round(4 * 13 * u * (1 - u));
  // Shadow shrinks as it rises.
  const sw = Math.max(4, 11 - Math.round(lift / 2));
  R(c, cx - sw + 1, ground, sw * 2 - 2, 1, "#3a8a63");
  R(c, cx - sw + 3, ground + 1, sw * 2 - 6, 1, "#3a8a63");
  // Droplets thrown out by the last landing.
  const since = ph * P;
  if (since < 0.75) {
    for (let i = 0; i < 7; i++) {
      const a = Math.PI * (0.12 + 0.76 * hash(n * 7 + i));
      const v = 22 + hash(n * 13 + i) * 16;
      const x = cx + Math.cos(a) * v * since * (i % 2 ? 1 : -1);
      const y = ground - (Math.sin(a) * v * since - 40 * since * since);
      if (y <= ground) sprite(c, ["LB", "BS"], Math.round(x), Math.round(y) - 1, { L: p.shine, B: p.light, S: p.base });
    }
  }
  drawPet(c, cx * U, ground * U, look(th, p, t, { pose: air ? (lift > 2 ? "jump" : "stand") : "land", lift: lift * U, eyes: air ? "happy" : "closed", mouth: air ? "open" : "smile" }));
  // Sparkles at the top of the hop.
  if (lift > 10) {
    drawGlyph(c, STAR4, (cx - 14) * U, (ground - 26) * U, U, { Y: "#ffd84a", W: "#ffffff" });
    drawGlyph(c, STAR4, (cx + 12) * U, (ground - 30) * U, U, { Y: "#ffd84a", W: "#ffffff" });
  }
}

// --- Fantasmita: phasing through an app window -------------------------------
function phase(c: Ctx, th: ThemeDef, p: Palette, t: number) {
  bands(c, ["#1e2246", "#232852", "#29305e", "#30386b"]);
  for (let i = 0; i < 14; i++) {
    if ((Math.floor(t * 3) + i * 5) % 9 === 0) continue;
    sprite(c, DOT, Math.round(hash(i + 3) * 63), Math.round(hash(i + 31) * 40), { W: i % 3 ? "#8f97d8" : "#ffffff" });
  }
  const wx = 27;
  const wy = 7;
  const ww = 33;
  const wh = 31;
  // The window.
  R(c, wx - 1, wy - 1, ww + 2, wh + 2, "#0e1024");
  R(c, wx, wy, ww, wh, "#f5f6fb");
  R(c, wx, wy, ww, 4, "#dfe3f3");
  R(c, wx, wy + 4, ww, 1, "#c2c7de");
  [["#ff7a70", 2], ["#ffc95c", 5], ["#62d38e", 8]].forEach(([col, x]) => R(c, wx + (x as number), wy + 1, 2, 2, col as string));
  [22, 16, 26, 12, 20, 24, 9].forEach((w, i) => R(c, wx + 3, wy + 7 + i * 3, w, 1, i === 3 ? "#9aa6e8" : "#ccd1e4"));
  if (Math.floor(t * 2) % 2) R(c, wx + 24, wy + 16, 1, 2, "#4a5490");
  // The ghost drifts in and out through the left edge.
  const cx = 24 + Math.round(Math.sin(t * 0.9) * 6);
  const base = (32 + Math.round(Math.sin(t * 2.2))) * U;
  const L = look(th, p, t, { dir: 1, mouth: "o" });
  c.save();
  c.beginPath();
  c.rect(0, 0, wx * U, SPLASH_H);
  c.clip();
  drawPet(c, cx * U, base, L);
  c.restore();
  c.save();
  c.beginPath();
  c.rect(wx * U, wy * U, ww * U, wh * U);
  c.clip();
  c.globalAlpha = 0.38;
  drawPet(c, cx * U, base, L);
  c.restore();
  // Will-o'-wisp motes trail behind it.
  for (let i = 0; i < 5; i++) {
    const k = (t * 0.6 + i / 5) % 1;
    const x = cx - 10 - Math.round(k * 8) + Math.round(Math.sin(t * 3 + i) * 1.5);
    const y = 30 - Math.round(k * 22);
    if (x < wx) R(c, x, y, k < 0.6 ? 2 : 1, k < 0.6 ? 2 : 1, k < 0.3 ? "#e9fbff" : k < 0.6 ? "#9fe8ff" : "#5aa9d6");
  }
}

// --- Caballero: rocket boots, flames and sparks --------------------------------
const FLAME = ["#fff8d2", "#ffd84a", "#ff9a2e", "#e8532c"];
function jets(c: Ctx, th: ThemeDef, p: Palette, t: number) {
  bands(c, ["#ffd99a", "#ffc18a", "#ffa881", "#f28f86"], 0, GH);
  // Distant hills, stepped.
  for (let x = 0; x < GW; x++) {
    const h = 6 + Math.round(Math.sin(x * 0.22) * 2 + Math.sin(x * 0.07 + 1) * 3);
    R(c, x, GH - h - 6, 1, h + 6, "#b9688a");
    R(c, x, GH - 6 + Math.round(Math.sin(x * 0.4)), 1, 7, "#8c4a74");
  }
  const f = Math.floor(t * 12);
  // Speed streaks falling past.
  for (let i = 0; i < 5; i++) {
    const y = ((t * 40 + i * 11) % 54) - 8;
    R(c, 4 + i * 13 + (i % 2) * 5, Math.round(y), 1, 4, "#fff0d6");
  }
  const cx = 31 + Math.round(Math.sin(t * 1.3) * 3);
  const g = 28 + Math.round(Math.sin(t * 2.6) * 1.5);
  // Sparks and smoke trailing down.
  for (let i = 0; i < 12; i++) {
    const k = (t * 1.4 + i / 12) % 1;
    const side = i % 2 ? 3 : -4;
    const x = cx + side + Math.round((hash(i) - 0.5) * 10 * k);
    const y = g + 3 + Math.round(k * 16);
    if (k > 0.65) R(c, x - 1, y, 3, 2, "#e7c0b4");
    else R(c, x, y, 1, 1, FLAME[Math.min(3, Math.floor(k * 6))]);
  }
  // Two jets under the feet.
  for (const jx of [cx - 5, cx + 3]) {
    // A tapering flame: outer colour by depth, a white-hot core near the nozzle.
    const len = 7 + ((f + (jx > cx ? 1 : 0)) % 3);
    for (let r = 0; r < len; r++) {
      const w = r < 3 ? 3 : r < len - 2 ? 2 : 1;
      const off = w === 3 ? 0 : w === 2 ? (r % 2 ? 0 : 1) : 1;
      R(c, jx + off, g + r, w, 1, FLAME[Math.min(3, Math.floor((r / len) * 3) + 1)]);
      if (r < len - 4) R(c, jx + 1, g + r, 1, 1, FLAME[0]);
    }
    // Flicker tongues either side.
    if ((f + jx) % 2) R(c, jx - 1, g + 2, 1, 2, FLAME[2]);
    else R(c, jx + 3, g + 2, 1, 2, FLAME[2]);
    R(c, jx - 1, g - 1, 5, 2, "#59606e");
    R(c, jx, g - 1, 3, 1, "#9aa3b2");
  }
  drawPet(c, cx * U, (g - 1) * U, look(th, p, t, { pose: "jump", eyes: "happy", mouth: "open" }));
}

// --- Mago: casting from a floating island ------------------------------------
function spell(c: Ctx, th: ThemeDef, p: Palette, t: number) {
  bands(c, ["#2a1f4d", "#30245a", "#372a66", "#3f3073"]);
  oval(c, 54, 9, 5, 5, "#fff1c4");
  R(c, 52, 7, 2, 2, "#f1dca0");
  R(c, 55, 11, 1, 1, "#f1dca0");
  for (let i = 0; i < 10; i++) if ((Math.floor(t * 2) + i) % 6) sprite(c, DOT, Math.round(hash(i + 70) * 46), Math.round(hash(i + 90) * 24), { W: "#c9b8ff" });
  const bob = Math.round(Math.sin(t * 1.6));
  const top = 34 + bob;
  // The floating island.
  R(c, 14, top, 34, 2, "#7cc58f");
  R(c, 14, top, 34, 1, "#a6e3b0");
  R(c, 16, top + 2, 30, 2, "#6b5aa8");
  R(c, 19, top + 4, 24, 2, "#57488f");
  R(c, 24, top + 6, 14, 2, "#463a78");
  R(c, 29, top + 8, 5, 1, "#3a2f66");
  const cx = 28;
  // Magic circle: a dashed ring that turns.
  const f = Math.floor(t * 8);
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    if ((i + f) % 4 < 2) R(c, cx + Math.round(Math.cos(a) * 12), top - 1 + Math.round(Math.sin(a) * 2), 1, 1, i % 2 ? "#ffe58a" : "#f2c230");
  }
  // Runes orbiting: behind the pet on the far side, in front on the near one.
  const runes = (front: boolean) => {
    for (let i = 0; i < 3; i++) {
      const a = t * 1.8 + (i * Math.PI * 2) / 3;
      if (Math.sin(a) > 0 !== front) continue;
      sprite(c, [".A.", "ABA", ".A."], cx - 1 + Math.round(Math.cos(a) * 15), top - 12 + Math.round(Math.sin(a) * 4), { A: "#b18cff", B: "#ffffff" });
    }
  };
  runes(false);
  drawPet(c, cx * U, top * U, look(th, p, t, { pose: "mine", swing: Math.floor(t * 5) % 4, eyes: "happy", mouth: "open" }));
  runes(true);
  // A burst of stars from the wand.
  for (let i = 0; i < 6; i++) {
    const k = (t * 0.9 + i / 6) % 1;
    const x = cx + 13 + Math.round(k * 18);
    const y = top - 16 - Math.round(Math.sin(k * Math.PI) * 8) + Math.round((hash(i) - 0.5) * 8);
    if (k < 0.45) drawGlyph(c, STAR4, x * U, y * U, U, { Y: i % 2 ? "#ffd84a" : "#b18cff", W: "#ffffff" });
    else R(c, x + 1, y + 1, 1, 1, k < 0.8 ? "#ffe58a" : "#8f7bd6");
  }
}

// --- Mezcla: a group photo that keeps changing ------------------------------
function party(c: Ctx, _th: ThemeDef, _p: Palette, t: number, colors: string[]) {
  bands(c, ["#ffeaf2", "#ffe0ec", "#ffd6e6"], 0, 36);
  bands(c, ["#f6b6cd", "#eda3bf"], 36, GH);
  const k = Math.floor(t / 2.6);
  const cast = [0, 2, 4].map((o) => (k + o) % THEMES.length);
  const xs = [14, 32, 50];
  cast.forEach((ti, i) => {
    const hop = Math.max(0, Math.sin(t * 4 - i * 1.1));
    const lift = Math.round(hop * hop * 5);
    const sw = 8 - Math.round(lift / 2);
    R(c, xs[i] - sw + 1, 40, sw * 2 - 2, 1, "#d98cab");
    const th = THEMES[ti];
    const col = colors[(k + i) % colors.length] ?? colors[0];
    drawPet(c, xs[i] * U, 40 * U, look(th, themePalette(th, col), t + i, { pose: lift > 1 ? "jump" : "stand", lift: lift * U, eyes: lift > 1 ? "happy" : "open", dir: i === 2 ? -1 : 1 }));
  });
  // Confetti.
  const CONF = ["#ff6f91", "#ffc75f", "#4ecdc4", "#845ec2", "#f9f871"];
  for (let i = 0; i < 16; i++) {
    const y = ((t * (9 + hash(i) * 6) + hash(i + 40) * 50) % 50) - 6;
    const x = Math.round(hash(i + 7) * 62 + Math.sin(t * 2 + i) * 1.5);
    R(c, x, Math.round(y), (i + Math.floor(t * 4)) % 2 ? 2 : 1, 1, CONF[i % CONF.length]);
  }
}

const SCENES: Record<ThemeId, (c: Ctx, th: ThemeDef, p: Palette, t: number) => void> = {
  classic: parachute,
  cat: box,
  slime: bounce,
  ghost: phase,
  knight: jets,
  wizard: spell,
};

/** Paints the splash scene of a theme (or "mix") at time `t`, in seconds. */
export function drawSplash(c: Ctx, id: ThemeId | "mix", t: number, colors: string[]) {
  c.imageSmoothingEnabled = false;
  c.clearRect(0, 0, SPLASH_W, SPLASH_H);
  if (id === "mix") return party(c, THEMES[0], themePalette(THEMES[0], colors[0]), t, colors);
  const th = themeOf(id);
  SCENES[th.id](c, th, themePalette(th, colors[0]), t);
}
