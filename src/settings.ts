// User settings: shape, defaults and persistence.
// In the app they live in <config dir>/settings.json (via Rust) and every
// window gets a "settings" event when they change. In a plain browser
// (preview) they fall back to localStorage.

export type BubbleStyle = "pixel" | "comic" | "dark" | "glass";
export type Zone = "all" | "left" | "center" | "right";
export type View = "dock" | "pets" | "both";
export type DockPosition = "bottom-right" | "bottom-left" | "top-center" | "left" | "right" | "custom";
export type Appearance = "system" | "light" | "dark";
export type MischiefLevel = "calm" | "normal" | "chaos";

export interface Settings {
  // View: the dock, the classic pets walking on the taskbar, or both
  view: View;
  /** Light/dark for the dock and Settings; "system" follows Windows. */
  appearance: Appearance;
  dockPosition: DockPosition;
  /** Centre of the dragged pill, relative to the work area (logical px); used with "custom". */
  dockOffset: { x: number; y: number } | null;
  // Pet
  theme: string; // a ThemeId from art.ts, or "mix" (one per session)
  colorMode: "auto" | "fixed";
  color: string; // used when colorMode = fixed
  autoColors: string[]; // rotation when colorMode = auto
  scale: number; // pixels per sprite pixel
  hat: boolean; // miner helmet while working
  speed: number; // walking speed multiplier
  // Bubble
  bubbleStyle: BubbleStyle;
  bubbleSize: "S" | "M" | "L";
  bubbleAccent: string;
  bubbleDetail: boolean;
  // Behaviour
  zone: Zone;
  idleMinutes: number; // how long a finished session stays on screen (0 = right after celebrating)
  showAllOpen: boolean; // also show sessions that were already idle at start
  maxPets: number;
  showSubagents: boolean;
  celebrate: boolean; // "¡Listo!" + confetti when an agent finishes
  // Mischief mode: one pet loose on the whole screen
  mischief: boolean;
  /** Which character runs loose ("auto" = the pets' theme). */
  mischiefTheme: string;
  /** How often it gets up to something. */
  mischiefLevel: MischiefLevel;
  mischiefCursor: boolean; // may grab and drag the mouse pointer
  mischiefNotes: boolean; // drags in notes and memes
  mischiefTracks: boolean; // leaves footprints
  mischiefAgents: boolean; // brings a note when an agent needs you or finishes
  // Updates
  autoUpdate: boolean; // check GitHub Releases every few hours
  // Integration
  hooksEnabled: boolean; // our hooks are installed in ~/.claude/settings.json
}

export const PRESET_COLORS = [
  "#d97757", // terracotta
  "#e8a33d", // amber
  "#7fb069", // moss
  "#4fb3a9", // teal
  "#6a9fe0", // sky
  "#9b7fe0", // lavender
  "#e07fb0", // bubblegum
  "#8d8d99", // stone
];

export const DEFAULTS: Settings = {
  view: "dock",
  appearance: "system",
  dockPosition: "bottom-right",
  dockOffset: null,
  theme: "classic",
  colorMode: "auto",
  color: "#d97757",
  autoColors: [...PRESET_COLORS],
  scale: 3,
  hat: true,
  speed: 1,
  bubbleStyle: "pixel",
  bubbleSize: "M",
  bubbleAccent: "#d97757",
  bubbleDetail: true,
  zone: "right",
  idleMinutes: 5,
  showAllOpen: false,
  maxPets: 6,
  showSubagents: true,
  celebrate: true,
  mischief: false,
  mischiefTheme: "auto",
  mischiefLevel: "normal",
  mischiefCursor: true,
  mischiefNotes: true,
  mischiefTracks: true,
  mischiefAgents: true,
  autoUpdate: true,
  hooksEnabled: false,
};

/** Mirror of `updates::Status` in src-tauri/src/updates.rs. */
export interface UpdateStatus {
  current: string;
  state: "disabled" | "idle" | "checking" | "none" | "available" | "downloading" | "error";
  message: string | null;
  version: string | null;
  notes: string | null;
  progress: number | null;
  checkedAt: number | null;
}

/** Mirror of `HooksStatus` in src-tauri/src/main.rs. */
export interface HooksStatus {
  installed: boolean;
  listening: boolean;
  settingsPath: string;
  exePath: string;
  error: string | null;
}

export const isTauri = "__TAURI_INTERNALS__" in window;

// ---------------------------------------------------------------------------
// Appearance: sets <html data-theme="light|dark"> and keeps it in step with
// Windows when the setting is "system" (WebView2 follows the app theme).
// ---------------------------------------------------------------------------
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
let appearance: Appearance = "system";

export const resolvedTheme = (a: Appearance = appearance): "light" | "dark" => (a === "system" ? (darkQuery.matches ? "dark" : "light") : a);

export function applyAppearance(a: Appearance) {
  appearance = a;
  document.documentElement.dataset.theme = resolvedTheme(a);
}
darkQuery.addEventListener("change", () => applyAppearance(appearance));

/** The next value when cycling from the dock: system → light → dark → system. */
export const nextAppearance = (a: Appearance): Appearance => (a === "system" ? "light" : a === "light" ? "dark" : "system");
const LS_KEY = "pet-settings";

function merge(raw: unknown): Settings {
  if (!raw || typeof raw !== "object") return { ...DEFAULTS };
  return { ...DEFAULTS, ...(raw as Partial<Settings>) };
}

export async function loadSettings(): Promise<Settings> {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    return merge(await invoke("load_settings"));
  }
  try {
    return merge(JSON.parse(localStorage.getItem(LS_KEY) ?? "null"));
  } catch {
    return { ...DEFAULTS };
  }
}

export async function saveSettings(s: Settings) {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("save_settings", { settings: s });
  } else {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(s));
    } catch {
      /* private mode etc. */
    }
    window.dispatchEvent(new CustomEvent("pet-settings", { detail: s }));
  }
}

export async function onSettings(cb: (s: Settings) => void) {
  if (isTauri) {
    const { listen } = await import("@tauri-apps/api/event");
    await listen<Settings>("settings", (e) => cb(merge(e.payload)));
  } else {
    window.addEventListener("pet-settings", (e) => cb(merge((e as CustomEvent).detail)));
    window.addEventListener("storage", (e) => {
      if (e.key === LS_KEY) cb(merge(JSON.parse(e.newValue ?? "null")));
    });
  }
}
