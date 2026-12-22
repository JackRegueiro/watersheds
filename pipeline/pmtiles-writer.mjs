import fs from 'node:fs';
import zlib from 'node:zlib';

const varint = (out, x) => { while (x > 127) { out.push((x % 128) | 128); x = Math.floor(x / 128); } out.push(x); };

function directory(entries) {
  const o = []; varint(o, entries.length);
  let last = 0; for (const e of entries) { varint(o, e.id - last); last = e.id; }
  for (const e of entries) varint(o, e.run);
  for (const e of entries) varint(o, e.length);
  entries.forEach((e, i) => { const p = entries[i - 1]; varint(o, p && e.offset === p.offset + p.length ? 0 : e.offset + 1); });
  return zlib.gzipSync(Buffer.from(o), { level: 9 });
}

/** Write gzip-compressed vector tiles, already sorted by tile id, as a PMTiles v3 archive. */
export async function writePmtiles(file, ids, bufs, { minZoom, maxZoom, bounds, center, metadata }) {
  let offset = 0; const entries = ids.map((id, i) => { const e = { id, run: 1, length: bufs[i].length, offset }; offset += e.length; return e; });
  const leaves = [], root = []; let leafAt = 0;
  if (entries.length <= 1024) root.push(...entries);
  else for (let i = 0; i < entries.length; i += 1024) { const d = directory(entries.slice(i, i + 1024)); root.push({ id: entries[i].id, run: 0, length: d.length, offset: leafAt }); leaves.push(d); leafAt += d.length; }
  const r = directory(root), meta = zlib.gzipSync(JSON.stringify(metadata)), h = Buffer.alloc(127);
  h.write('PMTiles', 0); h[7] = 3;
  const u64 = (v, o) => h.writeBigUInt64LE(BigInt(v), o), deg = (v, o) => h.writeInt32LE(Math.round(v * 1e7), o);
  const metaAt = 127 + r.length, leavesAt = metaAt + meta.length, dataAt = leavesAt + leafAt;
  u64(127, 8); u64(r.length, 16); u64(metaAt, 24); u64(meta.length, 32); u64(leavesAt, 40); u64(leafAt, 48); u64(dataAt, 56); u64(offset, 64);
  u64(entries.length, 72); u64(entries.length, 80); u64(entries.length, 88);
  h[96] = 1; h[97] = 2; h[98] = 2; h[99] = 1; h[100] = minZoom; h[101] = maxZoom;
  bounds.forEach((v, i) => deg(v, 102 + i * 4)); h[118] = center[2]; deg(center[0], 119); deg(center[1], 123);
  const fd = fs.openSync(file, 'w'); for (const b of [h, r, meta, ...leaves, ...bufs]) fs.writeSync(fd, b); fs.closeSync(fd);
}
