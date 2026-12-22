import './style.css';
import { Atlas, LEVELS, DEEPEST, CLOSED, CANADA, comparison, esc, loadJson, miles, same, sqmi, stateName, type Labels, type Ref } from './data';
import { Flow, distance, type Pt } from './flow';
import { Atlasmap, FIRST_ZOOM } from './map';
import { Search, type Hit } from './search';
import { Game } from './game';
import { colorOf } from './palette';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const plural = (n: number, L: number) => `${n.toLocaleString('en-US')} ${(n === 1 ? LEVELS[L]!.one : LEVELS[L]!.many).toLowerCase()}`;
const small = matchMedia('(max-width: 760px)');
const LOWER48: [number, number, number, number] = [-125, 24.2, -66.6, 49.6];
/** Zoom at which each level takes over when detail follows zoom. */
const STEPS = [0, 0, 2.5, 4.35, 5.2, 6, 6.9, 8.1, 9.7];

const icon = { drop: '<svg viewBox="0 0 20 20"><path d="M10 2s-6 7-6 11a6 6 0 0 0 12 0c0-4-6-11-6-11Z"/></svg>', up: '<svg viewBox="0 0 20 20"><path d="M10 18V8M10 8 4 2M10 8l6-6M4 6V2h4M16 6V2h-4"/></svg>', back: '<svg viewBox="0 0 16 16"><path d="M10 3 5 8l5 5"/></svg>' };

const atlas = await Atlas.open();
const padding = () => (small.matches ? { top: 40, right: 60, bottom: 160, left: 24 } : { top: 48, right: 84, bottom: 48, left: 372 + 48 });
const map = new Atlasmap($('map'), LOWER48, padding());
const search = new Search(atlas);
let flow: Promise<Flow> | null = null;
const getFlow = () => (flow ??= Flow.open());

const state = { sel: null as Ref | null, pin: null as number | null, level: 2, hover: null as Ref | null, spot: null as { h: number; pt: Pt; name?: string } | null, mode: 'browse' as 'browse' | 'trace' | 'upstream', shown: 40 };
let fine = false;


// ------------------------------------------------------------ level of detail
/** Phones start further out, so they switch a little sooner. */
function autoLevel(zoom: number) { const z = zoom + (small.matches ? 0.8 : 0); let L = 1; for (let k = 2; k <= DEEPEST; k++) if (z >= STEPS[k]) L = k; return L; }
function refreshLevel() {
  if (game.active) return;
  const z = map.gl.getZoom(), browsing = state.mode === 'browse'; let L = (browsing ? state.pin : null) ?? autoLevel(z);
  if (browsing && state.pin === null && state.sel) L = Math.max(L, atlas.splits(state.sel)); // a selection always shows its parts
  while (L > 1 && z < FIRST_ZOOM[L] - 0.01) L--;
  if (L !== state.level || !shownOnce) { state.level = L; shownOnce = true; map.show(L); setHover(null); drawRungs(); if (state.mode === 'browse') drawDetail(); }
}
let shownOnce = false;

function pinLevel(L: number | null) {
  state.pin = L; ($('auto') as HTMLInputElement).checked = L === null;
  if (L !== null && map.gl.getZoom() < FIRST_ZOOM[L]) { map.gl.easeTo({ zoom: FIRST_ZOOM[L] + 0.3, duration: 900 }); toast(`${LEVELS[L]!.many} are too small to draw from this far out, so the map is moving closer.`); }
  refreshLevel(); drawRungs();
}

