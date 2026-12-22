/**
 * Makes Canada look like one more USGS region ("30"), so the rest of the build treats it like the others.
 *   node --max-old-space-size=16000 pipeline/canada.mjs <canada-dir> <wbd-dir> <work-dir>
 *
 * Shapes and drainage come from HydroBASINS level 12. Grouping and names come from the government's work-unit index
 * (sub-drainage areas and sub-sub-drainage areas). Where USGS already covers a cross-border basin, its units are kept and
 * the Canadian ones are cut to meet them point for point.
 *
 * Codes: 30 + official drainage area (05 A A -> 05 01 01) + two running numbers. So 3005010103 02 lies in area 05AA.
 */
import fs from 'node:fs';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import mapshaper from 'mapshaper';
import { readDbf } from './dbf.mjs';

const Q = 1e4, KEY = 1 << 21, BORDER = ['01', '04', '09', '10', '17', '19'];
/** Calls each(record, rings) for a polygon shapefile; rings are flat [x, y, ...] arrays in degrees. */
function shapes(file, each) {
  const fd = fs.openSync(file, 'r'), size = fs.fstatSync(fd).size, head = Buffer.alloc(8);
  for (let pos = 100, rec = 0; pos < size; rec++) {
    fs.readSync(fd, head, 0, 8, pos); const len = head.readInt32BE(4) * 2, b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, pos + 8); pos += 8 + len;
    if (b.readInt32LE(0) === 0) continue;
    const parts = b.readInt32LE(36), n = b.readInt32LE(40), o = 44 + parts * 4, xy = new Float64Array(b.buffer.slice(b.byteOffset + o, b.byteOffset + o + n * 16));
    each(rec, Array.from({ length: parts }, (_, p) => xy.subarray(b.readInt32LE(44 + p * 4) * 2, (p + 1 < parts ? b.readInt32LE(48 + p * 4) : n) * 2)));
  }
  fs.closeSync(fd);
}
const gx = (x) => Math.round((x + 180) * Q), gy = (y) => Math.round((y + 90) * Q);
/** Directed edges between grid points. Adding one that is already there backwards removes both, so only outlines remain. */
class Edges {
  constructor(n) { let c = 1024; while (c < n * 1.8) c *= 2; this.mask = c - 1; this.slot = new Int32Array(c); this.e = new Int32Array(n * 5); this.n = 0; this.live = new Uint8Array(n); }
  add(ax, ay, bx, by, owner) {
    const flip = ax > bx || (ax === bx && ay > by), x = flip ? bx : ax, y = flip ? by : ay, u = flip ? ax : bx, v = flip ? ay : by;
    let h = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca6b) ^ Math.imul(u, 0xc2b2ae35) ^ Math.imul(v, 0x27d4eb2f); h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h = (h ^ (h >>> 13)) & this.mask;
    for (let k; (k = this.slot[h] - 1) >= 0; h = (h + 1) & this.mask) if (this.live[k]) { const o = k * 5, E = this.e; if (E[o] === bx && E[o + 1] === by && E[o + 2] === ax && E[o + 3] === ay) { this.live[k] = 0; return; } }
    this.slot[h] = this.n + 1; this.e.set([ax, ay, bx, by, owner], this.n * 5); this.live[this.n++] = 1;
  }
  *left() { for (let k = 0; k < this.n; k++) if (this.live[k]) yield this.e.subarray(k * 5, k * 5 + 5); }
}
/** Follow directed edges into closed rings of grid points, always hugging the inside at a crossing. */
function chain(list) { // list of [ax, ay, bx, by]
  const from = new Map(), key = (x, y) => x * KEY + y, used = new Uint8Array(list.length), rings = [];
  list.forEach((e, i) => { const k = key(e[0], e[1]), l = from.get(k); l ? l.push(i) : from.set(k, [i]); });
  for (let s = 0; s < list.length; s++) {
    if (used[s]) continue; const ring = [];
    for (let i = s; ;) {
      used[i] = 1; const e = list[i]; ring.push(e[0], e[1]);
      const next = (from.get(key(e[2], e[3])) ?? []).filter((j) => !used[j]); if (!next.length) break;
      let pick = next[0];
      if (next.length > 1) { const back = Math.atan2(e[1] - e[3], e[0] - e[2]); let least = Infinity; for (const j of next) { const f = list[j]; let t = Math.atan2(f[3] - f[1], f[2] - f[0]) - back; while (t <= 1e-12) t += 2 * Math.PI; if (t < least) { least = t; pick = j; } } } // inside lies to the right
      i = pick;
    }
    if (ring.length >= 6) rings.push(ring);
  }
  return rings;
}

