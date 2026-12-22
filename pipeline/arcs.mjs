/**
 * Turns the raw HUC12 polygons into a national network of shared border "arcs".
 *
 * Each border between two watersheds is stored once and simplified once, so neighbours always
 * meet exactly and every coarser level can be assembled from the same lines.
 *
 *   node pipeline/arcs.mjs <wbd-dir> <work-dir> [regions]
 *
 * Phases:  scan  (per region)  read + quantise polygons, find junctions inside the region
 *          seams (national)    find junctions along borders shared between regions
 *          cut   (per region)  cut rings into arcs at junctions and simplify them
 *          merge (national)    join the regions into one arc file
 */
import fs from 'node:fs';
import path from 'node:path';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { readDbf } from './dbf.mjs';
import { importance, workspace } from './simplify.mjs';

const Q = 1e4;            // grid: 1e-4 degrees, about 11 m
const KEY = 1 << 21;      // y < 180 * Q < 2^21
const BASE_INTERVAL = 30; // metres; finest detail kept

const key = (x, y) => x * KEY + y;
const typed = (file, T) => { const b = fs.readFileSync(file); return new T(b.buffer, b.byteOffset, b.byteLength / T.BYTES_PER_ELEMENT); };
const save = (file, arr) => {
  const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength), fd = fs.openSync(file, 'w');
  for (let o = 0; o < b.length; o += 1 << 28) fs.writeSync(fd, b, o, Math.min(1 << 28, b.length - o));
  fs.closeSync(fd);
};

class IndexHash {
  /** Open-addressing table mapping grid points to small integers. */
  constructor(n) { let c = 1024; while (c < n * 1.7) c *= 2; this.mask = c - 1; this.slot = new Int32Array(c); }
  hash(x, y) { let h = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca6b); h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); return (h ^ (h >>> 13)) & this.mask; }
}

// ---------------------------------------------------------------- scan
function scan(dir, out) {
  const fd = fs.openSync(path.join(dir, 'WBDHU12.shp'), 'r');
  const size = fs.fstatSync(fd).size, head = Buffer.alloc(8);
  let cap = Math.ceil(size / 16), X = new Int32Array(cap), Y = new Int32Array(cap), n = 0;
  const ringStart = [], ringPoly = [];
  for (let pos = 100, rec = 0; pos < size; rec++) {
    fs.readSync(fd, head, 0, 8, pos);
    const len = head.readInt32BE(4) * 2, buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, pos + 8);
    pos += 8 + len;
    if (buf.readInt32LE(0) === 0) continue;
    const parts = buf.readInt32LE(36), pts = buf.readInt32LE(40), base = 44 + parts * 4;
    const xy = new Float64Array(buf.buffer.slice(buf.byteOffset + base, buf.byteOffset + base + pts * 16));
    for (let p = 0; p < parts; p++) {
      const s = buf.readInt32LE(44 + p * 4), e = p + 1 < parts ? buf.readInt32LE(48 + p * 4) : pts, start = n;
      for (let i = s; i < e; i++) {
        const x = Math.round((xy[i * 2] + 180) * Q), y = Math.round((xy[i * 2 + 1] + 90) * Q);
        if (n > start && X[n - 1] === x && Y[n - 1] === y) continue;
        X[n] = x; Y[n] = y; n++;
      }
      while (n > start + 1 && X[n - 1] === X[start] && Y[n - 1] === Y[start]) n--;
      if (n - start < 3) { n = start; continue; }
      ringStart.push(start); ringPoly.push(rec);
    }
  }
  fs.closeSync(fd);
  X = X.subarray(0, n); Y = Y.subarray(0, n); ringStart.push(n);

  const first = new Int32Array(n), node = new Uint8Array(n), seen = new Uint8Array(n), T = new IndexHash(n);
  const prev = new Int32Array(n), next = new Int32Array(n);
  for (let r = 0; r + 1 < ringStart.length; r++) {
    const s = ringStart[r], e = ringStart[r + 1];
    for (let i = s; i < e; i++) { prev[i] = i === s ? e - 1 : i - 1; next[i] = i === e - 1 ? s : i + 1; }
  }
  const same = (a, b) => X[a] === X[b] && Y[a] === Y[b];
  for (let i = 0; i < n; i++) {
    let h = T.hash(X[i], Y[i]), f;
    while ((f = T.slot[h] - 1) >= 0 && !same(f, i)) h = (h + 1) & T.mask;
    if (f < 0) { T.slot[h] = i + 1; first[i] = i; seen[i] = 1; continue; }
    first[i] = f; if (seen[f] < 3) seen[f]++;
    const a = prev[i], b = next[i], c = prev[f], d = next[f];
    if (!((same(a, c) && same(b, d)) || (same(a, d) && same(b, c)))) node[f] = 1;
  }
  // Points used by one ring only (the region's outer edge) plus junctions, for matching across regions.
  let m = 0; for (let i = 0; i < n; i++) if (first[i] === i && (seen[i] === 1 || node[i])) m++;
  const seam = new Int32Array(m * 7); let o = 0;
  for (let i = 0; i < n; i++) if (first[i] === i && (seen[i] === 1 || node[i])) {
    seam.set([X[i], Y[i], X[prev[i]], Y[prev[i]], X[next[i]], Y[next[i]], node[i]], o); o += 7;
  }
  for (let i = 0; i < n; i++) node[i] = node[first[i]];
  save(out + '.x', X); save(out + '.y', Y); save(out + '.node', node); save(out + '.seam', seam);
  save(out + '.ring', Int32Array.from(ringStart)); save(out + '.poly', Int32Array.from(ringPoly));
  return `${(size / 16e6).toFixed(1)}M points -> ${(n / 1e6).toFixed(1)}M on grid, ${ringPoly.length} rings`;
}

