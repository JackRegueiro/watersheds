/**
 * Names, nests and links the Canadian watersheds, and saves them the way USGS files its own regions.
 *   node --max-old-space-size=12000 pipeline/canada_units.mjs <canada-dir> <natural-earth-dir> <wbd-dir> <work-dir>
 *
 * Writes <wbd-dir>/30 (shapes, names, links) and <work-dir>/canada.links.json (where U.S. water crosses into Canada).
 */
import fs from 'node:fs';
import { readDbf } from './dbf.mjs';
import { inside, Q, writeShp, writeDbf } from './shp.mjs';

const [dir, ne, wbd, work] = process.argv.slice(2), t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(4) + 's', ...a);
const cells = JSON.parse(fs.readFileSync(`${work}/canada.cells.json`)), { touch, next, sinks } = JSON.parse(fs.readFileSync(`${work}/canada.touch.json`)), rivers = JSON.parse(fs.readFileSync(`${work}/canada.rivers.json`)), water = JSON.parse(fs.readFileSync(`${work}/canada.water.json`));
const index = readDbf(`${dir}/units/NHN_INDEX_22_INDEX_WORKUNIT_LIMIT_2.dbf`), at = new Map(cells.map((c, i) => [c.id, i])), down = new Map(next);

// ------------------------------------------------------------ nesting: sub-drainage area, sub-sub-drainage area, then two finer steps
const letter = (ch) => String(/[A-Z]/.test(ch) ? ch.charCodeAt(0) - 64 : 30 + +ch).padStart(2, '0'), areas = { 6: new Map(), 8: new Map(), 10: new Map() };
const WATERS = { '020': 'St. Lawrence River', '021': 'St. Lawrence Estuary', '050': 'Lake Winnipeg', '070': 'Great Slave Lake', '071': 'Lake Athabasca', 100: 'Mackenzie Delta' }; // open water, unnamed in the index
const byArea = new Map(); cells.forEach((c, i) => { const w = index[c.unit].wscssda; (byArea.get(w) ?? byArea.set(w, []).get(w)).push(i); });
const clean = (n) => n.replace(/\s+/g, ' ').replace(/ - (Coast|U\.S\.A\.|Non-contributing)$/, '').replace(/\bWanipitai\b/, 'Wanapitei').replace('Queen Charlotte Islands', 'Haida Gwaii').replace(/ - /g, ', ').replace(/ , /g, ', ').trim();
/** Split by the next digit of the Pfafstetter code, which follows the river system, until groups are about the size USGS uses. */
const split = (list, k) => { if (list.length <= 9 || k > 12) return [list]; const by = new Map(); for (const i of list) { const d = cells[i].pfaf.slice(0, k); (by.get(d) ?? by.set(d, []).get(d)).push(i); } if (by.size === 1) return split(list, k + 1); const out = []; let pile = []; for (const [, l] of [...by].sort((a, b) => (a[0] < b[0] ? -1 : 1))) { if (l.length >= 4) { if (pile.length) { out.push(pile); pile = []; } out.push(...split(l, k + 1)); } else { pile.push(...l); if (pile.length >= 5) { out.push(pile); pile = []; } } } if (pile.length) { const last = out.at(-1); if (last && pile.length < 3 && last.length < 12) last.push(...pile); else out.push(pile); } return out; };
const code = new Array(cells.length), group = [];
for (const [w, list] of byArea) {
  const c6 = `30${w.slice(0, 2)}${letter(w[2])}`, c8 = c6 + letter(w[3]), info = index[cells[list[0]].unit]; areas[6].set(c6, WATERS[w.slice(0, 3)] ?? clean(info.wscsdaname)); areas[8].set(c8, WATERS[w.slice(0, 3)] ?? clean(info.wscssdanam));
  let parts = split(list, 3); while (parts.length > 99) { parts.sort((a, b) => a.length - b.length); const [a, b] = parts.splice(0, 2); parts.push([...a, ...b]); }
  parts.sort((a, b) => (cells[a[0]].pfaf < cells[b[0]].pfaf ? -1 : 1)).forEach((p, j) => { if (p.length > 99) throw new Error(`${w}: ${p.length} watersheds in one group`); const c10 = c8 + String(j + 1).padStart(2, '0'); group.push({ c10, list: p }); p.sort((a, b) => (cells[a].pfaf < cells[b].pfaf ? -1 : 1)).forEach((i, m) => (code[i] = c10 + String(m + 1).padStart(2, '0'))); });
}
log(`${areas[6].size} sub-drainage areas, ${areas[8].size} sub-sub-drainage areas, ${group.length} groups, ${cells.length} watersheds`);

