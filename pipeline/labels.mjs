/**
 * Labels for the everyday map: states, countries, seas, lakes, and what each stretch of a big river is called locally.
 *   node pipeline/labels.mjs <work-dir> <public-data-dir>
 *
 * Run it after export.mjs: it reads the finished tables.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import polylabel from 'polylabel';
import { createServer } from 'vite';

const [work, out] = process.argv.slice(2), Q = 1e4, read = (f) => fs.readFileSync(`${out}/${f}.gz`), json = (f) => JSON.parse(zlib.gunzipSync(read(f)));
globalThis.fetch = async (url) => new Response(read(String(url).split('data/')[1].replace(/\.gz$/, '')));
const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error', server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', optimizeDeps: { noDiscovery: true } });
const { Atlas } = await vite.ssrLoadModule('/src/data.ts'), { Flow, FLOWS, localName, distance } = await vite.ssrLoadModule('/src/flow.ts');
const atlas = await Atlas.open(); await atlas.openFine(); const flow = await Flow.open(), rivers = flow.rivers;

// ------------------------------------------------------------ rivers, named stretch by stretch
const BIG = 1000, outlets = rivers.name.map(() => []); // km2; smaller rivers keep the name in the tiles
flow.snap.forEach((v, h) => { if (v >= 0) outlets[flow.riverOf(v)].push([v, h]); });
const lines = [], renamed = new Map(), wrong = new Set(); // wrong: names that the tiles put on small stretches known locally as something else
rivers.name.forEach((mouth, r) => {
  const on = outlets[r].sort((a, b) => a[0] - b[0]); if (!on.length) return;
  const called = (n) => (mouth.startsWith(`${n} of `) ? mouth : n.replace('Prarie', 'Prairie')); // "Red River" is short for the Red River of the North there
  const names = on.map(([, h]) => called(localName(atlas.official({ L: 8, i: h })))), uses = new Map(); for (const n of names) uses.set(n, (uses.get(n) ?? 0) + 1);
  let runs = [], from = flow.base[r];
  on.forEach(([v, h], k) => { // an outlet is the lower end of its unit, so it names the stretch above it
    const n = names[k] === mouth || (FLOWS.test(names[k]) && uses.get(names[k]) > 1) ? names[k] : '', last = runs.at(-1), up = atlas.upstreamKm2({ L: 8, i: h });
    if (v === from) return; let km = 0; for (let i = from + 1; i <= v; i++) km += distance(flow.at(i - 1), flow.at(i));
    if (last && (last.n === n || !n)) Object.assign(last, { to: v, km: last.km + km, up: Math.max(last.up, up) }); else runs.push({ n, from, to: v, km, up }); from = v;
  });
  if (!runs.length) return;
  const end = flow.base[r + 1] - 1; if (runs.at(-1).to < end) runs.at(-1).to = end;
  if (!runs[0].n) runs[0].n = runs[1]?.n || mouth;
  for (;;) { // fold in short stretches, so a lake or a side channel doesn't break a river in two
    runs = runs.reduce((all, u) => { const a = all.at(-1); if (a?.n === u.n) Object.assign(a, { to: u.to, km: a.km + u.km, up: Math.max(a.up, u.up) }); else all.push(u); return all; }, []);
    const i = runs.findIndex((u, k) => { const a = runs[k - 1], c = runs[k + 1]; return (a || c) && u.km < (a && c && a.n === c.n ? Math.max(25, (a.km + c.km) * 0.12) : 12); }); if (i < 0) break;
    runs[i].n = (runs[i + 1] ?? runs[i - 1]).n;
  }
  for (const u of runs) {
    if (u.n !== mouth && mouth) { if (u.up >= BIG) renamed.set(`${mouth} > ${u.n}`, Math.round(u.up)); }
    // only the part big enough to be drawn here; the tiles name the rest
    let a = u.from; if (u.up < BIG) { if (mouth && u.n !== mouth) wrong.add(mouth); continue; }
    for (const [v, h] of on) if (v > u.from && v < u.to && atlas.upstreamKm2({ L: 8, i: h }) < BIG) a = v;
    if (a > u.from && mouth && u.n !== mouth) wrong.add(mouth);
    const p = []; for (let v = a; v <= u.to; v++) p.push(flow.at(v)); if (p.length > 1 && u.n) lines.push({ n: u.n, q: Math.log2(u.up + 1), p });
  }
});
for (const e of JSON.parse(fs.readFileSync(`${work}/rivers-extra.json`))) if (e.name && e.q >= 10) lines.push({ n: e.name, q: e.q, p: e.x.map((x, i) => [x / Q - 180, e.y[i] / Q - 90]) });
/** The general course of a river: points every step km, each averaged over its neighbourhood, so text can follow without kinks. */
const course = (p, step) => {
  const at = [0]; for (let i = 1; i < p.length; i++) at.push(at[i - 1] + distance(p[i - 1], p[i]));
  const long = at.at(-1), n = Math.max(1, Math.round(long / step)), even = []; let j = 0;
  for (let k = 0; k <= n * 4; k++) { const d = (long * k) / (n * 4); while (j < p.length - 2 && at[j + 1] < d) j++; const f = (d - at[j]) / (at[j + 1] - at[j] || 1); even.push([p[j][0] + (p[j + 1][0] - p[j][0]) * f, p[j][1] + (p[j + 1][1] - p[j][1]) * f]); }
  return Array.from({ length: n + 1 }, (_, k) => { const w = Math.min(6, k * 4, (n - k) * 4), l = even.slice(k * 4 - w, k * 4 + w + 1); return l.reduce((t, q) => [t[0] + q[0] / l.length, t[1] + q[1] / l.length], [0, 0]); });
};
// Three versions of each river, for far, middle and near zooms.
const river = [[110, 14.5], [14, 10], [3, 10]].flatMap(([step, least], b) => lines.filter((l) => l.q >= least).map((l) => ({ n: l.n.replace(/^Saint /, 'St. '), q: +l.q.toFixed(1), b, p: course(l.p, step).flatMap(([x, y]) => [Math.round(x * 1000), Math.round(y * 1000)]) }))).filter((l) => l.p.length > 2);

