#!/bin/sh
# Rebuilds every data file. The U.S. is built alone first, because Canada is cut to fit it.
#   sh pipeline/build_all.sh WBD CANADA MAINSTEMS.gpkg NATURAL_EARTH CENSUS cities500.txt WORK public/data
set -e
WBD=$1 CANADA=$2 GPKG=$3 NE=$4 CENSUS=$5 CITIES=$6 US=$7/us BOTH=$7/both OUT=$8
export NODE_OPTIONS="--max-old-space-size=20000 --no-warnings"
mkdir -p "$US" "$BOTH" "$OUT"
if [ ! -f "$US/units.json" ]; then
  mv "$WBD/30" "$WBD/.30" 2>/dev/null || true
  node pipeline/arcs.mjs "$WBD" "$US" && node pipeline/units.mjs "$WBD" "$US"
fi
[ -f "$US/canada.cells.json" ] || node pipeline/canada.mjs "$CANADA" "$WBD" "$US" # delete this file to cut the shapes again
node pipeline/canada_rivers.mjs "$CANADA" "$NE" "$CENSUS" "$US"
node pipeline/canada_units.mjs "$CANADA" "$NE" "$WBD" "$US"
node pipeline/arcs.mjs "$WBD" "$BOTH"
node pipeline/units.mjs "$WBD" "$BOTH" "$US/canada.links.json"
node pipeline/verify.mjs "$BOTH"
node pipeline/rivers.mjs "$GPKG" "$BOTH" "$OUT" "$US/canada.rivers.json"
node pipeline/base.mjs "$NE" "$CENSUS" "$BOTH" "$OUT"
node pipeline/tiles.mjs "$BOTH" "$OUT"
node pipeline/export.mjs "$BOTH" "$CITIES" "$OUT"
node pipeline/game.mjs "$BOTH" "$OUT"
node pipeline/labels.mjs "$BOTH" "$OUT"