// ------------------------------------------------------------ selection
function select(r: Ref | null, opts: { fly?: boolean; push?: boolean } = {}) {
  leaveMode();
  if (r && !atlas.has(r.L)) return;
  state.sel = r; state.shown = 40; map.select(r); setHover(null);
  if (r && state.pin !== null && state.pin <= r.L) { state.pin = null; ($('auto') as HTMLInputElement).checked = true; }
  if (opts.fly !== false) { if (r) map.fit(atlas.box(r), padding()); else home(); }
  if (opts.push !== false) { const url = r ? `#${atlas.slug(r)}` : location.pathname + location.search; if ((r ? `#${atlas.slug(r)}` : '') !== location.hash) history.pushState(null, '', url); }
  document.title = r ? `${atlas.name(r)} | Watersheds of the United States` : 'Watersheds of the United States';
  $('grip-label').textContent = r ? atlas.name(r) : 'Watersheds';
  refreshLevel(); drawRungs(); drawDetail(); $('scroll').scrollTop = 0;
}
function home() { map.fit(LOWER48, padding()); }
function goUp() { if (!state.sel) return; const w = atlas.widest(state.sel); select(atlas.parent(w)); }
function fromHash() {
  const s = decodeURIComponent(location.hash.slice(1));
  if (/^play(-|$)/.test(s)) { if (!game.active) openGame(s.slice(5)); return; }
  if (game.active) game.close(); if (!s) { if (state.sel) select(null, { push: false }); return; }
  const r = atlas.fromSlug(s); if (r && !same(r, state.sel)) select(r, { push: false });
}

// ------------------------------------------------------------ hover
function setHover(r: Ref | null, spot?: { x: number; y: number }) {
  const changed = !same(r, state.hover); state.hover = r; map.hover(r);
  const tip = $('tip');
  if (r && spot) {
    if (changed) tip.innerHTML = `<b>${esc(atlas.name(r))}</b><small>${LEVELS[r.L]!.one}, ${sqmi(atlas.km2(r))}</small>`;
    tip.hidden = false; const flip = spot.x > innerWidth - 290;
    tip.style.transform = `translate(${spot.x + (flip ? -14 : 16)}px, ${Math.min(spot.y + 16, innerHeight - 80)}px)${flip ? ' translateX(-100%)' : ''}`;
  } else tip.hidden = true;
  if (changed) { if (!state.sel) drawRungs(); document.querySelectorAll('.parts .hot').forEach((e) => e.classList.remove('hot')); if (r) document.querySelector(`.parts [data-ref="${r.L}-${r.i}"]`)?.classList.add('hot'); }
}

// ------------------------------------------------------------ panel: the ladder of levels
function drawRungs() {
  const at = state.sel ?? state.hover, box = $('rungs');
  box.innerHTML = LEVELS.slice(1).map((lv, k) => {
    const L = k + 1, r = at && at.L >= L ? atlas.ancestor(at, L) : null, n = at && !r ? atlas.inside(at, L) : null;
    const text = r ? esc(atlas.name(r)) : at ? (n === null ? lv!.many : `${n.toLocaleString('en-US')} inside`) : `${atlas.count(L).toLocaleString('en-US')} across the U.S.`;
    const c = r ? colorOf(L, atlas.shade(r)) : '';
    return `<button type="button" class="rung${r ? '' : ' blank'}" data-level="${L}" aria-pressed="${state.level === L}" title="${lv!.many}: ${lv!.hint}"${c ? ` style="--c:${c};--edge:transparent"` : ''}><i></i><b>${text}</b><small>${r ? lv!.one : lv!.many}</small></button>`;
  }).join('');
}

