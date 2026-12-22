/**
 * The game's rules: which rounds make up a game, where water ends up, and how a guess scores.
 * Nothing here touches the page, so pipeline/game.mjs uses the same code to pick and check the rounds.
 */
import { CLOSED, DEEPEST, type Atlas } from './data';
import { distance, type Flow, type Journey, type Pt } from './flow';

export type Level = 'easy' | 'normal' | 'hard';
export const PERFECT = 1000, ROUNDS = 5;

/** A body of water or river to aim for. `unit` is the watershed that stands for it, `L` that watershed's level. */
export interface Target { id: string; say: string; short: string; L: number; unit: string; but?: string[]; hint?: string }
export const TARGETS: Target[] = [
  { id: 'gulf', say: 'drains to the Gulf of Mexico', short: 'the Gulf of Mexico', L: 1, unit: 'Gulf of Mexico (Gulf of America)' },
  { id: 'atlantic', say: 'drains to the Atlantic Ocean', short: 'the Atlantic Ocean', L: 1, unit: 'Atlantic Ocean', hint: 'The Great Lakes count, because they empty into the Atlantic. The Gulf of Mexico doesn’t.' },
  { id: 'pacific', say: 'drains to the Pacific Ocean', short: 'the Pacific Ocean', L: 1, unit: 'Pacific Ocean' },
  { id: 'hudson-bay', say: 'drains to Hudson Bay', short: 'Hudson Bay', L: 1, unit: 'Hudson Bay' },
  { id: 'arctic', say: 'drains to the Arctic Ocean', short: 'the Arctic Ocean', L: 1, unit: 'Arctic Ocean' },
  { id: 'closed', say: 'never reaches the sea', short: 'a place with no way out', L: 1, unit: 'No outlet to the sea', hint: 'Its rivers end in salty lakes or dry up in the desert.' },
  { id: 'lakes', say: 'drains into the Great Lakes', short: 'the Great Lakes', L: 2, unit: 'Great Lakes and St. Lawrence River', but: ['St. Lawrence River', 'Ottawa River', 'Saguenay River'] },
  { id: 'mississippi', say: 'drains to the Mississippi River', short: 'the Mississippi River', L: 2, unit: 'Mississippi River' },
  { id: 'colorado', say: 'drains to the Colorado River', short: 'the Colorado River', L: 2, unit: 'Colorado River' },
  { id: 'columbia', say: 'drains to the Columbia River', short: 'the Columbia River', L: 2, unit: 'Columbia River' },
  { id: 'rio-grande', say: 'drains to the Rio Grande', short: 'the Rio Grande', L: 2, unit: 'Rio Grande' },
  { id: 'chesapeake', say: 'drains to Chesapeake Bay', short: 'Chesapeake Bay', L: 2, unit: 'Chesapeake Bay' },
  { id: 'missouri', say: 'drains to the Missouri River', short: 'the Missouri River', L: 3, unit: 'Missouri River' },
  { id: 'ohio', say: 'drains to the Ohio River', short: 'the Ohio River', L: 3, unit: 'Ohio River' },
];
export const target = (id: string) => TARGETS.find((t) => t.id === id)!;

export interface Pin { name: string; state: string; pt: Pt; h: number }
export interface Mark { id: string; name: string; pt: Pt; h: number }
export interface EdgeRound { state: string; target: string; scale: number }
export interface PassRound { yes: string; no: string[] }
/** Written by pipeline/game.mjs. Divides are flat runs of [x, y] in 1/1000 degree, each with a bit per target it bounds and the river systems on its two sides. */
export interface Bank { pins: { group: string; weight: number; list: Pin[] }[]; edge: EdgeRound[]; pass: PassRound[]; marks: Mark[]; systems: string[]; divides: { bits: number; sides: [number, number]; p: number[] }[] }
export type Round = { kind: 'splash'; pin: Pin } | ({ kind: 'edge' } & EdgeRound) | ({ kind: 'pass' } & PassRound);