// ------------------------------------------------------------ names. First what runs through each one
const RUN = /river|creek|brook|stream|rivi|ruisseau|fleuve|branch|fork/i, LAKE = /^(Lake|Lac|Lakes)$/, W0 = -142, S0 = 41, RES = 120, COLS = 90 * RES, ROWS = 43 * RES, map = new Int32Array(COLS * ROWS);
cells.forEach((c, i) => { // which watershed each point falls in
  const cut = new Map(); for (const p of c.rings) for (let k = 0, j = p.length - 2; k < p.length; j = k, k += 2) { const ax = p[j] / Q - 180, ay = p[j + 1] / Q - 90, bx = p[k] / Q - 180, by = p[k + 1] / Q - 90; if (ay === by) continue; for (let r = Math.max(0, Math.ceil((Math.min(ay, by) - S0) * RES - 0.5)), e = (Math.max(ay, by) - S0) * RES - 0.5; r < e; r++) { const y = S0 + (r + 0.5) / RES; (cut.get(r) ?? cut.set(r, []).get(r)).push(ax + ((bx - ax) * (y - ay)) / (by - ay)); } }
  for (const [r, xs] of cut) { xs.sort((a, b) => a - b); for (let k = 0; k + 1 < xs.length; k += 2) map.fill(i + 1, r * COLS + Math.max(0, Math.ceil((xs[k] - W0) * RES - 0.5)), r * COLS + Math.min(COLS, Math.ceil((xs[k + 1] - W0) * RES - 0.5))); }
});
const feats = cells.map(() => []);
// on the coast many small streams share a watershed, so the bay or inlet they run to says more than any one of them
const SHORE = /^(Bay|Inlet|Sound|Harbour|Arm|Cove|Fiord|Channel|Strait|Bight|Passage|Baie|Anse)$/, shore = (c) => (cells[c].coast ? feats[c].filter((f) => f.shore).sort((a, b) => b.scale - a.scale)[0] : undefined);
const where = (x, y) => (x < W0 || y < S0 || x >= W0 + 90 || y >= S0 + 43 ? -1 : map[Math.floor((y - S0) * RES) * COLS + Math.floor((x - W0) * RES)] - 1);
const main = new Array(cells.length).fill(null);
for (const v of rivers) { let i = 0; for (const [cell, up, n] of v.cells) { const mid = i + (n >> 1); i += n - 1; const c = at.get(cell); if (c === undefined) continue; const name = v.runs.find((r) => mid >= r[1] && mid <= r[2])?.[0] ?? ''; if (!main[c] || up > main[c].up) main[c] = { name: name || (main[c]?.up > up * 0.5 ? main[c].name : ''), up }; } }
for (const [n, kind, x, y, scale] of water) { const c = where(x, y); if (c >= 0 && n.length < 40) feats[c].push({ n, scale: scale + (RUN.test(kind) ? 1 : 0), run: RUN.test(kind), lake: LAKE.test(kind), shore: SHORE.test(kind) }); }
const list = (c) => feats[c].filter((f) => f.run || f.lake).sort((a, b) => b.scale - a.scale || (a.n < b.n ? -1 : 1)), names = cells.map((c, i) => {
  const sea = shore(i); if (sea && (main[i]?.up ?? 0) < c.km2 * 0.6) return sea.n;
  const big = main[i]?.name ?? '', passing = c.up > c.km2 * 4, own = list(i).find((f) => f.n !== big)?.n ?? feats[i].filter((f) => f.n !== big).sort((a, b) => b.scale - a.scale)[0]?.n ?? '';
  return passing && big ? (own ? `${own}-${big}` : big) : big || own; // USGS style: side stream, then the river it joins
});
for (const g of group) { // the named water most of the group shares, or its most prominent feature
  const tally = new Map(); for (const i of g.list) { const n = main[i]?.name; if (n) tally.set(n, (tally.get(n) ?? 0) + cells[i].km2); }
  const total = g.list.reduce((s, i) => s + cells[i].km2, 0), out = g.list.reduce((a, b) => (cells[a].up > cells[b].up ? a : b)), pass = cells[out].up > total * 3, [top, share] = [...tally].sort((a, b) => b[1] - a[1])[0] ?? ['', 0], best = g.list.flatMap(list).filter((f) => f.n !== top).sort((a, b) => b.scale - a.scale)[0]?.n;
  const seas = g.list.filter((i) => cells[i].coast && names[i] === shore(i)?.n), seaside = seas.reduce((s, i) => s + cells[i].km2, 0) > total * 0.4;
  g.name = seaside && !pass ? seas.map(shore).sort((a, b) => b.scale - a.scale)[0].n : top && share > total * 0.25 ? (pass && best ? `${best}-${top}` : top) : best ?? top; g.up = cells[out].up;
}
const twins = new Map(); for (const g of group) { const k = g.c10.slice(0, 8) + g.name; (twins.get(k) ?? twins.set(k, []).get(k)).push(g); }
for (const l of twins.values()) if (l.length > 1 && l[0].name) l.sort((a, b) => b.up - a.up).forEach((g, i) => { const extra = g.list.flatMap(list).map((f) => f.n).find((n) => !g.name.includes(n)); g.name = i === 0 ? `Lower ${g.name}` : i === l.length - 1 ? `Upper ${g.name}` : l.length === 3 ? `Middle ${g.name}` : extra ? `${extra}-${g.name}` : g.name; });
for (const g of group) areas[10].set(g.c10, g.name);
log(`${((names.filter(Boolean).length / names.length) * 100).toFixed(0)}% of watersheds and ${((group.filter((g) => g.name).length / group.length) * 100).toFixed(0)}% of groups named`);

