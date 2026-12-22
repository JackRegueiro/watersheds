"""Download the HUC boundary layers from the USGS Watershed Boundary Dataset.

The regional zips total ~5 GB, but only a few layers inside are needed, so this reads each
zip's directory over HTTP range requests and pulls just those members.

    python3 -I pipeline/fetch_wbd.py <output-dir>
"""
import io, os, sys, zipfile, urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Hydrography/WBD/HU2/Shape/WBD_%02d_HU2_Shape.zip"
WANT = {f"WBDHU12.{e}" for e in ("shp", "dbf")} | {f"WBDHU{d}.dbf" for d in (2, 4, 6, 8, 10)}


AGENT = {"User-Agent": "watersheds-pipeline/1.0"}  # some hosts turn away Python's default name


class HttpFile(io.RawIOBase):
    def __init__(self, url):
        self.url, self.pos = url, 0
        with urllib.request.urlopen(urllib.request.Request(url, method="HEAD", headers=AGENT), timeout=60) as r:
            self.size = int(r.headers["Content-Length"])

    def seekable(self): return True
    def readable(self): return True
    def tell(self): return self.pos

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else (self.pos if whence == 1 else self.size) + off
        return self.pos

    def readinto(self, b):
        n = min(len(b), self.size - self.pos)
        if n <= 0: return 0
        req = urllib.request.Request(self.url, headers={**AGENT, "Range": f"bytes={self.pos}-{self.pos + n - 1}"})
        for attempt in range(5):
            try:
                with urllib.request.urlopen(req, timeout=120) as r: data = r.read()
                break
            except Exception:
                if attempt == 4: raise
        b[:len(data)] = data
        self.pos += len(data)
        return len(data)


def fetch(region, out):
    dest = os.path.join(out, f"{region:02d}")
    os.makedirs(dest, exist_ok=True)
    f = io.BufferedReader(HttpFile(BASE % region), buffer_size=8 << 20)
    got = 0
    with zipfile.ZipFile(f) as z:
        for info in z.infolist():
            name = os.path.basename(info.filename)
            if name not in WANT: continue
            path = os.path.join(dest, name)
            if os.path.exists(path) and os.path.getsize(path) == info.file_size: continue
            with z.open(info) as src, open(path + ".part", "wb") as dst:
                while chunk := src.read(4 << 20): dst.write(chunk)
            os.replace(path + ".part", path)
            got += info.compress_size
    print(f"region {region:02d}: {got / 1e6:.0f} MB fetched, {sorted(os.listdir(dest))}", flush=True)


if __name__ == "__main__":
    with ThreadPoolExecutor(5) as ex: list(ex.map(lambda r: fetch(r, sys.argv[1]), range(1, 23)))