// ------------------------------------------------------------ choosing rounds
/** Small seeded generator using whole numbers only, so a seed gives the same game in every browser. */
export function dice(seed: string) {
  let a = 2166136261; for (let i = 0; i < seed.length; i++) a = Math.imul(a ^ seed.charCodeAt(i), 16777619);
  return (n: number) => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
}
/** Five rounds: every mode at least once, two of them twice, never the same state, river mouth or clue again. */
export function deal(bank: Bank, seed: string): Round[] {
  const roll = dice(seed), states = new Set<string>(), aims = new Set<string>(), groups = new Set<string>(), clues = new Set<string>();
  const total = bank.pins.reduce((a, g) => a + g.weight, 0), places = [...new Set(bank.pass.map((p) => p.yes))];
  const splash = (): Round => { for (;;) { let k = roll(total); const g = bank.pins.find((x) => (k -= x.weight) < 0)!; if (groups.has(g.group)) continue; groups.add(g.group); return { kind: 'splash', pin: g.list[roll(g.list.length)] }; } };
  const edge = (): Round => { for (;;) { const e = bank.edge[roll(bank.edge.length)]; if (states.has(e.state) || aims.has(e.target)) continue; states.add(e.state); aims.add(e.target); return { kind: 'edge', ...e }; } };
  const pass = (hard: boolean): Round => { for (;;) { const yes = places[roll(places.length)], list = bank.pass.filter((p) => p.yes === yes && (!hard || p.no.length)); if (clues.has(yes) || !list.length) continue; clues.add(yes); return { kind: 'pass', ...list[roll(list.length)] }; } };
  return [splash(), pass(false), edge(), roll(2) ? splash() : pass(true), edge()];
}

// ------------------------------------------------------------ where water goes
export class Judge {
  private lines?: Bank['divides'];
  constructor(readonly atlas: Atlas, readonly flow: Flow, readonly bank?: Bank) { this.lines = bank?.divides; }
  private unit(h: number, L: number) { return this.atlas.name(this.atlas.ancestor({ L: DEEPEST, i: h }, L)); }
  /** The last watershed on the way down, and what happens there. */
  bottom(h: number) { let c = h; while (this.flow.to[c] >= 0) c = this.flow.to[c]; return { last: c, end: this.flow.to[c] }; }
  /** A hollow inside a larger basin whose water never joins it. Too fine a point to lose a round over. */
  pocket(h: number) { return this.bottom(h).end === CLOSED && !/^No outlet/.test(this.unit(h, 1)); }
  /**
   * The river system the water ends up in. Follows the water, because a few units are filed under a basin they don't drain to.
   * The water has left a system once a good part of that system leaves with it; what lies beyond is open coast, often filed
   * under a neighbour.
   */
  system(h: number) {
    let c = h;
    for (; this.flow.to[c] >= 0; c = this.flow.to[c]) {
      const u = this.atlas.ancestor({ L: DEEPEST, i: c }, 2), next = this.atlas.ancestor({ L: DEEPEST, i: this.flow.to[c] }, 2);
      if (u.i !== next.i && this.atlas.upstreamKm2({ L: DEEPEST, i: c }) > this.atlas.km2(u) * 0.05) return this.atlas.name(u);
    }
    return this.unit(this.flow.to[c] === CLOSED ? h : c, 2);
  }
  reaches(h: number, t: Target): boolean {
    const { last, end } = this.bottom(h);
    if (t.id === 'closed') return end === CLOSED;
    if (t.L === 1) return (end === CLOSED ? this.unit(h, 1) /* a pocket counts with the basin around it */ : this.atlas.ocean(last)) === t.unit;
    if (t.L === 2) return this.system(h) === t.unit && !t.but?.includes(this.unit(h, 3));
    for (let c = h; c >= 0; c = this.flow.to[c]) if (this.unit(c, t.L) === t.unit) return true;
    return false;
  }
  passes(h: number, m: Mark) { for (let c = h; c >= 0; c = this.flow.to[c]) if (c === m.h) return true; return false; }
  mark(id: string) { return this.bank!.marks.find((m) => m.id === id)!; }
  /** Every subwatershed that answers a "passes this, not that" round. */
  answers(r: PassRound): Int32Array {
    const out = new Set(this.flow.upstream(this.mark(r.yes).h));
    for (const n of r.no) for (const h of this.flow.upstream(this.mark(n).h)) out.delete(h);
    return Int32Array.from([...out].filter((h) => !this.pocket(h)));
  }

