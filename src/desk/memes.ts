// Original pixel "memes" the mischievous pet drags onto the desktop: small
// scenes drawn with our own pets (art.ts) and a caption about everyday work
// with agents. No images, no borrowed templates: everything is drawn here.
import { GLYPH_HEART, GLYPH_STAR, GLYPH_Z, drawAlert, drawGlyph, drawPet, drawTarget, drawThought, themePalette, type Eyes, type Mouth, type Pose, type ThemeDef } from "../art";

export const MEME_W = 220;
export const MEME_H = 150;

interface Scene {
  caption: string;
  bg: [string, string];
  draw: (c: CanvasRenderingContext2D, pet: (o: PetOpts) => void, t: number) => void;
}

interface PetOpts {
  x: number;
  ground: number;
  pose?: Pose;
  eyes?: Eyes;
  mouth?: Mouth;
  dir?: 1 | -1;
  scale?: number;
  color?: string;
  hat?: boolean;
  bulb?: string;
}

const px = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string) => {
  c.fillStyle = color;
  c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
};

/** A pixel desk monitor with a few code lines, optionally all green/red. */
function monitor(c: CanvasRenderingContext2D, x: number, y: number, tone: "code" | "green" | "red" | "bar", t: number) {
  px(c, x, y, 64, 44, "#1d1f27");
  px(c, x + 3, y + 3, 58, 36, tone === "green" ? "#16351f" : tone === "red" ? "#3a1518" : "#0f1117");
  if (tone === "bar") {
    px(c, x + 8, y + 18, 48, 6, "#2a2e3a");
    const k = (Math.sin(t * 0.7) + 1) / 2;
    px(c, x + 8, y + 18, Math.round(8 + 38 * k * 0.98), 6, "#f5c542");
  } else {
    const col = tone === "green" ? "#4ade80" : tone === "red" ? "#ff5a5f" : "#6a9fe0";
    for (let i = 0; i < 5; i++) px(c, x + 7 + (i % 2) * 6, y + 7 + i * 6, 18 + ((i * 13) % 26), 3, i === 0 ? "#a78bfa" : col);
  }
  px(c, x + 28, y + 44, 8, 6, "#1d1f27");
  px(c, x + 18, y + 50, 28, 3, "#1d1f27");
}

const SCENES: Scene[] = [
  {
    caption: "Yo mirando cómo trabaja el agente",
    bg: ["#24324a", "#3b4f72"],
    draw: (c, pet, t) => {
      monitor(c, 118, 24, "bar", t);
      pet({ x: 62, ground: 118, pose: "stand", eyes: Math.floor(t * 2) % 7 === 0 ? "blink" : "open", mouth: "o", dir: 1 });
      // A mug.
      px(c, 26, 104, 12, 14, "#e8e2d4");
      px(c, 38, 108, 4, 6, "#e8e2d4");
      px(c, 28, 100 - (Math.floor(t * 3) % 3), 2, 3, "#ffffff55");
    },
  },
  {
    caption: "Tests en verde a la primera",
    bg: ["#1d3b2a", "#2f6146"],
    draw: (c, pet, t) => {
      monitor(c, 20, 30, "green", t);
      pet({ x: 150, ground: 118, pose: Math.floor(t * 2) % 2 ? "jump" : "stand", eyes: "happy", mouth: "open", dir: -1 });
      drawGlyph(c, GLYPH_STAR, 112, 30 + Math.sin(t * 3) * 3, 3);
      drawGlyph(c, GLYPH_HEART, 188, 40 + Math.cos(t * 3) * 3, 3);
    },
  },
  {
    caption: "El agente: «¿Puedo ejecutar ls?» (14ª vez)",
    bg: ["#3a1f2a", "#64303f"],
    draw: (c, pet, t) => {
      pet({ x: 70, ground: 118, pose: "stand", eyes: "wide", mouth: "open", dir: 1, bulb: "#ff5a5f" });
      drawAlert(c, 70, 52, 3, t * 1000);
      pet({ x: 160, ground: 118, pose: "stand", eyes: "angry", mouth: "grr", dir: -1, color: "#8d8d99" });
    },
  },
  {
    caption: "Commit un viernes a las 18:00",
    bg: ["#402417", "#7a3b1f"],
    draw: (c, pet, t) => {
      pet({ x: 110, ground: 118, pose: "stand", eyes: "wide", mouth: "o", dir: 1 });
      // Little flames all around.
      for (let i = 0; i < 9; i++) {
        const fx = 14 + i * 24;
        const h = 10 + ((i * 7 + Math.floor(t * 8)) % 4) * 4;
        px(c, fx, 118 - h, 8, h, "#f97316");
        px(c, fx + 2, 118 - h + 4, 4, h - 4, "#facc15");
      }
    },
  },
  {
    caption: "Cinco agentes en paralelo y yo de supervisor",
    bg: ["#2b2846", "#45407a"],
    draw: (c, pet, t) => {
      const colors = ["#d97757", "#7fb069", "#6a9fe0", "#e8a33d", "#e07fb0"];
      colors.forEach((col, i) => {
        const x = 26 + i * 34;
        drawTarget(c, "pickaxe", x + 12, 118, 1, Math.floor(t * 4 + i) % 4);
        pet({ x, ground: 118, pose: Math.floor(t * 6 + i) % 4 === 3 ? "mine" : "stand", eyes: "open", mouth: "flat", dir: 1, scale: 1, color: col, hat: true });
      });
      pet({ x: 196, ground: 76, pose: "sleep", eyes: "closed", mouth: "o", dir: -1, scale: 1, color: "#9b7fe0" });
      drawGlyph(c, GLYPH_Z, 200, 46 - (t * 6) % 10, 1);
    },
  },
  {
    caption: "Cuando se acaba el uso a mitad de la tarea",
    bg: ["#26262b", "#45454f"],
    draw: (c, pet, t) => {
      pet({ x: 110, ground: 118, pose: "sleep", eyes: "closed", mouth: "flat", dir: 1, color: "#8d8d99" });
      drawGlyph(c, GLYPH_Z, 140, 64 - ((t * 8) % 14), 3);
      px(c, 40, 30, 140, 18, "#1d1f27");
      px(c, 44, 34, 30, 10, "#ff5a5f");
    },
  },
  {
    caption: "«Lo reviso en un momento» (el momento):",
    bg: ["#1f3340", "#2f5468"],
    draw: (c, pet, t) => {
      monitor(c, 130, 26, "code", t);
      pet({ x: 70, ground: 118, pose: "stand", eyes: "open", mouth: "flat", dir: 1 });
      drawThought(c, 70, 66, 1, 3, t);
      c.fillStyle = "#ffffff";
      c.font = "10px Silkscreen, monospace";
      c.fillText(`${(Math.floor(t) % 50) + 3} min`, 136, 92);
    },
  },
];

