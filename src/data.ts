/** Loads the watershed tables and answers questions about nesting, names and drainage. */

export const LEVELS = [
  null,
  { one: 'Ocean', many: 'Oceans', hint: 'where the water ends up' },
  { one: 'River system', many: 'River systems', hint: 'everything one great river collects' },
  { one: 'Major river', many: 'Major rivers', hint: 'the largest branches' },
  { one: 'Tributary', many: 'Tributaries', hint: 'rivers that feed them' },
  { one: 'Basin', many: 'Basins', hint: 'USGS 6-digit units, or Canadian sub-drainage areas' },
  { one: 'Subbasin', many: 'Subbasins', hint: 'USGS 8-digit units, or Canadian sub-sub-drainage areas' },
  { one: 'Watershed', many: 'Watersheds', hint: 'USGS 10-digit units and similar' },
  { one: 'Subwatershed', many: 'Subwatersheds', hint: 'USGS 12-digit units and similar' },
] as const;
export const DEEPEST = 8;

/** Where a drainage link leads when it is not another watershed. */
export const SEA = -1, CLOSED = -2, MEXICO = -4;

interface RawTable {
  name: string[]; code: string | string[] | null; note: string[] | null; kids: number[] | null;
  km2: number[]; up: number[]; to: number[]; into: Record<number, string>; outlet: number[] | null; c: number[]; states: number[]; pt: number[]; box: number[];
}
interface Table extends RawTable { count: number; parent: Int32Array; first: Int32Array }

export interface Ref { L: number; i: number }
/** Everyday names for finding your way around. Rivers are flat runs of [x, y] in 1/1000 degree, in three versions (b) from far to near; `metro` is how big a landmark each of the largest towns is; `broad` places the names of levels 1 to 3 clear of states and cities; `wrong` lists names the tiles would misplace. */
export interface Labels { states: { n: string; a: string; p: [number, number]; full: number; brief: number }[]; nations: { n: string; p: [number, number] }[]; seas: { n: string; p: [number, number]; z: number }[]; lakes: { n: string; p: [number, number]; z: number }[]; rivers: { n: string; q: number; b: number; p: number[] }[]; metro: number[]; broad: { n: string; l: number; a: number; p: [number, number] }[]; wrong: string[] }
export interface Town { name: string; state: string; pt: [number, number]; pop: number; h: number }

