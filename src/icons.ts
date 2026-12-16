// Lucide icons as SVG strings, for templates built with strings (dock) and for
// filling placeholders (Settings). Only the icons imported here end up in the
// bundle.
import { MessagesSquare, PanelBottom, Palette, PawPrint, Pin, Settings, Sparkles, SquareTerminal, Sun, Moon, SunMoon, X, createElement, type IconNode } from "lucide";

export const ICONS = {
  dock: PanelBottom,
  characters: Palette,
  conversations: MessagesSquare,
  pets: PawPrint,
  mischief: Sparkles,
  settings: Settings,
  general: Settings,
  pin: Pin,
  open: SquareTerminal,
  system: SunMoon,
  light: Sun,
  dark: Moon,
  close: X,
} satisfies Record<string, IconNode>;
export type IconName = keyof typeof ICONS;

const cache = new Map<string, string>();

/** `<svg>` markup for an icon; decorative (aria-hidden), sized in CSS px. */
export function icon(name: IconName, size = 16, stroke = 1.75): string {
  const key = `${name}|${size}|${stroke}`;
  let svg = cache.get(key);
  if (!svg) {
    const el = createElement(ICONS[name], { width: size, height: size, "stroke-width": stroke, "aria-hidden": "true", focusable: "false" });
    svg = el.outerHTML;
    cache.set(key, svg);
  }
  return svg;
}