// ------------------------------------------------------------ cities: how much of a landmark each one is
// A city with nothing larger nearby stands for everyone within 40 km, so San Francisco outranks Fort Worth. The rest count only
// themselves, and so do outer suburbs of a much larger city up to 90 km away.
const T = json('towns.json'), spot = (i) => [T.pt[i * 2] / 1000, T.pt[i * 2 + 1] / 1000], cells = new Map(), cell = (x, y) => `${Math.floor(x)},${Math.floor(y)}`;
T.name.forEach((_, i) => { const k = cell(...spot(i)); (cells.get(k) ?? cells.set(k, []).get(k)).push(i); });
const borough = /^(Brooklyn|Queens|Manhattan|The Bronx|Staten Island)$/;
const metro = T.name.slice(0, 4000).map((name, i) => { // towns are listed largest first
  const p = spot(i); let all = 0; if (borough.test(name)) return T.pop[i] / 20;
  for (let x = -2; x <= 2; x++) for (let y = -1; y <= 1; y++) for (const j of cells.get(cell(p[0] + x, p[1] + y)) ?? []) {
    const d = distance(p, spot(j)); if (d > 90 || borough.test(T.name[j])) continue;
    if (T.pop[j] > T.pop[i] * (d < 40 ? 1 : 2.5)) return T.pop[i]; if (d < 40) all += T.pop[j];
  }
  return all;
});

