"""Download the Canadian sources: detailed basins, rivers, the official work units and place names.

    python3 -I pipeline/fetch_canada.py <output-dir>

HydroBASINS and HydroRIVERS are read over HTTP ranges, taking only the finest level and the needed columns' files.
"""
import io, os, sys, zipfile
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fetch_wbd import HttpFile

SHEDS = "https://data.hydrosheds.org/file/"
CANADA = "https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/"
SOURCES = [  # (folder, zip, names wanted: any of these inside the member name)
    ("basins", SHEDS + "hydrobasins/standard/hybas_na_lev01-12_v1c.zip", ("lev12",)),
    ("basins", SHEDS + "hydrobasins/standard/hybas_ar_lev01-12_v1c.zip", ("lev12",)),
    ("rivers", SHEDS + "HydroRIVERS/HydroRIVERS_v10_na_shp.zip", ("",)),
    ("rivers", SHEDS + "HydroRIVERS/HydroRIVERS_v10_ar_shp.zip", ("",)),
    ("units", CANADA + "geobase_nhn_rhn/index/NHN_INDEX_WORKUNIT_LIMIT_2.zip", ("",)),
    ("named", CANADA + "framework_cadre/Atlas_of_Canada_1M/hydrology/AC_1M_Rivers.shp.zip", ("Rivers",)),
    ("names", CANADA + "geobase_cgn_toponyme/prov_csv_eng/cgn_canada_csv_eng.zip", ("",)),
]
KEEP = (".shp", ".dbf", ".prj", ".csv", ".cpg")


def fetch(source, out):
    folder, url, want = source
    dest = os.path.join(out, folder)
    os.makedirs(dest, exist_ok=True)
    got = []
    with zipfile.ZipFile(io.BufferedReader(HttpFile(url), buffer_size=8 << 20)) as z:
        for info in z.infolist():
            name = os.path.basename(info.filename)
            if not name.lower().endswith(KEEP) or not any(w in name for w in want): continue
            path = os.path.join(dest, name)
            if not (os.path.exists(path) and os.path.getsize(path) == info.file_size):
                with z.open(info) as src, open(path + ".part", "wb") as dst:
                    while chunk := src.read(4 << 20): dst.write(chunk)
                os.replace(path + ".part", path)
            got.append(f"{name} {info.file_size / 1e6:.0f} MB")
    print(url.rsplit("/", 1)[1], "->", ", ".join(got), flush=True)


if __name__ == "__main__":
    with ThreadPoolExecutor(len(SOURCES)) as ex: list(ex.map(lambda s: fetch(s, sys.argv[1]), SOURCES))
