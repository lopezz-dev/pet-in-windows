// Mirror of `sessions::Agent` (src-tauri/src/sessions.rs), plus the optional
// fields of the dock contract that the backend branch adds (`source`, `pending`).
import type { AgentState } from "../heads";

export type { AgentState };
export type Source = "claude-code" | "claude-desktop" | "codex" | "gemini" | "other";

export interface Pending {
  kind: "permission" | "question";
  requestId: string;
  tool: string;
  summary: string;
  /** The first question's options; empty when it's answered in the app. */
  options: string[];
  /** Every question of an AskUserQuestion call (older backends: absent). */
  questions?: Question[];
}

export interface Question {
  question: string;
  header: string;
  options: string[];
}

export interface Agent {
  id: string;
  parentId: string | null;
  kind: "main" | "sub";
  project: string;
  cwd: string;
  branch: string;
  state: AgentState;
  activity: string;
  lastText: string;
  lastPrompt: string;
  agentType: string;
  description: string;
  name: string;
  status: string;
  entrypoint: string;
  idleMs: number;
  source?: Source;
  pending?: Pending | null;
  /** Why the last turn died: "rate_limit" (out of usage) or another API error. */
  failure?: string;
  /** A nested session asked its creator (`parentId`) this, and waits. */
  asking?: string;
}

/** Older backends don't send `source`: it's deduced from `entrypoint`. */
export const sourceOf = (a: Agent): Source => a.source ?? (a.entrypoint === "claude-desktop" ? "claude-desktop" : "claude-code");
