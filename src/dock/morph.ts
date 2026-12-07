// Updates the DOM in place instead of replacing it with innerHTML.
//
// The dock re-renders every time the backend sends the agent list (about once
// a second). Replacing the whole subtree threw away the button under the mouse
// between pointerdown and pointerup, so the click never fired; it also reset
// :hover, focus and running CSS transitions. Here nodes that are still there
// stay the same objects: only their attributes, text and children change.

/** Rows and notices carry an identity: a different key means a different node. */
const keyOf = (n: Node) =>
  n instanceof Element ? (n.getAttribute("data-row") ?? n.getAttribute("data-notice") ?? n.getAttribute("data-head") ?? n.getAttribute("data-key")) : null;

function sameKind(a: Node, b: Node) {
  return a.nodeType === b.nodeType && a.nodeName === b.nodeName && keyOf(a) === keyOf(b);
}

function patchAttributes(from: Element, to: Element) {
  // A canvas's backing size is managed by the drawing loop (it depends on the
  // DPI); writing it back would clear the canvas and make it blink.
  const keep = from instanceof HTMLCanvasElement ? new Set(["width", "height"]) : null;
  for (const { name } of [...from.attributes]) {
    if (!to.hasAttribute(name) && !keep?.has(name)) from.removeAttribute(name);
  }
  for (const { name, value } of [...to.attributes]) {
    if (keep?.has(name)) continue;
    if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  }
}

function patch(from: Node, to: Node) {
  if (from.nodeType === Node.TEXT_NODE || from.nodeType === Node.COMMENT_NODE) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
    return;
  }
  if (from instanceof Element && to instanceof Element) {
    patchAttributes(from, to);
    patchChildren(from, to);
  }
}

function patchChildren(from: Node, to: Node) {
  const next = [...to.childNodes];
  // Reuse keyed nodes even when they moved (rows are sorted by priority).
  const keyed = new Map<string, Node>();
  for (const c of from.childNodes) {
    const k = keyOf(c);
    if (k) keyed.set(`${c.nodeName}|${k}`, c);
  }
  for (let i = 0; i < next.length; i++) {
    const want = next[i];
    const k = keyOf(want);
    let have: Node | null = from.childNodes[i] ?? null;
    if (k) {
      const found = keyed.get(`${want.nodeName}|${k}`);
      if (found && found !== have) {
        from.insertBefore(found, have);
        have = found;
      }
    }
    if (have && sameKind(have, want)) {
      patch(have, want);
    } else if (have) {
      from.replaceChild(want, have);
    } else {
      from.appendChild(want);
    }
  }
  while (from.childNodes.length > next.length) from.removeChild(from.lastChild!);
}

/** Makes `root`'s children match `html`, reusing the existing nodes. */
export function morph(root: Element, html: string) {
  const t = document.createElement("template");
  t.innerHTML = html;
  patchChildren(root, t.content);
}
