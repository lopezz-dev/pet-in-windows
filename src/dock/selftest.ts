// Scripted checks of the dock (dock.html?test, development only).
import { expect, run, sleep, test, until } from "../selftest";
import type { Agent } from "./types";

type Dock = {
  state: { hover: boolean; pinned: boolean; notices: string[] };
  stopDemo(): void;
  pin(on: boolean): void;
  setAgents(a: Agent[]): void;
  settings(p: Record<string, unknown>): Promise<void>;
  lists(): { shown: Agent[]; top: Agent[]; kids: Map<string, Agent[]>; hidden: number };
};
const d = (window as unknown as { __dock: Dock }).__dock;
const $ = (sel: string) => document.querySelector(sel);
const $$ = (sel: string) => [...document.querySelectorAll(sel)];

function agent(id: string, extra: Partial<Agent> = {}): Agent {
  return {
    id,
    parentId: null,
    kind: "main",
    project: "pet-in-windows",
    cwd: "",
    branch: "main",
    state: "working",
    activity: "Edit main.ts",
    lastText: "",
    lastPrompt: "",
    agentType: "",
    description: "",
    name: id,
    status: "busy",
    entrypoint: "cli",
    idleMs: 0,
    source: "claude-code",
    pending: null,
    ...extra,
  };
}

async function openPanel() {
  d.pin(true);
  await until(() => $(".panel"), 1000, "abrir el panel");
}
async function closePanel() {
  d.pin(false);
  await until(() => !$(".panel"), 1500, "cerrar el panel");
}

test("Las sesiones anidadas salen bajo su creadora", async () => {
  d.stopDemo();
  await d.settings({ showAllOpen: false, showSubagents: true, celebrate: true, idleMinutes: 5 });
  d.setAgents([agent("madre", { name: "Revisar el dock", state: "thinking" }), agent("hija", { name: "Tests del dock", parentId: "madre" }), agent("suelta", { name: "Otra cosa" })]);
  await openPanel();
  const kid = $('[data-row="madre"] + .kids [data-row="hija"]');
  expect(kid, "la hija va en la lista de hijas de su madre");
  expect(!$('.rows > [data-row="hija"]'), "y no suelta en la lista principal");
  expect(kid!.textContent!.includes("hija de Revisar el dock"), "dice de quién es hija");
  expect($('[data-row="madre"]')!.textContent!.includes("1 hija"), "la madre cuenta sus hijas");
});

test("Una hija cuya creadora no se ve sale suelta", async () => {
  d.setAgents([agent("hija", { name: "Tests del dock", parentId: "no-esta" })]);
  await sleep(50);
  expect($('.rows > [data-row="hija"]'), "en la lista principal");
});

test("La pregunta a su creadora no cuenta como «Terminado»", async () => {
  await closePanel();
  d.setAgents([agent("madre", { state: "working" }), agent("hija", { parentId: "madre", state: "working" })]);
  d.setAgents([agent("madre", { state: "working" }), agent("hija", { parentId: "madre", state: "waiting", status: "idle", asking: "¿Rojo o azul?" })]);
  await sleep(50);
  expect(!d.state.notices.includes("done"), `sin aviso de terminado (avisos: ${d.state.notices.join(",") || "ninguno"})`);
  expect(!d.state.notices.includes("asks"), "con la creadora trabajando, tampoco te avisa a ti");
});

test("Si la creadora está parada, te avisa de la pregunta de la hija", async () => {
  d.setAgents([agent("madre", { state: "waiting", status: "idle", idleMs: 1000 }), agent("hija", { parentId: "madre", state: "waiting", status: "idle", asking: "¿Rojo o azul?" })]);
  await until(() => d.state.notices.includes("asks"), 500, "aviso de pregunta");
  const card = $(".notice.question")!;
  expect(card.textContent!.includes("¿Rojo o azul?"), "con la pregunta");
  expect(card.textContent!.includes("Ir a la creadora"), "y un botón para ir a la creadora");
});

test("En la fila, la hija dice que pregunta", async () => {
  await openPanel();
  const row = $('[data-row="hija"]')!;
  expect(row.classList.contains("asks"), "fila marcada como pregunta");
  expect(row.querySelector(".status")!.textContent!.includes("Le pregunta"), "estado «Le pregunta»");
});

test("Los subagentes salen como cabecitas en su conversación", async () => {
  d.setAgents([
    agent("madre"),
    agent("sub-1", { kind: "sub", parentId: "madre", agentType: "Explore" }),
    agent("sub-2", { kind: "sub", parentId: "madre", agentType: "Plan", state: "thinking" }),
  ]);
  await sleep(50);
  expect($$('[data-row="madre"] .sub-item').length === 2, "dos cabecitas");
  expect($('[data-row="madre"] .subs-label')!.textContent === "2 subagentes", "con su texto");
  await d.settings({ showSubagents: false });
  await sleep(50);
  expect(!$('[data-row="madre"] .sub-item'), "y se ocultan con «Mostrar subagentes» apagado");
  await d.settings({ showSubagents: true });
});

test("«Mostrar todas» se activa y se desactiva de verdad", async () => {
  const old = agent("vieja", { name: "Conversación de ayer", state: "waiting", status: "idle", idleMs: 12 * 3600_000 });
  d.setAgents([agent("activa"), old]);
  await d.settings({ showAllOpen: false });
  await sleep(50);
  expect(!$('[data-row="vieja"]'), "apagado: la vieja no sale");
  await d.settings({ showAllOpen: true });
  await sleep(50);
  expect($('[data-row="vieja"]'), "encendido: sale");
  await d.settings({ showAllOpen: false });
  await sleep(50);
  expect(!$('[data-row="vieja"]'), "apagado otra vez: desaparece");
  expect(d.lists().hidden === 1, "y cuenta como dormida oculta");
});

await sleep(300);
await run("Dock");