  /** Closest point on the edge of a target's drainage area, in km, and which river systems meet there. */
  divide(p: Pt, t: Target): { km: number; at: Pt; sides: [string, string] } {
    const bit = 1 << TARGETS.indexOf(t), kx = Math.cos((p[1] * Math.PI) / 180), px = p[0] * 1000, py = p[1] * 1000; let best = Infinity, at: Pt = p, sides: [number, number] = [0, 0];
    for (const l of this.lines!) {
      if (!(l.bits & bit)) continue;
      for (let i = 2; i < l.p.length; i += 2) {
        const ax = (l.p[i - 2] - px) * kx, ay = l.p[i - 1] - py, dx = (l.p[i] - px) * kx - ax, dy = l.p[i + 1] - py - ay, n = dx * dx + dy * dy, f = n ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / n)) : 0, x = ax + f * dx, y = ay + f * dy, d = x * x + y * y;
        if (d < best) { best = d; at = [p[0] + x / kx / 1000, p[1] + y / 1000]; sides = l.sides; }
      }
    }
    return { km: distance(p, at), at, sides: [this.bank!.systems[sides[0]], this.bank!.systems[sides[1]]] };
  }
  /** Every line that bounds a target, for drawing. */
  outline(t: Target): Pt[][] { const bit = 1 << TARGETS.indexOf(t); return this.lines!.filter((l) => l.bits & bit).map((l) => { const o: Pt[] = []; for (let i = 0; i < l.p.length; i += 2) o.push([l.p[i] / 1000, l.p[i + 1] / 1000]); return o; }); }

  /** The whole trip, carried on to the sea where the last mapped point falls short of it. */
  journey(h: number, start?: Pt): Journey & { shore: Pt[]; dry: boolean } {
    const j = this.flow.trace(h, start, (x) => this.atlas.official({ L: DEEPEST, i: x })), dry = j.end === CLOSED, sys = this.system(h), tail = j.path[j.path.length - 1];
    const more = dry || !tail ? undefined : BEYOND.find((b) => b.system === sys);
    if (!more) return { ...j, shore: tail ? [tail] : [], dry };
    let km = 0, at = tail; for (const p of more.path) { km += distance(at, p); at = p; }
    const legs = j.legs.map((l) => ({ ...l })), last = legs[legs.length - 1]; if (more.name && km) legs.push({ name: more.name, km }); else if (last) last.km += km;
    return { ...j, path: [...j.path, ...more.path], km: j.km + km, legs, shore: more.shore ?? [at], dry };
  }
}

/** What the data leaves out: short last stretches, and `shore`, the spots that count as the mouth of a wide estuary. */
const BEYOND: { system: string; name?: string; path: Pt[]; shore?: Pt[] }[] = [
  { system: 'Great Lakes and St. Lawrence River', path: [], shore: [[-71.2, 46.82], [-70.3, 47.5], [-69.5, 48.15], [-68.2, 48.75], [-66.5, 49.3], [-65.3, 49.4], [-64.5, 49.5], [-62, 48.5]] },
  { system: 'Colorado River', path: [[-115.05, 32.2], [-114.8, 31.8]] },
  { system: 'Sacramento-San Joaquin and San Francisco Bay', name: 'San Francisco Bay', path: [[-122.25, 38.05], [-122.42, 37.9], [-122.5, 37.81]] },
];

// ------------------------------------------------------------ scoring
const share = (km: number, free: number, scale: number) => Math.exp(-Math.max(0, km - free) / scale);
/** Splashdown: how far from the real river mouth. */
export const splashScore = (km: number) => Math.round(PERFECT * share(km, 50, 450));
/** On the Edge: how close to the divide, once on the right side of it. The scale follows the size of the area. */
export const edgeScore = (km: number, scale: number) => Math.round(200 + (PERFECT - 200) * share(km, 2, scale));
/** Passing Through: full marks inside the answer, up to half for a near miss. */
export const passScore = (km: number) => (km <= 0 ? PERFECT : Math.round(PERFECT * 0.5 * share(km, 0, 150)));

/** Is a point inside a state's outline? */
export function within(p: Pt, polys: number[][][][]) {
  let c = false;
  for (const poly of polys) for (const r of poly) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i][1] > p[1] !== r[j][1] > p[1] && p[0] < ((r[j][0] - r[i][0]) * (p[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
  return c;
}
