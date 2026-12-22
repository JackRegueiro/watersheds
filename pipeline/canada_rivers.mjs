/**
 * Joins HydroRIVERS reaches into whole Canadian rivers and gives each stretch its official name.
 *   node --max-old-space-size=12000 pipeline/canada_rivers.mjs <canada-dir> <natural-earth-dir> <census-dir> <work-dir>
 *
 * Names come from the Atlas of Canada (1:1M lines), Natural Earth (the widest rivers, which the Atlas draws as water areas),
 * and the Canadian Geographical Names database (a point at each river's mouth).
 */
import fs from 'node:fs';
import { readDbf } from './dbf.mjs';
import { lines, inside, Q } from './shp.mjs';

const [dir, ne, census, work] = process.argv.slice(2), t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(4) + 's', ...a);
const rad = Math.PI / 180, km = (a, b) => Math.hypot((b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * rad), b[1] - a[1]) * 111.2;
const MIN = 50; // km2 of land above a reach before it is worth drawing

// ------------------------------------------------------------ reaches outside the United States (so lakes on the border count), linked downstream
const usa = inside(`${census}/${fs.readdirSync(census).find((f) => f.endsWith('.shp')).slice(0, -4)}`, () => true), abroad = inside(`${ne}/ne_10m_admin_1_states_provinces/ne_10m_admin_1_states_provinces`, (d) => ['GRL', 'SPM', 'ISL', 'RUS'].includes(d.adm0_a3));
const SAME = { 'R. des Outaouais': 'Ottawa River', 'St.-Maurice River': 'Rivière Saint-Maurice', 'Caniapiscau River': 'Rivière Caniapiscau', 'Lake Saint Clair': 'Lake St. Clair' }; // one name per river where the sources differ
const tidy = (n) => { const t = n.replace(/[\s\0]+/g, ' ').trim().replace(/^Saint Lawrence/, 'St. Lawrence').replace(/^St\. Lawrence$/, 'St. Lawrence River'); return SAME[t] ?? t; }, lake = inside(`${ne}/ne_10m_lakes/ne_10m_lakes`, (d) => tidy(d.name) && +d.scalerank <= 4, (d) => tidy(d.name));
const reach = new Map();
for (const f of ['ar', 'na']) {
  const rows = readDbf(`${dir}/rivers/HydroRIVERS_v10_${f}.dbf`);
  lines(`${dir}/rivers/HydroRIVERS_v10_${f}.shp`, (rec, parts) => {
    const d = rows[rec]; if (+d.upland_skm < MIN) return; const p = parts[0], m = p[p.length >> 1]; if (m[1] < 41 || m[0] > -50 || m[0] < -141.2 || abroad(m[0], m[1])) return;
    // the border runs down the middle of the Great Lakes and the St. Lawrence, whose main stem has to stay in one piece
    if (usa(m[0], m[1]) && !(+d.upland_skm > 200000 && m[0] > -93 && m[0] < -60 && !(m[0] < -88.2 && m[1] < 46))) return;
    reach.set(+d.hyriv_id, { id: +d.hyriv_id, down: +d.next_down, up: +d.upland_skm, len: +d.length_km, cell: +d.hybas_l12, p, best: null });
  });
}
let backwards = 0; for (const r of reach.values()) { const n = reach.get(r.down); if (n && km(r.p[0], n.p[0]) < km(r.p.at(-1), n.p[0])) backwards++; if (n && (!n.best || r.up > n.best.up)) n.best = r; }
log(`${reach.size} reaches, ${backwards} drawn against the flow`);
const rivers = []; // each starts at a source and ends where it meets a bigger river, the sea or the border
for (const r of reach.values()) { const n = reach.get(r.down); if (n && n.best === r) continue; const chain = []; for (let c = r; c; c = c.best) chain.unshift(c); rivers.push({ id: r.id, down: n ? n.id : r.down ? -r.down : 0, chain }); }
const riverOf = new Map(); rivers.forEach((v, i) => v.chain.forEach((c) => riverOf.set(c.id, i)));
for (const v of rivers) {
  v.to = v.down > 0 ? riverOf.get(v.down) : -1; v.area = v.chain.at(-1).up; const raw = []; for (const c of v.chain) for (const q of c.p) if (!raw.length || raw.at(-1)[0] !== q[0] || raw.at(-1)[1] !== q[1]) raw.push(q);
  // the source follows a 500 m grid; average neighbouring points so it runs like a river, keeping both ends
  const w = 2; v.p = raw.map((q, i) => { const k = Math.min(w, i, raw.length - 1 - i); let x = 0, y = 0; for (let j = -k; j <= k; j++) { x += raw[i + j][0]; y += raw[i + j][1]; } return [x / (2 * k + 1), y / (2 * k + 1)]; });
}
log(`${rivers.length} rivers, longest ${rivers.map((v) => v.chain.reduce((s, c) => s + c.len, 0)).sort((a, b) => b - a).slice(0, 5).map(Math.round).join(', ')} km`);

