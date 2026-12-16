// Scripted checks of the mischief mode (desk.html?test, development only).
import { expect, pointer, run, sleep, test, until } from "../selftest";

type Desk = {
  pet: { x: number; y: number; mode: string; anger: number; dir: number; held: unknown; carry: { el: HTMLElement } | null; box: { x: number; y: number; w: number; h: number } };
  notes: { id: number; el: HTMLElement; x: number; y: number; w: number; h: number; home: { x: number; y: number } | null; carried: boolean; spec: { kind: string } }[];
  queue: unknown[];
  reset(): void;
  autopilot(on: boolean): void;
  settings(p: Record<string, unknown>): void;
  setCursor(x: number, y: number, down?: boolean): void;
  at(x: number, y: number): void;
  chase(): void;
  bring(spec: unknown): void;
  drop(spec: unknown, x: number, y: number): number;
  agents(list: unknown[]): void;
  enable(on: boolean): void;
  running: boolean;
};
const d = (window as unknown as { __desk: Desk }).__desk;
/** Read fresh each time (TS would narrow `mode()` after a check). */
const mode = (): string => d.pet.mode;
const center = () => ({ x: d.pet.box.x + d.pet.box.w / 2, y: d.pet.box.y + d.pet.box.h / 2 });
const stage = document.getElementById("stage")!;
/** Positions as a share of the page, so the checks fit any panel width. */
const X = (f: number) => Math.round(window.innerWidth * f);
const Y = (f: number) => Math.round(window.innerHeight * f);

function fresh(level = "normal") {
  d.enable(true);
  d.reset();
  d.autopilot(false);
  d.settings({ mischiefLevel: level, mischiefCursor: true, mischiefNotes: true, mischiefAgents: true, celebrate: true });
}

/** Points the pointer at the pet's mouth, wherever it goes, for `ms`. */
async function feedCursorToMouth(ms: number) {
  const end = performance.now() + ms;
  while (performance.now() < end && mode() === "chase") {
    const sc = 4;
    d.setCursor(d.pet.x + d.pet.dir * 10 * sc, d.pet.y - 8 * sc);
    await sleep(30);
  }
}

test("Persigue el puntero, lo atrapa y lo arrastra", async () => {
  fresh();
  d.at(X(0.25), Y(0.5));
  d.setCursor(X(0.75), Y(0.52));
  d.chase();
  expect(mode() === "chase", "debía empezar a perseguir");
  await feedCursorToMouth(4000);
  expect(mode() === "drag", `al llegar al puntero debía arrastrarlo (modo ${mode()})`);
  const from = { x: d.pet.x, y: d.pet.y };
  await sleep(500);
  // It heads off in a random direction: count the distance, not just x.
  const moved = Math.hypot(d.pet.x - from.x, d.pet.y - from.y);
  expect(moved > 20, `mientras lo arrastra, se mueve (${Math.round(moved)} px)`);
});

test("Al desactivar el modo suelta el puntero y se para del todo", async () => {
  fresh();
  d.at(X(0.25), Y(0.5));
  d.setCursor(X(0.6), Y(0.5));
  d.chase();
  await feedCursorToMouth(4000);
  expect(mode() === "drag", `primero lo arrastra (modo ${mode()})`);
  d.enable(false);
  expect(mode() !== "drag" && mode() !== "chase", `ya no lo arrastra (modo ${mode()})`);
  expect(!d.running, "el bucle se ha parado");
  const at = { x: d.pet.x, y: d.pet.y };
  await sleep(600);
  expect(d.pet.x === at.x && d.pet.y === at.y, "y no se mueve aunque la ventana siga viva");
  d.enable(true);
  expect(d.running, "al activarlo vuelve");
});

test("Si forcejeas con el ratón lo suelta y se enfada", async () => {
  fresh();
  d.at(X(0.25), Y(0.5));
  d.setCursor(X(0.6), Y(0.5));
  d.chase();
  await feedCursorToMouth(4000);
  expect(mode() === "drag", `primero lo atrapa (modo ${mode()})`);
  // Shake the mouse hard: in a browser each frame's movement is the fight.
  for (let i = 0; i < 40 && mode() === "drag"; i++) {
    d.setCursor(X(0.2 + (i % 2) * 0.6), Y(0.3 + (i % 3) * 0.15));
    await sleep(20);
  }
  await until(() => mode() === "angry", 1500, "soltar el puntero enfadada");
  expect(d.pet.anger > 0.3, "con enfado acumulado");
});

test("Nunca agarra el puntero con el botón pulsado", async () => {
  fresh();
  d.at(X(0.4), Y(0.5));
  d.chase();
  const end = performance.now() + 1500;
  while (performance.now() < end) {
    d.setCursor(d.pet.x + d.pet.dir * 40, d.pet.y - 32, true);
    await sleep(30);
  }
  expect(mode() === "chase", `con el botón pulsado debía esperar (modo ${mode()})`);
  d.setCursor(-999, -999, false);
});

test("No persigue un puntero que está en otra pantalla", async () => {
  fresh();
  d.at(X(0.4), Y(0.5));
  d.setCursor(window.innerWidth + 1500, 300);
  d.chase();
  await until(() => mode() !== "chase", 3500, "rendirse");
  expect(mode() !== "drag", "no debe arrastrar nada");
  expect(d.pet.x < window.innerWidth, "y sigue en su pantalla");
});

