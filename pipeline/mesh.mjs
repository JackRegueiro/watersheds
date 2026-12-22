import fs from 'node:fs';

export const Q = 1e4, KEY = 1 << 21;
/** Integers per arc: first point, point count, unit on the right, unit on the left, then the true neighbour of each end. */
export const STRIDE = 8;
export const broken = { n: 0 }; // outlines that failed to close
export const typed = (file, T) => { const b = fs.readFileSync(file); return new T(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
export const lon = (x) => x / Q - 180, lat = (y) => y / Q - 90;

export function loadNet(work) {
  const A = typed(`${work}/arcs.bin`, Int32Array), n = A.length / STRIDE;
  return { n, A, x: typed(`${work}/x.bin`, Int32Array), y: typed(`${work}/y.bin`, Int32Array), imp: typed(`${work}/imp.bin`, Float32Array) };
}

const area2 = (p) => { let s = 0; for (let i = 0, n = p.length, j = n - 2; i < n; j = i, i += 2) s += p[j] * p[i + 1] - p[i] * p[j + 1]; return s; };
function inside(px, py, r) {
  let c = false;
  for (let i = 0, n = r.length, j = n - 2; i < n; j = i, i += 2)
    if ((r[i + 1] > py) !== (r[j + 1] > py) && px < ((r[j] - r[i]) * (py - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) c = !c;
  return c;
}

/**
 * Assemble the polygons of one level.
 * unitOf[h] is the unit of HUC12 h; points(arc) gives that arc's flat [x, y, ...] in the target projection
 * (y down). Returns, per unit, a list of polygons, each [outer, hole, ...] of flat rings.
 */
export function assemble(net, unitOf, count, points, minArea = 0) {
  const { A, n } = net, edges = Array.from({ length: count }, () => []);
  const cache = new Array(n);
  for (let a = 0; a < n; a++) {
    const r = A[a * STRIDE + 2], l = A[a * STRIDE + 3], ur = r < 0 ? -1 : unitOf[r], ul = l < 0 ? -1 : unitOf[l];
    if (ur === ul) continue;
    if (ur >= 0) edges[ur].push(a);
    if (ul >= 0) edges[ul].push(~a);
  }
  const endKey = (a, last) => { const i = last ? A[a * STRIDE] + A[a * STRIDE + 1] - 1 : A[a * STRIDE]; return net.x[i] * KEY + net.y[i]; };
  const pts = (a) => (cache[a] ??= points(a));
  const from = (e) => (e >= 0 ? endKey(e, false) : endKey(~e, true)), to = (e) => (e >= 0 ? endKey(e, true) : endKey(~e, false));
  // Direction in which a border leaves its junction, measured before simplification.
  const dirOut = (e) => { const a = (e >= 0 ? e : ~e) * STRIDE, i = e >= 0 ? A[a] : A[a] + A[a + 1] - 1, j = a + (e >= 0 ? 4 : 6); return Math.atan2(A[j + 1] - net.y[i], A[j] - net.x[i]); };
  const dirBack = (e) => dirOut(~e);

  return edges.map((list) => {
    const starts = new Map(), used = new Set(), rings = [];
    for (const e of list) { const k = from(e), l = starts.get(k); l ? l.push(e) : starts.set(k, [e]); }
    for (const first of list) {
      if (used.has(first)) continue;
      const ring = [];
      for (let e = first; ;) { // follow the boundary, always taking the turn that hugs this unit's own ground
        used.add(e);
        const p = pts(e >= 0 ? e : ~e), m = p.length;
        if (e >= 0) for (let i = 0; i < m - 2; i += 2) ring.push(p[i], p[i + 1]);
        else for (let i = m - 2; i > 0; i -= 2) ring.push(p[i], p[i + 1]);
        const out = (starts.get(to(e)) ?? []).filter((f) => f === first || !used.has(f)); let next = out[0];
        if (out.length > 1) { let least = Infinity; for (const f of out) { const t = turn(e, f); if (t < least) { least = t; next = f; } } }
        if (next === undefined) { // a few source outlines overlap; step across to the closest loose border
          const end = to(e), ex = Math.floor(end / KEY), ey = end % KEY, gap = (f) => { const k = from(f); return Math.hypot(Math.floor(k / KEY) - ex, (k % KEY) - ey); };
          let least = gap(first); next = first;
          for (const f of list) if (!used.has(f)) { const d = gap(f); if (d < least) { least = d; next = f; } }
          if (least * 0.0111 > 3) broken.n++; // wider than 3 km: worth knowing about
        }
        if (next === first) break;
        e = next;
      }
      let w = 0; // drop repeated points
      for (let i = 0; i < ring.length; i += 2) if (!w || ring[i] !== ring[w - 2] || ring[i + 1] !== ring[w - 1]) { ring[w] = ring[i]; ring[w + 1] = ring[i + 1]; w += 2; }
      while (w >= 2 && ring[0] === ring[w - 2] && ring[1] === ring[w - 1]) w -= 2;
      ring.length = w; if (w >= 6) rings.push(ring);
    }
    const outer = [], holes = [];
    for (const r of rings) { const s = area2(r); if (Math.abs(s) / 2 <= minArea) continue; (s > 0 ? outer : holes).push({ r, s: Math.abs(s) }); }
    outer.sort((a, b) => b.s - a.s);
    const polys = outer.map((o) => [o.r]);
    if (holes.length) {
      const box = outer.map(({ r }) => { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (let i = 0; i < r.length; i += 2) { if (r[i] < a) a = r[i]; if (r[i] > c) c = r[i]; if (r[i + 1] < b) b = r[i + 1]; if (r[i + 1] > d) d = r[i + 1]; } return [a, b, c, d]; });
      for (const { r: h, s } of holes) {
        const mx = (h[0] + h[2]) / 2, my = (h[1] + h[3]) / 2;
        for (let o = outer.length - 1; o >= 0; o--) { // smallest outer ring that contains it
          const b = box[o]; if (outer[o].s <= s || mx < b[0] || mx > b[2] || my < b[1] || my > b[3]) continue;
          if (inside(mx, my, outer[o].r)) { polys[o].push(h); break; }
        }
      }
    }
    return polys;
  });
  function turn(e, f) { let t = dirOut(f) - dirBack(e); while (t <= 1e-12) t += 2 * Math.PI; return t; } // counter-clockwise from the way we came
}

/** Points of an arc kept at the given interval (m), mapped through project(lon, lat) => [x, y]. */
export function arcPoints(net, interval, project) {
  return (a) => {
    const s = net.A[a * STRIDE], e = s + net.A[a * STRIDE + 1], out = [];
    for (let i = s; i < e; i++) {
      if (net.imp[i] < interval(net.y[i])) continue;
      const p = project(net.x[i], net.y[i]), w = out.length;
      if (w && out[w - 2] === p[0] && out[w - 1] === p[1] && i < e - 1) continue;
      out.push(p[0], p[1]);
    }
    return out;
  };
}
