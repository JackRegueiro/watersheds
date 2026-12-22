const Q = 1e4, M_PER_UNIT = 111320 / Q;

export const workspace = (n) => ({
  xs: new Int32Array(n), ys: new Int32Array(n), prv: new Int32Array(n), nxt: new Int32Array(n),
  heap: new Int32Array(n), at: new Int32Array(n), area: new Float64Array(n),
});

/** Weighted Visvalingam: returns, per point, the interval (m) at which it disappears. */
export function importance(xs, ys, len, W) {
  const { prv, nxt, area, heap, at } = W;
  const tri = (a, b, c) => {
    const k = Math.cos((ys[b] / Q - 90) * Math.PI / 180);
    const ax = (xs[a] - xs[b]) * k, ay = ys[a] - ys[b], cx = (xs[c] - xs[b]) * k, cy = ys[c] - ys[b];
    const d = Math.hypot(ax, ay) * Math.hypot(cx, cy), cos = d ? (ax * cx + ay * cy) / d : 1;
    return Math.abs(ax * cy - ay * cx) / 2 * (1 - 0.7 * cos);
  };
  let hn = 0;
  const swap = (i, j) => { const a = heap[i], b = heap[j]; heap[i] = b; heap[j] = a; at[b] = i; at[a] = j; };
  const less = (i, j) => area[heap[i]] < area[heap[j]] || (area[heap[i]] === area[heap[j]] && heap[i] < heap[j]);
  const up = (i) => { while (i && less(i, (i - 1) >> 1)) { swap(i, (i - 1) >> 1); i = (i - 1) >> 1; } return i; };
  const down = (i) => { for (;;) { let c = 2 * i + 1; if (c >= hn) return; if (c + 1 < hn && less(c + 1, c)) c++; if (!less(c, i)) return; swap(c, i); i = c; } };
  for (let i = 0; i < len; i++) { prv[i] = i - 1; nxt[i] = i + 1; }
  area[0] = area[len - 1] = Infinity;
  for (let i = 1; i < len - 1; i++) { area[i] = tri(i - 1, i, i + 1); heap[hn] = i; at[i] = hn; up(hn++); }
  let max = 0;
  while (hn) {
    const i = heap[0]; if (area[i] > max) max = area[i]; else area[i] = max;
    hn--; if (hn) { heap[0] = heap[hn]; at[heap[0]] = 0; down(0); }
    const p = prv[i], q = nxt[i]; nxt[p] = q; prv[q] = p;
    if (p > 0) { area[p] = Math.max(max, tri(prv[p], p, q)); down(up(at[p])); }
    if (q < len - 1) { area[q] = Math.max(max, tri(p, q, nxt[q])); down(up(at[q])); }
  }
  for (let i = 0; i < len; i++) area[i] = Math.sqrt(area[i]) * 0.65 * M_PER_UNIT;
  return area;
}
