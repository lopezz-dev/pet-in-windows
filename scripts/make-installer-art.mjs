// Generates the NSIS installer images from the pet sprite and the app colours,
// dependency-free (like make-icon.mjs):
//   src-tauri/installer/sidebar.bmp  164x314  welcome and finish pages
//   src-tauri/installer/header.bmp   150x57   header of the other pages
// NSIS wants 24-bit BMPs. `--preview <dir>` also writes PNGs to look at.
//
//   node scripts/make-installer-art.mjs [--preview <dir>]
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

// --- Palette (src/dock/dock.css, src/settings.ts autoColors, the icon) -------
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const C = {
  night: hex("#1b1a22"), // the dock's dark panel
  night2: hex("#262433"),
  grid: hex("#2c2a3a"),
  ink: hex("#16121c"),
  white: hex("#ffffff"),
  text: hex("#f4f1ea"),
  dim: hex("#8f8a9e"),
  orange: hex("#d97757"), // the pet, and the app's accent
  star: hex("#f5c542"),
  green: hex("#7fb069"),
  purple: hex("#9b7fe0"),
  teal: hex("#4fb3a9"),
};
const shade = (c, k) => c.map((v) => Math.max(0, Math.min(255, Math.round(v * k))));
const mix = (a, b, k) => a.map((v, i) => Math.round(v + (b[i] - v) * k));

// --- The pet (same sprite as the app icon, scripts/make-icon.mjs) -----------
const HALF = [
  "........",
  "........",
  "...d....",
  "...o....",
  "..oooooo",
  ".ooooooo",
  ".oookooo",
  ".oookooo",
  ".opooooo",
  ".ooooooo",
  "..oooooo",
  "..o..o..",
  "..o..o..",
  "........",
  "........",
  "........",
];
const PET = HALF.map((r) => r + [...r].reverse().join(""));
const petColors = (body) => ({ o: body, d: shade(body, 0.68), k: C.ink, p: mix(body, C.white, 0.35) });

// --- A tiny 5x7 pixel font, only the letters we write --------------------------
const FONT = {
  P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  T: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
  I: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "#####"],
  N: ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
  W: ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#"],
  D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
  " ": [".....", ".....", ".....", ".....", ".....", ".....", "....."],
};
const STAR = ["..#..", ".#.#.", "#...#", ".#.#.", "..#.."];
const SPARK = [".#.", "###", ".#."];

// --- Canvas -----------------------------------------------------------------
function canvas(w, h, bg) {
  const px = new Array(w * h).fill(null).map(() => [...bg]);
  const set = (x, y, c) => {
    if (x >= 0 && y >= 0 && x < w && y < h) px[y * w + x] = [...c];
  };
  const rect = (x, y, rw, rh, c) => {
    for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) set(x + i, y + j, c);
  };
  const grid = (rows, x, y, sc, colors) => {
    rows.forEach((r, j) => [...r].forEach((ch, i) => colors[ch] && rect(x + i * sc, y + j * sc, sc, sc, colors[ch])));
  };
  const text = (s, x, y, sc, c, gap = 1) => {
    let cx = x;
    for (const ch of s) {
      grid(FONT[ch], cx, y, sc, { "#": c });
      cx += (5 + gap) * sc;
    }
  };
  const textWidth = (s, sc, gap = 1) => s.length * (5 + gap) * sc - gap * sc;
  return { w, h, px, set, rect, grid, text, textWidth };
}