// ------------------------------------------------------------ panel: details
function ending(end: number, last: number) {
  const ocean = atlas.has(8) ? atlas.ocean(last) : 'the sea';
  return end === CLOSED ? 'a closed basin, where it evaporates or soaks into the ground' : end === CANADA ? `Canada, and then ${/^Atlantic/.test(ocean) ? 'the Atlantic Ocean' : `the ${ocean}`}`.replace('the Hudson', 'Hudson') : `the ${ocean}`.replace('the Hudson', 'Hudson').replace('the No outlet to the sea', 'a closed basin');
}
function drawDetail() {
  const el = $('detail'), r = state.sel;
  if (!r) {
    const names = ['Mississippi River', 'Great Lakes and St. Lawrence River', 'Colorado River', 'Chesapeake Bay', 'Great Basin'];
    el.innerHTML = `<h2>Every place drains somewhere</h2>
      <p>A watershed is all the land that sends its rain to the same river, lake or sea. Small ones sit inside bigger ones, so any spot in the country belongs to eight at once.</p>
      <p>Point at the map to read them in the list above. Click one to go inside it.</p>
      <h3>Good places to start</h3>
      <ul class="parts">${names.map((n) => { const i = atlas.names(2).indexOf(n), x = { L: 2, i }; return i < 0 ? '' : part(x); }).join('')}</ul>
      <div class="acts"><button type="button" class="act" data-act="rain">${icon.drop}Follow a raindrop from Denver</button></div>`;
    return;
  }
  const parent = atlas.widest(r).L > 1 ? atlas.parent(atlas.widest(r)) : null, note = atlas.note(r), km2 = atlas.km2(r), up = atlas.upstreamKm2(r), like = comparison(km2), st = atlas.states(r).map(stateName), next = atlas.next(r);
  const place = state.spot?.name && fine && same(atlas.ancestor({ L: 8, i: state.spot.h }, r.L), r) ? state.spot.name : '';
  const L = atlas.splits(r), kids = atlas.has(L) && r.L < DEEPEST ? atlas.range(r, L) : null, code = atlas.code(r);
  const list = kids ? Array.from({ length: kids[1] - kids[0] }, (_, k) => ({ L, i: kids[0] + k })).sort((a, b) => atlas.km2(b) - atlas.km2(a)) : [];
  const ocean = atlas.has(8) ? atlas.ocean(atlas.outlet(r)) : atlas.name(atlas.ancestor(r, 1)), sea = /^No outlet/.test(ocean) ? 'The sea' : esc(ocean);
  const flows = r.L === 1 ? '' : atlas.into(r) ? esc(atlas.into(r)) : next >= 0 ? `<button type="button" class="link" data-ref="${r.L}-${next}">${esc(atlas.name({ L: r.L, i: next }))}</button>` : next === CLOSED ? 'Nowhere. The water stays here.' : next === CANADA ? 'Canada' : next === -4 ? 'Mexico' : sea;
  el.innerHTML = `${parent ? `<button type="button" class="up" data-ref="${parent.L}-${parent.i}">${icon.back}${esc(atlas.name(parent))}</button>` : `<button type="button" class="up" data-act="clear">${icon.back}Whole country</button>`}
    <p class="kind">${LEVELS[atlas.widest(r).L]!.one}${place ? ` containing ${esc(place)}` : ''}</p><h2>${esc(atlas.name(r))}</h2>
    ${note ? `<p>${esc(note)}</p>` : ''}
    <dl class="facts">
      <div><dt>Area</dt><dd>${sqmi(km2)}${like ? `<small>${like}</small>` : ''}</dd></div>
      ${r.L > 1 && up > km2 * 1.15 ? `<div><dt>Drains</dt><dd>${sqmi(up)}<small>counting everything upstream</small></dd></div>` : ''}
      ${flows ? `<div><dt>Flows into</dt><dd>${flows}</dd></div>` : ''}
      ${st.length ? `<div><dt>Covers</dt><dd>${esc(st.length > 8 ? `${st.slice(0, 7).join(', ')} and ${st.length - 7} more` : st.join(', '))}</dd></div>` : ''}
      ${code ? `<div><dt>USGS code</dt><dd>${code}</dd></div>` : ''}
    </dl>
    ${r.L > 1 ? `<div class="acts"><button type="button" class="act main" data-act="trace">${icon.drop}Follow the water downstream</button>
      ${up > km2 * 1.15 ? `<button type="button" class="act" data-act="upstream">${icon.up}Show everything upstream</button>` : ''}</div>` : ''}
    ${list.length > 1 ? `<h3>${plural(list.length, L)} inside</h3><ul class="parts">${list.slice(0, state.shown).map(part).join('')}</ul>${list.length > state.shown ? `<button type="button" class="more" data-act="more">Show all ${list.length.toLocaleString('en-US')}</button>` : ''}` : r.L < DEEPEST && !atlas.has(L) ? '<p class="kind">Loading the watersheds inside</p>' : ''}`;
}
const part = (r: Ref) => `<li><button type="button" data-ref="${r.L}-${r.i}" style="--c:${colorOf(r.L, atlas.shade(r))}"><i></i><span>${esc(atlas.name(r))}</span><small>${sqmi(atlas.km2(r))}</small></button></li>`;

