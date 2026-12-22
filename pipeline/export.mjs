/**
 * Writes the lookup tables the app loads: names, sizes, nesting and links for every unit, plus towns.
 *   node pipeline/export.mjs <work-dir> <geonames-cities.txt> <public-data-dir>
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { loadNet, typed, assemble, arcPoints, Q } from './mesh.mjs';

const [work, cities, out] = process.argv.slice(2);
const { U, types } = JSON.parse(fs.readFileSync(`${work}/units.json`)), N = U[8].length;
const gz = (name, v) => { const z = zlib.gzipSync(JSON.stringify(v), { level: 9 }); fs.writeFileSync(`${out}/${name}.gz`, z); console.log(name, (z.length / 1e6).toFixed(2), 'MB'); };

const stateSets = [], stateId = new Map();
const states = (l) => { const k = l.join(' '); if (!stateId.has(k)) { stateId.set(k, stateSets.length); stateSets.push(k); } return stateId.get(k); };
const r2 = (v) => Math.round(v * 100);
/**
 * What a unit flows into, as people would say it. USGS files each stretch of open coast under some neighbouring unit, so the
 * plain link would claim the Hudson flows into the Delaware. Leaving for the coast means the sea; entering a named bay,
 * sound or lake means that water. Returns [link, name of the water or ''].
 */
const top = (L, i) => { while (L > 2) i = U[L--][i].parent; return i; };
const BODY = /\b(Bay|Sound|Strait|Lake|Harbor|Lagoon|Inlet|Estuary|Bight|Cove)$|^Lake /;
function into(L, i) {
  const u = U[L][i]; if (u.to < 0 || L < 2 || L === 8) return [u.to, ''];
  if (top(L, i) !== top(L, u.to)) return [-1, ''];
  // Look a few subwatersheds past the outlet for open water. Only a coastal neighbour justifies looking beyond the first.
  const far = /Coast|Peninsula/.test(U[L][u.to].name) ? 4 : 1;
  for (let h = U[8][u.outlet].to, n = 0; n < far; h = U[8][h].to, n++) {
    if (h < 0) return h === -1 ? [-1, ''] : [u.to, ''];
    const water = U[8][h].name;
    if (/Ocean|Gulf of Mexico/.test(water) && 'WF'.includes(types[h])) return [-1, ''];
    if (types[h] === 'W' && BODY.test(water)) return [u.to, L < 7 && !U[L][u.to].name.includes(water) ? water : ''];
  }
  return [u.to, ''];
}
const table = (L) => ({
  name: U[L].map((u) => u.name),
  // USGS codes nest, so below basins (6 digits) only the last two digits are stored
  code: L < 5 ? null : L === 5 ? U[L].map((u) => u.code) : U[L].map((u) => u.code.slice(-2)).join(''),
  note: L < 5 ? U[L].map((u) => u.note) : null,
  kids: L < 8 ? U[L].map((_, i) => 0) : null,
  km2: U[L].map((u) => (u.km2 >= 100 ? Math.round(u.km2) : u.km2)),
  up: U[L].map((u) => u.up), to: U[L].map((_, i) => into(L, i)[0]), into: Object.fromEntries(U[L].map((_, i) => [i, into(L, i)[1]]).filter((e) => e[1])), outlet: L < 8 ? U[L].map((u) => u.outlet) : null,
  c: U[L].map((u) => u.c), states: U[L].map((u) => states(u.states)),
  pt: U[L].flatMap((u) => [Math.round(u.pt[0] * 1000), Math.round(u.pt[1] * 1000)]), box: U[L].flatMap((u) => u.box.map(r2)),
});
const T = {}; for (let L = 1; L <= 8; L++) { T[L] = table(L); if (L > 1) U[L].forEach((u) => T[L - 1].kids[u.parent]++); }
gz('core.json', { levels: [1, 2, 3, 4, 5, 6].map((L) => T[L]), states: stateSets });
gz('fine.json', { levels: [T[7], T[8]] });

// towns, each tagged with the HUC12 it stands in
const net = loadNet(work); net.A = typed(`${work}/arcs.sorted.bin`, Int32Array);
const polys = assemble(net, Int32Array.from({ length: N }, (_, i) => i), N, arcPoints(net, () => 60, (x, y) => [x, -y]));
const grid = new Map(), C = 0.1 * Q;
polys.forEach((ps, h) => { for (const p of ps) { const r = p[0]; let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (let i = 0; i < r.length; i += 2) { a = Math.min(a, r[i]); c = Math.max(c, r[i]); b = Math.min(b, r[i + 1]); d = Math.max(d, r[i + 1]); }
  for (let x = Math.floor(a / C); x <= c / C; x++) for (let y = Math.floor(b / C); y <= d / C; y++) { const k = x + ',' + y; (grid.get(k) ?? grid.set(k, []).get(k)).push([h, p]); } } });
const inRing = (x, y, r) => { let c = false; for (let i = 0, n = r.length, j = n - 2; i < n; j = i, i += 2) if ((r[i + 1] > y) !== (r[j + 1] > y) && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) c = !c; return c; };
const find = (lon, lat) => { const x = (lon + 180) * Q, y = -(lat + 90) * Q; for (const [h, p] of grid.get(Math.floor(x / C) + ',' + Math.floor(y / C)) ?? []) if (inRing(x, y, p[0]) && !p.slice(1).some((q) => inRing(x, y, q))) return h; return -1; };
const PROVINCE = { '01': 'AB', '02': 'BC', '03': 'MB', '04': 'NB', '05': 'NL', '07': 'NS', '08': 'ON', '09': 'PE', 10: 'QC', 11: 'SK', 12: 'YT', 13: 'NT', 14: 'NU' }; // GeoNames numbers them
const rows = [], skip = new Set(['PPLX', 'PPLH', 'PPLQ', 'PPLW', 'PPLCH']); let lost = 0;
for (const line of fs.readFileSync(cities, 'utf8').split('\n')) {
  const f = line.split('\t'); if (!['US', 'CA', 'PR', 'VI', 'GU', 'AS', 'MP'].includes(f[8]) || skip.has(f[7]) || f[0] === '4300488') continue; // Meads, Kentucky: a hamlet listed with 288,649 people
  const h = find(+f[5], +f[4]); if (h < 0) { lost++; continue; }
  rows.push([f[1], f[8] === 'US' ? f[10] : f[8] === 'CA' ? PROVINCE[f[10]] : f[8], Math.round(+f[5] * 1000), Math.round(+f[4] * 1000), +f[14], h]);
}
rows.sort((a, b) => b[4] - a[4]);
gz('towns.json', { name: rows.map((r) => r[0]), state: rows.map((r) => r[1]).join(' '), pt: rows.flatMap((r) => [r[2], r[3]]), pop: rows.map((r) => r[4]), h: rows.map((r) => r[5]) });
console.log(`${rows.length} towns placed, ${lost} outside any watershed`);
for (const t of ['Pittsburgh', 'Denver', 'Miami', 'Chicago', 'Phoenix', 'Fargo', 'Salt Lake City', 'Boise', 'Anchorage', 'Honolulu', 'Knoxville', 'Calgary', 'Winnipeg', 'Ottawa', 'Vancouver', 'Iqaluit']) { const r = rows.find((x) => x[0] === t), s = []; for (let L = 1, h = r[5]; L <= 8; L++) s.push(U[L].find((u) => h >= u.start && h < u.end).name); console.log(' ', t, r[1], '|', s.join(' > ')); }
console.log('types', [...new Set(types)].join(' '));
