// Where the dock sits and which way it grows. In the app this is decided by
// Rust (src-tauri/src/dock.rs: `anchor_for`, `place_rect`); this copy only
// simulates it in a plain browser (npm run dev), so keep both in sync.
import type { DockPosition } from "../settings";

export type Align = "start" | "center" | "end";
export interface Anchor {
  ax: Align;
  ay: Align;
  vertical: boolean;
  /** App only: shift of the dock inside its fixed window (dock.rs, `frame_rect`). */
  dx?: number;
  dy?: number;
}
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
type Point = { x: number; y: number } | null;

export const MARGIN = 12;

export function anchorFor(position: DockPosition, offset: Point, area: { w: number; h: number }): Anchor {
  switch (position) {
    case "bottom-left":
      return { ax: "start", ay: "end", vertical: false };
    case "top-center":
      return { ax: "center", ay: "start", vertical: false };
    case "left":
      return { ax: "start", ay: "center", vertical: true };
    case "right":
      return { ax: "end", ay: "center", vertical: true };
    case "custom":
      if (offset) return { ax: offset.x > area.w / 2 ? "end" : "start", ay: offset.y > area.h / 2 ? "end" : "start", vertical: false };
      return { ax: "end", ay: "end", vertical: false };
    default:
      return { ax: "end", ay: "end", vertical: false };
  }
}

/** Top-left of the window inside the work area. */
export function placeRect(position: DockPosition, offset: Point, area: { w: number; h: number }, size: { w: number; h: number }, pill: Rect) {
  const a = anchorFor(position, offset, area);
  let x: number;
  let y: number;
  if (position === "custom" && offset) {
    x = a.ax === "end" ? offset.x + pill.w / 2 - size.w : offset.x - pill.w / 2;
    y = a.ay === "end" ? offset.y + pill.h / 2 - size.h : offset.y - pill.h / 2;
  } else {
    x = a.ax === "start" ? MARGIN : a.ax === "end" ? area.w - MARGIN - size.w : (area.w - size.w) / 2;
    y = a.ay === "start" ? MARGIN : a.ay === "end" ? area.h - MARGIN - size.h : (area.h - size.h) / 2;
  }
  return { x: Math.max(0, Math.min(area.w - size.w, x)), y: Math.max(0, Math.min(area.h - size.h, y)) };
}