// ------------------------------------------------------------ following water
async function trace(h: number, start: Pt | undefined, from: string, opening: string) {
  toast('Finding the way downstream', true); const [f] = await Promise.all([getFlow(), fineReady]); toast(null);
  leaveMode(); state.mode = 'trace'; setHover(null); refreshLevel();
  const j = f.trace(h, start, (x) => atlas.official({ L: 8, i: x })), len = [0]; for (let i = 1; i < j.path.length; i++) len.push(len[i - 1] + distance(j.path[i - 1], j.path[i]));
  if (j.path.length < 2) { state.mode = 'browse'; toast(`Water here stays put. It ends in ${ending(j.end, j.last)}.`); return; }
  let b = [Infinity, Infinity, -Infinity, -Infinity]; for (const p of j.path) b = [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])];
  map.fit(b as [number, number, number, number], padding(), { maxZoom: 10 });
  const rows: { name: string; km: number; at: number }[] = []; let sum = Math.max(0, j.km - j.legs.reduce((a, l) => a + l.km, 0));
  for (const l of j.legs) { rows.push({ name: l.name === 'Lake America' ? 'Lake America (Lake Ontario)' : l.name, km: l.km, at: sum }); sum += l.km; }
  const end = ending(j.end, j.last), closed = j.end === CLOSED;
  $('detail').innerHTML = `<button type="button" class="up" data-act="leave">${icon.back}${state.sel ? esc(atlas.name(state.sel)) : 'Back to the map'}</button>
    <h2>${closed ? 'A journey with no sea' : 'The way to the sea'}</h2>
    <p>${esc(opening)} travels <b>${miles(j.km)}</b> and ends in ${esc(end)}. It passes through ${plural(j.stops.length, 8)} on the way.</p>
    <ol class="legs"><li class="wet" data-at="0"><b>${esc(from)}</b></li>${rows.map((l) => `<li data-at="${l.at}"><b>${esc(l.name)}</b><small>${miles(l.km)}</small></li>`).join('')}<li data-at="${j.km * 0.999}"><b>${esc(end.charAt(0).toUpperCase() + end.slice(1))}</b></li></ol>
    <div class="acts"><button type="button" class="act" data-act="again">${icon.drop}Run it again</button></div>`;
  $('scroll').scrollTop = $('ladder').offsetHeight; if (small.matches) $('panel').classList.remove('open');
  const items = [...document.querySelectorAll<HTMLElement>('.legs li')], tick = (km: number) => items.forEach((e) => e.classList.toggle('wet', km >= Number(e.dataset.at) - 0.01));
  replay = () => map.run(j.path, len, tick); replay();
}
let replay = () => {};

