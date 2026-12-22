/**
 * Simplified coastlines, borders, lakes, and the rivers outside the main river dataset (Alaska, Canada, Mexico).
 *   node pipeline/base.mjs <natural-earth-dir> <census-dir> <work-dir> <public-data-dir>
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import mapshaper from 'mapshaper';

const [ne, census, work, out] = process.argv.slice(2), Q = 1e4;
const N = (n) => `${ne}/${n}/${n}.shp`, states = fs.readdirSync(census).find((f) => f.endsWith('.shp'));
const run = async (cmd) => Object.values(await mapshaper.applyCommands(cmd))[0].toString();
const jobs = {
  // land beyond the U.S. at low detail, the U.S. itself from the Census Bureau's finer outlines
  land: `-i ${N('ne_50m_land')} -simplify 60% keep-shapes -clean -each "delete this.properties.x" -filter-fields -o land.json format=geojson precision=0.001`,
  usa: `-i ${census}/${states} -simplify interval=400 keep-shapes -clean -filter-fields STUSPS,NAME -o usa.json format=geojson precision=0.0005`,
  stateLines: `-i ${census}/${states} -simplify interval=250 keep-shapes -clean -innerlines -o lines.json format=geojson precision=0.0005`,
  provinces: `-i ${N('ne_10m_admin_1_states_provinces')} encoding=utf8 -filter 'adm0_a3 === "CAN"' -simplify interval=700 keep-shapes -clean -each 'STUSPS = iso_3166_2.slice(3, 5), NAME = name' -filter-fields STUSPS,NAME -o provinces.json format=geojson precision=0.001`,
  provinceLines: `-i ${N('ne_10m_admin_1_states_provinces')} -filter 'adm0_a3 === "CAN"' -simplify interval=400 keep-shapes -clean -innerlines -o lines.json format=geojson precision=0.001`,
  nations: `-i ${N('ne_10m_admin_0_boundary_lines_land')} -clip bbox=-170,5,-50,75 -simplify interval=600 -filter-fields -o nations.json format=geojson precision=0.001`,
  lakes: `-i ${N('ne_10m_lakes')} -filter "scalerank <= 6" -clip bbox=-170,14,-52,75 -simplify interval=500 keep-shapes -clean -filter-fields name -o lakes.json format=geojson precision=0.001`,
};
const made = {}; await Promise.all(Object.entries(jobs).map(async ([k, cmd]) => { made[k] = await run(cmd); }));
// provinces share the files that hold the states
made.stateLines = JSON.stringify([made.stateLines, made.provinceLines].map((s) => JSON.parse(s)).reduce((a, b) => ({ type: 'GeometryCollection', geometries: [...a.geometries, ...b.geometries] }), { geometries: [] })); delete made.provinceLines;
await Promise.all(Object.entries(made).map(async ([k, s]) => { fs.writeFileSync(`${out}/${k}.json.gz`, zlib.gzipSync(s, { level: 9 })); console.log(k, (s.length / 1e6).toFixed(2), 'MB raw'); }));

// Natural Earth rivers, wherever the main datasets (lower 48 and Canada) have none
const lower = '"!/^(AK|HI|PR|GU|VI|MP|AS)$/.test(STUSPS)"';
const src = await Promise.all(['ne_10m_rivers_lake_centerlines', 'ne_10m_rivers_north_america'].map((n) =>
  run(`-i ${N(n)} name=r encoding=utf8 -filter-fields name,scalerank -clip bbox=-170,14,-52,75 -i ${census}/${states} name=s -filter ${lower} -dissolve -simplify interval=500 -i ${N('ne_10m_admin_1_states_provinces')} name=c -filter 'adm0_a3 === "CAN"' -dissolve -target r -erase s -erase c -simplify interval=120 -o r.json format=geojson`)));
const extra = [];
for (const s of src) for (const f of JSON.parse(s).features) for (const l of f.geometry ? (f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates) : [])
  extra.push({ name: f.properties.name ?? '', q: Math.max(7, Math.round(19 - f.properties.scalerank * 1.1)), x: l.map((p) => Math.round((p[0] + 180) * Q)), y: l.map((p) => Math.round((p[1] + 90) * Q)) });
fs.writeFileSync(`${work}/rivers-extra.json`, JSON.stringify(extra)); console.log(extra.length, 'river pieces outside the lower 48');
