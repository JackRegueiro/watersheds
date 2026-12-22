/**
 * Builds the table of watersheds at all eight levels: names, sizes, nesting, drainage links, colours.
 *   node pipeline/units.mjs <wbd-dir> <work-dir> [canada.links.json]
 */
import fs from 'node:fs';
import polylabel from 'polylabel';
import { readDbf } from './dbf.mjs';
import { readHierarchy, assignHuc6 } from './hierarchy.mjs';
import { STRIDE, loadNet, assemble, arcPoints, lon, lat } from './mesh.mjs';

const [wbd, work, crossing] = process.argv.slice(2), t0 = Date.now();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(5) + 's', ...a);
const regions = fs.readdirSync(wbd).filter((d) => /^\d\d$/.test(d) && (crossing || d !== '30')).sort(); // without the crossings file, the U.S. alone
const H = JSON.parse(fs.readFileSync(`${work}/huc12.json`)), N = H.length;
const names = {}; for (const d of [6, 8, 10]) for (const r of regions) for (const x of readDbf(`${wbd}/${r}/WBDHU${d}.dbf`)) names[x['huc' + d]] = x.name;

// ---- nesting. HUC12s are ordered so that every unit's members are one contiguous run.
const rows = readHierarchy(), trib = assignHuc6(rows, [...new Set(H.map((h) => h.huc.slice(0, 6)))].sort());
const order = [...H.keys()].sort((a, b) => trib.get(H[a].huc.slice(0, 6)) - trib.get(H[b].huc.slice(0, 6)) || (H[a].huc < H[b].huc ? -1 : 1));
const rank = new Int32Array(N); order.forEach((h, i) => (rank[h] = i));
const S = order.map((h) => H[h]);
const U = Array.from({ length: 9 }, () => []), of = Array.from({ length: 9 }, () => new Int32Array(N));
const tidy = (s = '') => s.replace(/^\d{6,12}(-|$)/, '').replace(/\s+/g, ' ').trim(); // some Alaskan units have a code for a name
const open = (L, i, u) => { U[L].push({ start: i, ...u }); };
let last = [];
for (let i = 0; i < N; i++) {
  const t = trib.get(S[i].huc.slice(0, 6)), chain = []; for (let r = t; r >= 0; r = rows[r].parent) chain.unshift(r);
  const ids = [null, ...chain, S[i].huc.slice(0, 6), S[i].huc.slice(0, 8), S[i].huc.slice(0, 10), S[i].huc];
  for (let L = 1, fresh = false; L <= 8; L++) {
    if (fresh || ids[L] !== last[L]) {
      fresh = true;
      const u = L <= 4 ? { name: rows[ids[L]].name, note: rows[ids[L]].note, code: '' } : { name: tidy(L === 8 ? S[i].name : names[ids[L]]), code: ids[L] };
      open(L, i, { ...u, parent: L > 1 ? U[L - 1].length - 1 : -1 });
    }
    of[L][i] = U[L].length - 1;
  }
  last = ids;
}
for (let L = 1; L <= 8; L++) U[L].forEach((u, i) => { u.end = U[L][i + 1]?.start ?? N; });
log('units per level', U.slice(1).map((u) => u.length).join(' '));

// ---- shared borders between HUC12s
const net = loadNet(work), adj = Array.from({ length: N }, () => new Map());
const remap = (h) => (h < 0 ? -1 : rank[h]);
for (let a = 0; a < net.n; a++) {
  const r = (net.A[a * STRIDE + 2] = remap(net.A[a * STRIDE + 2])), l = (net.A[a * STRIDE + 3] = remap(net.A[a * STRIDE + 3]));
  if (r < 0 || l < 0 || r === l) continue;
  const len = net.A[a * STRIDE + 1]; adj[r].set(l, (adj[r].get(l) ?? 0) + len); adj[l].set(r, (adj[l].get(r) ?? 0) + len);
}
fs.writeFileSync(`${work}/arcs.sorted.bin`, Buffer.from(net.A.buffer));