// ------------------------------------------------------------ areas: a point well inside, and the zoom at which the name fits
const size = (ring) => Math.abs(ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
const chord = (poly, [x, y]) => { let l = -Infinity, r = Infinity; for (const ring of poly) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) if (ring[i][1] > y !== ring[j][1] > y) { const at = ((ring[j][0] - ring[i][0]) * (y - ring[i][1])) / (ring[j][1] - ring[i][1]) + ring[i][0]; if (at < x) l = Math.max(l, at); else r = Math.min(r, at); } return r - l; };
const place = (g) => { const polys = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).sort((a, b) => size(b[0]) - size(a[0])), at = polylabel(polys[0], 0.02), p = [at[0], at[1]]; return { p: p.map((v) => +v.toFixed(3)), wide: chord(polys[0], p), area: size(polys[0][0]) }; };
const fits = (px, degrees) => +Math.log2((px * 360) / (512 * degrees)).toFixed(2);
const states = [...json('usa.json').features, ...json('provinces.json').features].map((f) => { const { p, wide } = place(f.geometry), { NAME: n, STUSPS: a } = f.properties; return { n, a, p, full: fits(n.length * 12.5, wide), brief: fits(20, wide) }; }).filter((s) => !['AS', 'GU', 'MP', 'VI'].includes(s.a));
const lakes = json('lakes.json').features.filter((f) => f.properties.name && !/ Bay$/.test(f.properties.name)).map((f) => { const { p, wide, area } = place(f.geometry); return { n: f.properties.name.replace('Lake Saint Clair', 'Lake St. Clair'), p, z: Math.max(2.4, fits(f.properties.name.length * 3.6, Math.max(wide, Math.sqrt(area)))) }; });
const seas = [['Pacific Ocean', -132, 37, 0], ['Atlantic Ocean', -68, 34, 0], ['Gulf of Mexico', -90.5, 26, 2], ['Hudson Bay', -85.5, 59.5, 2], ['James Bay', -80.6, 53.2, 4.4], ['Labrador Sea', -54.5, 57, 2.8], ['Baffin Bay', -67, 73, 2.8], ['Gulf of St. Lawrence', -61.8, 48.2, 4], ['Beaufort Sea', -138, 71.5, 3], ['Bay of Fundy', -65.9, 45, 6], ['Gulf of California', -111.6, 27.6, 4.2], ['Bering Sea', -175, 58.5, 2.5], ['Gulf of Alaska', -146, 57, 2.8], ['Arctic Ocean', -150, 73.5, 2.5], ['Caribbean Sea', -76, 15.5, 2.6], ['Chesapeake Bay', -76.2, 37.9, 6.2], ['Puget Sound', -122.45, 47.75, 7.2], ['San Francisco Bay', -122.3, 37.68, 7.6], ['Delaware Bay', -75.15, 39.1, 6.8], ['Long Island Sound', -72.9, 41.1, 6.6]].map(([n, x, y, z]) => ({ n, p: [x, y], z }));
const nations = [['Mexico', -103.5, 25.6], ['Cuba', -78.8, 21.9]].map(([n, x, y]) => ({ n, p: [x, y] }));