// ------------------------------------------------------------ named lines, in a grid for quick lookup
const CELL = 0.05, grid = new Map(), names = [], nameId = new Map(), idOf = (n) => { if (!nameId.has(n)) { nameId.set(n, names.length); names.push(n); } return nameId.get(n); };
const drop = (x, y, id, wide) => { const k = Math.floor(x / CELL) * 4096 + Math.floor(y / CELL), l = grid.get(k); l ? l.push(x, y, id, wide) : grid.set(k, [x, y, id, wide]); };
const lay = (p, id, wide) => { for (let i = 1; i < p.length; i++) { const n = Math.max(1, Math.ceil(km(p[i - 1], p[i]) / 0.6)); for (let k = 0; k < n; k++) drop(p[i - 1][0] + ((p[i][0] - p[i - 1][0]) * k) / n, p[i - 1][1] + ((p[i][1] - p[i - 1][1]) * k) / n, id, wide); } };
const lambert = (() => { // the Atlas of Canada's projection, back to degrees
  const a = 6378137, e2 = 0.00669438002290, e = Math.sqrt(e2), m = (f) => Math.cos(f) / Math.sqrt(1 - e2 * Math.sin(f) ** 2), t = (f) => Math.tan(Math.PI / 4 - f / 2) / ((1 - e * Math.sin(f)) / (1 + e * Math.sin(f))) ** (e / 2), f1 = 49 * rad, f2 = 77 * rad;
  const n = Math.log(m(f1) / m(f2)) / Math.log(t(f1) / t(f2)), F = m(f1) / (n * t(f1) ** n), r0 = a * F * t(f1) ** n;
  return ([x, y]) => { const r = Math.hypot(x, r0 - y), T = (r / (a * F)) ** (1 / n), th = Math.atan2(x, r0 - y); let f = Math.PI / 2 - 2 * Math.atan(T); for (let i = 0; i < 5; i++) f = Math.PI / 2 - 2 * Math.atan(T * ((1 - e * Math.sin(f)) / (1 + e * Math.sin(f))) ** (e / 2)); return [th / n / rad - 95, f / rad]; };
})();
for (const f of ['dense', 'sparse']) { const rows = readDbf(`${dir}/named/AC_1M_Rivers_${f}.dbf`); lines(`${dir}/named/AC_1M_Rivers_${f}.shp`, (rec, parts) => { const n = tidy(rows[rec].name); if (n) for (const p of parts) lay(p.map(lambert), idOf(n), 0); }); }
const FLOW = /river|fleuve|rivi|creek|brook|kill/i;
for (const f of ['ne_10m_rivers_north_america', 'ne_10m_rivers_lake_centerlines']) { const rows = readDbf(`${ne}/${f}/${f}.dbf`); lines(`${ne}/${f}/${f}.shp`, (rec, parts) => { let n = tidy(rows[rec].name); if (!n || parts[0][0][1] < 42 || /canal|lake/i.test(n)) return; if (!FLOW.test(n) && !SAME[n]) n = tidy(`${n} River`); for (const p of parts) lay(p, idOf(n), 1); }); }
log(`${names.length} names on lines`);

