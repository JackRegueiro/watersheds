/**
 * Cuts the watershed network and rivers into vector tiles, one worker per zoom and layer.
 *   node pipeline/tiles.mjs <work-dir> <public-data-dir>
 *
 * Writes areas.pmtiles (u1..u8) and lines.pmtiles (everything else), each small enough for static hosts.
 *
 * Layers: u1..u8 (watershed areas, by level), border (every boundary once, with r = the highest level it
 * separates), n1..n8 (label points), river.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { zxyToTileId } from 'pmtiles';
import { STRIDE, loadNet, typed, assemble, arcPoints, Q } from './mesh.mjs';
import { writePmtiles } from './pmtiles-writer.mjs';

const EXTENT = 4096, BUF = 64, MAXZ = 9, FIRST = [0, 0, 0, 0, 0, 0, 2, 4, 6]; // first zoom each level appears at
const metresPerPx = (z) => 59957 / 2 ** z; // at 40 degrees north, 512 px tiles
const interval = (z) => { const m = z === MAXZ ? 60 : metresPerPx(z) * 0.75, k = Math.cos(40 * Math.PI / 180); return (y) => (m * Math.cos((y / Q - 90) * Math.PI / 180)) / k; };
const project = (z) => { const W = EXTENT * 2 ** z; return (x, y) => { const s = Math.sin((y / Q - 90) * Math.PI / 180); return [Math.round((x / Q / 360) * W), Math.round((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * W)]; }; };

// ---------------------------------------------------------------- vector tile encoding
class Bytes {
  constructor(n = 1024) { this.b = Buffer.allocUnsafe(n); this.n = 0; }
  room(k) { if (this.n + k > this.b.length) { const b = Buffer.allocUnsafe(Math.max(this.b.length * 2, this.n + k)); this.b.copy(b, 0, 0, this.n); this.b = b; } }
  v(x) { this.room(10); while (x > 127) { this.b[this.n++] = (x % 128) | 128; x = Math.floor(x / 128); } this.b[this.n++] = x; }
  bytes(tag, buf) { this.v(tag); this.v(buf.length); this.room(buf.length); buf.copy(this.b, this.n); this.n += buf.length; }
  done() { return this.b.subarray(0, this.n); }
}
const zig = (x) => (x < 0 ? -x * 2 - 1 : x * 2);
class Layer {
  constructor(name) { this.name = name; this.keys = new Map(); this.vals = new Map(); this.f = new Bytes(4096); }
  add(type, id, props, parts, ox, oy) {
    const g = new Bytes(256); let cx = 0, cy = 0;
    for (const p of parts) {
      const q = []; for (let i = 0; i < p.length; i += 2) { const x = p[i] - ox, y = p[i + 1] - oy, n = q.length; if (!n || x !== q[n - 2] || y !== q[n - 1]) q.push(x, y); }
      if (type === 3) while (q.length > 2 && q[0] === q.at(-2) && q[1] === q.at(-1)) q.length -= 2;
      const n = q.length / 2; if (n < type) continue;
      g.v(9); g.v(zig(q[0] - cx)); g.v(zig(q[1] - cy)); cx = q[0]; cy = q[1];
      if (n > 1) { g.v(((n - 1) << 3) | 2); for (let i = 1; i < n; i++) { g.v(zig(q[i * 2] - cx)); g.v(zig(q[i * 2 + 1] - cy)); cx = q[i * 2]; cy = q[i * 2 + 1]; } }
      if (type === 3) g.v(15);
    }
    if (!g.n) return;
    const t = new Bytes(16); for (const k in props) { const v = props[k]; if (!this.keys.has(k)) this.keys.set(k, this.keys.size); const vk = typeof v + v; if (!this.vals.has(vk)) this.vals.set(vk, [this.vals.size, v]); t.v(this.keys.get(k)); t.v(this.vals.get(vk)[0]); }
    const f = new Bytes(g.n + 48); if (id >= 0) { f.v(8); f.v(id); } if (t.n) f.bytes(18, t.done()); f.v(24); f.v(type); f.bytes(34, g.done());
    this.f.bytes(18, f.done());
  }
  done() {
    if (!this.f.n) return null;
    const l = new Bytes(this.f.n + 256); l.v(120); l.v(2); l.bytes(10, Buffer.from(this.name)); l.room(this.f.n); this.f.done().copy(l.b, l.n); l.n += this.f.n;
    for (const k of this.keys.keys()) l.bytes(26, Buffer.from(k));
    for (const [, v] of this.vals.values()) { const e = new Bytes(16); if (typeof v === 'string') e.bytes(10, Buffer.from(v)); else { e.v(40); e.v(v); } l.bytes(34, e.done()); }
    l.v(40); l.v(EXTENT); const o = new Bytes(l.n + 8); o.bytes(26, l.done()); return o.done();
  }
}
class TileSet {
  constructor(z, name) { this.z = z; this.name = name; this.m = new Map(); }
  get(x, y) { const n = 2 ** this.z, k = x * n + y; let l = this.m.get(k); if (!l) this.m.set(k, (l = new Layer(this.name))); return l; }
  done() { const n = 2 ** this.z, out = []; for (const [k, l] of this.m) { const b = l.done(); if (b) out.push([Math.floor(k / n), k % n, new Uint8Array(b)]); } return out; }
}

// ---------------------------------------------------------------- clipping
function half(ring, axis, lim, sign) { // keep the side where sign * (coord - lim) <= 0
  const out = []; let px = ring[ring.length - 2], py = ring[ring.length - 1], pd = sign * ((axis ? py : px) - lim);
  for (let i = 0; i < ring.length; i += 2) {
    const x = ring[i], y = ring[i + 1], d = sign * ((axis ? y : x) - lim);
    if (d <= 0 !== pd <= 0) { const t = pd / (pd - d); axis ? out.push(Math.round(px + (x - px) * t), lim) : out.push(lim, Math.round(py + (y - py) * t)); }
    if (d <= 0) out.push(x, y); px = x; py = y; pd = d;
  }
  return out;
}
const cutPolys = (polys, axis, lim, sign) => { const o = []; for (const p of polys) { const r = half(p[0], axis, lim, sign); if (r.length < 6) continue; const q = [r]; for (let i = 1; i < p.length; i++) { const h = half(p[i], axis, lim, sign); if (h.length >= 6) q.push(h); } o.push(q); } return o; };
function spread(polys, x0, x1, y0, y1, emit) { // halve the tile range until one tile is left
  if (!polys.length) return;
  if (x0 === x1 && y0 === y1) return emit(x0, y0, polys);
  const axis = x1 - x0 >= y1 - y0 ? 0 : 1, a = axis ? y0 : x0, b = axis ? y1 : x1, m = (a + b) >> 1, edge = (m + 1) * EXTENT;
  const lo = cutPolys(polys, axis, edge + BUF, 1), hi = cutPolys(polys, axis, edge - BUF, -1);
  if (axis) { spread(lo, x0, x1, y0, m, emit); spread(hi, x0, x1, m + 1, y1, emit); } else { spread(lo, x0, m, y0, y1, emit); spread(hi, m + 1, x1, y0, y1, emit); }
}
function lines(tiles, z, p, sink) { // hand each tile the run of segments that touches it
  const max = 2 ** z - 1, live = new Map(), t = (v) => Math.max(0, Math.min(max, Math.floor(v / EXTENT)));
  for (let i = 2; i < p.length; i += 2) {
    let ax = p[i - 2], ay = p[i - 1]; const steps = Math.max(1, Math.ceil(Math.max(Math.abs(p[i] - ax), Math.abs(p[i + 1] - ay)) / 2048)), dx = (p[i] - ax) / steps, dy = (p[i + 1] - ay) / steps, sx = ax, sy = ay;
    for (let s = 1; s <= steps; s++) {
      const bx = s === steps ? p[i] : Math.round(sx + dx * s), by = s === steps ? p[i + 1] : Math.round(sy + dy * s);
      for (let x = t(Math.min(ax, bx) - BUF); x <= t(Math.max(ax, bx) + BUF); x++) for (let y = t(Math.min(ay, by) - BUF); y <= t(Math.max(ay, by) + BUF); y++) {
        const k = x * (max + 1) + y; let l = live.get(k);
        if (!l || l[l.length - 2] !== ax || l[l.length - 1] !== ay) { l = [ax, ay]; live.set(k, l); sink(x, y, l); }
        l.push(bx, by);
      }
      ax = bx; ay = by;
    }
  }
}

// ---------------------------------------------------------------- one zoom, one layer
function build({ work, z, kind, L, net, of, units }) {
  const top = 2 ** z - 1, clamp = (v) => Math.max(0, Math.min(top, v)), proj = project(z);
  if (kind === 'fill') {
    const T = new TileSet(z, 'u' + L), pts = arcPoints(net, interval(z), proj);
    assemble(net, of, units.c.length, pts, z === MAXZ ? 2 : 60).forEach((polys, id) => {
      const by = new Map();
      for (const p of polys) {
        let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; const r = p[0];
        for (let i = 0; i < r.length; i += 2) { if (r[i] < a) a = r[i]; if (r[i] > c) c = r[i]; if (r[i + 1] < b) b = r[i + 1]; if (r[i + 1] > d) d = r[i + 1]; }
        const f = (v) => clamp(Math.floor(v / EXTENT));
        spread([p], f(a - BUF), f(c + BUF), f(b - BUF), f(d + BUF), (x, y, q) => { const k = x * (top + 1) + y, e = by.get(k); e ? e[2].push(...q.flat()) : by.set(k, [x, y, q.flat()]); });
      }
      for (const [x, y, rings] of by.values()) T.get(x, y).add(3, id, { c: units.c[id] }, rings, x * EXTENT, y * EXTENT);
    });
    return T.done();
  }
  if (kind === 'border') {
    const T = new TileSet(z, 'border'), pts = arcPoints(net, interval(z), proj), most = FIRST.findLastIndex((f, l) => l && f <= z), sets = new Map();
    for (let a = 0; a < net.n; a++) {
      const r = net.A[a * STRIDE + 2], l = net.A[a * STRIDE + 3]; let rank = 0;
      if (r >= 0 && l >= 0) { rank = 1; while (rank < 9 && of[rank][r] === of[rank][l]) rank++; if (rank > most) continue; }
      const p = pts(a); if (p.length < 4) continue;
      lines(T, z, p, (x, y, line) => { const k = (x * (top + 1) + y) * 16 + rank, e = sets.get(k); e ? e[3].push(line) : sets.set(k, [x, y, rank, [line]]); });
    }
    for (const [x, y, r, ls] of [...sets.values()].sort((a, b) => b[2] - a[2])) T.get(x, y).add(2, -1, { r }, ls, x * EXTENT, y * EXTENT);
    return T.done();
  }
  if (kind === 'name') {
    const T = new TileSet(z, 'n' + L), ids = [...units.c.keys()].sort((a, b) => units.km2[b] - units.km2[a]);
    for (const id of ids) {
      if (!units.name[id] || (z < MAXZ && (Math.sqrt(units.km2[id]) * 1000) / metresPerPx(z + 1) < 34)) continue;
      const p = proj((units.pt[id][0] + 180) * Q, (units.pt[id][1] + 90) * Q), x = clamp(Math.floor(p[0] / EXTENT)), y = clamp(Math.floor(p[1] / EXTENT));
      T.get(x, y).add(1, id, { n: units.name[id], a: Math.round(units.km2[id]) }, [p], x * EXTENT, y * EXTENT);
    }
    return T.done();
  }
  if (kind === 'river') {
    const T = new TileSet(z, 'river'), R = JSON.parse(fs.readFileSync(`${work}/rivers.json`)), extra = JSON.parse(fs.readFileSync(`${work}/rivers-extra.json`));
    const min = [15, 15, 15, 15, 13, 12, 10, 8, 7, 0][z], int = interval(z); // smallest log2(km2) drawn
    const put = (name, q, p) => p.length >= 4 && lines(T, z, p, (x, y, l) => pend.push([x, y, name, q, l]));
    let pend = [];
    const flush = () => { const m = new Map(); for (const [x, y, name, q, l] of pend) { const k = x + '/' + y + '/' + q; const e = m.get(k); e ? e[4].push(l) : m.set(k, [x, y, name, q, [l]]); } for (const [x, y, n, q, ls] of m.values()) T.get(x, y).add(2, -1, n ? { q, n } : { q }, ls, x * EXTENT, y * EXTENT); pend = []; };
    for (const r of R.sort((a, b) => a.area - b.area)) {
      let cur = -1, p = [];
      for (let i = 0; i < r.x.length; i++) {
        const q = Math.round(Math.log2(r.at[i] + 1)); if (q !== cur) { const pt = proj(r.x[i], r.y[i]); if (cur >= min) { p.push(...pt); put(r.name, cur, p); } p = [...pt]; cur = q; continue; }
        if (q >= min && r.imp[i] >= int(r.y[i])) p.push(...proj(r.x[i], r.y[i]));
      }
      if (cur >= min) put(r.name, cur, p); flush();
    }
    for (const r of extra) if (r.q >= min) { const p = []; for (let i = 0; i < r.x.length; i++) p.push(...proj(r.x[i], r.y[i])); put(r.name, r.q, p); flush(); }
    return T.done();
  }
}

if (!isMainThread) {
  const net = workerData.net;
  parentPort.on('message', (job) => { const out = build({ ...job, net, work: workerData.work, of: job.kind === 'border' ? workerData.of : workerData.of[job.L], units: workerData.units[job.L] }); parentPort.postMessage(out, out.map((t) => t[2].buffer)); });
} else {
  const [work, dir] = process.argv.slice(2), t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(5) + 's', ...a);
  const share = (a) => { const s = new a.constructor(new SharedArrayBuffer(a.byteLength)); s.set(a); return s; };
  const net = loadNet(work); net.A = typed(`${work}/arcs.sorted.bin`, Int32Array); for (const k of ['A', 'x', 'y', 'imp']) net[k] = share(net[k]);
  const { U } = JSON.parse(fs.readFileSync(`${work}/units.json`)), N = U[8].length;
  const of = U.map((us) => { const a = new Int32Array(new SharedArrayBuffer(N * 4)); us.forEach((u, i) => a.fill(i, u.start, u.end)); return a; });
  const units = U.map((us) => ({ c: us.map((u) => u.c), km2: us.map((u) => u.km2), name: us.map((u) => u.name), pt: us.map((u) => u.pt) }));
  const jobs = []; for (let z = MAXZ; z >= 0; z--) { for (let L = 8; L >= 1; L--) if (z >= FIRST[L]) jobs.push({ z, L, kind: 'fill' }, { z, L, kind: 'name' }); jobs.push({ z, kind: 'border' }, { z, kind: 'river' }); }
  const rank = { fill: 0, river: 1, border: 2, name: 3 }; jobs.sort((a, b) => b.z - a.z || rank[a.kind] - rank[b.kind]);
  const tiles = new Map(), size = {};
  await Promise.all(Array.from({ length: 10 }, () => new Promise((ok, no) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { net, of, units, work }, resourceLimits: { maxOldGenerationSizeMb: 6144 } }); let job;
    const next = () => { job = jobs.shift(); if (!job) { w.terminate(); return ok(); } w.postMessage(job); };
    w.on('message', (out) => { const n = job.kind + (job.L ?? ''); for (const [x, y, b] of out) { const id = zxyToTileId(job.z, x, y), l = tiles.get(id); l ? l.push([n, b]) : tiles.set(id, [[n, b]]); size[n] = (size[n] ?? 0) + b.length; } next(); });
    w.on('error', no); next();
  })));
  log(`${tiles.size} tiles; raw MB by layer:`, Object.entries(size).map(([k, v]) => `${k} ${(v / 1e6).toFixed(1)}`).join(', '));
  const gzip = promisify(zlib.gzip);
  // Zooms 0-8 and zoom 9 go in separate files, because static hosts such as GitHub refuse files over 100 MB.
  for (const [file, want, from, to] of [['areas', true, 0, 8], ['areas', true, 9, 9], ['lines', false, 0, 8], ['lines', false, 9, 9]]) {
    const first = zxyToTileId(from, 0, 0), last = zxyToTileId(to + 1, 0, 0), picked = [...tiles].filter(([id]) => id >= first && id < last).map(([id, l]) => [id, l.filter((t) => t[0].startsWith('fill') === want)]).filter((t) => t[1].length).sort((a, b) => a[0] - b[0]);
    const done = new Array(picked.length), layers = new Set(); let at = 0;
    await Promise.all(Array.from({ length: 8 }, async () => { while (at < picked.length) { const i = at++, l = picked[i][1].sort((a, b) => (a[0] < b[0] ? -1 : 1)); l.forEach((t) => layers.add(t[0].replace('fill', 'u').replace('name', 'n'))); done[i] = await gzip(Buffer.concat(l.map((t) => t[1])), { level: 9 }); } }));
    const path = `${dir}/${file}-${from ? 'near' : 'far'}.pmtiles`;
    await writePmtiles(path, picked.map((t) => t[0]), done, { minZoom: from, maxZoom: to, bounds: [-180, -15, 180, 84], center: [-98, 45, 3], metadata: { name: `Watersheds: ${file}`, attribution: 'USGS Watershed Boundary Dataset, HydroBASINS', vector_layers: [...layers].sort().map((id) => ({ id, fields: {} })) } });
    log(`${path}: ${(fs.statSync(path).size / 1e6).toFixed(1)} MB; largest tile ${(Math.max(...done.map((d) => d.length)) / 1e3).toFixed(0)} kB`);
  }
}