test("Cogerla y arrastrarla: patalea y al soltarla se enfada (no se queda cogida)", async () => {
  fresh("calm"); // calm: little revenge, so it doesn't chase right after
  d.at(X(0.3), Y(0.6));
  await sleep(80);
  const c = center();
  pointer(stage, "pointerdown", c.x, c.y);
  pointer(stage, "pointermove", c.x + 60, c.y - 40);
  pointer(stage, "pointermove", c.x + 160, c.y - 90);
  expect(mode() === "held", `debía estar cogida (modo ${mode()})`);
  expect(Math.abs(d.pet.x - (X(0.3) + 160)) < 2, "sigue al ratón");
  pointer(stage, "pointerup", c.x + 160, c.y - 90);
  expect(!d.pet.held, "ya no está cogida");
  expect(mode() === "angry", `al soltarla se enfada (modo ${mode()})`);
  await until(() => mode() !== "angry" && mode() !== "held", 6000, "que se le pase");
});

test("Un clic sin arrastrar solo la hace saltar", async () => {
  fresh();
  d.at(X(0.3), Y(0.6));
  await sleep(80);
  const c = center();
  pointer(stage, "pointerdown", c.x, c.y);
  pointer(stage, "pointerup", c.x, c.y);
  expect(mode() !== "angry" && d.pet.anger === 0, "sin enfado");
});

test("Trae una nota desde el borde caminando de espaldas, sin taparse", async () => {
  fresh();
  d.at(X(0.8), Y(0.6));
  d.bring({ kind: "meme", meme: 2 });
  await until(() => mode() === "deliver", 6000, "volver con la nota");
  await sleep(300);
  const n = d.notes.find((x) => x.carried)!;
  expect(n, "lleva una nota");
  const r = n.el.getBoundingClientRect();
  const b = d.pet.box;
  const overlap = Math.max(0, Math.min(r.right, b.x + b.w) - Math.max(r.left, b.x));
  expect(overlap < b.w * 0.35, `la nota no debe taparla (solapan ${Math.round(overlap)} px)`);
  await until(() => d.notes.some((x) => !x.carried && x.home), 15000, "dejar la nota");
});

test("Cerrar una nota recién traída la enfada", async () => {
  fresh();
  d.at(X(0.5), Y(0.7));
  d.drop({ kind: "text", text: "¿Has hecho commit hoy?" }, X(0.1), Y(0.35));
  await sleep(100);
  (d.notes[0].el.querySelector(".x") as HTMLButtonElement).click();
  expect(mode() === "angry", `debía enfadarse (modo ${mode()})`);
  await until(() => d.notes.length === 0, 500, "quitar la nota");
});

test("Mover su nota a otro sitio: va a por ella y la devuelve", async () => {
  fresh("chaos"); // chaos: always wants it back
  d.at(X(0.5), Y(0.8));
  d.drop({ kind: "text", text: "Ctrl+S. Por si acaso." }, X(0.05), Y(0.25));
  await sleep(100);
  const n = d.notes[0];
  const bar = n.el.querySelector(".bar")!;
  const r = bar.getBoundingClientRect();
  pointer(bar, "pointerdown", r.left + 40, r.top + 8);
  pointer(n.el, "pointermove", r.left + 140, r.top + 260);
  pointer(n.el, "pointerup", r.left + 140, r.top + 260);
  expect(Math.abs(n.x - (X(0.05) + 100)) < 2, `la nota se ha movido (x=${Math.round(n.x)})`);
  await until(() => mode() === "fixnote", 2000, "ir a por la nota");
  await until(() => !n.carried && Math.abs(n.x - X(0.05)) < 2 && Math.abs(n.y - Y(0.25)) < 2, 15000, "dejarla donde estaba");
});

test("Si le quitas la nota de la boca, se enfada", async () => {
  fresh();
  d.at(X(0.8), Y(0.6));
  d.bring({ kind: "text", text: "Bebe agua." });
  await until(() => mode() === "deliver", 6000, "volver con la nota");
  const n = d.notes.find((x) => x.carried)!;
  const r = n.el.querySelector(".bar")!.getBoundingClientRect();
  pointer(n.el.querySelector(".bar")!, "pointerdown", r.left + 30, r.top + 8);
  pointer(n.el, "pointerup", r.left + 30, r.top + 8);
  expect(!n.carried && !d.pet.carry, "ya no la lleva");
  expect(mode() === "angry", `se enfada (modo ${mode()})`);
});

test("Avisa con una nota cuando un agente te necesita", async () => {
  fresh();
  const base = { id: "s1", kind: "main", name: "Deploy de la landing", project: "web", state: "working", pending: null };
  d.agents([base]);
  d.agents([{ ...base, state: "attention", pending: { kind: "permission", summary: "npm run deploy" } }]);
  await until(() => d.notes.some((n) => n.spec.kind === "agent"), 9000, "traer la nota del agente");
  const n = d.notes.find((x) => x.spec.kind === "agent")!;
  expect(n.el.textContent!.includes("npm run deploy"), "dice qué permiso");
  expect(n.el.querySelector(".go"), "con botón para ir a la conversación");
});

test("Cerrar una nota de un agente no la enfada", async () => {
  const n = d.notes.find((x) => x.spec.kind === "agent");
  expect(n, "sigue la nota del agente");
  await until(() => !n.carried, 15000, "que la deje");
  d.pet.anger = 0;
  (n.el.querySelector(".x") as HTMLButtonElement).click();
  expect(d.pet.anger === 0, "sin enfado: era para ti");
});

await sleep(400);
await run("Modo travieso");
fresh();
d.autopilot(true);
