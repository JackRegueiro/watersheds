/** Small shapefile helpers. */
import fs from 'node:fs';
import { readDbf } from './dbf.mjs';

export const Q = 1e4;
/** Calls each(record, parts) for a line or polygon shapefile; each part is a list of [x, y]. */
export function lines(file, each) {
  const b = fs.readFileSync(file);
  for (let pos = 100, rec = 0; pos < b.length; rec++) {
    const len = b.readInt32BE(pos + 4) * 2, o = pos + 8; pos += 8 + len; if (b.readInt32LE(o) === 0) continue;
    const parts = b.readInt32LE(o + 36), n = b.readInt32LE(o + 40), s = o + 44 + parts * 4, out = [];
    for (let p = 0; p < parts; p++) { const a = b.readInt32LE(o + 44 + p * 4), e = p + 1 < parts ? b.readInt32LE(o + 48 + p * 4) : n, l = []; for (let i = a; i < e; i++) l.push([b.readDoubleLE(s + i * 16), b.readDoubleLE(s + i * 16 + 8)]); out.push(l); }
    each(rec, out);
  }
}
/** A fast test for whether a point falls in the chosen polygons, using a 1/60 degree raster. */
export function inside(base, choose, key) {
  const R = 60, COLS = 360 * R, ROWS = 180 * R, map = new Uint8Array(COLS * ROWS), rows = readDbf(`${base}.dbf`), values = [null];
  lines(`${base}.shp`, (rec, parts) => {
    if (!choose(rows[rec])) return; const v = key ? key(rows[rec]) : true; let id = values.indexOf(v); if (id < 0) { id = values.length; values.push(v); }
    const cut = new Map(); for (const p of parts) for (let i = 1; i < p.length; i++) { const [ax, ay] = p[i - 1], [bx, by] = p[i]; if (ay === by) continue; for (let r = Math.ceil((Math.min(ay, by) + 90) * R - 0.5), e = (Math.max(ay, by) + 90) * R - 0.5; r < e; r++) { const y = (r + 0.5) / R - 90; (cut.get(r) ?? cut.set(r, []).get(r)).push(ax + ((bx - ax) * (y - ay)) / (by - ay)); } }
    for (const [r, xs] of cut) { xs.sort((a, b) => a - b); for (let i = 0; i + 1 < xs.length; i += 2) map.fill(id, r * COLS + Math.max(0, Math.ceil((xs[i] + 180) * R - 0.5)), r * COLS + Math.ceil((xs[i + 1] + 180) * R - 0.5)); }
  });
  return (x, y) => values[map[Math.floor((y + 90) * R) * COLS + Math.floor((x + 180) * R)]] ?? null;
}
/** Writes polygons whose rings are flat [x, y, ...] arrays on the 1e-4 degree grid. */
export function writeShp(file, shapes) {
  const fd = fs.openSync(file, 'w'), head = Buffer.alloc(100); let words = 50; fs.writeSync(fd, head);
  shapes.forEach((rings, k) => {
    const n = rings.reduce((s, r) => s + r.length / 2 + 1, 0), len = 44 + rings.length * 4 + n * 16, b = Buffer.alloc(8 + len); b.writeInt32BE(k + 1, 0); b.writeInt32BE(len / 2, 4); b.writeInt32LE(5, 8); b.writeInt32LE(rings.length, 44); b.writeInt32LE(n, 48);
    let i = 0, o = 52 + rings.length * 4; rings.forEach((r, p) => { b.writeInt32LE(i, 52 + p * 4); for (let j = 0; j <= r.length; j += 2) { const q = j % r.length; b.writeDoubleLE(r[q] / Q - 180, o); b.writeDoubleLE(r[q + 1] / Q - 90, o + 8); o += 16; i++; } });
    fs.writeSync(fd, b); words += b.length / 2;
  });
  head.writeInt32BE(9994, 0); head.writeInt32BE(words, 24); head.writeInt32LE(1000, 28); head.writeInt32LE(5, 32); fs.writeSync(fd, head, 0, 100, 0); fs.closeSync(fd);
}
/** Writes a table of text columns: fields are [name, width] pairs. */
export function writeDbf(file, fields, rows) {
  const len = 1 + fields.reduce((s, f) => s + f[1], 0), head = Buffer.alloc(33 + fields.length * 32), body = Buffer.alloc(rows.length * len, 32); head[0] = 3; head.writeUInt32LE(rows.length, 4); head.writeUInt16LE(head.length, 8); head.writeUInt16LE(len, 10); head[head.length - 1] = 13;
  fields.forEach(([n, w], i) => { head.write(n, 32 + i * 32, 'latin1'); head.write('C', 43 + i * 32, 'latin1'); head[48 + i * 32] = w; });
  rows.forEach((r, k) => { let o = k * len + 1; fields.forEach(([, w], i) => { let t = Buffer.from(String(r[i] ?? ''), 'utf8'); while (t.length > w) t = Buffer.from(t.toString('utf8').slice(0, -1), 'utf8'); t.copy(body, o); o += w; }); });
  fs.writeFileSync(file, Buffer.concat([head, body, Buffer.from([26])]));
}
