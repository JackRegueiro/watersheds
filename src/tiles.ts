/**
 * Loads map tiles out of the .pmtiles files.
 *
 * Several map layers draw from the same tile (colours and highlights, borders and names). Each tile is fetched once and
 * shared, cancelled only when nobody wants it any more, and tried again if the connection drops, because the map itself
 * never retries and would leave a hole.
 */
import { VectorTile } from '@mapbox/vector-tile';
import { addProtocol } from 'maplibre-gl';
import { PbfReader } from 'pbf';
import { FetchSource, PMTiles, type RangeResponse } from 'pmtiles';

const TRIES = 4, KEEP = 500, LAST = 9;
/** Each set of tiles comes in two files, because hosts such as GitHub refuse anything over 100 MB: zooms 0-8, and zoom 9. */
const part = (url: string, z: number) => url.replace(/\.pmtiles$/, z >= LAST ? '-near.pmtiles' : '-far.pmtiles');

class SteadySource extends FetchSource {
  async getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string): Promise<RangeResponse> {
    for (let n = 1; ; n++) {
      try { return await super.getBytes(offset, length, signal, etag); } catch (e) {
        if (signal?.aborted || n === TRIES) throw e;
        await new Promise((ok) => setTimeout(ok, 120 * 3 ** (n - 1)));
      }
    }
  }
}

interface Shared { tile: Promise<ArrayBuffer | undefined>; stop: AbortController; waiting: number; done: boolean }
const files = new Map<string, PMTiles>(), shared = new Map<string, Shared>();
const cancelled = () => new DOMException('Tile no longer needed', 'AbortError');

const open = (url: string) => { let f = files.get(url); if (!f) { f = new PMTiles(new SteadySource(url)); files.set(url, f); } return f; };

export function registerTiles() {
  addProtocol('pmtiles', async (request, abort) => {
    const [, url, z, x, y] = request.url.match(/^pmtiles:\/\/(.+?)(?:\/(\d+)\/(\d+)\/(\d+))?$/)!, file = open(part(url, +(z ?? 0)));
    if (z === undefined) return { data: { tilejson: '3.0.0', tiles: [`${request.url}/{z}/{x}/{y}`], minzoom: 0, maxzoom: LAST, bounds: [-180, -15, 180, 84] } };
    const key = request.url; let s = shared.get(key);
    if (!s) {
      const stop = new AbortController();
      const made: Shared = { stop, waiting: 0, done: false, tile: file.getZxy(+z, +x, +y, stop.signal).then((r) => { made.done = true; return r?.data; }, (e) => {
        if (shared.get(key) === made) shared.delete(key);
        if (!stop.signal.aborted && files.get(part(url, +z)) === file) files.delete(part(url, +z)); // pmtiles remembers failed lookups, so begin again with a clean one
        throw e;
      }) };
      s = made;
    }
    shared.delete(key); shared.set(key, s); // most recently used goes last
    if (shared.size > KEEP) for (const [k, old] of shared) if (old.done) { shared.delete(k); break; }

    const mine = s; mine.waiting++;
    const left = new Promise<never>((_, no) => abort.signal.addEventListener('abort', () => {
      no(cancelled()); if (--mine.waiting === 0 && !mine.done) { if (shared.get(key) === mine) shared.delete(key); mine.stop.abort(); }
    }, { once: true }));
    left.catch(() => {});
    const data = await Promise.race([mine.tile, left]);
    return { data: data ? data.slice(0) : new ArrayBuffer(0) }; // a copy, because the map takes ownership of what it is given
  });
}

/**
 * The subwatershed at an exact spot, or -1 off the map. Reads the most detailed tile, however far out the map is zoomed,
 * because the shapes on screen are simplified and could put a point on the wrong side of a divide.
 */
export async function unitAt(url: string, [lng, lat]: [number, number]): Promise<number> {
  const n = 2 ** LAST, s = Math.sin((lat * Math.PI) / 180), fx = ((lng + 180) / 360) * n, fy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
  const near = part(url, LAST), got = await open(near).getZxy(LAST, Math.floor(fx), Math.floor(fy)).catch((e) => { files.delete(near); throw e; }); if (!got) return -1;
  const layer = new VectorTile(new PbfReader(new Uint8Array(got.data))).layers.u8; if (!layer) return -1;
  const x = (fx % 1) * layer.extent, y = (fy % 1) * layer.extent;
  for (let k = 0; k < layer.length; k++) {
    const f = layer.feature(k); let inside = false;
    for (const r of f.loadGeometry()) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i].y > y !== r[j].y > y && x < ((r[j].x - r[i].x) * (y - r[i].y)) / (r[j].y - r[i].y) + r[i].x) inside = !inside;
    if (inside) return Number(f.id);
  }
  return -1;
}
