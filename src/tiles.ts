/**
 * Loads map tiles out of the .pmtiles files.
 *
 * Several map layers draw from the same tile (colours and highlights, borders and names). Each tile is fetched once and
 * shared, cancelled only when nobody wants it any more, and tried again if the connection drops, because the map itself
 * never retries and would leave a hole.
 */
import { addProtocol } from 'maplibre-gl';
import { FetchSource, PMTiles, Protocol, type RangeResponse } from 'pmtiles';

const TRIES = 4, KEEP = 500;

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

export function registerTiles() {
  const protocol = new Protocol();
  const open = (url: string) => { let f = files.get(url); if (!f) { f = new PMTiles(new SteadySource(url)); files.set(url, f); protocol.add(f); } return f; };

  addProtocol('pmtiles', async (request, abort) => {
    const [, url, z, x, y] = request.url.match(/^pmtiles:\/\/(.+?)(?:\/(\d+)\/(\d+)\/(\d+))?$/)!, file = open(url);
    if (z === undefined) return protocol.tile(request, abort);
    const key = request.url; let s = shared.get(key);
    if (!s) {
      const stop = new AbortController();
      const made: Shared = { stop, waiting: 0, done: false, tile: file.getZxy(+z, +x, +y, stop.signal).then((r) => { made.done = true; return r?.data; }, (e) => {
        if (shared.get(key) === made) shared.delete(key);
        if (!stop.signal.aborted && files.get(url) === file) files.delete(url); // pmtiles remembers failed lookups, so begin again with a clean one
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