async function showUpstream() {
  const r = state.sel; if (!r) return;
  toast('Collecting everything upstream', true); const [f] = await Promise.all([getFlow(), fineReady]); toast(null);
  leaveMode(); state.mode = 'upstream'; refreshLevel();
  const set = f.upstream(atlas.outlet(r)), b = [Infinity, Infinity, -Infinity, -Infinity]; let km2 = 0;
  for (const h of set) { const x = { L: 8, i: h }; km2 += atlas.km2(x); const p = atlas.point(x); b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]); }
  map.upstream(atlas.cover(set)); map.fit([b[0] - 0.1, b[1] - 0.1, b[2] + 0.1, b[3] + 0.1], padding());
  const like = comparison(km2);
  $('detail').innerHTML = `<button type="button" class="up" data-act="leave">${icon.back}${esc(atlas.name(r))}</button><h2>Upstream of ${esc(atlas.name(r))}</h2>
    <p>Rain anywhere in the blue area passes through the outlet of ${esc(atlas.name(r))}.</p>
    <dl class="facts"><div><dt>Area</dt><dd>${sqmi(km2)}${like ? `<small>${like}</small>` : ''}</dd></div><div><dt>Made up of</dt><dd>${plural(set.length, 8)}</dd></div></dl>`;
}
function leaveMode() {
  if (state.mode === 'trace') map.clearPath();
  if (state.mode === 'upstream') map.upstream(null);
  if (state.mode !== 'browse') { state.mode = 'browse'; drawDetail(); refreshLevel(); }
}

/** Closest HUC12 to a point inside a subbasin; used when the finest units aren't drawn yet. */
function nearestUnit(sub: number, pt: Pt) {
  const [a, b] = atlas.range({ L: 6, i: sub }, 8); let best = a, d = Infinity;
  for (let i = a; i < b; i++) { const e = distance(pt, atlas.point({ L: 8, i })); if (e < d) { d = e; best = i; } }
  return best;
}

// ------------------------------------------------------------ the game
const game = new Game($('game'), { atlas, map, flow: getFlow, ready: () => fineReady, toast, small, frame: LOWER48, flat: () => { const b = document.querySelector('[data-do=tilt]')!; if (map.tilted) { b.setAttribute('aria-pressed', 'false'); map.tilt(false); } }, closed: () => {
  shownOnce = false; refreshLevel(); drawRungs(); drawDetail(); home(); if (/^#play/.test(location.hash)) history.pushState(null, '', location.pathname + location.search);
} });
function openGame(code = '') {
  select(null, { fly: false, push: false }); setHover(null); map.gl.getCanvas().style.cursor = ''; if (!/^#play/.test(location.hash)) history.pushState(null, '', '#play');
  $('layers').hidden = true; document.querySelector('[data-do=layers]')!.setAttribute('aria-expanded', 'false'); game.open(code);
}
$('play').addEventListener('click', () => openGame());

// ------------------------------------------------------------ messages
let toastTimer = 0;
function toast(msg: string | null, hold = false) { clearTimeout(toastTimer); const t = $('toast'); t.hidden = !msg; if (msg) { t.textContent = msg; if (!hold) toastTimer = window.setTimeout(() => (t.hidden = true), 5200); } }

// ------------------------------------------------------------ wiring
const refOf = (e: Event) => { const el = (e.target as HTMLElement).closest<HTMLElement>('[data-ref]'); if (!el) return null; const [L, i] = el.dataset.ref!.split('-').map(Number); return { L, i }; };

map.gl.on('zoom', refreshLevel);
let pending = 0;
map.gl.on('mousemove', (e) => { if (small.matches || game.active || state.mode !== 'browse') return; cancelAnimationFrame(pending); pending = requestAnimationFrame(() => { if (map.gl.isMoving()) return setHover(null); const r = map.at(e.point); map.gl.getCanvas().style.cursor = r ? 'pointer' : ''; setHover(r, e.point); }); });
map.gl.on('movestart', () => setHover(null));
map.gl.getCanvas().addEventListener('mouseleave', () => { cancelAnimationFrame(pending); setHover(null); });
map.gl.on('click', (e) => {
  if (game.active) return game.tap([e.lngLat.lng, e.lngLat.lat]);
  if (state.mode !== 'browse') return leaveMode();
  const r = map.at(e.point); if (!r) return;
  const sub = map.subbasinAt(e.point); state.spot = null;
  if (sub !== null && fine) state.spot = { h: nearestUnit(sub, [e.lngLat.lng, e.lngLat.lat]), pt: [e.lngLat.lng, e.lngLat.lat] };
  select(atlas.widest(r).L > (state.sel?.L ?? 0) && r.L > (state.sel?.L ?? 0) ? atlas.widest(r) : r);
});

$('rungs').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-level]'); if (!b) return; const L = Number(b.dataset.level);
  if (state.sel && L < state.sel.L) return select(atlas.ancestor(state.sel, L));
  if (state.sel && L === state.sel.L) return select(state.sel);
  leaveMode(); pinLevel(state.pin === L ? null : L);
});
$('auto').addEventListener('change', (e) => pinLevel((e.target as HTMLInputElement).checked ? null : state.level));

