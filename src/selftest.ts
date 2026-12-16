// A tiny in-page test runner for development: open a page with `?test`
// (e.g. http://localhost:1420/desk.html?test) and its scripted checks run
// against the real page, one after another, with the results in a panel.
// Each check drives the page the way a person would (pointer events, clicks)
// or through its dev hooks, then asserts on what happened.

type Check = { name: string; fn: () => Promise<void> | void };
const checks: Check[] = [];

export function test(name: string, fn: Check["fn"]) {
  checks.push({ name, fn });
}

export function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until `cond()` holds (or fails after `ms`). */
export async function until(cond: () => unknown, ms: number, what: string) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (cond()) return;
    await sleep(50);
  }
  throw new Error(`no pasó en ${ms / 1000} s: ${what}`);
}

/** A real-looking pointer event on `el` at page coordinates. */
export function pointer(el: Element, type: string, x: number, y: number, extra: PointerEventInit = {}) {
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 7, pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1, isPrimary: true, ...extra }));
}

export interface Result {
  name: string;
  ok: boolean;
  ms: number;
  error?: string;
}

// The pages animate on requestAnimationFrame, which the browser pauses while
// the page is hidden (a background tab, a collapsed panel): the pet would
// stand still and every timed check fail. Count frames to tell that apart.
let frames = 0;
const tick = () => {
  frames++;
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);

/** Waits until the page is on screen and painting. */
async function painting(show: (msg: string) => void) {
  for (;;) {
    const f0 = frames;
    await sleep(250);
    if (!document.hidden && frames - f0 >= 5) return;
    show("Esperando a que la página se vea (oculta, el navegador para las animaciones)…");
  }
}

export async function run(title: string) {
  const panel = document.createElement("div");
  panel.id = "selftest";
  Object.assign(panel.style, {
    position: "fixed",
    left: "8px",
    top: "8px",
    zIndex: "99999",
    width: "360px",
    maxHeight: "calc(100vh - 16px)",
    overflow: "auto",
    background: "rgba(14,14,20,.94)",
    color: "#e8e8ee",
    font: "12px/1.45 'Segoe UI', sans-serif",
    border: "1px solid #3a3a48",
    borderRadius: "6px",
    padding: "10px 12px",
    pointerEvents: "none",
  } satisfies Partial<CSSStyleDeclaration>);
  document.body.appendChild(panel);
  const results: Result[] = [];
  const paint = (running?: string) => {
    const ok = results.filter((r) => r.ok).length;
    const head = `<div style="font-weight:600;margin-bottom:6px">${title} · ${ok}/${checks.length}${running ? "" : results.every((r) => r.ok) ? " · <span style='color:#4ade80'>todo OK</span>" : " · <span style='color:#ff5a5f'>con fallos</span>"}</div>`;
    const rows = results
      .map((r) => `<div><span style="color:${r.ok ? "#4ade80" : "#ff5a5f"}">${r.ok ? "✓" : "✗"}</span> ${r.name} <span style="color:#8d8d99">${(r.ms / 1000).toFixed(1)} s</span>${r.error ? `<div style="color:#ff9a9e;margin-left:14px">${r.error}</div>` : ""}</div>`)
      .join("");
    panel.innerHTML = head + rows + (running ? `<div style="color:#f5c542">… ${running}</div>` : "");
  };
  for (const c of checks) {
    await painting(paint);
    paint(c.name);
    const t0 = performance.now();
    const f0 = frames;
    try {
      await c.fn();
      results.push({ name: c.name, ok: true, ms: performance.now() - t0 });
    } catch (e) {
      const ms = performance.now() - t0;
      // Far fewer frames than the time allows: the page was hidden mid-check.
      const stalled = ms > 500 && frames - f0 < ms / 100 ? " (la página dejó de pintarse: ¿pestaña oculta?)" : "";
      results.push({ name: c.name, ok: false, ms, error: String((e as Error).message ?? e) + stalled });
    }
  }
  paint();
  Object.assign(window, { __testResults: results });
  console.log(`[selftest] ${title}: ${results.filter((r) => r.ok).length}/${results.length}`);
  return results;
}