// ------------------------------------------------------------ drainage. Where the next basin down belongs to USGS, pick its unit that carries about as much water
const units = JSON.parse(fs.readFileSync(`${work}/units.json`)).U[8], usUp = new Map(units.map((u) => [u.code, u.up])), to = new Array(cells.length), gone = [];
const neighbour = (i) => { const t = touch[cells[i].id]; if (!t) return null; const big = Object.keys(t).filter((h) => usUp.has(h)).map((h) => [h, Math.abs(Math.log((usUp.get(h) + 1) / (cells[i].up + 1))) - Math.min(1, t[h] / 200)]).filter(([h]) => usUp.get(h) > cells[i].up * 0.3).sort((a, b) => a[1] - b[1])[0]; return big?.[0] ?? Object.entries(t).sort((a, b) => b[1] - a[1])[0][0]; };
const lake = new Map(sinks); for (const [, h] of sinks) if (at.has(h)) down.set(h, sinks.find((x) => x[1] === h)[0]); // the watershed holding the lake is where it ends
cells.forEach((c, i) => {
  let d = down.get(c.id), hops = 0; while (d && !at.has(d) && !lake.has(d) && !touch[c.id] && hops++ < 6) d = down.get(d);
  if (lake.has(d)) { const h = lake.get(d); to[i] = h === c.id || !at.has(h) ? 'CLOSED BASIN' : code[at.get(h)]; return; } // its water stops at an inland lake
  if (!d) to[i] = c.endo === 2 ? 'CLOSED BASIN' : 'OCEAN'; else if (at.has(d)) to[i] = code[at.get(d)]; else { to[i] = neighbour(i) ?? 'OCEAN'; gone.push(i); }
});
log(`${gone.length} watersheds hand water to USGS units; the largest:`); for (const i of [...gone].sort((a, b) => cells[b].up - cells[a].up).slice(0, 14)) console.log('     ', code[i], names[i], Math.round(cells[i].up), '->', to[i], units.find((u) => u.code === to[i])?.name, usUp.get(to[i]));
const raw = JSON.parse(fs.readFileSync(`${work}/huc12.json`)), links = {};
for (const h of raw.filter((h) => /^CANADA/i.test(h.to) || h.to === '041503090000')) { const near = Object.entries(touch).filter(([, t]) => t[h.huc]).map(([id, t]) => [at.get(+id), t[h.huc]]), up = usUp.get(h.huc); const short = (i) => (cells[i].up < up * 0.6 ? 100 : 0) + Math.abs(Math.log(cells[i].up / up)); near.sort((a, b) => short(a[0]) - short(b[0]) || b[1] - a[1]); if (near.length) links[h.huc] = code[near[0][0]]; console.log('     ', h.huc, h.name, up, '=>', near.length ? `${code[near[0][0]]} ${names[near[0][0]]} ${Math.round(cells[near[0][0]].up)}` : 'nothing beside it'); }
fs.writeFileSync(`${work}/canada.links.json`, JSON.stringify(links));