// --- Sidebar: the dock's night, the big pet, the name, a few friends ----------
function sidebar() {
  const W = 164;
  const H = 314;
  const cv = canvas(W, H, C.night);
  // Soft vertical light from the top, in 4 px bands (stays pixel-art).
  for (let y = 0; y < H; y += 4) cv.rect(0, y, W, 4, mix(C.night2, C.night, Math.min(1, y / 220)));
  // A pixel floor under the pet.
  for (let i = 0; i * 8 < W; i++) for (let j = 0; j < 2; j++) if ((i + j) % 2 === 0) cv.rect(i * 8, 150 + j * 8, 8, 8, mix(C.grid, C.night, j * 0.5));

  const sc = 7; // 16 cells → 112 px
  const px = Math.round((W - 16 * sc) / 2);
  const py = 150 - 13 * sc; // feet on the floor
  // Shadow, then the pet.
  cv.rect(px + 2 * sc, 150, 12 * sc, 4, shade(C.night, 0.6));
  cv.grid(PET, px, py, sc, petColors(C.orange));

  cv.grid(STAR, 18, 22, 3, { "#": C.star });
  cv.grid(SPARK, 136, 48, 3, { "#": C.star });
  cv.grid(SPARK, 24, 112, 2, { "#": mix(C.star, C.night, 0.35) });

  // The name, in the same blocky spirit as Silkscreen.
  const t1 = "PET IN";
  const t2 = "WINDOWS";
  cv.text(t1, Math.round((W - cv.textWidth(t1, 3)) / 2), 186, 3, C.text);
  cv.text(t2, Math.round((W - cv.textWidth(t2, 3)) / 2), 214, 3, C.orange);
  cv.rect(Math.round(W / 2) - 20, 244, 40, 3, mix(C.orange, C.night, 0.55));

  // Three little friends in the other pet colours.
  const friends = [C.green, C.purple, C.teal];
  const fs2 = 2; // 32 px each
  const gap = 8;
  const total = friends.length * 16 * fs2 + (friends.length - 1) * gap;
  friends.forEach((c, i) => cv.grid(PET, Math.round((W - total) / 2) + i * (16 * fs2 + gap), 262, fs2, petColors(c)));
  return cv;
}

// --- Header: white like the NSIS header (it sits at its left), a few pets -----
function header() {
  const W = 150;
  const H = 57;
  const cv = canvas(W, H, C.white);
  const sc = 3; // 48 px
  const y = Math.round((H - 16 * sc) / 2) + 2;
  cv.grid(PET, 10, y, sc, petColors(C.orange));
  // Two small friends in the other pet colours, as in the sidebar.
  cv.grid(PET, 66, y + 16, 2, petColors(C.green));
  cv.grid(PET, 102, y + 16, 2, petColors(C.purple));
  cv.grid(SPARK, 6, 6, 2, { "#": C.star });
  return cv;
}

// --- Encoders -----------------------------------------------------------------
function bmp(cv) {
  const rowSize = Math.ceil((cv.w * 3) / 4) * 4;
  const size = 54 + rowSize * cv.h;
  const b = Buffer.alloc(size);
  b.write("BM", 0);
  b.writeUInt32LE(size, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(cv.w, 18);
  b.writeInt32LE(cv.h, 22); // positive: bottom-up rows
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  b.writeUInt32LE(rowSize * cv.h, 34);
  b.writeInt32LE(2835, 38); // 72 dpi
  b.writeInt32LE(2835, 42);
  for (let y = 0; y < cv.h; y++) {
    const row = 54 + (cv.h - 1 - y) * rowSize;
    for (let x = 0; x < cv.w; x++) {
      const [r, g, bl] = cv.px[y * cv.w + x];
      b[row + x * 3] = bl;
      b[row + x * 3 + 1] = g;
      b[row + x * 3 + 2] = r;
    }
  }
  return b;
}

function png(cv, zoom = 2) {
  const W = cv.w * zoom;
  const H = cv.h * zoom;
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0;
    for (let x = 0; x < W; x++) raw.set(cv.px[Math.floor(y / zoom) * cv.w + Math.floor(x / zoom)], y * (W * 3 + 1) + 1 + x * 3);
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const v of buf) {
      c ^= v;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// --- Write ----------------------------------------------------------------------
const out = "src-tauri/installer";
fs.mkdirSync(out, { recursive: true });
const images = { sidebar: sidebar(), header: header() };
for (const [name, cv] of Object.entries(images)) {
  fs.writeFileSync(path.join(out, `${name}.bmp`), bmp(cv));
  console.log(`wrote ${out}/${name}.bmp (${cv.w}x${cv.h})`);
}
const i = process.argv.indexOf("--preview");
if (i > 0 && process.argv[i + 1]) {
  const dir = process.argv[i + 1];
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, cv] of Object.entries(images)) fs.writeFileSync(path.join(dir, `${name}.png`), png(cv));
  console.log(`previews in ${dir}`);
}
