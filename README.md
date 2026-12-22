# Watersheds of the United States

An interactive globe of every mapped watershed in the United States, from the ocean a river ends in down to single creeks. It is a static website: no server code, no accounts, no API keys.

## Run it

```bash
npm install
```

```bash
npm run dev
```

Then open the address it prints. `npm run build` writes the finished site to `dist/`.

## The levels

| Level | Count | Example (Knoxville, TN) | Where it comes from |
|---|---|---|---|
| Ocean | 6 | Gulf of Mexico (Gulf of America) | Grouped by hand |
| River system | 44 | Mississippi River | Grouped by hand |
| Major river | 126 | Ohio River | Grouped by hand |
| Tributary | 240 | Tennessee River | Grouped by hand |
| Basin | 407 | Upper Tennessee | USGS, 6-digit code |
| Subbasin | 2,456 | Watts Bar Lake | USGS, 8-digit code |
| Watershed | 18,911 | Sinking Creek-Tennessee River | USGS, 10-digit code |
| Subwatershed | 103,068 | Second Creek | USGS, 12-digit code |

USGS has two broader levels of its own, but they are administrative regions. They split the Mississippi into six pieces and never show that the Ohio is part of it. The top four levels here follow where the water goes instead. They live in one readable file, [`pipeline/hierarchy.txt`](pipeline/hierarchy.txt).

## Things to know

- **River lines are simplified.** The source has about one point per kilometre, so rivers look angular when you zoom all the way in. Watershed boundaries are much finer.
- **Rivers outside the lower 48 states** come from a coarser world map. Watersheds there are full detail.
- **Raindrop distances** are estimates measured along those river lines. Across the Great Lakes the path is a straight line.
- **Canals and diversions** are followed where USGS says the water goes, so Chicago drains to the Gulf. Lake Okeechobee is one exception: USGS marks it as a dead end, and this map links it to the Caloosahatchee Canal, its largest outlet.
- **Terrain shading and 3D** load from Mapterhorn over the internet. Everything else is in `public/data`.
- **Two names have changed in federal data.** The map labels "Gulf of Mexico (Gulf of America)" and "Lake America (Lake Ontario)", and search finds either.

## Everyday map

**Layers > Everyday map** adds what an ordinary map shows: state names and stronger state borders, cities from far out, and the names of rivers, lakes and seas. The browser remembers the setting. **Watershed names** can be turned off separately. In the game, state and city names follow this setting except on Hard, and river names stay hidden until the answer.

Rivers carry their local name along each stretch (Allegheny, then Ohio). The river dataset only knows the name at the mouth.

## The game

Press **Play**, or open the site with `#play` on the end of the address. Each game is five rounds, worth up to 1,000 points each:

- **Splashdown**: a raindrop lands near a town. Click where its water reaches the sea, or say that it never does.
- **Passing Through**: drop a pin whose water passes one place but not another. A near miss scores a little.
- **On the Edge**: drop a pin in a state, inside a given drainage area and as close to its edge as you dare. Crossing the edge scores nothing.

Easy shows the biggest rivers, Normal hides them, and Hard hides cities and terrain too. Today's game is the same for everyone, and any other game can be shared by its link (`#play-` and a code). Scores are kept in the player's own browser. The game covers the lower 48 states except Florida, where canals send some water both ways.

Guesses are judged by following the water, not by the name of the basin, and distances are measured to divides accurate to about 250 metres.

## Hosting

The site is published at https://jackregueiro.github.io/watersheds/. Every push to `main` rebuilds and republishes it through `.github/workflows/deploy.yml`.

To host it somewhere else, upload `dist/` (about 170 MB) to any static host. The host must support HTTP range requests, because the browser reads small slices of the two `.pmtiles` files. No file is over 100 MB.

## Code

- `src/main.ts`: page behaviour, panel, search box, water tracing
- `src/map.ts`: map layers and highlights
- `src/tiles.ts`: tile loading, with sharing and retries
- `src/flow.ts`: downstream and upstream paths
- `src/game.ts`: the game's screens, guesses and answers
- `src/rounds.ts`: the game's rules, choice of rounds and scoring
- `src/data.ts`, `src/search.ts`, `src/palette.ts`: watershed records, search, colours

## Rebuilding the data

You only need this to change the hierarchy or refresh the USGS data. `WORK` is any scratch folder. Run the steps in order:

```bash
python3 pipeline/fetch_wbd.py WBD
```

```bash
node pipeline/arcs.mjs WBD WORK
```

```bash
node pipeline/units.mjs WBD WORK
```

```bash
node pipeline/verify.mjs WORK
```

```bash
node --no-warnings pipeline/rivers.mjs mainstems.gpkg WORK public/data
```

```bash
node pipeline/base.mjs NATURAL_EARTH CENSUS WORK public/data
```

```bash
node pipeline/tiles.mjs WORK public/data
```

```bash
node pipeline/export.mjs WORK cities500.txt public/data
```

```bash
node --no-warnings pipeline/game.mjs WORK public/data
```

```bash
node --no-warnings pipeline/labels.mjs WORK public/data
```

`verify.mjs` compares every shape's area with the USGS figure, looks for outlines that fail to close, and checks that all 103,068 subwatersheds reach an end point. It exits with an error if any check fails. `game.mjs` picks the game's rounds and saves the divides it scores against. It prints each place and state it matched, so read through them after a data change. `labels.mjs` writes the everyday map's names and lists the river stretches it renamed. After editing only `hierarchy.txt`, start from `units.mjs`.

## Sources

- [USGS Watershed Boundary Dataset](https://www.usgs.gov/national-hydrography/watershed-boundary-dataset): boundaries, names, drainage links
- [Geoconnex reference rivers](https://github.com/internetofwater/ref_rivers): river lines for the lower 48 (`mainstems.gpkg`)
- [Natural Earth](https://www.naturalearthdata.com): land, lakes, borders, rivers elsewhere
- [U.S. Census Bureau](https://www.census.gov/geographies/mapping-files.html): state lines
- [GeoNames](https://www.geonames.org) `cities500`: towns (CC BY 4.0)
- [Mapterhorn](https://mapterhorn.com/attribution): terrain
