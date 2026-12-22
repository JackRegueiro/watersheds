import fs from 'node:fs';

/** Parse hierarchy.txt into rows {level: 1-4, name, note, parent, codes}, with every branch carried to level 4. */
export function readHierarchy(file = new URL('./hierarchy.txt', import.meta.url)) {
  const rows = [], stack = [];
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!raw.trim() || raw.startsWith('#')) continue;
    const level = raw.search(/\S/) / 2 + 1;
    if (!Number.isInteger(level) || level > 4 || level > stack.length + 1) throw new Error('Bad indent: ' + raw);
    const [head, note = ''] = raw.trim().split(' | '), [name, codes] = head.split(' = ');
    stack.length = level - 1;
    let row = { level, name, note, parent: stack.at(-1) ?? -1, codes: codes?.split(' ') ?? null };
    stack.push(rows.push(row) - 1);
    if (codes) while (row.level < 4) { // stands for itself down to level 4
      const next = { level: row.level + 1, name, note, parent: rows.indexOf(row), codes: row.codes };
      row.codes = null; rows.push(next); row = next;
    }
  }
  return rows;
}

/** Map every 6-digit code to its level-4 row; throws if any is missing or claimed twice. */
export function assignHuc6(rows, huc6) {
  const out = new Map();
  rows.forEach((r, i) => r.codes?.forEach((c) => {
    const hit = huc6.filter((h) => h.startsWith(c));
    if (!hit.length) throw new Error(`${r.name}: no USGS unit ${c}`);
    for (const h of hit) { if (out.has(h)) throw new Error(`${h} is in both ${rows[out.get(h)].name} and ${r.name}`); out.set(h, i); }
  }));
  const missing = huc6.filter((h) => !out.has(h));
  if (missing.length) throw new Error('Unassigned: ' + missing.join(' '));
  return out;
}
