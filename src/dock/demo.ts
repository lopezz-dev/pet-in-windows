// Demo mode for the dock (tray → "Modo demo", or automatically in a browser):
// every state, a permission request and a question with options. Answers are
// applied locally so the whole flow can be tried without a backend.
import type { Agent, AgentState, Pending, Source } from "./types";

function mk(id: string, name: string, project: string, branch: string, source: Source, state: AgentState, activity: string, extra: Partial<Agent> = {}): Agent {
  return {
    id,
    parentId: null,
    kind: "main",
    project,
    cwd: "",
    branch,
    state,
    activity,
    lastText: "He terminado la refactorización y los tests pasan. ¿Quieres que lo suba?",
    lastPrompt: "Refactoriza el lector de sesiones y añade tests",
    agentType: "",
    description: "",
    name,
    status: state === "idle" || state === "waiting" ? "idle" : "busy",
    entrypoint: source === "claude-desktop" ? "claude-desktop" : source === "claude-code" ? "cli" : "",
    idleMs: 0,
    source,
    pending: null,
    ...extra,
  };
}

const PERMISSION: Pending = { kind: "permission", requestId: "demo-perm", tool: "Bash", summary: "npm run deploy", options: [] };
const QUESTION: Pending = {
  kind: "question",
  requestId: "demo-question",
  tool: "AskUserQuestion",
  summary: "¿Guardo el token en una cookie httpOnly o en el almacenamiento de sesión?",
  options: ["Cookie httpOnly", "Sesión"],
  questions: [
    { question: "¿Guardo el token en una cookie httpOnly o en el almacenamiento de sesión?", header: "Token", options: ["Cookie httpOnly", "Sesión"] },
    { question: "¿Cuánto dura la sesión?", header: "Duración", options: ["1 hora", "1 día", "1 semana"] },
  ],
};

export function demoAgents(): Agent[] {
  return [
    mk("demo-deploy", "Deploy de la landing", "landing-page", "main", "claude-code", "attention", "Bash npm run deploy", { pending: { ...PERMISSION } }),
    mk("demo-login", "Arreglar el login con GitHub", "my-webapp", "fix/oauth", "claude-desktop", "attention", "AskUserQuestion", { pending: { ...QUESTION } }),
    mk("demo-pet", "Mascota en la barra de tareas", "pet-in-windows", "claude/dock-ui", "claude-code", "working", "Edit sessions.rs"),
    mk("demo-think", "Revisar el diseño del dock", "pet-in-windows", "main", "claude-code", "thinking", ""),
    mk("demo-codex", "Tests del api-gateway", "api-gateway", "main", "codex", "working", "Run pnpm test"),
    mk("demo-db", "Migraciones de la base de datos", "my-webapp", "db/migrations", "claude-desktop", "waiting", "", { idleMs: 3 * 60_000 }),
    mk("demo-limit", "Informe trimestral", "reports", "main", "claude-desktop", "waiting", "", {
      failure: "rate_limit",
      lastText: "You've hit your 5-hour limit · resets 4pm (Europe/Madrid)",
      idleMs: 60_000,
    }),
    mk("demo-gemini", "Traducir la documentación", "docs", "main", "gemini", "idle", "", { idleMs: 2 * 60_000 }),
    { ...mk("demo-sub", "", "pet-in-windows", "claude/dock-ui", "claude-code", "working", "Grep cursor_position"), kind: "sub", parentId: "demo-pet", agentType: "Explore", description: "Buscar cómo da Tauri el cursor" },
    { ...mk("demo-sub2", "", "pet-in-windows", "claude/dock-ui", "claude-code", "thinking", ""), kind: "sub", parentId: "demo-pet", agentType: "Plan", description: "Plan del modo travieso" },
    // Nested sessions (created by "Revisar el diseño del dock" with Mage).
    mk("demo-kid-ask", "Sonda: colores de la familia", "pet-in-windows", "main", "claude-code", "waiting", "", {
      parentId: "demo-think",
      asking: "¿Las hijas heredan el color de su madre o llevan el suyo?",
      idleMs: 20_000,
    }),
    mk("demo-kid-work", "Tests del dock anidado", "pet-in-windows", "main", "claude-code", "working", "Bash npm test", { parentId: "demo-think" }),
  ];
}

/** A small script so states keep changing: "Mascota…" finishes and starts again,
 *  answered requests come back after a while. */
export class Demo {
  agents = demoAgents();
  private tick = 0;
  private rearm = new Map<string, number>();

  step(): Agent[] {
    this.tick++;
    const pet = this.find("demo-pet");
    if (pet && this.tick % 3 === 0) {
      pet.state = pet.state === "working" ? "waiting" : "working";
      pet.idleMs = 0;
    }
    const think = this.find("demo-think");
    if (think && this.tick % 2 === 0) think.state = think.state === "thinking" ? "working" : "thinking";
    if (think) think.activity = think.state === "working" ? "Read src/dock/main.ts" : "";
    for (const a of this.agents) if (a.state === "waiting" || a.state === "idle") a.idleMs += 3000;
    const now = Date.now();
    for (const [id, at] of this.rearm) {
      if (now < at) continue;
      const fresh = demoAgents().find((a) => a.id === id);
      const a = this.find(id);
      if (fresh && a) Object.assign(a, { state: fresh.state, pending: fresh.pending, activity: fresh.activity });
      this.rearm.delete(id);
    }
    return this.snapshot();
  }

  snapshot() {
    return this.agents.map((a) => ({ ...a, pending: a.pending ? { ...a.pending } : null }));
  }

  find(id: string) {
    return this.agents.find((a) => a.id === id);
  }

  /** What the backend would do once the user answered. */
  answer(requestId: string, decision: string) {
    const a = this.agents.find((x) => x.pending?.requestId === requestId);
    if (!a) return;
    a.pending = null;
    if (decision === "deny") {
      a.state = "waiting";
      a.idleMs = 0;
    } else {
      a.state = "working";
      a.activity = a.id === "demo-deploy" ? "Bash npm run deploy" : "Edit src/auth.ts";
    }
    this.rearm.set(a.id, Date.now() + 20_000);
  }

  dismiss(id: string) {
    const a = this.find(id);
    if (a && a.state !== "attention") a.state = "idle";
  }
}
