/**
 * Prepares the river network: tapered lines for drawing, and a connected version for tracing water downstream.
 *   node pipeline/rivers.mjs <mainstems.gpkg> <work-dir> <public-data-dir> [canada.rivers.json]
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { STRIDE, loadNet, typed } from './mesh.mjs';
import { importance, workspace } from './simplify.mjs';

const [gpkg, work, out, canada] = process.argv.slice(2), Q = 1e4, t0 = Date.now();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(5) + 's', ...a);
const db = new DatabaseSync(gpkg, { readOnly: true });
const rows = db.prepare('select id, name_at_outlet name, downstream_mainstem_id down, lengthkm km, outlet_drainagearea_sqkm area, geom from mainstems where superseded = 0').all();

const parse = (u8) => { // GeoPackage header, then WKB (Multi)LineString
  const b = Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength), env = [0, 32, 48, 48, 64][(b[3] >> 1) & 7];
  let o = 8 + env; const pts = [];
  const line = () => { o += 5; const n = b.readUInt32LE(o); o += 4; for (let i = 0; i < n; i++, o += 16) pts.push(Math.round((b.readDoubleLE(o) + 180) * Q), Math.round((b.readDoubleLE(o + 8) + 90) * Q)); };
  if (b.readUInt32LE(o + 1) % 1000 === 5) { const n = b.readUInt32LE(o + 5); o += 9; for (let i = 0; i < n; i++) line(); } else line();
  return pts;
};
const rowIds = new Set(rows.map((r) => r.id)); let W = workspace(1 << 16);
const R = rows.map((r) => {
  const p = parse(r.geom), n = p.length / 2; if (n > W.xs.length) W = workspace(n * 2);
  for (let i = 0; i < n; i++) { W.xs[i] = p[i * 2]; W.ys[i] = p[i * 2 + 1]; }
  const v = importance(W.xs, W.ys, n, W), x = [], y = [], imp = [];
  for (let i = 0; i < n; i++) if (v[i] >= 40) { x.push(p[i * 2]); y.push(p[i * 2 + 1]); imp.push(Math.min(v[i], 1e7)); }
  return { id: r.id, name: r.name || '', down: r.down?.split('/').pop() ?? '', km: r.km, area: r.area, x, y, imp };
});
// ---- Canada's rivers, joined to the U.S. ones where they cross the border
if (canada) {
  const list = JSON.parse(fs.readFileSync(canada)), home = R.length; let cross = 0;
  // A river that changes name becomes several, end to end, so each stretch keeps its own.
  const near = (v, [x, y]) => { let b = 0, d = Infinity; const k = Math.cos((y / Q - 90) * Math.PI / 180); v.p.forEach((q, i) => { const e = ((q[0] - x) * k) ** 2 + (q[1] - y) ** 2; if (e < d) { d = e; b = i; } }); return b; };
  const part = (v, i) => { const k = v.runs.findIndex((u) => i <= u[2]); return k < 0 ? v.runs.length - 1 : k; };
  for (const v of list) {
    if (v.p.length < 2) continue; const up = []; for (const [, a, n] of v.cells) for (let i = up.length ? 1 : 0; i < n; i++) up.push(a);
    v.runs.forEach(([name, from, to], j) => {
      const p = v.p.slice(from, to + 1), n = p.length, last = j === v.runs.length - 1; if (n > W.xs.length) W = workspace(n * 2); p.forEach(([x, y], i) => { W.xs[i] = x; W.ys[i] = y; });
      const s = importance(W.xs, W.ys, n, W), x = [], y = [], imp = []; p.forEach((q, i) => { if (s[i] >= 120) { x.push(q[0]); y.push(q[1]); imp.push(Math.min(s[i], 1e7)); } });
      let km = 0; for (let i = 1; i < x.length; i++) km += Math.hypot((x[i] - x[i - 1]) * Math.cos((y[i] / Q - 90) * Math.PI / 180), y[i] - y[i - 1]) * 0.01113;
      const t = last && v.to >= 0 ? list[v.to] : null;
      R.push({ id: `ca${v.id}.${j}`, name, down: !last ? `ca${v.id}.${j + 1}` : t ? `ca${t.id}.${part(t, near(t, v.p.at(-1)))}` : '', km, area: last ? v.area : up[Math.min(to, up.length - 1)] ?? v.area, x, y, imp, out: last && v.out });
    });
  }
  const cells = new Map(), C = 400, put = (r, i) => r.x.forEach((x, k) => { const c = Math.floor(x / C) * 40000 + Math.floor(r.y[k] / C); (cells.get(c) ?? cells.set(c, []).get(c)).push([x, r.y[k], i]); });
  R.forEach((r, i) => { if (Math.max(...r.y.slice(-1), r.y[0]) > 1310000) put(r, i); });
  const meet = (r, i, abroad) => { const x = r.x.at(-1), y = r.y.at(-1), k = Math.cos((y / Q - 90) * Math.PI / 180); let best = -1, d = 3.5; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const p of cells.get((Math.floor(x / C) + a) * 40000 + Math.floor(y / C) + b) ?? []) { if ((p[2] >= home) !== abroad || p[2] === i || R[p[2]].area < r.area * 0.6) continue; const e = Math.hypot((p[0] - x) * k, p[1] - y) * 0.01113; if (e < d) { d = e; best = p[2]; } } return best; };
  R.forEach((r, i) => { if (i < home ? r.y.at(-1) > 1360000 && !rowIds.has(r.down) : r.out) { const j = meet(r, i, i < home); if (j >= 0) { r.down = R[j].id; cross++; } } });
  log(`${list.length} Canadian rivers added, ${cross} rivers joined across the border`);
}
const index = new Map(R.map((r, i) => [r.id, i])), kids = R.map(() => []);
const near = (r, x, y) => { let b = 0, d = Infinity; const k = Math.cos((y / Q - 90) * Math.PI / 180); for (let i = 0; i < r.x.length; i++) { const e = ((r.x[i] - x) * k) ** 2 + (r.y[i] - y) ** 2; if (e < d) { d = e; b = i; } } return [b, Math.sqrt(d) * 11.132]; };
let gaps = 0;
R.forEach((r, i) => {
  r.to = index.get(r.down) ?? -1; r.join = -1; if (r.to < 0) return;
  const [j, d] = near(R[r.to], r.x.at(-1), r.y.at(-1)); if (d > 5000) { gaps++; r.to = -1; return; }
  r.join = j; kids[r.to].push(i);
});
// Drainage area along each river, so lines swell where tributaries come in.
R.forEach((r, i) => {
  const n = r.x.length, a = new Float64Array(n), inflow = new Float64Array(n); let sum = 0;
  for (const k of kids[i]) { inflow[R[k].join] += R[k].area; sum += R[k].area; }
  const own = Math.max(r.area - sum, r.area * 0.02); let acc = 0;
  for (let j = 0; j < n; j++) { acc += inflow[j]; a[j] = Math.min(r.area, acc + own * ((j + 1) / n)); }
  r.at = a;
});
log(`${R.length} rivers, ${R.reduce((s, r) => s + r.x.length, 0)} points, ${R.filter((r) => r.to >= 0).length} linked downstream, ${gaps} links dropped for gaps`);
fs.writeFileSync(`${work}/rivers.json`, JSON.stringify(R.map((r) => ({ name: r.name, area: r.area, x: r.x, y: r.y, imp: r.imp.map(Math.round), at: [...r.at].map(Math.round) }))));

// ---- the point where each HUC12 hands its water on, tied to a river where one crosses
const { to, U, linked } = JSON.parse(fs.readFileSync(`${work}/units.json`)), N = to.length, area = U[8].map((u) => u.up), net = loadNet(work);
net.A = typed(`${work}/arcs.sorted.bin`, Int32Array);
// Links added by hand are unknown to the river data, so leave their water out when matching sizes.
for (const i of linked) for (let c = to[i]; c >= 0; c = to[c]) area[c] -= U[8][i].up;
const carries = area.map((a) => Math.log2(a + 1));
const CELL = 100, grid = new Map(), base = []; let total = 0; // 0.01 degree cells
const T = R.map((r) => { base.push(total); const keep = []; for (let i = 0; i < r.x.length; i++) if (r.imp[i] >= 180) keep.push(i); total += keep.length; return keep; });
const slot = (cx, cy) => cx * 40000 + cy;
R.forEach((r, ri) => T[ri].forEach((i, k) => {
  const add = (x, y, a) => { const c = slot(Math.floor(x / CELL), Math.floor(y / CELL)), l = grid.get(c); const v = [x, y, base[ri] + k, a]; l ? l.push(v) : grid.set(c, [v]); };
  add(r.x[i], r.y[i], r.at[i]);
  const j = T[ri][k + 1]; if (j === undefined) return;
  const s = Math.floor(Math.hypot(r.x[j] - r.x[i], r.y[j] - r.y[i]) / 25); // fill long straight runs
  for (let q = 1; q < s; q++) add(r.x[i] + ((r.x[j] - r.x[i]) * q) / s, r.y[i] + ((r.y[j] - r.y[i]) * q) / s, r.at[i]);
}));
const snap = new Int32Array(N).fill(-1), score = new Float64Array(N).fill(Infinity), px = new Int32Array(N), py = new Int32Array(N), run = new Int32Array(N);
U[8].forEach((u, h) => { px[h] = Math.round((u.pt[0] + 180) * Q); py[h] = Math.round((u.pt[1] + 90) * Q); }); // until a shared border gives a better spot
const { A } = net;
for (let a = 0; a < net.n; a++) {
  const r = A[a * STRIDE + 2], l = A[a * STRIDE + 3], s = A[a * STRIDE], c = A[a * STRIDE + 1];
  for (const [h, o] of [[r, l], [l, r]]) {
    if (h < 0 || !(to[h] >= 0 ? to[h] === o : o < 0 || true)) continue;
    const real = to[h] >= 0 || o < 0; if (real && c > run[h]) { run[h] = c; px[h] = net.x[s + (c >> 1)]; py[h] = net.y[s + (c >> 1)]; }
    for (let i = s; i < s + c; i++) {
      const X = net.x[i], Y = net.y[i], k = Math.cos((Y / Q - 90) * Math.PI / 180), cx = Math.floor(X / CELL), cy = Math.floor(Y / CELL);
      for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (const p of grid.get(slot(cx + u, cy + v)) ?? []) {
        const d = Math.hypot((p[0] - X) * k, p[1] - Y) * 11.132; if (d > 900) continue;
        const off = Math.abs(Math.log2(p[3] + 1) - carries[h]); if (off > 1.6) continue; // must carry about as much water as this unit passes on
        const sc = off + d / 400;
        if (sc < score[h]) { score[h] = sc; snap[h] = p[2]; }
      }
    }
  }
}
log(`${snap.reduce((s, v) => s + (v >= 0), 0)} of ${N} outlets tied to a river`);

const deltas = [], start = []; R.forEach((r, ri) => { let x = 0, y = 0; T[ri].forEach((i, k) => { if (!k) start.push(r.x[i], r.y[i]); else deltas.push(r.x[i] - x, r.y[i] - y); x = r.x[i]; y = r.y[i]; }); });
if (deltas.some((d) => Math.abs(d) > 32767)) throw new Error('river step too long for 16 bits');
fs.mkdirSync(out, { recursive: true });
const gz = (name, buf) => { const z = zlib.gzipSync(buf, { level: 9 }); fs.writeFileSync(`${out}/${name}.gz`, z); log(name, (z.length / 1e6).toFixed(2), 'MB'); };
const snapJoin = R.map((r) => { if (r.to < 0) return -1; const t = T[r.to]; let b = 0; while (b < t.length - 1 && t[b] < r.join) b++; return b; });
gz('rivers.json', JSON.stringify({ name: R.map((r) => r.name), to: R.map((r) => r.to), join: snapJoin, n: T.map((t) => t.length), km: R.map((r) => Math.round(r.km)), area: R.map((r) => Math.round(r.area)), start }));
gz('rivers.bin', Buffer.from(Int16Array.from(deltas).buffer));
gz('flow.bin', Buffer.concat([Int32Array.from(to), snap, px, py].map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength))));