if (!isMainThread) { // one USGS region: its whole outline, since a partial one doesn't close
  const { file, first } = workerData; let n = 0; shapes(file, (_, r) => { for (const p of r) n += p.length / 2; });
  const E = new Edges(n);
  shapes(file, (rec, rings) => { for (const p of rings) { let px = gx(p[p.length - 2]), py = gy(p[p.length - 1]); for (let i = 0; i < p.length; i += 2) { const x = gx(p[i]), y = gy(p[i + 1]); if (x === px && y === py) continue; E.add(px, py, x, y, first + rec); px = x; py = y; } } });
  const out = []; for (const e of E.left()) out.push(...e); parentPort.postMessage(Int32Array.from(out));
} else {
  const [dir, wbd, work] = process.argv.slice(2), t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(4) + 's', ...a);

  // ---------------------------------------------------------- 1. the outline of what USGS covers, with the unit behind each edge
  const huc = [], first = {}; for (const r of BORDER) { first[r] = huc.length; huc.push(...readDbf(`${wbd}/${r}/WBDHU12.dbf`).map((d) => ({ code: d.huc12, name: d.name, to: d.tohuc }))); }
  const cache = `${work}/us-outline.bin`; let edge;
  if (fs.existsSync(cache)) { const b = fs.readFileSync(cache); edge = new Int32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); } else {
    const got = [], todo = [...BORDER].sort((a, b) => fs.statSync(`${wbd}/${b}/WBDHU12.shp`).size - fs.statSync(`${wbd}/${a}/WBDHU12.shp`).size);
    await Promise.all([0, 1, 2].map(async () => { while (todo.length) { const r = todo.shift(); got.push(await new Promise((ok, no) => { const w = new Worker(new URL(import.meta.url), { workerData: { file: `${wbd}/${r}/WBDHU12.shp`, first: first[r] }, resourceLimits: { maxOldGenerationSizeMb: 8192 } }); w.on('message', ok); w.on('error', no); })); log('outline of region', r); } }));
    const E = new Edges(got.reduce((a, g) => a + g.length / 5, 0)); for (const g of got) for (let i = 0; i < g.length; i += 5) E.add(g[i], g[i + 1], g[i + 2], g[i + 3], g[i + 4]);
    const flat = []; for (const e of E.left()) flat.push(...e); edge = Int32Array.from(flat); fs.writeFileSync(cache, Buffer.from(edge.buffer));
  }
  const usEdges = []; for (let i = 0; i < edge.length; i += 5) usEdges.push([edge[i], edge[i + 1], edge[i + 2], edge[i + 3], edge[i + 4]]);
  const usRings = chain(usEdges); log(`USGS outline: ${usEdges.length} edges, ${usRings.length} rings`);

  // ---------------------------------------------------------- 2. rasters at 15 arc-seconds: official work units, and USGS coverage
  const W0 = -142, S0 = 41, RES = 240, COLS = 90 * RES, ROWS = 43 * RES;
  const fill = (rings, scale, put) => { // rings in degrees (scale false) or grid units; calls put(row, from, to)
    let lo = Infinity, hi = -Infinity; const lat = (v) => (scale ? v / Q - 90 : v), lon = (v) => (scale ? v / Q - 180 : v);
    for (const p of rings) for (let i = 1; i < p.length; i += 2) { const y = lat(p[i]); if (y < lo) lo = y; if (y > hi) hi = y; }
    const r0 = Math.max(0, Math.ceil((lo - S0) * RES - 0.5)), r1 = Math.min(ROWS - 1, Math.floor((hi - S0) * RES - 0.5)); if (r1 < r0) return;
    const cut = Array.from({ length: r1 - r0 + 1 }, () => []);
    for (const p of rings) { let ax = lon(p[p.length - 2]), ay = lat(p[p.length - 1]); for (let i = 0; i < p.length; i += 2) { const bx = lon(p[i]), by = lat(p[i + 1]); if (ay !== by) { const a = (Math.min(ay, by) - S0) * RES - 0.5, b = (Math.max(ay, by) - S0) * RES - 0.5; for (let r = Math.max(r0, Math.ceil(a)); r < b && r <= r1; r++) { const y = S0 + (r + 0.5) / RES; cut[r - r0].push(ax + ((bx - ax) * (y - ay)) / (by - ay)); } } ax = bx; ay = by; } }
    cut.forEach((c, k) => { c.sort((a, b) => a - b); for (let i = 0; i + 1 < c.length; i += 2) { const a = Math.max(0, Math.ceil((c[i] - W0) * RES - 0.5)), b = Math.min(COLS - 1, Math.ceil((c[i + 1] - W0) * RES - 0.5) - 1); if (b >= a) put(k + r0, a, b); } });
  };
  const index = readDbf(`${dir}/units/NHN_INDEX_22_INDEX_WORKUNIT_LIMIT_2.dbf`), unit = new Int16Array(COLS * ROWS), us = new Uint8Array(COLS * ROWS);
  shapes(`${dir}/units/NHN_INDEX_22_INDEX_WORKUNIT_LIMIT_2.shp`, (rec, rings) => { if (index[rec].wscssda.length === 4) fill(rings, false, (r, a, b) => unit.fill(rec + 1, r * COLS + a, r * COLS + b + 1)); });
  fill(usRings, true, (r, a, b) => us.fill(1, r * COLS + a, r * COLS + b + 1));
  log('rasters');

  // ---------------------------------------------------------- 3. choose the basins that lie in Canada and that USGS doesn't already cover
  const official = new Map(); // land in each official area, and how much of it our watersheds file under the same area
  const cells = [], spare = [], byId = new Map(), next = new Map();
  const nearCanada = (p) => { for (let i = 0; i < p.length; i += 4) { const c = Math.floor((p[i] - W0) * RES), r = Math.floor((p[i + 1] - S0) * RES); for (const [u, v] of [[0, 0], [-6, 0], [6, 0], [0, -6], [0, 6]]) if (r + v >= 0 && r + v < ROWS && c + u >= 0 && c + u < COLS && unit[(r + v) * COLS + c + u]) return true; } return false; };
  for (const f of ['ar', 'na']) {
    const rows = readDbf(`${dir}/basins/hybas_${f}_lev12_v1c.dbf`); rows.forEach((d) => next.set(+d.hybas_id, +d.next_down));
    shapes(`${dir}/basins/hybas_${f}_lev12_v1c.shp`, (rec, rings) => {
      const d = rows[rec], count = new Map(); let all = 0, covered = 0;
      if (rings[0][1] < 41 || rings[0][0] > -50) return;
      fill(rings, false, (r, a, b) => { for (let i = r * COLS + a, e = r * COLS + b; i <= e; i++) { all++; if (us[i]) covered++; else if (unit[i]) count.set(unit[i], (count.get(unit[i]) ?? 0) + 1); } });
      const grid = () => rings.map((p) => { const o = []; for (let i = 0; i < p.length - 2; i += 2) { const x = gx(p[i]), y = gy(p[i + 1]); if (o.length && o[o.length - 2] === x && o[o.length - 1] === y) continue; o.push(x, y); } return o; });
      // nearly all of it belongs to USGS: whatever thin strip is left over goes to a neighbour in step 5
      const leave = () => { if (!nearCanada(rings[0])) return; const c = { id: -d.hybas_id, km2: 0, near: true, spare: true, rings: grid() }; spare.push(c); byId.set(c.id, c); };
      if (!count.size || (all - covered) / all < 0.02) return leave();
      const [u] = [...count].sort((a, b) => b[1] - a[1])[0], a0 = (111.2 / RES) ** 2 * Math.cos((rings[0][1] * Math.PI) / 180); for (const [v, n] of count) { const w = index[v - 1].wscssda, k = index[u - 1].wscssda, o = official.get(w) ?? official.set(w, [0, 0]).get(w); o[0] += n * a0; if (w === k) o[1] += n * a0; } let mine = 0; for (const v of count.values()) mine += v; if (mine < (all - covered) * 0.25) return leave(); // mostly outside Canada
      const c = { id: +d.hybas_id, down: +d.next_down, km2: +d.sub_area, up: +d.up_area, pfaf: d.pfaf_id, endo: +d.endo, coast: +d.coast, unit: u - 1, near: covered > 0, rings: grid() };
      byId.set(c.id, c); cells.push(c);
    });
  }
  fs.writeFileSync(`${work}/canada.official.json`, JSON.stringify([...official]));
  log(`${cells.length} basins chosen, ${cells.filter((c) => c.near).length} of them along the USGS edge`);

  // ---------------------------------------------------------- 4. cut the ones along the edge, so both sides share the same points
  const corner = new Map(); for (const e of usEdges) { const k = (e[0] >> 6) * 65536 + (e[1] >> 6), l = corner.get(k); l ? l.push(e[0], e[1]) : corner.set(k, [e[0], e[1]]); }
  const onOutline = new Set(usEdges.map((e) => e[0] * KEY + e[1]));
  const snap = (x, y) => { // a crossing falls between two outline points; move it to the closer one
    const X = (x + 180) * Q, Y = (y + 90) * Q, rx = Math.round(X), ry = Math.round(Y); if ((Math.abs(X - rx) < 1e-4 && Math.abs(Y - ry) < 1e-4) || onOutline.has(rx * KEY + ry)) return [rx, ry];
    for (let w = 1; w < 40; w *= 2) { let best = null, d = Infinity; for (let i = (rx >> 6) - w; i <= (rx >> 6) + w; i++) for (let j = (ry >> 6) - w; j <= (ry >> 6) + w; j++) { const l = corner.get(i * 65536 + j); if (l) for (let k = 0; k < l.length; k += 2) { const e = Math.hypot((l[k] - X) * 0.6, l[k + 1] - Y); if (e < d) { d = e; best = [l[k], l[k + 1]]; } } } if (best && d < w * 64 * 0.6) return best; }
    return [rx, ry];
  };
  const area = (r) => { let s = 0; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) s += (r[i] - r[j]) * (2 + Math.sin((r[i + 1] / Q - 90) * (Math.PI / 180)) + Math.sin((r[j + 1] / Q - 90) * (Math.PI / 180))); return (s / 2 / Q) * (Math.PI / 180) * 6371.0072 ** 2; }; // clockwise is positive
  const deg = (r) => { const o = []; for (let i = 0; i < r.length; i += 2) o.push([r[i] / Q - 180, r[i + 1] / Q - 90]); o.push(o[0]); return o; };
  const edgeBox = new Set(); for (const e of usEdges) edgeBox.add((e[0] >> 9) * 65536 + (e[1] >> 9));
  const close = (c) => c.near || c.rings.some((r) => { for (let i = 0; i < r.length; i += 2) for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) if (edgeBox.has(((r[i] >> 9) + u) * 65536 + (r[i + 1] >> 9) + v)) return true; return false; });
  const near = [...cells, ...spare].filter(close), poly = (c) => { const outer = c.rings.filter((r) => area(r) > 0), holes = c.rings.filter((r) => area(r) <= 0); return outer.length === 1 ? { type: 'Polygon', coordinates: [outer[0], ...holes].map(deg) } : { type: 'MultiPolygon', coordinates: outer.map((r, i) => (i ? [deg(r)] : [deg(r), ...holes.map(deg)])) }; };
  const usPolys = usRings.filter((r) => { for (let i = 1; i < r.length; i += 2) if (r[i] > 1310000) return true; return false; });
  fs.writeFileSync(`${work}/near.json`, `{"type":"FeatureCollection","features":[${near.map((c) => JSON.stringify({ type: 'Feature', properties: { id: c.id }, geometry: poly(c) })).join(',\n')}]}`);
  const solid = usPolys.filter((r) => area(r) > 0), gaps = usPolys.filter((r) => area(r) <= 0); log(`cutting ${near.length} basins along ${solid.length} USGS outlines (${gaps.length} gaps inside them)`);
  { const fd = fs.openSync(`${work}/us.json`, 'w'); fs.writeSync(fd, '{"type":"FeatureCollection","features":['); solid.forEach((r, i) => fs.writeSync(fd, (i ? ',' : '') + JSON.stringify({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [deg(r)] } }) + '\n')); fs.writeSync(fd, ']}'); fs.closeSync(fd);
    fs.writeFileSync(`${work}/gaps.json`, JSON.stringify({ type: 'FeatureCollection', features: gaps.map((r) => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [deg([...Array(r.length / 2).keys()].reverse().flatMap((k) => [r[k * 2], r[k * 2 + 1]]))] } })) })); }
  await mapshaper.runCommands(`-i ${work}/us.json name=us ${gaps.length ? `-erase ${work}/gaps.json` : ''} -o ${work}/us-solid.json format=geojson force`);
  await mapshaper.runCommands(`-i ${work}/near.json name=near -erase ${work}/us-solid.json -explode -o ${work}/cut.json format=geojson force`);
  const cut = new Set(near), pieces = cells.filter((c) => !cut.has(c)).map((c) => ({ c, rings: c.rings }));
  for (const f of JSON.parse(fs.readFileSync(`${work}/cut.json`)).features) {
    if (!f.geometry) continue; const rings = f.geometry.coordinates.map((r) => { const o = []; for (const [x, y] of r) { const p = snap(x, y); if (!o.length || o[o.length - 2] !== p[0] || o[o.length - 1] !== p[1]) o.push(p[0], p[1]); } while (o.length > 2 && o[0] === o[o.length - 2] && o[1] === o[o.length - 1]) o.length -= 2; return o; }).filter((r) => r.length >= 6);
    if (!rings.length) continue; // orientation: outer clockwise, holes the other way
    const turned = rings.map((r, i) => ((area(r) > 0) === (i === 0) ? r : [...Array(r.length / 2).keys()].reverse().flatMap((k) => [r[k * 2], r[k * 2 + 1]])));
    pieces.push({ c: byId.get(f.properties.id), rings: turned, cut: true });
  }
  pieces.forEach((p) => (p.km2 = p.rings.reduce((s, r) => s + area(r), 0)));

  // ---------------------------------------------------------- 5. join slivers to the neighbour they share the longest edge with
  const side = new Map(), ek = (a, b, c, d) => `${a},${b},${c},${d}`; // only pieces along the cut can need joining
  const zone = pieces.filter((p) => p.cut || p.km2 < 2); const wanted = new Set(); for (const p of zone) for (const r of p.rings) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) wanted.add(ek(r[i], r[i + 1], r[j], r[j + 1]));
  pieces.forEach((p, k) => { for (const r of p.rings) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) { const e = ek(r[j], r[j + 1], r[i], r[i + 1]); if (wanted.has(e)) side.set(e, k); } });
  const small = (p) => p.km2 < 2 || (p.cut && p.km2 < 12 && p.km2 < p.c.km2 * 0.5), home = pieces.map((p, k) => (p.c.spare || small(p) ? -1 : k)); let joined = 0;
  const waiting = [...pieces.keys()].filter((k) => home[k] < 0 && (!pieces[k].c.spare || pieces[k].km2 < 40)).sort((a, b) => pieces[a].km2 - pieces[b].km2);
  for (let again = true; again;) { // each pass settles the ones that touch something settled, so strips behind strips get there too
    again = false;
    for (const k of waiting) if (home[k] < 0) {
      const share = new Map(); for (const r of pieces[k].rings) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) { const o = side.get(ek(r[i], r[i + 1], r[j], r[j + 1])); if (o !== undefined && home[o] >= 0) share.set(home[o], (share.get(home[o]) ?? 0) + Math.hypot((r[i] - r[j]) * 0.6, r[i + 1] - r[j + 1])); }
      const best = [...share].sort((a, b) => b[1] - a[1])[0]; if (best) { home[k] = best[0]; joined++; again = true; }
    }
  }
  let dropped = 0; for (const k of waiting) if (home[k] < 0) { if (!pieces[k].c.spare && pieces[k].km2 >= 0.5) home[k] = k; else dropped++; } // an island of its own, or a speck
  const size = pieces.map(() => 0), groups = new Map(); pieces.forEach((p, k) => { const g = home[k]; if (g < 0) return; size[g] += p.km2; (groups.get(g) ?? groups.set(g, []).get(g)).push(k); });
  // several pieces of one basin stay one watershed
  const main = new Map(); for (const g of groups.keys()) { const id = pieces[g].c.id, m = main.get(id); if (m === undefined || size[g] > size[m]) main.set(id, g); }
  const final = new Map(); for (const [g, ks] of groups) { const m = main.get(pieces[g].c.id); (final.get(m) ?? final.set(m, []).get(m)).push(...ks); }
  const out = []; for (const [g, ks] of final) {
    let rings = pieces[ks[0]].rings; if (ks.length > 1) { const E = new Edges(ks.reduce((n, k) => n + pieces[k].rings.reduce((m, r) => m + r.length / 2, 0), 0) + 4); for (const k of ks) for (const r of pieces[k].rings) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) E.add(r[j], r[j + 1], r[i], r[i + 1], 0); rings = chain([...E.left()].map((e) => [...e])); }
    out.push({ ...pieces[g].c, rings, area: rings.reduce((s, r) => s + area(r), 0) });
  }
  log(`${out.length} watersheds: ${joined} slivers joined to neighbours, ${dropped} specks dropped; ${(out.reduce((s, c) => s + c.area, 0) / 1e6).toFixed(3)} million km2`);
  fs.writeFileSync(`${work}/canada.cells.json`, `[${out.map((c) => JSON.stringify({ ...c, near: undefined })).join(',\n')}]`);

  // Inland lakes with no outlet can be specks in the source. Remember which watershed each one was joined to.
  const alive = new Set(out.map((c) => c.id)), sinks = []; pieces.forEach((p, k) => { if (p.c.endo === 2 && !alive.has(p.c.id) && home[k] >= 0) sinks.push([p.c.id, pieces[home[k]].c.id]); });

  // ---------------------------------------------------------- 6. which USGS units each one touches
  const owner = new Map(usEdges.map((e) => [ek(e[2], e[3], e[0], e[1]), e[4]])), touch = {};
  let matched = 0, loose = 0; for (const c of out) for (const r of c.rings) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) { const o = owner.get(ek(r[j], r[j + 1], r[i], r[i + 1])); if (o === undefined) { if (onOutline.has(r[i] * KEY + r[i + 1]) && onOutline.has(r[j] * KEY + r[j + 1])) loose++; continue; } matched++; const t = (touch[c.id] ??= {}); t[huc[o].code] = (t[huc[o].code] ?? 0) + 1; }
  fs.writeFileSync(`${work}/canada.touch.json`, JSON.stringify({ touch, next: [...next].filter(([k]) => byId.has(k)), sinks })); log(`${matched} edges shared with USGS units, ${loose} edges beside the outline with no match`);
}