$('detail').addEventListener('click', async (e) => {
  const r = refOf(e); if (r) { state.spot = null; return select(r); }
  const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act; if (!act) return;
  if (act === 'clear') select(null);
  if (act === 'leave') { const s = state.sel; leaveMode(); if (s) map.fit(atlas.box(s), padding()); }
  if (act === 'more') { state.shown = 1e6; drawDetail(); }
  if (act === 'again') replay();
  if (act === 'upstream') showUpstream();
  if (act === 'trace' && state.sel) { const inside = state.spot && same(atlas.ancestor({ L: 8, i: state.spot.h }, state.sel.L), state.sel); if (inside) trace(state.spot!.h, state.spot!.pt, state.spot!.name ?? 'Where you clicked', `A raindrop landing ${state.spot!.name ? `in ${state.spot!.name}` : 'where you clicked'}`); else trace(atlas.outlet(state.sel), undefined, atlas.name(state.sel), `Water leaving ${atlas.name(state.sel)}`); }
  if (act === 'rain') { await townsReady; const t = atlas.towns.find((x) => x.name === 'Denver' && x.state === 'CO'); if (t) trace(t.h, t.pt, 'Denver', 'A raindrop landing in Denver'); }
});
$('detail').addEventListener('mouseover', (e) => { const r = refOf(e); if (r && r.L === state.level) map.hover(r); });
$('detail').addEventListener('mouseout', () => map.hover(null));

$('tools').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-do]'); if (!b) return;
  const press = () => { const v = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(v)); return v; };
  switch (b.dataset.do) {
    case 'in': map.gl.zoomIn(); break;
    case 'out': map.gl.zoomOut(); break;
    case 'home': if (game.active) game.home(); else select(null); break;
    case 'globe': map.globe(press()); break;
    case 'tilt': map.tilt(press()); break;
    case 'layers': { const open = $('layers').hidden; $('layers').hidden = !open; b.setAttribute('aria-expanded', String(open)); break; }
    case 'locate': locate();
  }
});
$('layers').addEventListener('change', (e) => { const t = e.target as HTMLInputElement, what = t.dataset.layer as 'everyday'; map.toggle(what, t.checked); if (what === 'everyday') remember(t.checked); });
/** The everyday map stays on between visits. */
function remember(on: boolean) { try { localStorage.setItem('watershed-everyday', on ? '1' : ''); } catch { /* storage is off, so it starts plain each time */ } }
function recall() { try { return localStorage.getItem('watershed-everyday') === '1'; } catch { return false; } }
function locate() {
  if (!navigator.geolocation) return toast('This browser can’t share your location. Search for your town instead.');
  toast('Finding where you are', true);
  navigator.geolocation.getCurrentPosition(async ({ coords }) => {
    await Promise.all([fineReady, townsReady]); toast(null);
    const pt: Pt = [coords.longitude, coords.latitude]; let best = -1, d = Infinity;
    for (let i = 0; i < atlas.count(8); i++) { const p = atlas.point({ L: 8, i }); if (Math.abs(p[1] - pt[1]) > 1) continue; const e = distance(pt, p); if (e < d) { d = e; best = i; } }
    if (d > 60) return toast('That spot is outside the area this map covers.');
    state.spot = { h: best, pt }; select({ L: 8, i: best });
  }, () => toast('Your location isn’t available. Search for your town instead.'), { timeout: 10000 });
}