// ---------------------------------------------------------------- seams
function seams(files, out) {
  const S = files.map((f) => typed(f, Int32Array)), total = S.reduce((a, s) => a + s.length / 7, 0);
  const A = new Int32Array(total * 7), T = new IndexHash(total);
  { let o = 0; for (const s of S) { A.set(s, o); o += s.length; } }
  const eq = (i, a, j, b) => A[i + a] === A[j + b] && A[i + a + 1] === A[j + b + 1];
  const isNode = new Uint8Array(total);
  for (let k = 0; k < total; k++) {
    const i = k * 7; let h = T.hash(A[i], A[i + 1]), f;
    while ((f = T.slot[h] - 1) >= 0 && !eq(f * 7, 0, i, 0)) h = (h + 1) & T.mask;
    if (f < 0) { T.slot[h] = k + 1; isNode[k] = A[i + 6]; continue; }
    const j = f * 7;
    if (A[i + 6] || !((eq(i, 2, j, 2) && eq(i, 4, j, 4)) || (eq(i, 2, j, 4) && eq(i, 4, j, 2)))) isNode[f] = 1;
  }
  const res = []; for (let k = 0; k < total; k++) if (isNode[k]) res.push(A[k * 7], A[k * 7 + 1]);
  save(out, Int32Array.from(res));
  return `${res.length / 2} junctions`;
}

