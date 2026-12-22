/**
 * Compares the area of every assembled shape with the area USGS publishes for it, and checks nesting and links.
 *   node pipeline/verify.mjs <work-dir>
 */
import fs from 'node:fs';
import { broken, loadNet, typed, assemble, arcPoints, Q } from './mesh.mjs';

const work = process.argv[2], { U, to } = JSON.parse(fs.readFileSync(`${work}/units.json`)), N = U[8].length;
const net = loadNet(work); net.A = typed(`${work}/arcs.sorted.bin`, Int32Array);
const R = 6371.0072, rad = Math.PI / 180, k = R * R * rad / Q; // equal-area projection, so shoelace area is km2
const pts = arcPoints(net, () => 0, (x, y) => [x * k * 1e-3, -Math.sin((y / Q - 90) * rad) * 1e3]);
const area = (p) => { let s = 0; for (let i = 0, n = p.length, j = n - 2; i < n; j = i, i += 2) s += p[j] * p[i + 1] - p[i] * p[j + 1]; return s / 2; };
let failed = 0, shapes;
for (let L = 1; L <= 8; L++) {
  const of = new Int32Array(N); U[L].forEach((u, i) => of.fill(i, u.start, u.end));
  let bad = 0, total = 0, want = 0; const worst = [];
  shapes = assemble(net, of, U[L].length, pts); shapes.forEach((polys, i) => {
    const a = polys.flat().reduce((s, r) => s + area(r), 0), u = U[L][i], e = Math.abs(a - u.km2); total += a; want += u.km2;
    if (u.km2 > 0 && e > Math.max(3, u.km2 * 0.03)) { bad++; worst.push([e, `${u.name} ${u.code}: drawn ${a.toFixed(1)}, USGS ${u.km2}`]); }
  });
  if (bad > U[L].length * 0.005) failed++;
  console.log(`level ${L}: ${U[L].length} shapes, ${bad} off by more than 3%; total ${(total / 1e6).toFixed(3)} vs ${(want / 1e6).toFixed(3)} million km2`, worst.sort((a, b) => b[0] - a[0]).slice(0, 3).map((w) => w[1]).join(' | '));
}
// Every watershed's label point should lie in one watershed only. More means two sources cover the same ground.
{ const cell = 25, grid = new Map(), at = U[8].map((u) => [(u.pt[0] + 180) * Q * k * 1e-3, -Math.sin(u.pt[1] * rad) * 1e3]); at.forEach(([x, y], i) => { const key = Math.floor(x / cell * 100) * 1e6 + Math.floor(y / cell * 100); (grid.get(key) ?? grid.set(key, []).get(key)).push(i); });
  const inside = (x, y, rs) => { let c = false; for (const r of rs) for (let i = 0, n = r.length, j = n - 2; i < n; j = i, i += 2) if ((r[i + 1] > y) !== (r[j + 1] > y) && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) c = !c; return c; };
  const twice = []; shapes.forEach((polys, h) => { for (const p of polys) { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; const r = p[0]; for (let i = 0; i < r.length; i += 2) { a = Math.min(a, r[i]); c = Math.max(c, r[i]); b = Math.min(b, r[i + 1]); d = Math.max(d, r[i + 1]); }
    for (let x = Math.floor(a / cell * 100); x <= c / cell * 100; x++) for (let y = Math.floor(b / cell * 100); y <= d / cell * 100; y++) for (const i of grid.get(x * 1e6 + y) ?? []) if (i !== h && inside(...at[i], p)) twice.push(`${U[8][i].code} in ${U[8][h].code}`); } });
  console.log(`${twice.length} watersheds lie inside another one`, twice.slice(0, 6).join(', ')); if (twice.length > N * 0.0005) failed++; }
console.log(`${broken.n} outlines failed to close`); if (broken.n) failed++;
let stuck = 0; for (let i = 0; i < N; i++) { let c = i, n = 0; while (to[c] >= 0 && n++ < 6000) c = to[c]; if (to[c] >= 0) stuck++; }
console.log(`${N - stuck} of ${N} watersheds reach an end point`); if (stuck) failed++;
process.exit(failed ? 1 : 0);