// search box
const q = $<HTMLInputElement>('q'), hitsEl = $('hits'); let hits: Hit[] = [], cur = 0;
function drawHits() {
  const open = q.value.trim().length > 1 && document.activeElement === q; hitsEl.hidden = !open; q.setAttribute('aria-expanded', String(open)); if (!open) return;
  hitsEl.innerHTML = hits.length ? hits.map((h, k) => `<li role="option" id="hit${k}" data-k="${k}" aria-selected="${k === cur}"><b>${esc(h.title)}</b><small>${h.kind}</small>${h.context ? `<small class="where">${h.town !== undefined ? `in the ${esc(h.context)} watershed` : `in ${esc(h.context)}`}</small>` : ''}</li>`).join('') : `<li class="none">${fine ? 'Nothing by that name. Try a river, a creek or a town.' : 'Still loading the smaller creeks. Try again in a moment.'}</li>`;
  q.setAttribute('aria-activedescendant', hits.length ? `hit${cur}` : '');
}
const lookup = () => { hits = search.find(q.value); cur = 0; drawHits(); };
function choose(k: number) {
  const h = hits[k]; if (!h) return; q.value = ''; q.blur(); drawHits(); if (small.matches) $('panel').classList.remove('open');
  const t = h.town !== undefined ? atlas.towns[h.town] : null; state.spot = t ? { h: t.h, pt: t.pt, name: t.name } : null; if (!atlas.has(h.ref.L)) return toast('Still loading the smaller creeks. Try again in a moment.');
  select(h.ref);
}
q.addEventListener('input', lookup); q.addEventListener('focus', () => { if (small.matches) openSheet(true); lookup(); }); q.addEventListener('blur', () => setTimeout(drawHits, 120));
q.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); cur = (cur + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % Math.max(1, hits.length); drawHits(); $(`hit${cur}`)?.scrollIntoView({ block: 'nearest' }); }
  if (e.key === 'Enter') choose(cur);
  if (e.key === 'Escape') { q.value = ''; q.blur(); e.stopPropagation(); }
});
hitsEl.addEventListener('pointerdown', (e) => { const li = (e.target as HTMLElement).closest<HTMLElement>('[data-k]'); if (li) { e.preventDefault(); choose(Number(li.dataset.k)); } });
addEventListener('keydown', (e) => { if (e.target instanceof HTMLInputElement) return; if (game.active) { if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) game.enter(); return; } if (e.key === '/') { e.preventDefault(); q.focus(); } if (e.key === 'Escape') { if (state.mode !== 'browse') leaveMode(); else goUp(); } });
const openSheet = (open: boolean) => { $('panel').classList.toggle('open', open); $('grip').setAttribute('aria-expanded', String(open)); };
$('grip').addEventListener('click', () => openSheet(!$('panel').classList.contains('open')));
addEventListener('popstate', fromHash); addEventListener('hashchange', fromHash);

// ------------------------------------------------------------ start
drawRungs(); drawDetail();
const started = map.ready().then(() => { refreshLevel(); fromHash(); });
const fineReady = atlas.openFine().then(async () => { await started; fine = true; drawRungs(); if (state.mode === 'browse') drawDetail(); if (!state.sel) fromHash(); });
const townsReady = atlas.openTowns().then(async () => { await started; map.setTowns(atlas.towns); });
const labelsReady = loadJson<Labels>('labels.json').then(async (l) => { await townsReady; map.setLabels(l, atlas.towns); if (recall()) { document.querySelector<HTMLInputElement>('[data-layer=everyday]')!.checked = true; map.toggle('everyday', true); } });
Promise.all([started, fineReady, townsReady, labelsReady]).catch((e) => { console.error(e); toast('Part of the map could not be loaded. Reload the page to try again.', true); });
await started;
if (import.meta.env.DEV) Object.assign(window, { app: { atlas, map, state, select, trace, getFlow, search, game } });