// ------------------------------------------------------------ name each stretch by the named line it runs along
const nearest = (q, area) => { // closest name within reach; the coarse lines only speak for large rivers
  const cx = Math.floor(q[0] / CELL), cy = Math.floor(q[1] / CELL), k = Math.cos(q[1] * rad) * 111.2; let best = -1, d = Infinity;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const l = grid.get((cx + i) * 4096 + cy + j); if (!l) continue; for (let o = 0; o < l.length; o += 4) { const e = Math.hypot((l[o] - q[0]) * k, (l[o + 1] - q[1]) * 111.2) + (l[o + 3] ? 1.2 : 0); if (e < d && e < (l[o + 3] ? (area > 3000 ? 5 : 0) : 1.4)) { d = e; best = l[o + 2]; } } }
  return best;
};
const isLake = (n) => /^(Lake|Lac) |(Lake|Reservoir|Bay|Sea)$/.test(names[n] ?? '');
const fold = (runs) => { // short stretches join what is around them
  for (;;) {
    runs = runs.reduce((all, u) => { const a = all.at(-1); if (a && a.n === u.n) { a.to = u.to; a.km += u.km; } else all.push({ ...u }); return all; }, []);
    const i = runs.findIndex((u, k) => { const a = runs[k - 1], c = runs[k + 1]; return (a || c) && u.km < (a && c && a.n === c.n ? Math.max(25, (a.km + c.km) * 0.15) : u.n < 0 ? 40 : isLake(u.n) ? 20 : 8); }); if (i < 0) return runs;
    runs[i].n = (runs[i - 1] && runs[i + 1] ? (runs[i - 1].km > runs[i + 1].km ? runs[i - 1] : runs[i + 1]) : runs[i + 1] ?? runs[i - 1]).n;
  }
};
// the St. Lawrence is too wide for the line data; nothing else in its corner of the map carries this much water
const big = (v, i) => v.area > 1e6 && v.p[i][0] > -76.6 && v.p[i][0] < -60 && v.p[i][1] < 51;
for (const v of rivers) {
  let from = 0, d = 0; const votes = new Map(), runs = []; const close = (to) => { let n = -1, c = 0, all = 0; for (const [k, x] of votes) { all += x; if (k >= 0 && x > c) { c = x; n = k; } } runs.push({ n: c > all * 0.3 ? n : -1, from, to, km: d }); from = to; d = 0; votes.clear(); };
  for (let i = 1; i < v.p.length; i++) { d += km(v.p[i - 1], v.p[i]); const w = lake(...v.p[i]), n = w ? idOf(w) : big(v, i) ? idOf('St. Lawrence River') : nearest(v.p[i], v.area); votes.set(n, (votes.get(n) ?? 0) + 1); if (d > 6 || i === v.p.length - 1) close(i); }
  v.runs = fold(runs);
}
const share = () => { let a = 0, b = 0; for (const v of rivers) for (const r of v.runs) { a += r.km; if (r.n >= 0) b += r.km; } return `${((b / a) * 100).toFixed(0)}% of ${Math.round(a)} km named`; }; log('from lines:', share());