// ---- drainage links. End codes: -1 sea, -2 closed basin, -3 leaves the U.S. data into Canada, -4 into Mexico.
const at = new Map(S.map((s, i) => [s.huc, i]));
const SUPERIOR = '041800000200', MICHIGAN = '041900000200', HURON = '042400020200', ERIE = '042600000200', ONTARIO = '042800020200', STLAW = '042900010602';
// The dataset still points at retired Great Lakes codes and a few units outside the U.S.; send them to their replacements.
const FIX = {
  '040203000300': SUPERIOR, '041800000300': SUPERIOR, '041900000000': MICHIGAN, '041900000002': MICHIGAN, '040602000000': MICHIGAN, '040400010607': MICHIGAN,
  '042400000000': HURON, '042400000200': HURON, '042400000300': HURON, '040803000300': HURON, '041202000300': ERIE, '042600000300': ERIE,
  '042800020100': ONTARIO, '042800000200': ONTARIO, '041502000200': ONTARIO, '041503090000': STLAW,
  '010100090601': -1, '010900050406': -1, '031300130503': -1, '121102030000': -1, '200800000200': -1,
  '071200030305': '071200030306', '150503030310': '150503030607',
};
// Marked closed, but its largest way out is the Caloosahatchee Canal, which starts at Lake Hicpochee.
const LINK = { '030902010200': '030902050202', ...(crossing ? JSON.parse(fs.readFileSync(crossing)) : {}) };
const to = new Int32Array(N), loose = [];
S.forEach((s, i) => {
  const t = LINK[s.huc] ?? FIX[s.to] ?? s.to;
  if (crossing && s.to === '010100090601') { to[i] = -9; loose.push(i); } // a retired stretch of the St. John: carry on to the next one down
  else if (typeof t === 'number') to[i] = t;
  else if (at.has(t)) to[i] = at.get(t);
  else if (/^OCEAN/i.test(t)) to[i] = -1;
  else if (/^CLOSED/i.test(t)) to[i] = -2;
  else if (/^CANADA/i.test(t)) { to[i] = crossing ? -9 : -3; if (crossing) loose.push(i); }
  else if (/^MEXICO/i.test(t)) to[i] = -4;
  else { to[i] = -9; loose.push(i); }
});
const reaches = (i, target) => { for (let c = i, n = 0; c >= 0 && n < 5000; c = to[c], n++) if (c === target) return true; return false; };
const upstream = () => { // drainage area accumulated down the links; also reports loops
  const deg = new Int32Array(N), acc = Float64Array.from(S, (s) => s.km2 || 0), q = []; let done = 0;
  for (const t of to) if (t >= 0) deg[t]++;
  for (let i = 0; i < N; i++) if (!deg[i]) q.push(i);
  while (q.length) { const i = q.pop(), t = to[i]; done++; if (t >= 0) { acc[t] += acc[i]; if (!--deg[t]) q.push(t); } }
  const loops = []; if (done < N) for (let i = 0; i < N; i++) if (deg[i] > 0) loops.push(i);
  return { acc, loops };
};
let { acc, loops } = upstream();
const rejoin = (i, avoid) => { // send to the neighbour carrying the most water that does not flow back here
  const n = [...adj[i].keys()].filter((j) => !avoid.has(j) && !reaches(j, i)).sort((a, b) => acc[b] - acc[a]);
  to[i] = n.length ? n[0] : -1; return n.length ? S[n[0]].name : 'sea';
};
loose.sort((a, b) => acc[b] - acc[a]).forEach((i) => log(`  relinked ${S[i].huc} ${S[i].name} -> ${rejoin(i, new Set())}`));
if (loops.length) { // cut each loop at the member with the best way out
  const left = new Set(loops);
  while (left.size) {
    let c = left.values().next().value; const seen = new Set(); while (!seen.has(c)) { seen.add(c); c = to[c]; }
    const loop = new Set([c]); for (let k = to[c]; k !== c; k = to[k]) loop.add(k);
    let pick = null; for (const i of loop) for (const j of adj[i].keys()) if (!loop.has(j) && !reaches(j, i) && (!pick || acc[j] > acc[pick[1]])) pick = [i, j];
    if (pick) to[pick[0]] = pick[1]; else to[c] = -1;
    log(`  opened a ${loop.size}-unit loop at ${S[pick?.[0] ?? c].name}`);
    seen.forEach((i) => left.delete(i)); loop.forEach((i) => left.delete(i));
  }
}
({ acc, loops } = upstream()); if (loops.length) throw new Error('drainage loops remain: ' + loops.length);

// ---- per-unit facts
for (let L = 1; L <= 8; L++) U[L].forEach((u, i) => {
  let km2 = 0, out = -1; const st = new Map();
  for (let h = u.start; h < u.end; h++) {
    km2 += S[h].km2 || 0;
    for (const s of S[h].states.split(',')) if (s) st.set(s, (st.get(s) ?? 0) + (S[h].km2 || 0));
    if ((to[h] < 0 || of[L][to[h]] !== i) && (out < 0 || acc[h] > acc[out])) out = h;
  }
  u.km2 = Math.round(km2 * 10) / 10; u.states = [...st].sort((a, b) => b[1] - a[1]).map((s) => s[0]);
  u.outlet = out; u.to = to[out] < 0 ? to[out] : of[L][to[out]]; u.up = Math.round(acc[out]);
});

