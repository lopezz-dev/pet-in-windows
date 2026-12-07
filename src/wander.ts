// Where a pet walks next. Pure (the random source is passed in) so it can be
// tested outside the app.
//
// The old rule was "anywhere within ±range of home", which made pets take tiny
// twitchy steps (a target 3 px away), turn around constantly and pile up on
// top of each other. Now a target must be a real walk away, must keep some
// personal space from the other pets, and tends to keep the same direction.

export interface WanderInput {
  /** Current position. */
  x: number;
  /** Direction the pet faces now. */
  dir: 1 | -1;
  /** Centre of the pet's patch of taskbar. */
  home: number;
  /** How far from home it may roam. */
  range: number;
  /** Stage width. */
  width: number;
  /** Half the pet's width: targets keep it fully on screen. */
  half: number;
  /** Where the other pets are (and are heading). */
  others: number[];
  /** Minimum distance to keep from the other pets. */
  space: number;
}

/** Shortest walk worth taking, so pets never shuffle in place. */
export const minStep = (range: number) => Math.max(18, range * 0.4);

export function chooseTarget(p: WanderInput, rnd: () => number = Math.random): number {
  const lo = Math.max(p.half, p.home - p.range);
  const hi = Math.min(p.width - p.half, p.home + p.range);
  if (hi <= lo) return Math.max(p.half, Math.min(p.width - p.half, p.home));

  const step = Math.min(minStep(p.range), (hi - lo) / 2);
  const crowd = (c: number) => p.others.reduce((m, o) => Math.min(m, Math.abs(o - c)), Infinity);

  let best = p.x;
  let bestScore = -Infinity;
  for (let i = 0; i < 10; i++) {
    // 70 % of the time keep walking the way it faces: fewer U-turns.
    const forward = rnd() < 0.7 ? p.dir : -p.dir;
    const room = forward > 0 ? hi - p.x : p.x - lo;
    let c: number;
    if (room >= step) c = p.x + forward * (step + rnd() * (room - step));
    else c = lo + rnd() * (hi - lo); // cornered: anywhere in the patch
    c = Math.max(lo, Math.min(hi, c));

    const far = Math.abs(c - p.x) >= step;
    const free = crowd(c) >= p.space;
    if (far && free) return c;
    // Otherwise remember the least bad option.
    const score = (far ? 1 : 0) + Math.min(crowd(c), p.space) / p.space;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

/** A free spot near `from`, away from the cursor, for a pet that steps aside. */
export function stepAside(p: WanderInput & { cursor: number }, rnd: () => number = Math.random): number {
  const away = p.cursor >= p.x ? -1 : 1;
  const base = p.space * 2 + rnd() * p.space;
  let fallback = p.x;
  for (const dir of [away, -away]) {
    for (const k of [1, 1.6, 2.4]) {
      const c = p.x + dir * base * k;
      if (c < p.half || c > p.width - p.half) continue;
      if (fallback === p.x) fallback = c;
      if (p.others.every((o) => Math.abs(o - c) >= p.space)) return c;
    }
  }
  return fallback;
}