// ------------------------------------------------------------ then from the names database, whose points sit at river mouths
const csv = (s) => { const o = []; let c = '', q = false; for (const ch of s) if (ch === '"') q = !q; else if (ch === ',' && !q) { o.push(c); c = ''; } else c += ch; o.push(c); return o; };
const RUNNING = new Set(['River', 'Creek', 'Stream', 'Brook', 'Branch', 'Fork', 'Run', 'Rivers', 'Section of watercourse', 'Channel']), spots = new Map(), seen = new Map(), water = [];
const rank = { English: 3, French: 2, Undetermined: 2 };
for (const line of fs.readFileSync(`${dir}/names/cgn_canada_csv_eng.csv`, 'utf8').split('\n').slice(1)) {
  if (!line.includes('Water Feature')) continue; const f = csv(line.trim()); if (f[6] !== 'Water Feature') continue;
  const rec = { n: f[1], kind: f[5], x: +f[10], y: +f[9], scale: +f[13] || 0, lang: rank[f[3]] ?? 1 }, old = seen.get(f[8]); if (old && f[8]) { if (rec.lang > old.lang) Object.assign(old, { n: rec.n, lang: rec.lang }); continue; } seen.set(f[8] || f[0], rec); water.push(rec);
  if (RUNNING.has(rec.kind)) { const k = Math.floor(rec.x / CELL) * 4096 + Math.floor(rec.y / CELL); (spots.get(k) ?? spots.set(k, []).get(k)).push(rec); }
}
let given = 0; for (const v of [...rivers].sort((a, b) => b.area - a.area)) {
  const last = v.runs.at(-1); if (last.n >= 0 || (v.down < 0 && v.area > 5000)) { for (const s of near(v.p.at(-1), 2.5)) if (s.n === names[last.n]) s.taken = true; continue; }
  const got = near(v.p.at(-1), 3).filter((s) => !s.taken).map((s) => [s, Math.min(...v.p.slice(-12).map((q) => km(q, [s.x, s.y])))]).filter((x) => x[1] < 1.6).filter((x) => x[0].scale >= (v.area > 20000 ? 1e6 : v.area > 5000 ? 250000 : 0)).sort((a, b) => b[0].scale - a[0].scale || a[1] - b[1])[0];
  if (got) { got[0].taken = true; last.n = idOf(got[0].n); v.runs = fold(v.runs); given++; }
}
function near(q, far) { const o = [], cx = Math.floor(q[0] / CELL), cy = Math.floor(q[1] / CELL); for (let i = -2; i <= 2; i++) for (let j = -1; j <= 1; j++) for (const s of spots.get((cx + i) * 4096 + cy + j) ?? []) if (km(q, [s.x, s.y]) < far) o.push(s); return o; }
log(`${given} rivers named from the database;`, share());

// ------------------------------------------------------------ one spelling per river, and no tributary's name at its mouth
const plain = (n) => n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\b(river|riviere|fleuve|ruisseau|la|le|de|du|des|aux?)\b/g, '').replace(/[^a-z0-9]+/g, '');
for (const v of rivers) {
  const total = new Map(); for (const u of v.runs) if (u.n >= 0) { const k = plain(names[u.n]), m = total.get(k) ?? total.set(k, new Map()).get(k); m.set(u.n, (m.get(u.n) ?? 0) + u.km); }
  for (const u of v.runs) if (u.n >= 0) u.n = [...total.get(plain(names[u.n]))].sort((a, b) => b[1] - a[1])[0][0];
  const z = v.runs.at(-1), y = v.runs.at(-2); if (y && y.n >= 0 && !isLake(y.n) && !isLake(z.n) && z.km < 110 && (z.n < 0 || y.km > z.km || (v.area > 5000 && /^Ruisseau|(Creek|Brook)$/.test(names[z.n])))) z.n = y.n;
  v.runs = fold(v.runs);
}
fs.writeFileSync(`${work}/canada.rivers.json`, `[${rivers.map((v) => JSON.stringify({ id: v.id, to: v.to, out: v.down < 0, area: Math.round(v.area), p: v.p.map((q) => [Math.round((q[0] + 180) * Q), Math.round((q[1] + 90) * Q)]), runs: v.runs.map((r) => [r.n < 0 ? '' : names[r.n], r.from, r.to]), cells: v.chain.map((c) => [c.cell, Math.round(c.up), c.p.length]) })).join(',\n')}]`);
fs.writeFileSync(`${work}/canada.water.json`, JSON.stringify(water.map((w) => [w.n, w.kind, w.x, w.y, w.scale])));
for (const v of [...rivers].sort((a, b) => b.area - a.area).slice(0, 34)) console.log(Math.round(v.area), v.runs.map((r) => `${r.n < 0 ? '?' : names[r.n]} ${Math.round(r.km)}`).join(' > '), v.down < 0 ? '(leaves)' : v.to >= 0 ? '' : '(sea)');