// ---------------------------------------------------------------- cut
function cut(base, nodesFile) {
  const X = typed(base + '.x', Int32Array), Y = typed(base + '.y', Int32Array), node = typed(base + '.node', Uint8Array);
  const ring = typed(base + '.ring', Int32Array), poly = typed(base + '.poly', Int32Array);
  const N = typed(nodesFile, Int32Array), extra = new Set();
  for (let i = 0; i < N.length; i += 2) extra.add(key(N[i], N[i + 1]));
  for (let i = 0; i < X.length; i++) if (!node[i] && extra.has(key(X[i], Y[i]))) node[i] = 1;

  let W = null; const ws = (n) => (W && W.xs.length >= n ? W : (W = workspace(n * 2)));
  const known = new Map(); // first point -> [[second point, arc id], ...]
  const px = [], py = [], imp = [], arcs = [], sides = []; // sides: every unit seen to the [right, left]
  // arcs: start, count, right, left, first point, second point, second-to-last point
  const find = (a, b) => { const l = known.get(a); if (l) for (let i = 0; i < l.length; i += 2) if (l[i] === b) return l[i + 1]; return -1; };
  const put = (a, b, id) => { const l = known.get(a); if (l) l.push(b, id); else known.set(a, [b, id]); };

  const emit = (s, e, from, count, p) => {
    // Points from..from+count (wrapping) in ring s..e; polygon p lies on the right.
    const L = e - s, at = (i) => s + (from - s + i) % L, i0 = at(0), i1 = at(1), j0 = at(count), j1 = at(count - 1);
    const a = key(X[i0], Y[i0]), b = key(X[i1], Y[i1]), c = key(X[j0], Y[j0]), d = key(X[j1], Y[j1]);
    const fwd = a < c || (a === c && b <= d), k0 = fwd ? a : c, k1 = fwd ? b : d;
    let id = find(k0, k1);
    if (id < 0) {
      id = arcs.length; put(k0, k1, id);
      const n = count + 1, w = ws(n);
      for (let i = 0; i < n; i++) { const t = at(fwd ? i : count - i); w.xs[i] = X[t]; w.ys[i] = Y[t]; }
      const v = importance(w.xs, w.ys, n, w), start = px.length;
      if (a === c && n > 4) { // an islet: always keep enough points to leave a shape
        const top = Array.from({ length: n - 2 }, (_, i) => i + 1).sort((i, j) => v[j] - v[i]).slice(0, 3);
        for (const i of top) v[i] = Math.max(v[i], BASE_INTERVAL);
      }
      for (let i = 0; i < n; i++) if (v[i] >= BASE_INTERVAL) { px.push(w.xs[i]); py.push(w.ys[i]); imp.push(v[i]); }
      arcs.push([start, px.length - start, -1, -1, k0, k1, fwd ? d : b]); sides.push([[], []]);
    }
    sides[id][fwd ? 0 : 1].push(p);
  };

  for (let r = 0; r + 1 < ring.length; r++) {
    const s = ring[r], e = ring[r + 1], p = poly[r];
    let f = -1; for (let i = s; i < e; i++) if (node[i]) { f = i; break; }
    if (f < 0) { // no junctions: an island, or a lone hole. Start from its smallest point.
      f = s; for (let i = s; i < e; i++) if (key(X[i], Y[i]) < key(X[f], Y[f])) f = i;
      emit(s, e, f, e - s, p); continue;
    }
    for (let i = f, done = 0; done < e - s;) {
      let c = 1; while (!node[s + (i - s + c) % (e - s)]) c++;
      emit(s, e, i, c, p); done += c; i = s + (i - s + c) % (e - s);
    }
  }
  // A channel narrower than the grid folds onto itself, so one unit can lie on both sides; those uses cancel out.
  let clash = 0;
  const kept = arcs.filter((arc, id) => {
    const [r, l] = sides[id];
    for (let i = r.length - 1; i >= 0; i--) { const j = l.indexOf(r[i]); if (j >= 0) { r.splice(i, 1); l.splice(j, 1); } }
    if (r.length > 1 || l.length > 1) clash++;
    arc[2] = r[0] ?? -1; arc[3] = l[0] ?? -1;
    return r.length + l.length > 0;
  });
  save(base + '.arcs', Float64Array.from(kept.flat()));
  save(base + '.px', Int32Array.from(px)); save(base + '.py', Int32Array.from(py)); save(base + '.imp', Float32Array.from(imp));
  for (const x of ['x', 'y', 'node', 'seam', 'ring', 'poly']) fs.rmSync(`${base}.${x}`);
  return `${kept.length} arcs (${arcs.length - kept.length} folded, ${clash} overlapping), ${(px.length / 1e6).toFixed(2)}M points kept`;
}

