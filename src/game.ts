/** The game: five rounds of working out where water goes. Screens, guesses and reveals; the rules live in rounds.ts. */
import type { Marker } from 'maplibre-gl';
import type { Feature, MultiPolygon, Polygon } from 'geojson';
import { esc, loadJson, miles, stateName, type Atlas } from './data';
import { distance, type Flow, type Leg, type Pt } from './flow';
import { reduced, type Atlasmap } from './map';
import { Judge, PERFECT, ROUNDS, deal, edgeScore, passScore, splashScore, target, within, type Bank, type Level, type Round } from './rounds';

type Box = [number, number, number, number];
interface Host { atlas: Atlas; map: Atlasmap; flow: () => Promise<Flow>; ready: () => Promise<unknown>; toast: (msg: string | null, hold?: boolean) => void; small: MediaQueryList; frame: Box; flat: () => void; closed: () => void }
interface Saved { level: Level; best: number; day?: string; dayLevel?: Level; dayScores?: number[] }
interface Verdict { score: number; title: string; text: string; run?: () => void }

const LEVELS: Record<Level, [string, string]> = { easy: ['Easy', 'The biggest rivers are shown.'], normal: ['Normal', 'No rivers. Cities and terrain are shown.'], hard: ['Hard', 'No rivers, cities or terrain.'] };
const TITLE = { splash: 'Splashdown', edge: 'On the Edge', pass: 'Passing Through' };
const drop = '<svg viewBox="0 0 20 20"><path d="M10 2s-6 7-6 11a6 6 0 0 0 12 0c0-4-6-11-6-11Z"/></svg>', back = '<svg viewBox="0 0 16 16"><path d="M10 3 5 8l5 5"/></svg>';
const num = (n: number) => n.toLocaleString('en-US');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const list = (a: string[], join = 'and') => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} ${join} ${a[a.length - 1]}`);
const the = (n: string) => { const s = n.replace(/^Saint /, 'St. ').replace(/^Lake America$/, 'Lake America (Lake Ontario)'); return /^(Lake|the) |(Lake|Bay|Creek|Run|Brook|Bayou|Branch)$/.test(s) ? s : `the ${s}`; };
const bounds = (pts: Pt[], pad = 0.4): Box => pts.reduce<Box>((b, p) => [Math.min(b[0], p[0] - pad), Math.min(b[1], p[1] - pad), Math.max(b[2], p[0] + pad), Math.max(b[3], p[1] + pad)], [Infinity, Infinity, -Infinity, -Infinity]);

export class Game {
  active = false;
  private stage: 'lobby' | 'guess' | 'judging' | 'answer' | 'end' = 'lobby';
  private seed = ''; private friend = '';
  private rounds: Round[] = []; private scores: number[] = [];
  private guess: Marker | null = null; private marks: Marker[] = [];
  private verdict: Verdict | null = null;
  private judge?: Judge; private states = new Map<string, Polygon | MultiPolygon>();
  private view: Box; private loading?: Promise<void>;
  private saved: Saved = { level: 'normal', best: 0 };

  constructor(private el: HTMLElement, private host: Host) {
    this.view = host.frame;
    try { this.saved = { ...this.saved, ...JSON.parse(localStorage.getItem('watershed-game') ?? '{}') }; } catch { /* storage is off, so nothing is remembered */ }
    el.addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-go]'); if (b && !b.disabled) this.act(b.dataset.go!, b.dataset.v); });
  }
  private keep() { try { localStorage.setItem('watershed-game', JSON.stringify(this.saved)); } catch { /* as above */ } }
  private get level() { return this.saved.level; }

  // ---------------------------------------------------------- coming and going
  open(friend = '') {
    this.active = true; this.friend = friend.replace(/[^a-z0-9]/gi, '').slice(0, 12); document.body.classList.add('playing'); this.el.hidden = false;
    this.lobby(); this.load().catch(() => {}); // start fetching while the player reads
  }
  close() {
    if (!this.active) return;
    this.active = false; this.clear(); this.host.map.endClues(); this.host.toast(null); this.el.hidden = true; this.el.innerHTML = '';
    document.body.classList.remove('playing', 'hard'); document.documentElement.style.removeProperty('--sheet'); this.host.closed();
  }
  private load() {
    return (this.loading ??= (async () => {
      type Shapes = { features: Feature<Polygon | MultiPolygon, { STUSPS: string }>[] };
      const [bank, flow, usa, canada] = await Promise.all([loadJson<Bank>('game.json'), this.host.flow(), loadJson<Shapes>('usa.json'), loadJson<Shapes>('provinces.json'), this.host.ready()]);
      for (const f of [...usa.features, ...canada.features]) this.states.set(f.properties.STUSPS, f.geometry);
      this.judge = new Judge(this.host.atlas, flow, bank);
    })().catch((e) => { this.loading = undefined; throw e; }));
  }
  /** Take the last round off the map. */
  private clear() {
    const { map } = this.host; this.guess?.remove(); this.guess = null; for (const m of this.marks) m.remove(); this.marks = [];
    map.clearPath(); map.upstream(null); map.draw([]); map.show(0);
  }

  // ---------------------------------------------------------- input
  private act(go: string, v?: string) {
    if (go === 'leave') this.close();
    if (go === 'level') { this.saved.level = v as Level; this.keep(); this.lobby(); this.el.querySelector<HTMLElement>(`[data-v=${v}]`)?.focus(); }
    if (go === 'daily') this.start(today());
    if (go === 'friend') this.start(this.friend);
    if (go === 'random') this.start(Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join(''));
    if (go === 'lock') this.lock();
    if (go === 'never') this.lock(true);
    if (go === 'next') this.next();
    if (go === 'run') this.verdict?.run?.();
    if (go === 'share') this.share();
    if (go === 'lobby') { history.replaceState(null, '', '#play'); this.friend = ''; this.lobby(); }
  }
  enter() { if (this.stage === 'guess' && this.guess) this.lock(); else if (this.stage === 'answer') this.next(); }
  tap(p: Pt) {
    if (this.stage !== 'guess') return;
    if (this.guess) this.guess.setLngLat(p); else { this.guess = this.host.map.marker('guess', p, '', true); this.el.querySelector<HTMLButtonElement>('[data-go=lock]')!.disabled = false; }
  }
  home() { this.fit(this.view); }

  // ---------------------------------------------------------- screens
  private paint(html: string, focus = '') {
    this.el.innerHTML = html; this.el.scrollTop = 0; document.documentElement.style.setProperty('--sheet', `${this.el.offsetHeight}px`);
    if (focus) this.el.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
  }
  private fit(b: Box, maxZoom = 9) {
    this.view = b; const small = this.host.small.matches;
    this.host.map.fit(b, small ? { top: 40, right: 18, bottom: this.el.offsetHeight + 34, left: 18 } : { top: 60, right: 96, bottom: 60, left: 372 + 60 }, { maxZoom });
  }
  private lobby() {
    this.stage = 'lobby'; this.clear(); document.body.classList.remove('hard'); this.host.map.clues('normal');
    const done = this.saved.day === today() ? this.saved.dayScores! : null, total = done?.reduce((a, b) => a + b, 0) ?? 0;
    this.paint(`<button type="button" class="up" data-go="leave">${back}Back to the map</button>
      <h2>Where does the water go?</h2>
      <p>Five rounds with the watersheds hidden. Each is worth up to ${num(PERFECT)} points.</p>
      <dl class="modes"><div><dt>${TITLE.splash}</dt><dd>A raindrop lands. Click where it reaches the sea.</dd></div><div><dt>${TITLE.pass}</dt><dd>Drop a pin whose water passes one place but not another.</dd></div><div><dt>${TITLE.edge}</dt><dd>Drop a pin as close to a divide as you dare. Cross it and you score nothing.</dd></div></dl>
      <div class="pick" role="group" aria-label="Difficulty">${(Object.keys(LEVELS) as Level[]).map((l) => `<button type="button" data-go="level" data-v="${l}" aria-pressed="${l === this.level}">${LEVELS[l][0]}</button>`).join('')}</div>
      <p class="kind">${LEVELS[this.level][1]}</p>
      <div class="acts">${this.friend ? `<button type="button" class="act main" data-go="friend">${drop}Play the game you were sent</button>` : ''}
        ${done ? `<p class="done">Today’s game: <b>${num(total)}</b> of ${num(PERFECT * ROUNDS)}. A new one starts at midnight.</p>` : `<button type="button" class="act${this.friend ? '' : ' main'}" data-go="daily">${drop}Play today’s game</button>`}
        <button type="button" class="act${done && !this.friend ? ' main' : ''}" data-go="random">${done && !this.friend ? drop : ''}Play a random game</button></div>
      ${this.saved.best ? `<p class="kind">Your best: ${num(this.saved.best)}</p>` : ''}`);
    this.fit(this.host.frame);
  }

  private async start(seed: string) {
    this.stage = 'judging'; this.host.toast('Getting the rivers ready', true);
    try { await this.load(); } catch { this.host.toast('The game couldn’t load. Check your connection and try again.'); this.stage = 'lobby'; return; }
    this.host.toast(null); if (!this.active) return;
    this.seed = seed; this.scores = []; this.rounds = deal(this.judge!.bank!, seed);
    history.replaceState(null, '', seed === today() ? '#play' : `#play-${seed}`);
    if (this.level === 'hard') this.host.flat();
    this.ask();
  }

  private bar() {
    const total = this.scores.reduce((a, b) => a + b, 0);
    return `<div class="bar"><button type="button" class="up" data-go="lobby">${back}${this.stage === 'end' ? 'New game' : 'Quit'}</button><ol aria-label="Round ${Math.min(ROUNDS, this.scores.length + (this.stage === 'guess' ? 1 : 0))} of ${ROUNDS}">${Array.from({ length: ROUNDS }, (_, i) => `<li${i === this.scores.length && this.stage === 'guess' ? ' class="now"' : ''}><i style="height:${i < this.scores.length ? Math.max(8, this.scores[i] / 10) : 0}%"></i></li>`).join('')}</ol><b>${num(total)}</b></div>`;
  }

  private ask() {
    const { map } = this.host, r = this.rounds[this.scores.length], J = this.judge!;
    this.clear(); this.stage = 'guess'; this.verdict = null; map.clues(this.level, this.marked(r)); document.body.classList.toggle('hard', this.level === 'hard');
    let title = '', text = '', extra = '', view = this.host.frame;
    if (r.kind === 'splash') {
      title = 'Where does this raindrop reach the sea?'; text = `It lands near ${r.pin.name}, ${stateName(r.pin.state)}. Click the coast where its water comes out.`;
      view = this.around([r.pin.pt]); extra = '<button type="button" class="act" data-go="never">It never reaches the sea</button>'; this.marks.push(map.marker('rain', r.pin.pt, r.pin.name));
    } else if (r.kind === 'edge') {
      const t = target(r.target), shape = this.states.get(r.state)!;
      title = `Drop a pin in ${stateName(r.state)} ${t.id === 'closed' ? 'whose water' : 'that'} ${t.say}`; text = `The closer you get to the edge of that drainage area, the more you score. Cross it and you score nothing.${t.hint ? ` ${t.hint}` : ''}`;
      map.draw([{ k: 'state', geometry: shape }]); view = this.box(shape);
    } else {
      const yes = J.mark(r.yes), no = r.no.map((n) => J.mark(n));
      title = `Drop a pin whose water passes ${yes.name}${no.length ? `, but not ${list(no.map((m) => m.name), 'or')}` : ''}`; text = `Anywhere upstream${no.length ? ' works, as long as it avoids the crossed-out place' + (no.length > 1 ? 's' : '') : ' works'}. A near miss still scores a little.`;
      view = this.around([yes, ...no].map((m) => m.pt)); this.marks.push(map.marker('yes', yes.pt, short(yes.name)), ...no.map((m) => map.marker('no', m.pt, short(m.name))));
    }
    this.paint(`${this.bar()}<p class="kind">${TITLE[r.kind]}</p><h2>${esc(title)}</h2><p>${esc(text)}</p><div class="acts"><button type="button" class="act main" data-go="lock" disabled>Lock in my pin</button>${extra}</div>`);
    if (this.host.small.matches) { const c = document.querySelector('.maplibregl-ctrl-attrib'); c?.classList.remove('maplibregl-compact-show'); c?.removeAttribute('open'); } // fold the credits away from where people tap
    this.fit(view);
  }
  /** The lower 48, stretched north when a round needs Canada. */
  private around(pts: Pt[]): Box { const f = this.host.frame, top = Math.max(...pts.map((p) => p[1])); return top < 48 ? f : [Math.min(f[0], -130), f[1] + 4, Math.max(f[2], -62), Math.min(72, top + 9)]; }
  private marked(r: Round) { return r.kind === 'splash' ? [r.pin.name] : r.kind === 'pass' ? [r.yes, ...r.no].map((m) => this.judge!.mark(m).name) : []; }
  private box(g: Polygon | MultiPolygon) { return bounds((g.type === 'Polygon' ? [g.coordinates] : g.coordinates).flatMap((p) => p[0] as Pt[]), 0.1); }

  // ---------------------------------------------------------- judging a guess
  private async lock(never = false) {
    if (this.stage !== 'guess' || (!this.guess && !never)) return;
    const r = this.rounds[this.scores.length], ll = this.guess?.getLngLat().wrap(), p: Pt | null = never || !ll ? null : [ll.lng, ll.lat];
    let h = -1;
    if (r.kind !== 'splash') {
      const shape = r.kind === 'edge' ? this.states.get(r.state)! : null;
      if (shape && !within(p!, shape.type === 'Polygon' ? [shape.coordinates] : shape.coordinates)) return this.host.toast(`That pin is outside ${stateName((r as { state: string }).state)}. Move it inside the outline.`);
      this.stage = 'judging';
      try { h = await this.host.map.unitAt(p!); } catch { this.stage = 'guess'; return this.host.toast('That spot couldn’t be checked. Try again in a moment.'); }
      if (!this.active || (this.stage as string) !== 'judging') return;
      const stay = (msg: string) => { this.stage = 'guess'; this.host.toast(msg); };
      if (h < 0) return stay('That pin isn’t on land this map covers. Try another spot.');
      if (this.judge!.pocket(h) && !(r.kind === 'edge' && r.target === 'closed')) return stay('Rain there collects in a hollow and never gets out, so it can’t be scored. Try a spot nearby.');
    }
    this.host.toast(null); this.stage = 'answer'; this.guess?.setDraggable(false); if (never) { this.guess?.remove(); this.guess = null; }
    this.host.map.clues('answer', this.marked(r));
    const v = (this.verdict = r.kind === 'splash' ? this.splash(r, p) : r.kind === 'edge' ? this.edge(r, p!, h) : this.pass(r, p!, h));
    this.scores.push(v.score); const last = this.scores.length === ROUNDS;
    this.paint(`${this.bar()}<p class="score"><b>${num(v.score)}</b> of ${num(PERFECT)}</p><h2>${esc(v.title)}</h2><p>${esc(v.text)}</p>
      <div class="acts"><button type="button" class="act main" data-go="next">${last ? 'See my score' : 'Next round'}</button>${v.run ? `<button type="button" class="act" data-go="run">${drop}Follow the raindrop</button>` : ''}</div>`, '[data-go=next]');
    this.count(v.score); this.reveal?.();
  }
  /** Moves the map to the answer. Set by the judging functions, and run once the panel has its final height. */
  private reveal?: () => void;

  private count(to: number) {
    const b = this.el.querySelector('.score b')!; if (reduced() || !to) return; const t0 = performance.now();
    const step = (now: number) => { const t = Math.min(1, (now - t0) / 700); b.textContent = num(Math.round(to * (1 - (1 - t) ** 3))); if (t < 1 && b.isConnected) requestAnimationFrame(step); };
    b.textContent = '0'; requestAnimationFrame(step);
  }
  private follow(path: Pt[]) { if (path.length < 2) return; const len = [0]; for (let i = 1; i < path.length; i++) len.push(len[i - 1] + distance(path[i - 1], path[i])); this.host.map.run(path, len, () => {}); }
  private route(legs: Leg[], km: number) { // the few names that make up most of the trip
    const main: string[] = []; for (const l of legs) if (l.km > km * 0.05 && !main.includes(l.name)) main.push(l.name);
    return main.slice(-5).map(the);
  }
  /** "down the Ohio River and the Mississippi River to the Gulf of Mexico", or "down the Truckee River to Pyramid Lake and stops there". */
  private course(way: string[], sea: string, dry: boolean) {
    const lake = (n: string) => /Lake/.test(n), via = way.filter((n) => n !== sea), how = via.length ? ` ${via.some(lake) ? 'through' : 'down'} ${list(via)}` : '';
    return dry ? `${how}${way.includes(sea) ? ` to ${sea}` : ''} and stops there` : `${how} to ${sea}`;
  }
  /** Where a trip ends, as people would say it. */
  private sea(h: number, dry: boolean, legs: Leg[]) {
    const J = this.judge!, sys = J.system(h), ocean = this.host.atlas.ocean(J.bottom(h).last);
    if (dry) { const end = legs[legs.length - 1]?.name ?? ''; return /Lake|Sea$/.test(end) ? the(end) : 'a basin with no way out'; }
    return /^Gulf of Mexico/.test(ocean) ? 'the Gulf of Mexico' : sys === 'Colorado River' ? 'the Gulf of California' : sys === 'Chesapeake Bay' ? sys : ocean === 'Hudson Bay' ? ocean : `the ${ocean}`;
  }
  private fact(h: number, legs: Leg[]) {
    const sys = this.judge!.system(h);
    if (legs.some((l) => l.name === 'Chicago Sanitary and Ship Canal')) return ' Chicago turned its river around in 1900, so this water now runs away from Lake Michigan.';
    if (/^Great Lakes/.test(sys)) return ' The Great Lakes spill into one another, over Niagara Falls and out the St. Lawrence.';
    if (sys === 'Great Basin') return ' The Great Basin has no way out, so its rivers end in salty lakes or dry up.';
    if (/^Salton/.test(sys)) return ' This land sits below sea level, so nothing can flow out.';
    if (sys === 'Colorado River') return ' These days farms and cities use so much of it that it rarely gets that far.';
    if (/^Lake Winnipeg/.test(sys)) return ' Rivers from here gather in Lake Winnipeg and run out through the Nelson.';
    if (sys === 'Mackenzie River') return ' The Mackenzie is the longest river system in Canada.';
    return '';
  }

  private splash(r: Extract<Round, { kind: 'splash' }>, p: Pt | null): Verdict {
    const { map } = this.host, j = this.judge!.journey(r.pin.h, r.pin.pt), way = this.route(j.legs, j.km), sea = this.sea(r.pin.h, j.dry, j.legs), end = j.path[j.path.length - 1];
    const mouth = p && !j.dry ? j.shore.reduce((a, b) => (distance(p, b) < distance(p, a) ? b : a)) : null, km = mouth ? distance(p!, mouth) : 0;
    const score = j.dry ? (p ? 0 : PERFECT) : p ? splashScore(km) : 0;
    const trip = `Water from ${r.pin.name} runs ${miles(j.km)}${this.course(way, sea, j.dry)}.`;
    const title = j.dry ? (p ? 'This one never reaches the sea' : 'Right, it never gets there') : !p ? 'It does reach the sea' : km <= 50 ? 'Right on the river mouth' : `${miles(km)} from the river mouth`;
    if (!j.dry) this.marks.push(map.marker('sea', mouth ?? end));
    const go = () => { this.fit(bounds([...j.path, ...(p ? [p] : [])], 0.8)); this.follow(j.path); };
    this.reveal = () => { map.show(2); if (mouth && km > 50) map.draw([{ k: 'link', geometry: { type: 'LineString', coordinates: [p!, mouth] } }]); this.marks[0].remove(); go(); };
    return { score, title, text: trip + this.fact(r.pin.h, j.legs), run: go };
  }

  private edge(r: Extract<Round, { kind: 'edge' }>, p: Pt, h: number): Verdict {
    const { map } = this.host, J = this.judge!, t = target(r.target), ok = J.reaches(h, t), d = J.divide(p, t), j = J.journey(h, p), mine = J.system(h), other = d.sides.find((s) => s !== mine), sea = this.sea(h, j.dry, j.legs);
    const score = ok ? edgeScore(d.km, r.scale) : 0, close = miles(d.km);
    const across = other ? `Across it lies the ${other.replace(/ \(Gulf of America\)/, '')} watershed.` : t.L === 3 ? `Across it, water still reaches the ${mine}, but not by way of ${t.short}.` : '';
    const title = ok ? (d.km < 3 ? 'Right on the edge' : `${close} from the edge`) : `Over the edge by ${close}`;
    const text = ok ? `The purple line is the divide. ${across}` : `That spot drains to ${sea}${t.L === 3 && mine === 'Mississippi River' ? ` without joining ${t.short}` : ''}. The purple line is the divide you crossed.`;
    const shape = this.states.get(r.state)!, view = this.box(shape);
    this.reveal = () => { map.show(t.L); map.draw([{ k: 'frame', geometry: shape }, { k: 'divide', geometry: { type: 'MultiLineString', coordinates: J.outline(t) } }, { k: 'link', geometry: { type: 'LineString', coordinates: [p, d.at] } }]); this.fit(view); };
    return { score, title, text, run: () => { this.fit(bounds(j.path, 0.8)); this.follow(j.path); } };
  }

  private pass(r: Extract<Round, { kind: 'pass' }>, p: Pt, h: number): Verdict {
    const { map, atlas } = this.host, J = this.judge!, yes = J.mark(r.yes), hit = r.no.map((n) => J.mark(n)).filter((m) => J.passes(h, m)), through = J.passes(h, yes), ok = through && !hit.length, set = J.answers(r), j = J.journey(h, p), sea = this.sea(h, j.dry, j.legs), way = this.route(j.legs, j.km);
    let near = Infinity; const spots: Pt[] = []; for (const i of set) { const q = atlas.point({ L: 8, i }); spots.push(q); near = Math.min(near, distance(p, q)); }
    const km = ok ? 0 : Math.max(1, near - 5), nos = list(r.no.map((n) => J.mark(n).name), 'or');
    const title = ok ? 'That works' : through ? `It passes ${list(hit.map((m) => m.name))} too` : `It never passes ${yes.name}`;
    const route = way.length ? `Water from your pin runs${this.course(way, sea, j.dry)}` : `Water from your pin ends in ${sea}`;
    const text = `${route}${ok && nos ? `, and never sees ${nos}` : ''}. ${ok ? 'Anywhere in the blue area would have worked.' : `The nearest spot that works is about ${miles(km)} away, in the blue area.`}`;
    const go = () => { this.fit(bounds([...j.path, yes.pt], 0.8)); this.follow(j.path); };
    this.reveal = () => { map.upstream(atlas.cover(set)); if (ok) go(); else { this.fit(bounds([...spots, p, yes.pt], 0.4)); this.follow(j.path); } };
    return { score: passScore(km), title, text, run: go };
  }

  // ---------------------------------------------------------- the end
  private next() { if (this.stage !== 'answer') return; this.reveal = undefined; if (this.scores.length < ROUNDS) this.ask(); else this.finish(); }
  private finish() {
    this.stage = 'end'; this.clear(); this.host.map.show(2);
    const total = this.scores.reduce((a, b) => a + b, 0), max = PERFECT * ROUNDS, best = total > this.saved.best, daily = this.seed === today();
    if (best) this.saved.best = total; if (daily && this.saved.day !== this.seed) Object.assign(this.saved, { day: this.seed, dayLevel: this.level, dayScores: this.scores }); this.keep();
    const words = total >= 4500 ? 'You think like a river' : total >= 3500 ? 'You know your way downstream' : total >= 2000 ? 'A good read of the land' : 'Water is sneaky';
    this.paint(`${this.bar()}<p class="score"><b>${num(total)}</b> of ${num(max)}</p><h2>${words}</h2>${best && this.scores.length ? '<p>That’s your best score yet.</p>' : ''}
      <ol class="tally">${this.rounds.map((r, i) => `<li><span>${esc(this.label(r))}</span><i><u style="width:${this.scores[i] / 10}%"></u></i><b>${num(this.scores[i])}</b></li>`).join('')}</ol>
      <div class="acts"><button type="button" class="act main" data-go="random">${drop}Play a random game</button><button type="button" class="act" data-go="share">Challenge a friend</button><button type="button" class="act" data-go="leave">Back to the map</button></div>`, '[data-go=random]');
    this.count(total); this.fit(this.host.frame);
  }
  private label(r: Round) { return r.kind === 'splash' ? `Raindrop near ${r.pin.name}` : r.kind === 'edge' ? `The edge in ${stateName(r.state)}` : `Past ${this.judge!.mark(r.yes).name}`; }
  private async share() {
    const total = this.scores.reduce((a, b) => a + b, 0), daily = this.seed === today(), day = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const text = `Where does the water go?${daily ? ` ${day}` : ''}\n${this.scores.map((s) => (s >= 800 ? '🟩' : s >= 400 ? '🟨' : '🟥')).join('')} ${num(total)} / ${num(PERFECT * ROUNDS)} (${LEVELS[this.level][0]})`, url = `${location.origin}${location.pathname}#play${daily ? '' : `-${this.seed}`}`;
    if (this.host.small.matches && navigator.share) { try { await navigator.share({ text: `${text}\n${url}` }); } catch { /* closed without sharing */ } return; }
    try { await navigator.clipboard.writeText(`${text}\n${url}`); this.host.toast('Your score and a link to the same five rounds are copied. Paste them to a friend.'); } catch { this.host.toast(`Copying is blocked here. The link is ${url}`); }
  }
}
const short = (n: string) => n.replace(/^the /, '').replace(/^Columbia River Gorge$/, 'Columbia Gorge');
