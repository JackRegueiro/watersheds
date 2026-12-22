/**
 * Picks and checks the rounds for the game, and saves the exact divides it scores against.
 *   node pipeline/game.mjs <work-dir> <public-data-dir>
 *
 * Run it last: it reads the finished tables and uses the app's own code to follow the water, so the two always agree.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { STRIDE, loadNet, typed, arcPoints, lon, lat } from './mesh.mjs';

const [work, out] = process.argv.slice(2), read = (f) => fs.readFileSync(`${out}/${f}.gz`);
globalThis.fetch = async (url) => new Response(read(String(url).split('data/')[1].replace(/\.gz$/, '')));
const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error', server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', optimizeDeps: { noDiscovery: true } });
const { Atlas, PROVINCES } = await vite.ssrLoadModule('/src/data.ts'), { Flow, distance } = await vite.ssrLoadModule('/src/flow.ts'), { Judge, TARGETS, within } = await vite.ssrLoadModule('/src/rounds.ts');
const atlas = await Atlas.open(); await atlas.openFine(); await atlas.openTowns();
const flow = await Flow.open(), bank = { pins: [], edge: [], pass: [], marks: [], systems: [], divides: [] }, judge = new Judge(atlas, flow, bank);
const N = atlas.count(8), pt = (h) => atlas.point({ L: 8, i: h }), km2 = (h) => atlas.km2({ L: 8, i: h }), sum = (hs) => hs.reduce((a, h) => a + km2(h), 0), up = (h) => atlas.upstreamKm2({ L: 8, i: h });
const usa = Object.fromEntries(['usa.json', 'provinces.json'].flatMap((f) => JSON.parse(zlib.gunzipSync(read(f))).features).map((f) => [f.properties.STUSPS, f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates]));

// ------------------------------------------------------------ divides: borders where the two sides end up in different places
const member = TARGETS.map((t) => Uint8Array.from({ length: N }, (_, h) => (judge.reaches(h, t) ? 1 : 0)));
const sysId = new Map(), sysOf = Int32Array.from({ length: N }, (_, h) => { const s = judge.system(h); if (!sysId.has(s)) { sysId.set(s, bank.systems.length); bank.systems.push(s); } return sysId.get(s); });
const net = loadNet(work); net.A = typed(`${work}/arcs.sorted.bin`, Int32Array);
const points = arcPoints(net, () => 260, (x, y) => [Math.round(lon(x) * 1000), Math.round(lat(y) * 1000)]), runs = new Map();
for (let a = 0; a < net.n; a++) {
  const r = net.A[a * STRIDE + 2], l = net.A[a * STRIDE + 3]; if (r < 0 || l < 0) continue;
  let bits = 0; member.forEach((m, k) => { if (m[r] !== m[l]) bits |= 1 << k; }); if (!bits) continue;
  const sides = [sysOf[r], sysOf[l]].sort((p, q) => p - q), key = `${bits}/${sides}`; (runs.get(key) ?? runs.set(key, []).get(key)).push(points(a));
}
for (const [key, list] of runs) { // join pieces end to end
  const [bits, sides] = key.split('/'), ends = new Map(), k = (p, last) => (last ? `${p.at(-2)},${p.at(-1)}` : `${p[0]},${p[1]}`), live = new Set(list);
  for (const p of list) for (const e of [k(p, 0), k(p, 1)]) (ends.get(e) ?? ends.set(e, []).get(e)).push(p);
  const flip = (p) => { const o = []; for (let i = p.length - 2; i >= 0; i -= 2) o.push(p[i], p[i + 1]); return o; };
  const grow = (p) => { for (;;) { const e = k(p, 1), next = ends.get(e)?.find((q) => live.has(q)); if (!next) return p; live.delete(next); p = p.concat((k(next, 0) === e ? next : flip(next)).slice(2)); } };
  for (const p of list) if (live.delete(p)) bank.divides.push({ bits: +bits, sides: sides.split(',').map(Number), p: grow(flip(grow(p))) });
}

// ------------------------------------------------------------ On the Edge: a state, and a target that covers a fair part of it
const AIMS = {
  gulf: 'PA NC VA MN ND WI NM CO WY OH IN', atlantic: 'GA NC VA PA MD ON QC', pacific: 'MT CO NM UT CA OR WY BC', 'hudson-bay': 'ND MN AB SK ON QC', arctic: 'AB BC SK', closed: 'NV UT OR',
  lakes: 'OH IN WI MN ON', mississippi: 'AL MS WI MN', colorado: 'CO UT WY NM NV', columbia: 'MT OR WA ID NV', 'rio-grande': 'TX NM', chesapeake: 'PA VA WV', missouri: 'CO MT WY MO IA KS ND', ohio: 'OH IN IL PA TN VA NC KY',
};
const inState = new Map(); const statePoints = (s) => inState.get(s) ?? inState.set(s, Array.from({ length: N }, (_, h) => h).filter((h) => within(pt(h), usa[s]))).get(s);
const report = [];
TARGETS.forEach((t, k) => {
  for (const s of AIMS[t.id].split(' ')) {
    const all = statePoints(s), good = all.filter((h) => member[k][h]), share = sum(good) / sum(all);
    if (share < 0.07 || share > 0.93) { report.push(`skipped ${s} ${t.id}: ${(share * 100).toFixed(0)}%`); continue; }
    const d = good.map((h) => judge.divide(pt(h), t).km).sort((a, b) => a - b), far = d[Math.floor(d.length * 0.9)];
    bank.edge.push({ state: s, target: t.id, scale: Math.round(Math.max(20, far * 0.4)) }); report.push(`${s} ${t.id}: ${(share * 100).toFixed(0)}%, 90% within ${far.toFixed(0)} km`);
  }
});

// ------------------------------------------------------------ Passing Through: places on big rivers, matched to the big river beside them
// After "=", a better spot or unit to test: past the point where a side river joins in town, or where a canyon ends.
const PLACES = `New Orleans -90.06 29.95|Memphis -90.07 35.14|St. Louis -90.18 38.63|St. Paul -93.09 44.94|Dubuque -90.65 42.5|Omaha -95.92 41.26|Kansas City -94.5 39.13|Bismarck -100.82 46.81|Pittsburgh -80.02 40.44|Cincinnati -84.51 39.09|Louisville -85.76 38.26|Nashville -86.77 36.17|Chattanooga -85.31 35.06|Tulsa -96 36.14|Little Rock -92.27 34.75|Albuquerque -106.68 35.09|El Paso -106.5 31.75|Laredo -99.51 27.5|Detroit -83.05 42.32|Niagara Falls -79.07 43.08|Philadelphia -75.14 39.94 = Woodbury Creek|Washington, D.C. -77.04 38.87|Harrisburg -76.89 40.26|Albany -73.75 42.65|Fargo -96.78 46.88 = City of Fargo|the Grand Canyon -112.1 36.1 = -113.9 36.1|Hoover Dam -114.74 36.02|the Columbia River Gorge -121.5 45.7 = -122.25 45.56|Grand Coulee Dam -118.98 47.96|Denver -105.01 39.75|Sacramento -121.51 38.58|Winnipeg -97.13 49.95|Montreal -73.55 45.5|Ottawa -75.7 45.43|Edmonton -113.49 53.53|Saskatoon -106.67 52.13|Quebec City -71.2 46.81|Fort McMurray -111.38 56.73`;
const everything = Array.from({ length: N }, (_, h) => h);
for (const row of PLACES.split('|')) {
  const [, name, x, y, , qx, qy, unit] = row.match(/^(.+?) (-?[\d.]+) (-?[\d.]+)( = (?:(-?[\d.]+) (-?[\d.]+)|(.+)))?$/), p = [+x, +y], q = qx ? [+qx, +qy] : p;
  const near = everything.filter((i) => distance(q, pt(i)) < 40 && (!unit || atlas.name({ L: 8, i }).startsWith(unit))), most = Math.max(...near.map(up)); // the river, then its closest stretch
  let h = -1; for (const i of near) if (up(i) > most * 0.75 && (h < 0 || distance(q, pt(i)) < distance(q, pt(h)))) h = i;
  bank.marks.push({ id: name.toLowerCase().replace(/^the /, '').replace(/[^a-z]+/g, '-').replace(/-$/, ''), name, pt: p, h }); report.push(`${name}: ${atlas.name({ L: 8, i: h })}, ${Math.round(up(h)).toLocaleString()} km2 upstream`);
}
const area = new Map(bank.marks.map((m) => [m.id, new Set(flow.upstream(m.h))]));
const above = (a, b) => a !== b && area.get(b).has(bank.marks.find((m) => m.id === a).h); // is a upstream of b
for (const yes of area.keys()) {
  const total = sum([...area.get(yes)]), ups = [...area.keys()].filter((n) => above(n, yes)), sets = [[], ...ups.map((n) => [n])];
  for (const a of ups) for (const b of ups) if (a < b && !above(a, b) && !above(b, a)) sets.push([a, b]);
  for (const no of sets) {
    const left = sum([...judge.answers({ yes, no })]), cut = no.every((n) => sum([...area.get(n)]) > total * 0.12); // every "not" has to matter
    if (left < 15000 || left / total < 0.05 || !cut) continue;
    bank.pass.push({ yes, no });
  }
}

// ------------------------------------------------------------ Splashdown: towns well inland, grouped by where their water comes out
const GROUPS = [
  ['Missouri', 3, (s, t) => s === 'Mississippi River' && t === 'Missouri River'], ['Ohio', 3, (s, t) => s === 'Mississippi River' && t === 'Ohio River'], ['Upper Mississippi', 2, (s, t) => s === 'Mississippi River' && !/^(Missouri|Ohio|Lower|Red|Arkansas)/.test(t)],
  ['Southern Plains', 2, (s, t) => s === 'Mississippi River' && /^(Red|Arkansas)/.test(t)], ['Great Lakes', 4, (s) => /^Great Lakes/.test(s)], ['Colorado', 3, (s) => s === 'Colorado River'], ['Columbia', 3, (s) => s === 'Columbia River'], ['Rio Grande', 2, (s) => s === 'Rio Grande'],
  ['Hudson Bay', 4, (s) => /^(Lake Winnipeg|Churchill River$|Hudson Bay Low)/.test(s)], ['Arctic', 2, (s) => s === 'Mackenzie River'], ['Fraser', 1, (s) => s === 'Fraser River'], ['No outlet', 4, (s, t, dry) => dry], ['Texas', 1, (s) => /^(Trinity|Brazos|Colorado River \(Texas)/.test(s)], ['Mid-Atlantic', 2, (s) => /^(Chesapeake|Hudson River)/.test(s)], ['Southeast', 2, (s) => /^(Carolina|Georgia|Albemarle|Apalachicola|Mobile)/.test(s)],
];
const lists = new Map(GROUPS.map((g) => [g[0], []]));
for (const t of atlas.towns) {
  if (t.pop < (PROVINCES.includes(t.state) ? 18000 : 25000) || /^(AK|HI|PR|VI|GU|AS|MP|FL)$/.test(t.state) || t.name === 'Essex' || judge.pocket(t.h)) continue;
  const sys = judge.system(t.h); if (sys !== atlas.name(atlas.ancestor({ L: 8, i: t.h }, 2))) continue; // filed under one basin, drains to another
  const j = judge.journey(t.h, t.pt); if (!j.dry && Math.min(...j.shore.map((p) => distance(t.pt, p))) < 240) continue;
  const g = GROUPS.find((x) => x[2](sys, atlas.name(atlas.ancestor({ L: 8, i: t.h }, 3)), j.dry)), list = g && lists.get(g[0]); if (!list || list.length >= 24) continue;
  if (list.some((q) => distance(q.pt, t.pt) < 60)) continue; // spread them out instead of taking every suburb
  list.push({ name: t.name, state: t.state, pt: t.pt, h: t.h });
}
for (const [group, weight] of GROUPS) { const list = lists.get(group); if (list.length) bank.pins.push({ group, weight, list }); report.push(`${group}: ${list.length} towns, ${list.slice(0, 9).map((p) => p.name).join(', ')}`); }

const z = zlib.gzipSync(JSON.stringify(bank), { level: 9 }); fs.writeFileSync(`${out}/game.json.gz`, z); console.log(report.join('\n'));
console.log(`game.json ${(z.length / 1e6).toFixed(2)} MB: ${bank.edge.length} edge, ${bank.pass.length} passing, ${bank.pins.reduce((a, g) => a + g.list.length, 0)} splashdown; ${bank.divides.length} divide lines, ${bank.divides.reduce((a, d) => a + d.p.length / 2, 0)} points`);
if (process.env.LIST) for (const p of bank.pass) console.log(p.yes, '| not', p.no.join(', ') || '-', '|', Math.round(sum([...judge.answers(p)])));
await vite.close();