// ---------------------------------------------------------------- driver
if (!isMainThread) {
  const { fn, args } = workerData;
  parentPort.postMessage({ scan, seams, cut }[fn](...args));
} else {
  const [wbd, work] = process.argv.slice(2);
  fs.mkdirSync(work, { recursive: true });
  const regions = (process.argv[4]?.split(',') ?? fs.readdirSync(wbd).filter((d) => /^\d\d$/.test(d) && fs.existsSync(`${wbd}/${d}/WBDHU12.shp`)))
    .sort((a, b) => fs.statSync(`${wbd}/${b}/WBDHU12.shp`).size - fs.statSync(`${wbd}/${a}/WBDHU12.shp`).size);
  const run = (fn, ...args) => new Promise((ok, no) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { fn, args }, resourceLimits: { maxOldGenerationSizeMb: 8192 } });
    w.on('message', ok); w.on('error', no);
  });
  const pool = async (items, size, fn) => { const q = [...items]; await Promise.all(Array.from({ length: size }, async () => { while (q.length) await fn(q.shift()); })); };
  const t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(4) + 's', ...a);

  await pool(regions, 5, async (r) => log('scan', r, await run('scan', `${wbd}/${r}`, `${work}/${r}`)));
  log('seams', await run('seams', regions.map((r) => `${work}/${r}.seam`), `${work}/nodes`));
  await pool(regions, 6, async (r) => log('cut', r, await run('cut', `${work}/${r}`, `${work}/nodes`)));

  // merge
  const recs = [], polyIndex = {}; regions.sort();
  for (const r of regions) {
    polyIndex[r] = recs.length;
    recs.push(...readDbf(`${wbd}/${r}/WBDHU12.dbf`).map((d) => ({ huc: d.huc12, name: d.name, km2: +d.areasqkm, states: d.states, to: d.tohuc, type: d.hutype, mod: d.humod })));
  }
  const ends = (k) => [Math.floor(k / KEY), k % KEY]; // true neighbours of each end, so junctions keep their order after simplifying
  const PX = [], PY = [], IM = [], arcs = [], known = new Map(); let base = 0, shared = 0;
  for (const r of regions) {
    const A = typed(`${work}/${r}.arcs`, Float64Array), off = polyIndex[r];
    PX.push(typed(`${work}/${r}.px`, Int32Array)); PY.push(typed(`${work}/${r}.py`, Int32Array)); IM.push(typed(`${work}/${r}.imp`, Float32Array));
    for (let i = 0; i < A.length; i += 7) {
      const right = A[i + 2] < 0 ? -1 : A[i + 2] + off, left = A[i + 3] < 0 ? -1 : A[i + 3] + off;
      if (right < 0 || left < 0) {
        const k = A[i + 4] + ':' + A[i + 5], other = known.get(k);
        if (other) { if (other[2] < 0 && right >= 0) { other[2] = right; shared++; continue; } if (other[3] < 0 && left >= 0) { other[3] = left; shared++; continue; } }
        const rec = [A[i] + base, A[i + 1], right, left, ...ends(A[i + 5]), ...ends(A[i + 6])]; known.set(k, rec); arcs.push(rec); continue;
      }
      arcs.push([A[i] + base, A[i + 1], right, left, ...ends(A[i + 5]), ...ends(A[i + 6])]);
    }
    base += PX.at(-1).length;
  }
  const join = (list, T) => { const o = new T(base); let at = 0; for (const l of list) { o.set(l, at); at += l.length; } return o; };
  save(`${work}/arcs.bin`, Int32Array.from(arcs.flat()));
  save(`${work}/x.bin`, join(PX, Int32Array)); save(`${work}/y.bin`, join(PY, Int32Array)); save(`${work}/imp.bin`, join(IM, Float32Array));
  fs.writeFileSync(`${work}/huc12.json`, JSON.stringify(recs));
  for (const r of regions) for (const x of ['arcs', 'px', 'py', 'imp']) fs.rmSync(`${work}/${r}.${x}`);
  log(`merged: ${recs.length} watersheds, ${arcs.length} arcs (${shared} joined across regions), ${(base / 1e6).toFixed(1)}M points, ${arcs.filter((a) => a[2] < 0 || a[3] < 0).length} outer`);
}