// ------------------------------------------------------------ provinces, then save in the USGS layout
const province = inside(`${ne}/ne_10m_admin_1_states_provinces/ne_10m_admin_1_states_provinces`, (d) => d.adm0_a3 === 'CAN', (d) => d.iso_3166_2.slice(3)), out = `${wbd}/30`; fs.mkdirSync(out, { recursive: true });
const covers = (c) => { const n = new Map(); for (const r of c.rings) for (let i = 0; i < r.length; i += 8) { const p = province(r[i] / Q - 180, r[i + 1] / Q - 90); if (p) n.set(p, (n.get(p) ?? 0) + 1); } const l = [...n].sort((a, b) => b[1] - a[1]), all = l.reduce((s, x) => s + x[1], 0); return l.filter((x) => x[1] > all * 0.12).map((x) => x[0]).join(','); };
const prov = cells.map(covers), usual = new Map(); cells.forEach((c, i) => { if (prov[i]) for (const n of [8, 6]) { const k = code[i].slice(0, n), m = usual.get(k) ?? usual.set(k, new Map()).get(k), p = prov[i].split(',')[0]; m.set(p, (m.get(p) ?? 0) + 1); } });
cells.forEach((c, i) => { if (!prov[i]) { const m = usual.get(code[i].slice(0, 8)) ?? usual.get(code[i].slice(0, 6)); prov[i] = m ? [...m].sort((a, b) => b[1] - a[1])[0][0] : ''; } }); // small islands off the province map
const order = [...cells.keys()].sort((a, b) => (code[a] < code[b] ? -1 : 1));
writeShp(`${out}/WBDHU12.shp`, order.map((i) => cells[i].rings));
writeDbf(`${out}/WBDHU12.dbf`, [['huc12', 12], ['name', 120], ['areasqkm', 14], ['states', 20], ['tohuc', 16], ['hutype', 2], ['humod', 4]], order.map((i) => [code[i], names[i], cells[i].area.toFixed(3), prov[i], to[i], to[i] === 'CLOSED BASIN' ? 'C' : 'S', '']));
for (const d of [6, 8, 10]) writeDbf(`${out}/WBDHU${d}.dbf`, [[`huc${d}`, d], ['name', 120]], [...areas[d]]);
for (const d of [2, 4]) writeDbf(`${out}/WBDHU${d}.dbf`, [[`huc${d}`, d], ['name', 60]], []);

// ------------------------------------------------------------ check against the official areas, on land
{ const all = JSON.parse(fs.readFileSync(`${work}/canada.official.json`)), sum = all.reduce((s, [, o]) => s + o[0], 0), ok = all.reduce((s, [, o]) => s + o[1], 0); log(`${((ok / sum) * 100).toFixed(1)}% of ${(sum / 1e6).toFixed(2)} million km2 lies in the same official area; weakest large ones: ${all.filter(([, o]) => o[0] > 2500).sort((a, b) => a[1][1] / a[1][0] - b[1][1] / b[1][0]).slice(0, 8).map(([w, o]) => `${w} ${((o[1] / o[0]) * 100).toFixed(0)}% of ${Math.round(o[0])}`).join(', ')}`); }
const show = (w) => group.filter((g) => index[cells[g.list[0]].unit].wscssda === w).slice(0, 9).map((g) => `${g.name} [${g.list.slice(0, 4).map((i) => names[i] || '-').join('; ')}]`).join('\n        '); for (const w of ['05BC', '02LG', '08MF', '10AB']) console.log(w, areas[8].get(`30${w.slice(0, 2)}${letter(w[2])}${letter(w[3])}`), '\n        ' + show(w));
