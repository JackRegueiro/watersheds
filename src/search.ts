import { Atlas, LEVELS, slugify, type Ref } from './data';

export interface Hit { title: string; kind: string; context: string; ref: Ref; town?: number }

/** Ignore accents, dots and hyphens, and treat Saint/St., Mount/Mt. and Fort/Ft. as the same word. */
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f.'\u2019]/g, '').toLowerCase().replace(/[-\u2013/\s]+/g, ' ').replace(/\bsaint\b/g, 'st').replace(/\bmount\b/g, 'mt').replace(/\bfort\b/g, 'ft');
/** Names that changed officially still find each other. */
const SWAPS: [RegExp, string][] = [[/lake ontario/, 'lake america'], [/gulf of america/, 'gulf of mexico']];

export class Search {
  private folded = new Map<number, string[]>();
  private towns?: string[];
  constructor(private atlas: Atlas) {}

  private list(L: number) { let l = this.folded.get(L); if (!l && this.atlas.has(L)) this.folded.set(L, (l = this.atlas.names(L).map(fold))); return l ?? []; }

  find(query: string, limit = 24): Hit[] {
    const q = fold(query.trim()); if (q.length < 2) return [];
    const digits = q.replace(/^huc[\s-]*/, '');
    const ca = q.match(/^(0[1-9]|1[01])([a-z])([a-z])?$/); // a Canadian drainage area, such as 05BH
    if (ca) { const n = (c: string) => String(c.charCodeAt(0) - 96).padStart(2, '0'), r = this.atlas.fromSlug(`30${ca[1]}${n(ca[2])}${ca[3] ? n(ca[3]) : ''}`); if (r) return [this.hit(r)]; }
    if (/^\d{6,12}$/.test(digits)) { const r = this.atlas.fromSlug(digits); if (r) return [this.hit(r)]; }
    if (/^\d{4,5}$/.test(digits)) { const out: Hit[] = []; for (let i = 0; i < this.atlas.count(5); i++) if (this.atlas.code({ L: 5, i })?.startsWith(digits)) out.push(this.hit({ L: 5, i })); return out; }
    const qs = [q, ...SWAPS.filter(([re]) => re.test(q)).map(([re, s]) => q.replace(re, s))], found: { s: number; hit: () => Hit; key: string }[] = [];
    const score = (n: string) => { let best = -1; for (const w of qs) { const i = n.indexOf(w); if (i < 0) continue; const edge = i === 0 || /[^a-z0-9]/.test(n[i - 1]); best = Math.max(best, n === w || n.startsWith(`${w} (`) || n.endsWith(`(${w})`) ? 100 : n === `${w} river` ? 98 : i === 0 ? 70 : edge ? 45 : w.length > 3 ? 12 : -1); } return best; };
    for (let L = 1; L <= 8; L++) this.list(L).forEach((n, i) => {
      const s = score(n); if (s < 0) return; const r = { L, i };
      found.push({ s: s + (9 - L) * 3 + Math.log10(this.atlas.km2(r) + 1) * 2 - n.length * 0.15, hit: () => this.hit(r), key: L <= 4 ? `w${this.atlas.widest(r).L}-${this.atlas.widest(r).i}` : `${L}-${i}` });
    });
    this.towns ??= this.atlas.towns.length ? this.atlas.towns.map((t) => fold(`${t.name}, ${t.state}`)) : undefined;
    const tq = q.replace(/\s*,\s*/, ', '); // "Pittsburgh,PA" and "Pittsburgh PA" both work
    const alt = tq.replace(/ ([a-z]{2})$/, ', $1');
    this.towns?.forEach((n, i) => { const t = this.atlas.towns[i], at = n.startsWith(tq) || n.startsWith(alt); if (!at) return; const exact = n.split(',')[0] === q || n === tq || n === alt;
      found.push({ s: (exact ? 96 : 48) + Math.log10(t.pop + 1) * 4.5, key: `t${i}`, hit: () => ({ title: `${t.name}, ${t.state}`, kind: 'Town', context: this.atlas.has(8) ? this.atlas.name(this.atlas.ancestor({ L: 8, i: t.h }, 4)) : '', ref: { L: 8, i: t.h }, town: i }) }); });
    const seen = new Set<string>(), out: Hit[] = [];
    for (const f of found.sort((a, b) => b.s - a.s)) { if (seen.has(f.key)) continue; seen.add(f.key); out.push(f.hit()); if (out.length >= limit) break; }
    return out;
  }
  private hit(r0: Ref): Hit {
    const r = this.atlas.widest(r0), up = r.L > 1 ? this.atlas.parent(r)! : null;
    let c = up; while (c && c.L > 1 && slugify(this.atlas.name(c)) === slugify(this.atlas.name(r))) c = this.atlas.parent(c);
    return { title: this.atlas.name(r), kind: LEVELS[r.L]!.one, context: c ? this.atlas.name(c) : '', ref: r };
  }
}
