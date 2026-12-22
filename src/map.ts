/** The map: style, level cross-fades, highlights and the water path. */
import {
  Map as GlMap, Marker, AttributionControl, setWorkerUrl,
  type ExpressionSpecification, type FilterSpecification, type LayerSpecification, type StyleSpecification, type LngLatBoundsLike, type PaddingOptions, type GeoJSONSourceSpecification, type FillLayerSpecification,
} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Feature, GeoJSON, Geometry } from 'geojson';
import { DEEPEST, loadJson, type Labels, type Ref, type Town } from './data';
import { OCEANS, PALETTE } from './palette';
import type { Pt } from './flow';
import { registerTiles, unitAt } from './tiles';

setWorkerUrl(workerUrl);
registerTiles();

type Expr = ExpressionSpecification;
export const FIRST_ZOOM = [0, 0, 0, 0, 0, 0, 2, 4, 6];
const LEVELS = Array.from({ length: DEEPEST }, (_, k) => k + 1);
const INK = '#122f3e', SEA = '#15485f', LAND = '#3c6673', PAPER = '#f3efe2', RIVER = '#17608c', HOT = '#ff5a36';
const LABEL = ['Water Italic Medium'], PLACE = ['Place Sans Medium'], STRONG = ['Place Sans Semibold'];
const FADE = { duration: 420, delay: 0 };

const on = (s: string): Expr => ['boolean', ['feature-state', s], false];
const tint = (L: number): Expr => {
  const list = L === 1 ? OCEANS : PALETTE, pick: Expr = ['to-color', ['at', ['get', 'c'], ['literal', list]]] as unknown as Expr;
  return ['case', on('hover'), ['interpolate', ['linear'], ['literal', 0.42], 0, pick, 1, '#ffffff'], pick] as unknown as Expr;
};
const labelSize: Expr = ['interpolate', ['linear'], ['zoom'],
  2, ['interpolate', ['linear'], ['log10', ['get', 'a']], 5, 10, 6.6, 18],
  5, ['interpolate', ['linear'], ['log10', ['get', 'a']], 4, 11, 5.8, 23],
  8, ['interpolate', ['linear'], ['log10', ['get', 'a']], 2.4, 11, 4.4, 23],
  12, ['interpolate', ['linear'], ['log10', ['get', 'a']], 1.2, 13, 3, 24]];
const broadSize: Expr = ['interpolate', ['linear'], ['zoom'], 2, ['interpolate', ['linear'], ['log10', ['get', 'a']], 5, 9, 6.6, 15], 5, ['interpolate', ['linear'], ['log10', ['get', 'a']], 4, 10.5, 5.8, 21]];
const riverWidth: Expr = ['interpolate', ['linear'], ['zoom'],
  2, ['max', 0.25, ['*', 0.2, ['-', ['get', 'q'], 13.5]]],
  4, ['max', 0.35, ['*', 0.33, ['-', ['get', 'q'], 12.5]]],
  7, ['max', 0.4, ['*', 0.4, ['-', ['get', 'q'], 8.5]]],
  11, ['max', 0.8, ['*', 0.85, ['-', ['get', 'q'], 6]]]];

/** Blue where water passes through, veiled elsewhere. A partly covered unit counts as blue until its own parts are drawn. */
function upstreamPaint(L: number): FillLayerSpecification['paint'] {
  const blue = '#0f6fae', veil = '#e9e6da', rest = L === 6 ? 0.62 : 0, finer = FIRST_ZOOM[L + 1] ?? 99;
  const near: Expr = ['case', on('up'), 0.5, on('off'), 0.62, on('deeper'), 0, rest], far: Expr = ['case', on('up'), 0.5, on('off'), 0.62, on('deeper'), 0.5, rest];
  return { 'fill-color': ['case', ['any', on('up'), on('deeper')], blue, veil], 'fill-opacity': ['step', ['zoom'], far, finer, near], 'fill-antialias': false };
}

