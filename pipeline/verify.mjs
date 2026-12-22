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
let failed = 0;
for (let L = 1; L <= 8; L++) {
  const of = new Int32Array(N); U[L].forEach((u, i) => of.fill(i, u.start, u.end));
  let bad = 0, total = 0, want = 0; const worst = [];
  assemble(net, of, U[L].length, pts).forEach((polys, i) => {
    const a = polys.flat().reduce((s, r) => s + area(r), 0), u = U[L][i], e = Math.abs(a - u.km2); total += a; want += u.km2;
    if (u.km2 > 0 && e > Math.max(3, u.km2 * 0.03)) { bad++; worst.push([e, `${u.name} ${u.code}: drawn ${a.toFixed(1)}, USGS ${u.km2}`]); }
  });
  if (bad > U[L].length * 0.005) failed++;
  console.log(`level ${L}: ${U[L].length} shapes, ${bad} off by more than 3%; total ${(total / 1e6).toFixed(3)} vs ${(want / 1e6).toFixed(3)} million km2`, worst.sort((a, b) => b[0] - a[0]).slice(0, 3).map((w) => w[1]).join(' | '));
}
console.log(`${broken.n} outlines failed to close`); if (broken.n) failed++;
let stuck = 0; for (let i = 0; i < N; i++) { let c = i, n = 0; while (to[c] >= 0 && n++ < 6000) c = to[c]; if (to[c] >= 0) stuck++; }
console.log(`${N - stuck} of ${N} watersheds reach an end point`); if (stuck) failed++;
process.exit(failed ? 1 : 0);