const base = import.meta.env.BASE_URL;
export async function load(name: string): Promise<ArrayBuffer> {
  const res = await fetch(`${base}data/${name}.gz`);
  if (!res.ok) throw new Error(`Could not load ${name} (${res.status})`);
  const buf = await res.arrayBuffer(), head = new Uint8Array(buf, 0, 2);
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buf; // the server already unpacked it
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
export const loadJson = async <T>(name: string) => JSON.parse(new TextDecoder().decode(await load(name))) as T;

export class Atlas {
  private t: Table[] = [];
  private stateSets: string[][] = [];
  towns: Town[] = [];

  static async open() {
    const a = new Atlas(), raw = await loadJson<{ levels: RawTable[]; states: string[] }>('core.json');
    a.stateSets = raw.states.map((s) => (s ? s.split(' ') : []));
    raw.levels.forEach((r, k) => a.add(k + 1, r));
    return a;
  }
  async openFine() {
    const { levels } = await loadJson<{ levels: RawTable[] }>('fine.json');
    this.add(7, levels[0]); this.add(8, levels[1]);
  }
  async openTowns() {
    const t = await loadJson<{ name: string[]; state: string; pt: number[]; pop: number[]; h: number[] }>('towns.json'), st = t.state.split(' ');
    this.towns = t.name.map((name, i) => ({ name, state: st[i], pt: [t.pt[i * 2] / 1000, t.pt[i * 2 + 1] / 1000], pop: t.pop[i], h: t.h[i] }));
  }
  private add(L: number, r: RawTable) {
    const count = r.name.length, parent = new Int32Array(count).fill(-1), up = this.t[L - 1];
    if (up) { let k = 0; up.kids!.forEach((n, p) => { up.first[p] = k; parent.fill(p, k, k + n); k += n; }); up.first[up.count] = k; }
    this.t[L] = { ...r, count, parent, first: new Int32Array(count + 1) };
  }

  has(L: number) { return !!this.t[L]; }
  count(L: number) { return this.t[L]?.count ?? [0, 0, 0, 0, 0, 0, 0, 32881, 168799][L]; }
  official(r: Ref) { return this.t[r.L].name[r.i]; }
  name(r: Ref) { return this.official(r) || (r.L === DEEPEST || r.L === 7 ? `Unnamed ${LEVELS[r.L]!.one.toLowerCase()}` : '-'); }
  note(r: Ref) { return this.t[r.L].note?.[r.i] ?? ''; }
  km2(r: Ref) { return this.t[r.L].km2[r.i]; }
  upstreamKm2(r: Ref) { return this.t[r.L].up[r.i]; }
  shade(r: Ref) { return this.t[r.L].c[r.i]; }
  states(r: Ref) { return this.stateSets[this.t[r.L].states[r.i]]; }
  point(r: Ref): [number, number] { const p = this.t[r.L].pt; return [p[r.i * 2] / 1000, p[r.i * 2 + 1] / 1000]; }
  box(r: Ref) { return this.t[r.L].box.slice(r.i * 4, r.i * 4 + 4).map((v) => v / 100) as [number, number, number, number]; }
  /** The ocean a subwatershed's water reaches. Miami's coast sits in a Gulf unit in the USGS data but faces the Atlantic. */
  ocean(h: number) { const r = { L: DEEPEST, i: h }; return this.code(r).startsWith('03090206') ? 'Atlantic Ocean' : this.name(this.ancestor(r, 1)); }
  /** The unit of the same level that this one drains into, or an end code. */
  next(r: Ref) { return this.t[r.L].to[r.i]; }
  /** The bay, sound or lake it empties into, when that says more than the neighbour's name. */
  into(r: Ref) { return this.t[r.L].into[r.i] ?? ''; }

  /** The fewest shapes that draw a set of subwatersheds: whole units where possible, going finer only where the set cuts through one. */
  cover(set: Int32Array) {
    const count = [6, 7].map((L) => new Int32Array(this.count(L))), refs: { L: number; i: number; s: string }[] = [], has = new Set(set);
    for (const i of set) { const x = { L: DEEPEST, i }; count[0][this.ancestor(x, 6).i]++; count[1][this.ancestor(x, 7).i]++; }
    const partial = (L: 6 | 7, i: number) => count[L - 6][i] > 0 && count[L - 6][i] < this.inside({ L, i }, DEEPEST)!;
    count[0].forEach((n, i) => {
      if (!n) return; if (!partial(6, i)) { refs.push({ L: 6, i, s: 'up' }); return; }
      refs.push({ L: 6, i, s: 'deeper' });
      const [a, z] = this.range({ L: 6, i }, 7);
      for (let k = a; k < z; k++) {
        if (!partial(7, k)) { refs.push({ L: 7, i: k, s: count[1][k] ? 'up' : 'off' }); continue; }
        refs.push({ L: 7, i: k, s: 'deeper' });
        const [c, d] = this.range({ L: 7, i: k }, DEEPEST); for (let h = c; h < d; h++) refs.push({ L: DEEPEST, i: h, s: has.has(h) ? 'up' : 'off' });
      }
    });
    return refs;
  }

  code(r: Ref): string {
    if (r.L < 5) return '';
    const c = this.t[r.L].code!;
    return r.L === 5 ? (c as string[])[r.i] : this.code(this.parent(r)!) + (c as string).slice(r.i * 2, r.i * 2 + 2);
  }
  /** The government's own code. Canadian ones are stored as 30 and numbers; 30050208 is drainage area 05BH. */
  officialCode(r: Ref): { by: string; code: string } | null {
    const c = this.code(r); if (!c) return null; if (!c.startsWith('30')) return { by: 'USGS code', code: c };
    const letter = (n: number) => (n > 29 ? String(n - 30) : String.fromCharCode(64 + n));
    return { by: 'Drainage area', code: c.slice(2, 4) + letter(+c.slice(4, 6)) + (c.length > 6 ? letter(+c.slice(6, 8)) : '') };
  }
  parent(r: Ref): Ref | null { return r.L > 1 ? { L: r.L - 1, i: this.t[r.L].parent[r.i] } : null; }
  ancestor(r: Ref, L: number): Ref { let i = r.i; for (let k = r.L; k > L; k--) i = this.t[k].parent[i]; return { L, i }; }
  /** Units of level L inside r, as a half-open index range (members are stored side by side). */
  range(r: Ref, L: number): [number, number] {
    let a = r.i, b = r.i + 1;
    for (let k = r.L; k < L; k++) { a = this.t[k].first[a]; b = this.t[k].first[b]; }
    return [a, b];
  }
  /** Number of units of level L inside r, or null while the finest tables are still loading. */
  inside(r: Ref, L: number) { if (!this.has(L)) return null; const [a, b] = this.range(r, L); return b - a; }
  /** First level below r where it actually splits into more than one part. */
  splits(r: Ref) { for (let L = r.L + 1; L <= DEEPEST; L++) { const n = this.inside(r, L); if (n === null || n > 1) return L; } return DEEPEST; }
  outlet(r: Ref) { return r.L === DEEPEST ? r.i : this.t[r.L].outlet![r.i]; }
  /** Highest level at which this unit is the same area, so a repeated name is shown once. */
  widest(r: Ref): Ref { let c = r; while (c.L > 1) { const p = this.parent(c)!; if (this.inside(p, c.L) !== 1 || this.name(p) !== this.name(r)) break; c = p; } return c; }

  /** Stable address for links: USGS code, or the name for the levels above USGS's. */
  slug(r: Ref) { return r.L >= 5 ? this.code(r) : slugify(this.name(r)); }
  fromSlug(s: string): Ref | null {
    if (/^\d{6,12}$/.test(s) && s.length % 2 === 0) {
      const L = s.length / 2 + 2, top = this.t[5].code!.indexOf(s.slice(0, 6)); if (top < 0) return null;
      let r: Ref = { L: 5, i: top };
      while (r.L < L) { if (!this.has(r.L + 1)) return null; const [a, b] = this.range(r, r.L + 1), want = s.slice(0, (r.L + 1) * 2 - 4); let hit: Ref | null = null; for (let i = a; i < b; i++) if (this.code({ L: r.L + 1, i }) === want) hit = { L: r.L + 1, i }; if (!hit) return null; r = hit; }
      return r;
    }
    for (let L = 1; L <= 4; L++) { const i = this.t[L].name.findIndex((n) => slugify(n) === s); if (i >= 0) return { L, i }; }
    return null;
  }
  names(L: number) { return this.t[L]?.name ?? []; }
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const same = (a: Ref | null, b: Ref | null) => a === b || (!!a && !!b && a.L === b.L && a.i === b.i);

const STATES: Record<string, string> = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'Washington, D.C.', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico', VI: 'U.S. Virgin Islands', GU: 'Guam', AS: 'American Samoa', MP: 'Northern Mariana Islands', CN: 'Canada', MX: 'Mexico', AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador', NS: 'Nova Scotia', NT: 'Northwest Territories', NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island', QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon' };
export const PROVINCES = ['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'];
export const stateName = (s: string) => STATES[s] ?? s;

const MI2 = 0.386102;
export const sqmi = (km2: number) => { const v = km2 * MI2; return `${(v < 10 ? v.toFixed(1) : v < 1000 ? Math.round(v).toString() : Number(v.toPrecision(v < 1e4 ? 3 : 4)).toLocaleString('en-US'))} sq mi`; };
export const miles = (km: number) => { const v = km * 0.621371; return `${v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString('en-US')} miles`; };

// Land and water area of each state in thousand sq mi, for everyday size comparisons.
const SIZE: [string, number][] = [['Rhode Island', 1.5], ['Delaware', 2.5], ['Connecticut', 5.5], ['New Jersey', 8.7], ['Vermont', 9.6], ['Massachusetts', 10.6], ['Maryland', 12.4], ['West Virginia', 24.2], ['South Carolina', 32], ['Maine', 35.4], ['Indiana', 36.4], ['Kentucky', 40.4], ['Virginia', 42.8], ['Ohio', 44.8], ['Pennsylvania', 46.1], ['Louisiana', 52.4], ['Iowa', 56.3], ['Georgia', 59.4], ['Washington', 71.3], ['Nebraska', 77.3], ['Kansas', 82.3], ['Utah', 84.9], ['Oregon', 98.4], ['Colorado', 104.1], ['Nevada', 110.6], ['New Mexico', 121.6], ['Montana', 147], ['California', 163.7], ['Texas', 268.6], ['Alaska', 665.4]];
export function comparison(km2: number) {
  const v = (km2 * MI2) / 1000; if (v < 1.2) return '';
  if (v > 800) return `about ${Math.round((v / 3119.9) * 100)}% as large as the lower 48 states`;
  const [name, size] = SIZE.reduce((b, s) => (Math.abs(Math.log(s[1] / v)) < Math.abs(Math.log(b[1] / v)) ? s : b)), r = v / size;
  return r > 0.88 && r < 1.13 ? `about the size of ${name}` : r >= 1.13 ? `larger than ${name}` : `smaller than ${name}`;
}
