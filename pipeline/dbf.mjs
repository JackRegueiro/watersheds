import fs from 'node:fs';

/** Read a dBase file into an array of plain objects with lower-cased, trimmed string fields. */
export function readDbf(path) {
  const b = fs.readFileSync(path);
  const count = b.readUInt32LE(4), headerLen = b.readUInt16LE(8), recLen = b.readUInt16LE(10);
  const fields = [];
  let start = 1;
  for (let o = 32; b[o] !== 0x0d; o += 32) {
    const name = b.toString('latin1', o, o + 11).replace(/\0.*$/, '').toLowerCase();
    fields.push([name, start, (start += b[o + 16])]);
  }
  const rows = new Array(count);
  for (let i = 0; i < count; i++) {
    const at = headerLen + i * recLen, row = {};
    for (const [name, s, e] of fields) row[name] = b.toString('utf8', at + s, at + e).replace(/\0+/g, '').trim();
    rows[i] = row;
  }
  return rows;
}