// ---- label point and bounds
const deg = arcPoints(net, () => 150, (x, y) => [lon(x), -lat(y)]), degCoarse = arcPoints(net, () => 1500, (x, y) => [lon(x), -lat(y)]);
const degFull = arcPoints(net, () => 0, (x, y) => [lon(x), -lat(y)]);
for (let L = 1; L <= 8; L++) assemble(net, of[L], U[L].length, L === 8 ? degFull : L === 7 ? deg : degCoarse).forEach((polys, i) => {
  const u = U[L][i]; if (!polys.length) throw new Error(`no shape: ${L} ${u.name}`);
  const k = Math.cos(polys[0][0][1] * Math.PI / 180), rings = polys[0].map((r) => { const o = []; for (let j = 0; j < r.length; j += 2) o.push([r[j] * k, r[j + 1]]); o.push(o[0]); return o; });
  let w = Infinity, e = -Infinity; for (const p of rings[0]) { w = Math.min(w, p[0]); e = Math.max(e, p[0]); }
  const c = polylabel(rings, (e - w) / 40); u.pt = [c[0] / k, -c[1]];
  // Bounds. The Aleutians cross the date line, so Alaska's far side counts as below -180. Oceans frame the lower 48 and Canada.
  const b = [Infinity, Infinity, -Infinity, -Infinity], alaska = S[u.start].huc.startsWith('19') || L === 1;
  for (const [r] of polys) for (let j = 0; j < r.length; j += 2) { let x = r[j]; const y = -r[j + 1]; if (L <= 1 && (x < -141.5 || x > -52 || y < 24) && i !== of[1][at.get('190603010101') ?? 0]) continue; if (alaska && x > 0) x -= 360; b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
  u.box = b;
});
log('labels and bounds');

// ---- colours: 12 hues x 6 shades. Neighbouring systems and major rivers get different hues; deeper units get shades.
const links = (L) => { const g = Array.from({ length: U[L].length }, () => new Set()); for (let i = 0; i < N; i++) for (const j of adj[i].keys()) if (of[L][i] !== of[L][j]) g[of[L][i]].add(of[L][j]); return g; };
const HUES = 12, SHADES = 6;
const paint = (L, options, clash, preset) => {
  const g = links(L), color = new Int32Array(U[L].length).fill(-1), used = new Float64Array(options);
  const ids = [...U[L].keys()].sort((a, b) => U[L][b].km2 - U[L][a].km2);
  for (const i of ids) { const p = preset?.(i); if (p >= 0) { color[i] = p; used[p] += U[L][i].km2; } }
  let bad = 0;
  for (const i of ids) if (color[i] < 0) {
    const cost = new Float64Array(options); for (const j of g[i]) if (color[j] >= 0 && clash(i, j)) cost[color[j]] += 1e9;
    for (let c = 0; c < options; c++) cost[c] += used[c];
    let b = 0; for (let c = 1; c < options; c++) if (cost[c] < cost[b]) b = c;
    if (cost[b] >= 1e9) bad++; color[i] = b; used[b] += U[L][i].km2;
  }
  return { color, bad };
};
const p2 = paint(2, HUES, () => true), big = U[2].map((_, i) => U[3].map((u, j) => [u, j]).filter(([u]) => u.parent === i).sort((a, b) => b[0].km2 - a[0].km2)[0][1]);
const p3 = paint(3, HUES, () => true, (i) => (big[U[3][i].parent] === i ? p2.color[U[3][i].parent] : -1));
U[1].forEach((u, i) => (u.c = i)); U[2].forEach((u, i) => (u.c = p2.color[i] * SHADES + 2)); U[3].forEach((u, i) => (u.c = p3.color[i] * SHADES + 2));
const report = [p2.bad, p3.bad];
for (let L = 4; L <= 8; L++) {
  const major = (i) => of[3][U[L][i].start], p = paint(L, SHADES, (i, j) => p3.color[major(i)] === p3.color[major(j)]);
  U[L].forEach((u, i) => (u.c = p3.color[major(i)] * SHADES + p.color[i])); report.push(p.bad);
}
log('neighbours sharing a colour, levels 2-8:', report.join(' '));

fs.writeFileSync(`${work}/units.json`, JSON.stringify({ U, to: [...to], types: S.map((s) => s.type), linked: ['030902010200'].map((h) => at.get(h)) }));
const ends = {}; for (let i = 0; i < N; i++) { let c = i; while (to[c] >= 0) c = to[c]; const k = U[1][of[1][i]].name + ' => ' + (to[c] === -2 ? 'closed' : U[1][of[1][c]].name); ends[k] = (ends[k] ?? 0) + (S[i].km2 || 0); }
log('grouped under => actually ends in (thousand km2)'); for (const [k, v] of Object.entries(ends).sort((a, b) => b[1] - a[1])) console.log('   ', k, Math.round(v / 1000));
for (const n of ['Mississippi River', 'Ohio River', 'Missouri River', 'Columbia River']) for (const L of [2, 3]) for (const u of U[L]) if (u.name === n) console.log('   ', L, n, Math.round(u.km2), 'km2, upstream', u.up, '->', u.to < 0 ? u.to : U[L][u.to].name, u.box.map((x) => x.toFixed(1)).join(','));
