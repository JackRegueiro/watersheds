/** Follows water downstream to the sea, and finds everything upstream of a point. */
import { load, loadJson } from './data';

const Q = 1e4;
export type Pt = [number, number];
export interface Leg { name: string; km: number }
export interface Journey { path: Pt[]; stops: number[]; legs: Leg[]; km: number; end: number; last: number }

const rad = Math.PI / 180;
export const distance = (a: Pt, b: Pt) => { const s = Math.sin(((b[1] - a[1]) * rad) / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(((b[0] - a[0]) * rad) / 2) ** 2; return 12742 * Math.asin(Math.min(1, Math.sqrt(s))); };

/**
 * What people call the river a subwatershed sits on. USGS names a unit on a big river "Side Creek-Big River", so it is the last part.
 * The river table only knows the name at the mouth, which would call the whole Allegheny "Ohio River".
 */
export const localName = (unit: string) => (unit.split('-').pop() ?? '').replace(/^(Upper|Middle|Lower|Headwaters|Outlet|Mouth of|Frontal) +(?!Fork|Branch|Prong)(?=.* )/i, '').replace(/^((North|South|Middle|Main) )?Channel (?=.* River$)/, '').replace(/^(Lake )?Saint (?=Lawrence|Clair)/, '$1St. ').trim();
export const FLOWS = /^(Rivière|Ruisseau|Fleuve|Petite rivière|Grande rivière) |(River|Creek|Bayou|Canal|Wash|Fork|Branch|Channel|Slough|Run|Brook|Rio .+|Rio Grande)$/;

interface RiverTable { name: string[]; to: number[]; join: number[]; n: number[]; start: number[] }

export class Flow {
  private constructor(
    readonly to: Int32Array, private snap: Int32Array, private ox: Int32Array, private oy: Int32Array,
    private rivers: RiverTable, private base: Int32Array, private x: Int32Array, private y: Int32Array,
  ) {}
  private heads?: Int32Array; private links?: Int32Array;

  static async open() {
    const [flow, meta, bin] = await Promise.all([load('flow.bin'), loadJson<RiverTable>('rivers.json'), load('rivers.bin')]);
    const f = new Int32Array(flow), n = f.length / 4, d = new Int16Array(bin), total = meta.n.reduce((a, b) => a + b, 0);
    const base = new Int32Array(meta.n.length + 1), x = new Int32Array(total), y = new Int32Array(total);
    for (let r = 0, k = 0, j = 0; r < meta.n.length; r++) {
      base[r] = k; let px = (x[k] = meta.start[r * 2]), py = (y[k] = meta.start[r * 2 + 1]); k++;
      for (let i = 1; i < meta.n[r]; i++, k++, j += 2) { px = x[k] = px + d[j]; py = y[k] = py + d[j + 1]; }
      base[r + 1] = k;
    }
    return new Flow(f.subarray(0, n), f.subarray(n, 2 * n), f.subarray(2 * n, 3 * n), f.subarray(3 * n), meta, base, x, y);
  }

  private at(v: number): Pt { return [this.x[v] / Q - 180, this.y[v] / Q - 90]; }
  private riverOf(v: number) { let a = 0, b = this.base.length - 1; while (b - a > 1) { const m = (a + b) >> 1; if (this.base[m] <= v) a = m; else b = m; } return a; }
  outlet(h: number): Pt { return this.snap[h] >= 0 ? this.at(this.snap[h]) : [this.ox[h] / Q - 180, this.oy[h] / Q - 90]; }

  /** River vertices from one outlet to the next, following confluences; null if the rivers don't connect. */
  private along(from: number, dest: number): { v: number[]; r: number[] } | null {
    let r = this.riverOf(from), i = from; const goal = this.riverOf(dest), v: number[] = [], rs: number[] = [];
    for (let hops = 0; hops < 60; hops++) {
      if (r === goal) { if (dest < i) return null; for (; i <= dest; i++) { v.push(i); rs.push(r); } return { v, r: rs }; }
      for (; i < this.base[r + 1]; i++) { v.push(i); rs.push(r); }
      const next = this.rivers.to[r]; if (next < 0) return null;
      i = this.base[next] + this.rivers.join[r]; r = next;
    }
    return null;
  }

  /** Does river a flow into river b, directly or through others? */
  private feeds(a: number, b: number) { for (let r = this.rivers.to[a], n = 0; r >= 0 && n < 120; r = this.rivers.to[r], n++) if (r === b) return true; return false; }

  /** Trace from a HUC12, starting at an exact spot if one is given. nameOf supplies HUC12 names, which say what each stretch is called locally. */
  trace(h: number, start: Pt | undefined, nameOf: (h: number) => string): Journey {
    const path: Pt[] = [], river: number[] = [], stop: number[] = [], stops = [h];
    const push = (p: Pt, r: number, at = stops.length - 1) => { const q = path[path.length - 1]; if (!q || q[0] !== p[0] || q[1] !== p[1]) { path.push(p); river.push(r); stop.push(at); } };
    if (start) push(start, -1);
    push(this.outlet(h), this.snap[h] >= 0 ? this.riverOf(this.snap[h]) : -1);
    let c = h, on = this.snap[h], loose: [Pt, number][] = []; // loose: outlets with no matching river, used only if the rivers can't bridge them
    while (this.to[c] >= 0 && stops.length < 6000) {
      const n = this.to[c], s = this.snap[n]; stops.push(n); c = n;
      if (s < 0) { loose.push([this.outlet(n), stops.length - 1]); continue; }
      if (s === on) continue;
      const leg = on >= 0 ? this.along(on, s) : null;
      let km = 0; if (leg) for (let i = 1; i < leg.v.length; i++) km += distance(this.at(leg.v[i - 1]), this.at(leg.v[i]));
      if (leg && km <= 40 + 5 * distance(this.at(on), this.at(s))) {
        const from = stop[stop.length - 1], span = stops.length - 1 - from; // share the stretch out between the units it crosses
        let at = 0; leg.v.forEach((v, i) => { if (i) at += distance(this.at(leg.v[i - 1]), this.at(v)); push(this.at(v), leg.r[i], from + Math.ceil((km ? at / km : 1) * span)); });
      } else if (on >= 0 && (this.riverOf(on) === this.riverOf(s) || this.feeds(this.riverOf(s), this.riverOf(on)))) continue; // a point behind us, or on a side stream
      else { loose.forEach(([p, at]) => push(p, -1, at)); push(this.at(s), this.riverOf(s)); }
      on = s; loose = [];
    }
    if (this.to[c] !== -1 || on < 0) loose.forEach(([p, at]) => push(p, -1, at));
    if (on >= 0 && this.to[c] === -1) { // run the last river out to its mouth
      let r = this.riverOf(on); for (let v = on + 1; v < this.base[r + 1]; v++) push(this.at(v), r);
      for (let n = this.rivers.to[r], hops = 0; n >= 0 && hops < 60; hops++) { for (let v = this.base[n] + this.rivers.join[r]; v < this.base[n + 1]; v++) push(this.at(v), n); r = n; n = this.rivers.to[r]; }
    }

    const local = stops.map((s) => localName(nameOf(s)));
    const uses = new Map<string, number>(); local.forEach((n) => uses.set(n, (uses.get(n) ?? 0) + 1));
    const trusted = local.map((n, i) => (/^Lake |Lake$/.test(n) ? (/^Lake /.test(n) || uses.get(n)! >= 2 || i === local.length - 1 ? n : '') : FLOWS.test(n) && uses.get(n)! >= 3 ? n : ''));
    // A river's name at its mouth is a fair guess higher up, unless this trip shows the same river going by another name.
    const alias = new Map<number, string>();
    river.forEach((r, i) => { const t = trusted[stop[i]]; if (r >= 0 && t && !alias.has(r) && !/^Lake |Lake$/.test(t)) alias.set(r, t); });
    const mouth = (r: number) => { const n = this.rivers.name[r]; return uses.has(n) ? n : alias.get(r) ?? n; };
    let raw: { name: string; km: number }[] = [], km = 0;
    for (let i = 1; i < path.length; i++) {
      const d = distance(path[i - 1], path[i]), r = river[i]; km += d;
      const name = trusted[stop[i]] || (raw.length && uses.get(raw[raw.length - 1].name)! >= 3 ? raw[raw.length - 1].name : r >= 0 ? mouth(r) : ''), last = raw[raw.length - 1];
      if (last && (!name || last.name === name)) last.km += d; else raw.push({ name, km: d });
    }
    // Fold blips into their surroundings, so A 200, B 3, A 90 reads as A 293.
    for (let again = true; again;) {
      again = false;
      for (let i = 0; i < raw.length; i++) {
        const l = raw[i], a = raw[i - 1], b = raw[i + 1];
        if (a && b && a.name === b.name && l.km < Math.max(12, (a.km + b.km) * 0.12)) { a.km += l.km + b.km; raw.splice(i, 2); again = true; break; }
        if ((l.km < 1.5 || !l.name) && raw.length > 1) { (b ?? a).km += l.km; raw.splice(i, 1); again = true; break; }
        if (a && a.name === l.name) { a.km += l.km; raw.splice(i, 1); again = true; break; }
      }
    }
    raw = raw.filter((l) => l.name);
    return { path, stops, legs: raw, km, end: this.to[c], last: c };
  }

  /** Every HUC12 whose water passes through h, including h. */
  upstream(h: number): Int32Array {
    if (!this.heads) {
      const n = this.to.length; this.heads = new Int32Array(n + 1); this.links = new Int32Array(n);
      for (const t of this.to) if (t >= 0) this.heads[t + 1]++;
      for (let i = 0; i < n; i++) this.heads[i + 1] += this.heads[i];
      const at = this.heads.slice(); this.to.forEach((t, i) => { if (t >= 0) this.links![at[t]++] = i; });
    }
    const out = [h]; for (let k = 0; k < out.length; k++) for (let i = this.heads[out[k]]; i < this.heads[out[k] + 1]; i++) out.push(this.links![i]);
    return Int32Array.from(out);
  }
}