/** Draws meme `i` at time `t` (seconds) on a MEME_W × MEME_H canvas. */
export function drawMeme(c: CanvasRenderingContext2D, i: number, t: number, theme: ThemeDef, color: string) {
  const s = SCENES[((i % SCENES.length) + SCENES.length) % SCENES.length];
  c.imageSmoothingEnabled = false;
  const g = c.createLinearGradient(0, 0, 0, MEME_H);
  g.addColorStop(0, s.bg[0]);
  g.addColorStop(1, s.bg[1]);
  c.fillStyle = g;
  c.fillRect(0, 0, MEME_W, MEME_H);
  px(c, 0, 118, MEME_W, MEME_H - 118, "#00000040");
  const pet = (o: PetOpts) => {
    const sc = o.scale ?? 2;
    drawPet(c, o.x, o.ground, {
      theme,
      palette: themePalette(theme, o.color ?? color),
      scale: sc,
      dir: o.dir ?? 1,
      pose: o.pose ?? "stand",
      eyes: o.eyes ?? "open",
      mouth: o.mouth ?? "smile",
      walkPhase: Math.floor(t * 6) % 4,
      breathe: Math.sin(t * 2.2) > 0.6,
      bulb: o.bulb ?? "#f5c542",
      bulbOn: Math.floor(t * 2) % 2 === 0,
      hat: !!o.hat,
      swing: Math.floor(t * 6) % 4,
      lift: o.pose === "jump" ? 6 : 0,
      frame: Math.floor(t * 60),
    });
  };
  s.draw(c, pet, t);
}

export const memeCaption = (i: number) => SCENES[((i % SCENES.length) + SCENES.length) % SCENES.length].caption;
export const MEME_COUNT = SCENES.length;

/** Notes: small reminders the pet brings (work-friendly, and a bit cheeky). */
export const NOTES = [
  "¿Has hecho commit hoy?",
  "Bebe agua. Los agentes no se hidratan solos.",
  "Pausa activa: estira la espalda 30 segundos.",
  "Recuerda revisar lo que escribe la IA antes de mandarlo.",
  "Ctrl+S. Por si acaso.",
  "¿Y si escribes los tests primero?",
  "Esa pestaña lleva abierta desde el martes.",
  "Un descanso de 5 min también es productividad.",
];
