"""1日分の点を道路に沿わせて、結果の GeoJSON を書く。

使い方: python3 run_day.py tiles/ points.json out.geojson [motor|foot]
points.json: [{"t": "14:01:24", "lat": 35.0, "lon": 139.0, "acc": 11.7}, ...]（1区間ぶん。手元に置き、送らない）
"""
import sys, json
from match import Graph, match

def secs(s):
    h, m, x = (int(v) for v in s.split(":"))
    return h * 3600 + m * 60 + x

def main(tiles, src, out, mode="motor"):
    pts = json.load(open(src))
    points = [(secs(p["t"]), p["lat"], p["lon"], p.get("acc")) for p in pts]
    lats, lons = [p[1] for p in points], [p[2] for p in points]
    g = Graph.load(tiles, (min(lats), min(lons), max(lats), max(lons)), mode)
    r = match(g, points, mode)
    feats = [{"type": "Feature", "properties": {k: s[k] for k in ("kind", "i", "j", "route_m", "line_m", "kmh")},
              "geometry": {"type": "LineString", "coordinates": [[c[1], c[0]] for c in s["coords"]]}}
             for s in r["segments"]]
    json.dump({"type": "FeatureCollection", "features": feats, "basis": r["basis"]}, open(out, "w"), ensure_ascii=False)
    for s in r["segments"]:
        print(s["kind"], s["i"], "->", s["j"], "道路", s["route_m"], "m 直線", s["line_m"], "m", s["kmh"], "km/h")
    print(r["basis"])

if __name__ == "__main__":
    main(*sys.argv[1:])