// ------------------------------------------------------------ large watersheds: a spot inside each that keeps clear of state and city names
const N = atlas.count(8), pts = Array.from({ length: N }, (_, h) => atlas.point({ L: 8, i: h })), near = new Map(), slot = (p) => `${Math.floor(p[0] * 4)},${Math.floor(p[1] * 4)}`;
pts.forEach((p, h) => { const k = slot(p); (near.get(k) ?? near.set(k, []).get(k)).push(h); });
const unitNear = (p, L) => { let best = -1, d = 0.35; for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (const h of near.get(slot([p[0] + x / 4, p[1] + y / 4])) ?? []) { const e = Math.hypot(pts[h][0] - p[0], pts[h][1] - p[1]); if (e < d) { d = e; best = h; } } return best < 0 ? -1 : atlas.ancestor({ L: 8, i: best }, L).i; };
const mix = (v, a, b, x, y) => x + (y - x) * Math.min(1, Math.max(0, (v - a) / (b - a))), wrap = (n, most) => n.split(' ').reduce((l, w) => { const t = l.at(-1); if (t && t.length + w.length + 1 <= most) l[l.length - 1] = `${t} ${w}`; else l.push(w); return l; }, []);
const broad = [];
for (const [L, zoom] of [[1, 2.2], [2, 3.1], [3, 4.7]]) { // the zoom each level is mostly seen at
  const ky = (lat) => 1 / Math.cos((lat * Math.PI) / 180), px = (512 * 2 ** zoom) / 360, at = (p) => [p[0] * px, -Math.log(Math.tan(Math.PI / 4 + (p[1] * Math.PI) / 360)) * (180 / Math.PI) * px];
  const taken = [...states.filter((s) => s.brief <= zoom).map((s) => { const t = zoom >= 4 && s.full <= Math.floor(zoom * 2) / 2 ? s.n : s.a, [x, y] = at(s.p), w = t.length * 5 + 5; return [x - w, y - 8, x + w, y + 8, 1000]; }),
    ...[...metro.keys()].filter((i) => metro[i] > (L === 3 ? 1200000 : 2550000)).map((i) => { const [x, y] = at(spot(i)); return [x - 5, y - 7, x + 10 + T.name[i].length * 6.6, y + 7, 250]; })];
  for (let i = 0; i < atlas.count(L); i++) {
    const r = { L, i }, n = atlas.name(r), a = Math.log10(Math.max(1, atlas.km2(r))), size = mix(zoom, 2, 5, mix(a, 5, 6.6, 9, 15), mix(a, 4, 5.8, 10.5, 21)), text = wrap(n, 22), w = (Math.max(...text.map((t) => t.length)) * size * 0.47) / 2 + 3, h = (text.length * size * 1.08) / 2 + 2;
    const home = atlas.point(r), o = at(home), [from, to] = atlas.range(r, 8), skip = Math.max(1, Math.floor((to - from) / 3000)); let best = home, least = Infinity;
    for (let k = from - 1; k < to; k += k < from ? 1 : skip) {
      const p = k < from ? home : pts[k], [x, y] = at(p); let cost = Math.hypot(x - o[0], y - o[1]) * 0.6; if (cost >= least) continue;
      for (const b of taken) if (x + w > b[0] && x - w < b[2] && y + h > b[1] && y - h < b[3]) cost += b[4]; if (cost >= least) continue;
      let out = 0; for (let u = -4; u <= 4; u++) for (let v = -1; v <= 1; v++) if (unitNear([p[0] + (u * w) / 4 / px, p[1] + (v * h) / px / ky(p[1])], L) !== i) out++; // how much of the name would hang over the edge
      cost += out * 14; if (cost < least) { least = cost; best = p; }
    }
    broad.push({ n, l: L, a: Math.round(atlas.km2(r)), p: best, miss: least > 900 });
  }
}
console.log('names with no clear spot:', broad.filter((b) => b.miss && b.a > 60000).map((b) => `${b.n} (${b.l})`).join(', ') || 'none'); broad.forEach((b) => delete b.miss);

const z = zlib.gzipSync(JSON.stringify({ states, nations, seas, lakes, rivers: river, metro, broad, wrong: [...wrong].sort() }), { level: 9 }); fs.writeFileSync(`${out}/labels.json.gz`, z);
console.log(`labels.json ${(z.length / 1e6).toFixed(2)} MB: ${states.length} states, ${lakes.length} lakes, ${river.length} river stretches, ${river.reduce((s, l) => s + l.p.length / 2, 0)} points; ${wrong.size} names left to this file`);
console.log([...renamed].sort((a, b) => b[1] - a[1]).slice(0, 70).map(([k, v]) => `${k} (${v})`).join('\n'));
console.log(lakes.sort((a, b) => a.z - b.z).slice(0, 25).map((l) => `${l.n} ${l.z}`).join(', ')); console.log(states.map((s) => `${s.a} ${s.brief}/${s.full}`).join(', '));
console.log([...metro.keys()].sort((a, b) => metro[b] - metro[a]).slice(0, 60).map((i) => `${T.name[i]} ${(metro[i] / 1e6).toFixed(1)}`).join(', '));
await vite.close();
