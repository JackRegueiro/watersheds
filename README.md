# Watersheds of the U.S. and Canada

An interactive globe of the watersheds of the United States and Canada, from the ocean a river ends in down to single creeks. It is a static website: no server code, no accounts, no API keys.

## Run it

```bash
npm install
```

```bash
npm run dev
```

Then open the address it prints. `npm run build` writes the finished site to `dist/`.

## The levels

| Level | Count | Knoxville, TN | Calgary, AB | Where it comes from |
|---|---|---|---|---|
| Ocean | 6 | Gulf of Mexico (Gulf of America) | Hudson Bay | Grouped by hand |
| River system | 58 | Mississippi River | Lake Winnipeg and Nelson River | Grouped by hand |
| Major river | 198 | Ohio River | Saskatchewan River | Grouped by hand |
| Tributary | 359 | Tennessee River | Bow River | Grouped by hand |
| Basin | 552 | Upper Tennessee | Bow | USGS 6-digit code; Canadian sub-drainage area |
| Subbasin | 3,279 | Watts Bar Lake | Central Bow, Jumpingpound | USGS 8-digit code; Canadian sub-sub-drainage area |
| Watershed | 32,881 | Sinking Creek-Tennessee River | Jumpingpound Creek-Bow River | USGS 10-digit code; HydroBASINS groups |
| Subwatershed | 168,799 | Second Creek | Bow River | USGS 12-digit code; HydroBASINS level 12 |

USGS has two broader levels of its own, but they are administrative regions. They split the Mississippi into six pieces and never show that the Ohio is part of it. The top four levels here follow where the water goes instead. They live in one readable file, [`pipeline/hierarchy.txt`](pipeline/hierarchy.txt).

## Things to know

- **River lines are simplified.** The source has about one point per kilometre, so rivers look angular when you zoom all the way in. Watershed boundaries are much finer.
- **Canada is coarser than the United States.** Its shapes come from a worldwide elevation model with a grid of about 500 metres, weaker still north of 60 degrees. Compared on land, 97% of the area falls in the same official drainage area as the government's own map. About 30% of the smallest Canadian watersheds have no official name.
- **Where a basin crosses the border**, USGS's own units are kept (the Great Lakes, the upper Columbia, most of the Yukon) and Canada's are cut to meet them.
- **Rivers in Alaska, Hawaii and Mexico** come from a coarser world map. Watersheds there are full detail.
- **Raindrop distances** are estimates measured along those river lines. Across large lakes the path follows a rough centre line.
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

Easy shows the biggest rivers, Normal hides them, and Hard hides cities and terrain too. Today's game is the same for everyone, and any other game can be shared by its link (`#play-` and a code). Scores are kept in the player's own browser. The game covers Canada and the lower 48 states except Florida, where canals send some water both ways.

Guesses are judged by following the water, not by the name of the basin, and distances are measured to divides accurate to about 250 metres.

## Hosting

The site is published at https://jackregueiro.github.io/watersheds/. Every push to `main` rebuilds and republishes it through `.github/workflows/deploy.yml`.

To host it somewhere else, upload `dist/` (about 265 MB) to any static host. The host must support HTTP range requests, because the browser reads small slices of the four `.pmtiles` files. Those are split by zoom so that no file is over 100 MB.

## Code

- `src/main.ts`: page behaviour, panel, search box, water tracing
- `src/map.ts`: map layers and highlights
- `src/tiles.ts`: tile loading, with sharing and retries
- `src/flow.ts`: downstream and upstream paths
- `src/game.ts`: the game's screens, guesses and answers
- `src/rounds.ts`: the game's rules, choice of rounds and scoring
- `src/data.ts`, `src/search.ts`, `src/palette.ts`: watershed records, search, colours

## Rebuilding the data

You only need this to change the hierarchy or refresh the source data. `WORK` is any scratch folder. Fetch the U.S. and Canadian sources:

```bash
python3 pipeline/fetch_wbd.py WBD
```

```bash
python3 pipeline/fetch_canada.py CANADA
```

Then run every step in order. It takes a few minutes and about 20 GB of memory:

```bash
sh pipeline/build_all.sh WBD CANADA mainstems.gpkg NATURAL_EARTH CENSUS cities500.txt WORK public/data
```

The script lists the steps. The U.S. is built alone first, because Canada is cut to fit its border. `canada.mjs` cuts the shapes, `canada_rivers.mjs` joins and names the rivers, and `canada_units.mjs` names, nests and links the watersheds, then files them as USGS region "30". From there both countries go through the same steps.

`verify.mjs` compares every shape's area with its published figure, looks for outlines that fail to close or watersheds that overlap, and checks that all 168,799 subwatersheds reach an end point. It exits with an error if any check fails. `game.mjs` picks the game's rounds and saves the divides it scores against. It prints each place and state it matched, so read through them after a data change. `labels.mjs` writes the everyday map's names and lists the river stretches it renamed. `canada_units.mjs` prints how well the shapes match the official areas and where each river crosses the border.

## Sources

- [USGS Watershed Boundary Dataset](https://www.usgs.gov/national-hydrography/watershed-boundary-dataset): boundaries, names, drainage links
- [Geoconnex reference rivers](https://github.com/internetofwater/ref_rivers): river lines for the lower 48 (`mainstems.gpkg`)
- [HydroSHEDS](https://www.hydrosheds.org) (HydroBASINS and HydroRIVERS v1): Canadian watershed shapes, drainage links and river lines
- [Natural Resources Canada](https://natural-resources.canada.ca): official drainage areas and their names (National Hydro Network index), river names (Atlas of Canada 1:1M, Canadian Geographical Names). Contains information licensed under the [Open Government Licence - Canada](https://open.canada.ca/en/open-government-licence-canada)
- [Natural Earth](https://www.naturalearthdata.com): land, lakes, borders, provinces, rivers elsewhere
- [U.S. Census Bureau](https://www.census.gov/geographies/mapping-files.html): state lines
- [GeoNames](https://www.geonames.org) `cities500`: towns (CC BY 4.0)
- [Mapterhorn](https://mapterhorn.com/attribution): terrain

### Required statement for the Canadian shapes

This product, Watersheds of the U.S. and Canada, incorporates data from the HydroSHEDS version 1 database which is © World Wildlife Fund, Inc. (2006-2022) and has been used herein under license. WWF has not evaluated the data as altered and incorporated within Watersheds of the U.S. and Canada, and therefore gives no warranty regarding its accuracy, completeness, currency or suitability for any particular purpose. Portions of the HydroSHEDS v1 database incorporate data which are the intellectual property rights of © USGS (2006-2008), NASA (2000-2005), ESRI (1992-1998), CIAT (2004-2006), UNEP-WCMC (1993), WWF (2004), Commonwealth of Australia (2007), and Her Royal Majesty and the British Crown and are used under license. The HydroSHEDS v1 database and more information are available at https://www.hydrosheds.org.

The data may be used commercially or not, but its [license agreement](https://data.hydrosheds.org/file/technical-documentation/HydroSHEDS_TechDoc_v1_4.pdf) (appendix A) has terms on redistribution. Read it before reusing the files in `public/data` elsewhere.
