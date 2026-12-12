"""D1: OSM の .osm.pbf から、0.1度四方のマスごとの道路グラフを作る。

使い方: python3 build_tiles.py japan-latest.osm.pbf tiles/
出力: tiles/<lat10>_<lon10>.npz （例 350_1350.npz は 北緯35.0〜35.1、東経135.0〜135.1）
各マスには、そのマスに最初の節がある辺を入れる。読むときは周りのマスもまとめて読む。
位置の情報はどこにも送らない（このファイルは手元の pbf だけを読む）。
"""
import sys, os, math, collections
import numpy as np
import osmium

# オートバイ（motor）と歩き（foot）で通れる道。値は経路の重み（長さに掛ける。大きいほど避ける）。
MOTOR = {"motorway": 1.0, "motorway_link": 1.1, "trunk": 1.0, "trunk_link": 1.1,
         "primary": 1.05, "primary_link": 1.1, "secondary": 1.15, "secondary_link": 1.2,
         "tertiary": 1.25, "tertiary_link": 1.3, "unclassified": 1.5, "residential": 1.6,
         "living_street": 2.0, "service": 2.5, "road": 1.6}
FOOT = {"trunk": 1.4, "trunk_link": 1.4, "primary": 1.2, "primary_link": 1.2, "secondary": 1.1,
        "secondary_link": 1.1, "tertiary": 1.0, "tertiary_link": 1.0, "unclassified": 1.0,
        "residential": 1.0, "living_street": 1.0, "service": 1.1, "road": 1.0, "footway": 1.0,
        "pedestrian": 1.0, "steps": 1.3, "path": 1.1, "track": 1.2, "cycleway": 1.1}
CYCLE = {key: value for key, value in FOOT.items()
         if key not in ("steps", "footway", "pedestrian", "trunk", "trunk_link")}
CYCLE["cycleway"] = 1.0
NO = {"no", "private"}

def tile_of(lat, lon):
    return (math.floor(lat * 10), math.floor(lon * 10))

def hav(lat1, lon1, lat2, lon2):
    r = 6371008.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))

class H(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.edges = collections.defaultdict(list)  # tile -> [(u,v,lat_u,lon_u,lat_v,lon_v,len,w_motor,w_foot,w_car,w_cycle,oneway)]

    def way(self, w):
        t = w.tags
        hw = t.get("highway")
        if hw is None:
            return
        access = t.get("access")
        wm = MOTOR.get(hw)
        if wm is not None and (access in NO or t.get("motor_vehicle") in NO or t.get("motorcycle") in NO):
            wm = None
        wc = MOTOR.get(hw)
        if wc is not None and (access in NO or t.get("motor_vehicle") in NO or t.get("motorcar") in NO):
            wc = None
        wf = FOOT.get(hw)
        if wf is not None and (access in NO or t.get("foot") in NO):
            wf = None
        bicycle = t.get("bicycle")
        wb = CYCLE.get(hw)
        if bicycle in ("yes", "designated", "permissive") and hw in FOOT:
            wb = 1.0
        if access in NO or bicycle in NO or bicycle == "dismount":
            wb = None
        if wm is None and wf is None and wc is None and wb is None:
            return
        ow = t.get("oneway")
        oneway = 1 if ow in ("yes", "1", "true") or hw in ("motorway", "motorway_link") or t.get("junction") == "roundabout" else (-1 if ow == "-1" else 0)
        nodes = [(n.ref, n.lat, n.lon) for n in w.nodes if n.location.valid()]
        for (a, la, oa), (b, lb, ob) in zip(nodes, nodes[1:]):
            d = hav(la, oa, lb, ob)
            if d <= 0:
                continue
            self.edges[tile_of(la, oa)].append((a, b, la, oa, lb, ob, d,
                                                wm if wm is not None else -1.0,
                                                wf if wf is not None else -1.0,
                                                wc if wc is not None else -1.0,
                                                wb if wb is not None else -1.0, oneway))

def main(pbf, out):
    os.makedirs(out, exist_ok=True)
    h = H()
    h.apply_file(pbf, locations=True)
    total = 0
    for (ti, tj), rows in h.edges.items():
        path = os.path.join(out, f"{ti}_{tj}.npz")
        uv = np.array([r[0:2] for r in rows], dtype=np.int64)
        coords = np.array([r[2:6] for r in rows], dtype=np.float32)
        length = np.array([r[6] for r in rows], dtype=np.float32)
        w = np.array([r[7:11] for r in rows], dtype=np.float32)
        oneway = np.array([r[11] for r in rows], dtype=np.int8)
        cycle_fallback = np.zeros(len(rows), dtype=bool)
        if os.path.exists(path):
            # 地方の境目のマスは2つの地方のファイルに入る。前の地方の分に足し、同じ辺は1つにする。
            with np.load(path) as old:
                weights = old["w"]
                # Retain per-edge provenance when padding older regional extracts.
                old_fallback = old["cycle_fallback"] if "cycle_fallback" in old else np.full(
                    len(weights), weights.shape[1] < 4, dtype=bool)
                cycle_fallback = np.concatenate([cycle_fallback, old_fallback])
                if weights.shape[1] == 2:
                    weights = np.column_stack([weights, weights[:, 0]])
                if weights.shape[1] == 3:
                    weights = np.column_stack([weights, weights[:, 2]])
                # Prefer newly generated permissions for edges present in both extracts.
                uv = np.concatenate([uv, old["uv"]])
                coords = np.concatenate([coords, old["coords"]])
                length = np.concatenate([length, old["length"]])
                w = np.concatenate([w, weights])
                oneway = np.concatenate([oneway, old["oneway"]])
        _, keep = np.unique(uv, axis=0, return_index=True)
        keep.sort()
        uv, coords, length, w, oneway = uv[keep], coords[keep], length[keep], w[keep], oneway[keep]
        np.savez_compressed(path, uv=uv, coords=coords, length=length, w=w, oneway=oneway,
                            cycle_fallback=cycle_fallback[keep])
        total += len(rows)
    print(f"tiles={len(h.edges)} edges={total}")

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