/** Smaller towns appear as the map gets closer. */
const TOWNS = ['>=', ['get', 'p'], ['step', ['zoom'], 900000, 5, 400000, 6, 120000, 7, 40000, 8, 12000, 9, 3000, 10, 0]] as unknown as FilterSpecification;
/** The everyday map brings cities in much sooner, by the size of the area they anchor. Generous spacing thins them out where they crowd. */
const CITIES = ['>=', ['get', 'm'], ['step', ['zoom'], 4000000, 3, 900000, 4, 250000, 5, 90000, 6, 35000, 7, 15000, 8, 6000, 9, 2000, 10, 0]] as unknown as FilterSpecification;
/** Biggest rivers first. */
const RIVERS = ['all', ['==', ['get', 'b'], ['step', ['zoom'], 0, 5, 1, 8, 2]], ['>=', ['get', 'q'], ['step', ['zoom'], 17.5, 3, 16.4, 4, 15, 5, 14, 6, 12.6, 7, 11, 8, 0]]] as unknown as FilterSpecification;
/** Small shifts a watershed's name may make on the everyday map to dodge a town or river name. */
const NEARBY = [['center', 0, 0], ['center', 0, 0.8], ['center', 0, -0.8], ['center', 1, 0], ['center', -1, 0], ['center', 0, 1.5], ['center', 0, -1.5]].flatMap(([a, x, y]) => [a, [x, y]]);
/** Cities big enough to steer by from far out. */
const METRO = 2550000;
const GREAT_LAKES = ['Lake Superior', 'Lake Michigan', 'Lake Huron', 'Lake Erie', 'Lake Ontario'];
/** A state's name is abbreviated until there is room for all of it. */
const stateText: Expr = ['step', ['zoom'], ['get', 'a'], ...[4, 4.5, 5, 5.5, 6, 6.5, 7].flatMap((z) => [z, ['case', ['<=', ['get', 'full'], z], ['get', 'n'], ['get', 'a']]])] as unknown as Expr;
const townText = { 'icon-image': 'dot', 'icon-padding': 1, 'text-field': ['get', 'n'] as Expr, 'text-variable-anchor': ['left', 'right', 'top-left', 'bottom-left', 'top', 'bottom'] as ('left' | 'right')[], 'text-radial-offset': 0.2, 'text-justify': 'auto' as const, 'text-max-width': 14 };
const AREAS = new URL(`${import.meta.env.BASE_URL}data/areas.pmtiles`, location.href).href;
/** The everyday map's own spots for large watersheds. The very largest get first pick of the space, ahead of state names. */
const broadNames = (id: string): LayerSpecification => ({
  id, type: 'symbol', source: 'broad', layout: { visibility: 'none', 'text-field': ['get', 'n'], 'text-font': LABEL, 'text-size': broadSize, 'text-max-width': 11, 'text-line-height': 1.05, 'symbol-sort-key': ['-', 0, ['get', 'a']], 'text-padding': 1, 'text-variable-anchor-offset': NEARBY as never },
  paint: { 'text-color': INK, 'text-halo-color': 'rgba(255,255,255,0.72)', 'text-halo-width': 1.5, 'text-halo-blur': 0.4 },
});
function style(): StyleSpecification {
  const areas = { type: 'vector', url: 'pmtiles://' + AREAS } as const;
  const lines = { type: 'vector', url: 'pmtiles://' + new URL(`${import.meta.env.BASE_URL}data/lines.pmtiles`, location.href).href } as const;
  const empty: GeoJSONSourceSpecification = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
  const layers: LayerSpecification[] = [
    { id: 'sea', type: 'background', paint: { 'background-color': SEA } },
    { id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': LAND, 'fill-antialias': false } },
    ...['usa', 'canada'].map((id): LayerSpecification => ({ id, type: 'fill', source: id, paint: { 'fill-color': PAPER, 'fill-antialias': false } })),
    ...LEVELS.map((L): LayerSpecification => ({
      id: `u${L}`, type: 'fill', source: 'areas', 'source-layer': `u${L}`, minzoom: FIRST_ZOOM[L],
      paint: { 'fill-color': tint(L), 'fill-opacity': 0, 'fill-opacity-transition': FADE, 'fill-antialias': false },
    })),
    { id: 'relief', type: 'hillshade', source: 'dem', paint: { 'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 3, 0.42, 8, 0.32, 12, 0.24], 'hillshade-shadow-color': '#23424e', 'hillshade-highlight-color': '#fffbe9', 'hillshade-accent-color': '#3b5a5c' } },
    { id: 'lakes', type: 'fill', source: 'lakes', paint: { 'fill-color': '#4f93b5', 'fill-opacity': 0.55 } },
    { id: 'rivers', type: 'line', source: 'lines', 'source-layer': 'river', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': RIVER, 'line-width': riverWidth, 'line-opacity': 0.9 } },
    ...LEVELS.map((L): LayerSpecification => ({
      id: `veil${L}`, type: 'fill', source: 'focus', 'source-layer': `u${L}`, layout: { visibility: 'none' },
      paint: { 'fill-color': '#e9e6da', 'fill-opacity': ['case', on('sel'), 0, 0.62], 'fill-antialias': false },
    })),
    ...[6, 7, 8].map((L): LayerSpecification => ({
      id: `up${L}`, type: 'fill', source: 'focus', 'source-layer': `u${L}`, layout: { visibility: 'none' },
      paint: upstreamPaint(L),
    })),
    { id: 'border0', type: 'line', source: 'lines', 'source-layer': 'border', filter: ['==', ['get', 'r'], 0], paint: { 'line-color': INK, 'line-opacity': 0.35, 'line-width': 0.6 } },
    ...[...LEVELS].reverse().map((L): LayerSpecification => ({
      id: `border${L}`, type: 'line', source: 'lines', 'source-layer': 'border', filter: ['==', ['get', 'r'], L], minzoom: FIRST_ZOOM[L],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 0, 'line-opacity': 0, 'line-opacity-transition': FADE, 'line-width-transition': FADE, 'line-color-transition': FADE },
    })),
    { id: 'states-case', type: 'line', source: 'states', layout: { visibility: 'none', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-opacity': 0.6, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 2.6, 8, 5] } },
    { id: 'states', type: 'line', source: 'states', paint: { 'line-color': INK, 'line-opacity': 0.38, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.6, 8, 1.2], 'line-dasharray': [1, 2.2] } },
    { id: 'nations', type: 'line', source: 'nations', paint: { 'line-color': INK, 'line-opacity': 0.55, 'line-width': 1.2, 'line-dasharray': [3, 2] } },
    ...LEVELS.map((L): LayerSpecification => ({
      id: `sel${L}`, type: 'line', source: 'focus', 'source-layer': `u${L}`, layout: { visibility: 'none', 'line-join': 'round' },
      paint: { 'line-color': INK, 'line-width': ['case', on('sel'), 2.8, 0], 'line-opacity': ['case', on('sel'), 1, 0] },
    })),
    { id: 'play-state', type: 'fill', source: 'play', filter: ['==', ['get', 'k'], 'state'], paint: { 'fill-color': '#ffffff', 'fill-opacity': 0.5 } },
    { id: 'play-state-edge', type: 'line', source: 'play', filter: ['in', ['get', 'k'], ['literal', ['state', 'frame']]], layout: { 'line-join': 'round' }, paint: { 'line-color': INK, 'line-width': 2.6 } },
    { id: 'play-divide-case', type: 'line', source: 'play', filter: ['==', ['get', 'k'], 'divide'], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 6, 'line-opacity': 0.8 } },
    { id: 'play-divide', type: 'line', source: 'play', filter: ['==', ['get', 'k'], 'divide'], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#84217a', 'line-width': 3.4 } },
    { id: 'play-link', type: 'line', source: 'play', filter: ['==', ['get', 'k'], 'link'], paint: { 'line-color': INK, 'line-width': 2.4, 'line-dasharray': [1.6, 1.4] } },
    { id: 'path-case', type: 'line', source: 'path', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 7, 'line-opacity': 0.85 } },
    { id: 'path', type: 'line', source: 'path', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': 4, 'line-gradient': ['step', ['line-progress'], HOT, 1, HOT] } },
    { id: 'big-river-names', type: 'symbol', source: 'rivers', minzoom: 5.5,
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 380, 'text-field': ['get', 'n'], 'text-font': LABEL, 'text-size': ['interpolate', ['linear'], ['get', 'q'], 10, 12, 20, 16], 'text-letter-spacing': 0.04, 'symbol-sort-key': ['-', 0, ['get', 'q']], 'text-max-angle': 45 },
      paint: { 'text-color': '#0e4f78', 'text-halo-color': 'rgba(255,255,255,0.75)', 'text-halo-width': 1.3 } },
    { id: 'river-names', type: 'symbol', source: 'lines', 'source-layer': 'river', minzoom: 5.5, filter: ['has', 'n'],
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 420, 'text-field': ['get', 'n'], 'text-font': LABEL, 'text-size': ['interpolate', ['linear'], ['get', 'q'], 8, 11, 20, 15], 'text-letter-spacing': 0.04, 'symbol-sort-key': ['-', 0, ['get', 'q']], 'text-max-angle': 30 },
      paint: { 'text-color': '#0e4f78', 'text-halo-color': 'rgba(255,255,255,0.75)', 'text-halo-width': 1.3 } },
    { id: 'water-names', type: 'symbol', source: 'waters', filter: ['>=', ['zoom'], ['get', 'z']] as unknown as FilterSpecification,
      layout: { visibility: 'none', 'text-field': ['get', 'n'], 'text-font': LABEL, 'text-size': ['interpolate', ['linear'], ['zoom'], 3, ['case', ['get', 'sea'], 15, 12], 8, ['case', ['get', 'sea'], 21, 16]], 'text-letter-spacing': 0.05, 'text-max-width': 6, 'text-padding': 6 },
      paint: { 'text-color': ['case', ['get', 'sea'], '#c4dde8', '#0b3f60'], 'text-halo-color': ['case', ['get', 'sea'], 'rgba(21,72,95,0.8)', 'rgba(255,255,255,0.7)'], 'text-halo-width': 1.2 } },
    { id: 'towns', type: 'symbol', source: 'towns', minzoom: 4.5,
      filter: TOWNS,
      layout: { ...townText, 'text-font': PLACE, 'text-size': ['interpolate', ['linear'], ['get', 'p'], 1000, 10.5, 1000000, 13], 'symbol-sort-key': ['-', 0, ['get', 'p']], 'text-padding': 6 },
      paint: { 'text-color': '#33474f', 'text-halo-color': 'rgba(255,255,255,0.7)', 'text-halo-width': 1.1 } },
    ...LEVELS.map((L): LayerSpecification => ({
      id: `n${L}`, type: 'symbol', source: 'names', 'source-layer': `n${L}`, layout: {
        visibility: 'none', 'text-field': ['get', 'n'], 'text-font': LABEL, 'text-size': labelSize, 'text-max-width': 7, 'text-line-height': 1.05, 'symbol-sort-key': ['-', 0, ['get', 'a']], 'text-padding': 4 },
      paint: { 'text-color': INK, 'text-halo-color': 'rgba(255,255,255,0.72)', 'text-halo-width': 1.5, 'text-halo-blur': 0.4 },
    })),
    // what is drawn last gets first pick of the space
    broadNames('broad-names'),
    { id: 'metros', type: 'symbol', source: 'towns', maxzoom: 7, layout: { ...townText, visibility: 'none', 'text-font': STRONG, 'text-size': 12.5, 'text-padding': 3, 'symbol-sort-key': ['-', 0, ['get', 'm']] }, paint: { 'text-color': '#14232b', 'text-halo-color': 'rgba(255,255,255,0.85)', 'text-halo-width': 1.2 } },
    { id: 'state-names', type: 'symbol', source: 'state-points', filter: ['>=', ['zoom'], ['get', 'brief']] as unknown as FilterSpecification,
      layout: { visibility: 'none', 'text-field': stateText, 'text-font': STRONG, 'text-transform': 'uppercase', 'text-letter-spacing': 0.14, 'text-max-width': 8, 'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10.5, 5, 13, 8, 18], 'text-padding': 2, 'symbol-sort-key': ['get', 'full'] },
      paint: { 'text-color': ['case', ['get', 'nation'], '#d5e2e6', '#3a2a22'], 'text-opacity': 0.86, 'text-halo-color': ['case', ['get', 'nation'], 'rgba(40,75,88,0.8)', 'rgba(255,255,255,0.72)'], 'text-halo-width': 1.4 } },
    broadNames('broadest-names'),
  ];
  return {
    version: 8, projection: { type: 'globe' },
    sources: {
      areas: { ...areas, attribution: '<a href="https://www.usgs.gov/national-hydrography/watershed-boundary-dataset">USGS</a> · <a href="https://www.hydrosheds.org">HydroSHEDS</a> · Natural Resources Canada' },
      focus: areas, lines: { ...lines, attribution: '<a href="https://github.com/internetofwater/ref_rivers">Geoconnex</a>' }, names: lines,
      dem: { type: 'raster-dem', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'], tileSize: 512, maxzoom: 12, encoding: 'terrarium', attribution: '<a href="https://mapterhorn.com/attribution">© Mapterhorn</a>' },
      land: empty, usa: empty, canada: empty, lakes: empty, states: empty, nations: empty,
      rivers: empty, broad: empty, 'state-points': empty, waters: empty,
      towns: { ...empty, attribution: '<a href="https://www.geonames.org">GeoNames</a> · Natural Earth · U.S. Census Bureau' },
      path: { ...empty, lineMetrics: true }, play: empty,
    },
    sky: { 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.55, 5, 0] },
    layers,
  };
}

/** The mark beside a town's name: a dark spot with a pale ring. */
function dot() {
  const c = document.createElement('canvas'); c.width = c.height = 14; const x = c.getContext('2d')!;
  for (const [r, f] of [[6.5, 'rgba(255,255,255,0.85)'], [4.2, '#2a3d46']] as const) { x.beginPath(); x.arc(7, 7, r, 0, Math.PI * 2); x.fillStyle = f; x.fill(); }
  return x.getImageData(0, 0, 14, 14);
}

export class Atlasmap {
  readonly gl: GlMap;
  private level = 0;
  private hovered: Ref | null = null;
  private selected: Ref | null = null;
  private upRefs: { L: number; i: number; s: string }[] = [];
  private drop?: Marker; private frame = 0;
  private terrain = false;
  /** Requested straight away, so they arrive while the map is starting. */
  private base = Object.entries({ land: 'land', usa: 'usa', canada: 'provinces', lakes: 'lakes', states: 'stateLines', nations: 'nations' }).map(([id, file]) => [id, loadJson<GeoJSON>(`${file}.json`)] as const);

  constructor(container: HTMLElement, bounds: LngLatBoundsLike, padding: PaddingOptions) {
    this.gl = new GlMap({ container, style: style(), bounds, fitBoundsOptions: { padding }, minZoom: 1.2, maxZoom: 13.5, maxPitch: 70, attributionControl: false, fadeDuration: 180, hash: false });
    this.gl.addControl(new AttributionControl({ compact: true }), 'bottom-right');
    this.gl.touchZoomRotate.enable();
  }

  async ready() {
    await new Promise<void>((ok) => (this.gl.loaded() || this.gl.isStyleLoaded() ? ok() : this.gl.once('style.load', () => ok())));
    this.gl.addImage('dot', dot(), { pixelRatio: 2 });
    await Promise.all(this.base.map(async ([id, d]) => this.data(id, await d)));
  }
  private data(id: string, d: GeoJSON) { (this.gl.getSource(id) as unknown as { setData(d: GeoJSON): void }).setData(d); }
  setLabels(l: Labels, towns: Town[]) {
    this.setTowns(towns, l.metro);
    const point = (p: Pt, properties: object) => ({ type: 'Feature' as const, properties, geometry: { type: 'Point' as const, coordinates: p } }), set = (id: string, features: Feature[]) => this.data(id, { type: 'FeatureCollection', features });
    set('state-points', [...l.states.map(({ p, ...rest }) => point(p, rest)), ...l.nations.map(({ n, p }) => point(p, { n, a: n, full: 0, brief: 0, nation: true }))]);
    set('broad', l.broad.map(({ p, ...rest }) => point(p, rest)));
    set('waters', [...l.seas.map(({ n, z, p }) => point(p, { n, z, sea: true })), ...l.lakes.map(({ n, z, p }) => point(p, { n, z, sea: false }))]);
    set('rivers', l.rivers.map((r) => { const c: Pt[] = []; for (let i = 0; i < r.p.length; i += 2) c.push([r.p[i] / 1000, r.p[i + 1] / 1000]); return { type: 'Feature', properties: { n: r.n, q: r.q, b: r.b }, geometry: { type: 'LineString', coordinates: c } }; }));
    this.gl.setFilter('river-names', ['all', ['has', 'n'], ['<', ['get', 'q'], 10], ['match', ['get', 'n'], l.wrong, false, true]] as unknown as FilterSpecification); // the tiles name only the small ones
  }
  setTowns(towns: Town[], metro: number[] = []) { this.data('towns', { type: 'FeatureCollection', features: towns.map((t, i) => ({ type: 'Feature', properties: { n: t.name, p: t.pop, m: metro[i] ?? t.pop }, geometry: { type: 'Point', coordinates: t.pt } })) }); }

  /** Cross-fade the map to one level of detail, or to none for a plain map (0). */
  show(level: number) {
    if (level === this.level) return;
    const prev = this.level; this.level = level;
    for (const L of LEVELS) {
      this.gl.setPaintProperty(`u${L}`, 'fill-opacity', L === level ? this.strength : 0);
      const gap = level - L; // borders above the current level get heavier and darker
      this.gl.setPaintProperty(`border${L}`, 'line-opacity', gap < 0 ? 0 : gap === 0 ? 0.95 : 0.8);
      this.gl.setPaintProperty(`border${L}`, 'line-color', gap === 0 ? '#ffffff' : INK);
      this.gl.setPaintProperty(`border${L}`, 'line-width', gap < 0 ? 0 : [1.1, 0.9, 1.3, 1.6, 1.9, 2.1, 2.3, 2.5][gap]);
    }
    if (prev) this.gl.setLayoutProperty(`n${prev}`, 'visibility', 'none');
    this.names();
    this.hover(null);
  }

  private strength = 0.92;
  /** Quiet the colours so a path stands out. */
  private quiet(yes: boolean) { this.strength = yes ? 0.5 : 0.92; if (this.level) this.gl.setPaintProperty(`u${this.level}`, 'fill-opacity', this.strength); }

  hover(r: Ref | null) {
    if (r?.L === this.hovered?.L && r?.i === this.hovered?.i) return;
    const set = (x: Ref, hover: boolean) => this.gl.setFeatureState({ source: 'areas', sourceLayer: `u${x.L}`, id: x.i }, { hover });
    if (this.hovered) set(this.hovered, false);
    if (r) set(r, true);
    this.hovered = r;
  }

  select(r: Ref | null) {
    const old = this.selected; this.selected = r;
    if (old) { this.gl.setFeatureState({ source: 'focus', sourceLayer: `u${old.L}`, id: old.i }, { sel: false }); if (old.L !== r?.L) this.focusLayers(old.L, false); }
    if (r) { this.gl.setFeatureState({ source: 'focus', sourceLayer: `u${r.L}`, id: r.i }, { sel: true }); if (old?.L !== r.L) this.focusLayers(r.L, true); }
  }
  private focusLayers(L: number, visible: boolean) { for (const id of [`veil${L}`, `sel${L}`]) this.gl.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none'); }
  private veil(visible: boolean) { if (this.selected) this.gl.setLayoutProperty(`veil${this.selected.L}`, 'visibility', visible ? 'visible' : 'none'); }

  at(point: { x: number; y: number }): Ref | null {
    if (!this.level || !this.gl.getLayer(`u${this.level}`)) return null;
    const f = this.gl.queryRenderedFeatures([point.x, point.y], { layers: [`u${this.level}`] })[0];
    return f ? { L: this.level, i: Number(f.id) } : null;
  }
  /** The subbasin under a point, whatever level is showing. */
  subbasinAt(point: { x: number; y: number }): number | null {
    const f = this.gl.queryRenderedFeatures([point.x, point.y], { layers: ['u6'] })[0]; return f ? Number(f.id) : null;
  }

  fit(b: LngLatBoundsLike, padding: PaddingOptions, opts: { maxZoom?: number; pitch?: number } = {}) {
    this.gl.fitBounds(b, { padding, maxZoom: opts.maxZoom ?? 11.5, duration: reduced() ? 0 : 1500, essential: false, pitch: opts.pitch ?? this.gl.getPitch(), bearing: this.gl.getBearing() });
  }

  private shown = { everyday: false, names: true, rivers: true, towns: true, states: true, relief: true };
  private play: { level: 'easy' | 'normal' | 'hard' | 'answer'; marked: string[] } | null = null;
  toggle(what: keyof Atlasmap['shown'], visible: boolean) { this.shown[what] = visible; this.dress(); }
  /** Puts the chosen labels and lines on the map. During a game the round decides instead, so nothing gives the answer away. */
  private dress() {
    const { gl, shown, play } = this, hard = play?.level === 'hard', answer = play?.level === 'answer', everyday = shown.everyday && !hard;
    const see = (id: string, yes: boolean) => gl.setLayoutProperty(id, 'visibility', yes ? 'visible' : 'none');
    const rivers = play ? play.level === 'easy' || answer : shown.rivers, riverNames = play ? answer : shown.rivers, towns = play ? !hard : shown.towns, states = play ? true : shown.states;
    see('rivers', rivers); gl.setFilter('rivers', play?.level === 'easy' ? ['>=', ['get', 'q'], 17] : null);
    see('river-names', riverNames); see('big-river-names', riverNames); gl.setFilter('big-river-names', RIVERS); gl.setLayerZoomRange('big-river-names', everyday || answer ? 2 : 5.5, 24);
    see('relief', play ? !hard : shown.relief); this.names();

    see('states', states); see('nations', states); see('states-case', states && everyday); see('state-names', states && everyday); see('water-names', everyday);
    gl.setPaintProperty('states', 'line-opacity', everyday ? 0.9 : play ? 0.7 : 0.38); gl.setPaintProperty('states', 'line-width', ['interpolate', ['linear'], ['zoom'], 3, everyday ? 1.1 : 0.6, 8, everyday ? 2.4 : 1.2]); gl.setPaintProperty('states', 'line-dasharray', everyday ? [4, 1.6] : [1, 2.2]);
    gl.setPaintProperty('nations', 'line-width', everyday ? 2.2 : 1.2); gl.setPaintProperty('nations', 'line-opacity', everyday ? 0.9 : 0.55);

    see('towns', towns); gl.setLayerZoomRange('towns', everyday || play ? 2.5 : 4.5, 24);
    const free = ['!', ['in', ['get', 'n'], ['literal', play?.marked ?? []]]]; // places marked in a game carry their own label
    gl.setFilter('towns', ['all', everyday ? CITIES : TOWNS, free, ...(everyday ? [['any', ['>=', ['zoom'], 7], ['<', ['get', 'm'], METRO]]] : [])] as unknown as FilterSpecification);
    see('metros', towns && everyday); gl.setFilter('metros', ['all', ['>=', ['get', 'm'], METRO], free] as unknown as FilterSpecification);
    for (const L of LEVELS) { gl.setLayoutProperty(`n${L}`, 'text-variable-anchor-offset', everyday ? (NEARBY as never) : undefined); gl.setLayoutProperty(`n${L}`, 'text-padding', everyday ? 1 : 4); }
    gl.moveLayer('big-river-names', everyday ? 'broad-names' : 'river-names'); gl.setLayoutProperty('big-river-names', 'symbol-spacing', everyday ? 230 : 380);
    gl.setLayoutProperty('towns', 'text-padding', everyday ? ['interpolate', ['linear'], ['zoom'], 3, 9, 6, 8, 9, 5] : 6); gl.setLayoutProperty('towns', 'symbol-sort-key', ['-', 0, ['get', everyday ? 'm' : 'p']]);
    gl.setLayoutProperty('towns', 'text-font', everyday ? ['case', ['>=', ['get', 'm'], 900000], ['literal', STRONG], ['literal', PLACE]] : PLACE);
    gl.setPaintProperty('towns', 'text-color', everyday ? '#14232b' : '#33474f'); gl.setPaintProperty('towns', 'text-halo-color', everyday ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.7)');
  }

  // ---------------------------------------------------------- the game
  /** The subwatershed at an exact spot, or -1 off the map. */
  unitAt(p: Pt) { return unitAt(AREAS, p); }
  /** What a player gets to see: big rivers only on easy, cities and terrain unless it's hard, and everything once the answer is out. */
  /** Names for the level on show. The everyday map has its own spots for the largest ones. */
  private names() {
    const { gl, level, shown } = this, own = shown.everyday && this.play?.level !== 'hard' && level <= 3;
    if (level) gl.setLayoutProperty(`n${level}`, 'visibility', shown.names && !own ? 'visible' : 'none');
    for (const [id, side] of [['broad-names', '<'], ['broadest-names', '>=']] as const) { gl.setLayoutProperty(id, 'visibility', level && shown.names && own ? 'visible' : 'none'); if (own) gl.setFilter(id, ['all', ['==', ['get', 'l'], level], [side, ['get', 'a'], 400000]]); }
    // the Great Lakes are watersheds too, so skip the second label when both would show
    gl.setFilter('water-names', ['all', ['>=', ['zoom'], ['get', 'z']], ...(shown.names && level === 3 ? [['!', ['in', ['get', 'n'], ['literal', GREAT_LAKES]]]] : [])] as unknown as FilterSpecification);
  }
  clues(level: 'easy' | 'normal' | 'hard' | 'answer', marked: string[] = []) { this.play = { level, marked }; this.dress(); }
  endClues() { this.play = null; this.dress(); this.draw([]); }
  /** Shapes for the current round: 'state' and 'frame' outlines, the 'divide', and a dashed 'link' from a guess to the answer. */
  draw(shapes: { k: 'state' | 'frame' | 'divide' | 'link'; geometry: Geometry }[]) { this.data('play', { type: 'FeatureCollection', features: shapes.map((s) => ({ type: 'Feature', properties: { k: s.k }, geometry: s.geometry })) }); }
  /** A labelled marker: rain (the given spot), guess, sea (the answer), yes and no (places to pass or avoid). */
  marker(kind: 'rain' | 'guess' | 'sea' | 'yes' | 'no', p: Pt, label = '', drag = false) {
    const el = document.createElement('div'); el.className = `mark ${kind}`;
    el.innerHTML = { rain: '<svg viewBox="0 0 24 30" width="28" height="35"><path d="M12 1.5S2.500 13 2.500 19a9.500 9.500 0 0 0 19 0C21.500 13 12 1.500 12 1.500Z"/></svg>', guess: '<svg viewBox="0 0 28 36" width="30" height="39"><path d="M14 34.500S3 21 3 13a11 11 0 0 1 22 0c0 8-11 21.500-11 21.500Z"/><circle cx="14" cy="13" r="4.200"/></svg>', sea: '<svg viewBox="0 0 26 26" width="26" height="26"><circle cx="13" cy="13" r="10.500"/><path d="M6 14.500c2.300-2.300 4.600-2.300 7 0s4.700 2.300 7 0"/></svg>', yes: '<svg viewBox="0 0 24 24" width="24" height="24"><circle cx="12" cy="12" r="10"/><path d="m7.300 12.300 3.200 3.200 6-6.600"/></svg>', no: '<svg viewBox="0 0 24 24" width="24" height="24"><circle cx="12" cy="12" r="10"/><path d="m8.300 8.300 7.400 7.400M15.700 8.300l-7.400 7.400"/></svg>' }[kind];
    if (label) { const b = document.createElement('b'); b.textContent = label; el.append(b); }
    return new Marker({ element: el, anchor: kind === 'rain' || kind === 'guess' ? 'bottom' : 'center', draggable: drag }).setLngLat(p).addTo(this.gl);
  }

  globe(yes: boolean) { this.gl.setProjection({ type: yes ? 'globe' : 'mercator' }); }
  tilt(yes: boolean) {
    this.terrain = yes;
    this.gl.setTerrain(yes ? { source: 'dem', exaggeration: 1.6 } : null);
    this.gl.easeTo({ pitch: yes ? 58 : 0, bearing: yes ? this.gl.getBearing() : 0, duration: reduced() ? 0 : 1100 });
  }
  get tilted() { return this.terrain; }

  /** Highlight a set of units: 'up' paints one, 'deeper' marks a parent that is only partly covered. */
  upstream(refs: { L: number; i: number; s: string }[] | null) {
    for (const r of this.upRefs) this.gl.removeFeatureState({ source: 'focus', sourceLayer: `u${r.L}`, id: r.i }, r.s);
    this.upRefs = refs ?? [];
    for (const r of this.upRefs) this.gl.setFeatureState({ source: 'focus', sourceLayer: `u${r.L}`, id: r.i }, { [r.s]: true });
    this.veil(!refs);
    for (const L of [6, 7, 8]) this.gl.setLayoutProperty(`up${L}`, 'visibility', refs ? 'visible' : 'none');
  }

  /** Draw a path and run a droplet along it. tick(share, km) reports progress. */
  run(path: Pt[], lengths: number[], tick: (km: number) => void) {
    this.clearPath();
    this.data('path', { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: path } });
    this.veil(false); this.quiet(true);
    const el = document.createElement('div'); el.className = 'drop'; el.innerHTML = '<svg viewBox="0 0 24 30" width="24" height="30"><path d="M12 1.5C12 1.5 2.5 13 2.5 19a9.5 9.5 0 0 0 19 0C21.5 13 12 1.5 12 1.5Z"/></svg>';
    this.drop = new Marker({ element: el, anchor: 'bottom' }).setLngLat(path[0]).addTo(this.gl);
    const total = lengths[lengths.length - 1], ms = reduced() ? 1 : Math.min(9000, 2600 + total * 2.2), t0 = performance.now() + (reduced() ? 0 : 900); let k = 1;
    const step = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - t0) / ms)), p = t * t * (3 - 2 * t), km = p * total;
      while (k < lengths.length - 1 && lengths[k] < km) k++;
      const a = path[k - 1], b = path[k], f = lengths[k] > lengths[k - 1] ? (km - lengths[k - 1]) / (lengths[k] - lengths[k - 1]) : 1;
      this.drop?.setLngLat([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
      this.gl.setPaintProperty('path', 'line-gradient', p >= 1 ? ['step', ['line-progress'], HOT, 1, HOT] : ['step', ['line-progress'], HOT, Math.max(1e-6, p), 'rgba(255,90,54,0.22)']);
      tick(km);
      if (t < 1) this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }
  clearPath() {
    cancelAnimationFrame(this.frame); this.drop?.remove(); this.drop = undefined;
    this.data('path', { type: 'FeatureCollection', features: [] }); this.veil(true); this.quiet(false);
  }
}
export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
