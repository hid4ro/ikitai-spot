"""D2: 少ない位置の点を道路に寄せ、点と点の間を道路の経路でつなぐ（隠れマルコフの照合）。

使い方（ライブラリとして）:
    g = Graph.load("tiles/", bbox=(lat_min, lon_min, lat_max, lon_max), mode="motor")
    result = match(g, points, mode="motor")   # points: [(t_sec, lat, lon, acc_m or None), ...]
result["segments"]: [{"kind": "road"|"gap", "coords": [(lat,lon),...], "i": 始点の番号, "j": 終点の番号}]
result["basis"]: {"road": 道路の区間数, "gap": つなぎの区間数, "snapped": 寄せた点, "dropped": 捨てた点}
"""
import math, heapq, os, glob
import numpy as np

R = 6371008.8
VEHICLE = dict(oneway=True, speed=(3, 130), radius=60, scale=1.5, candidates=3,
               beta=300, ratio=1.6, snap=45, endpoints=None)
MODES = {
    "motor": dict(VEHICLE, col=0),
    "car": dict(VEHICLE, col=2),
    "foot": dict(col=1, oneway=False, speed=(1, 8), radius=35, scale=1.2,
                 candidates=5, beta=120, ratio=1.8, snap=25, endpoints=1500),
    "cycle": dict(col=3, oneway=True, speed=(5, 35), radius=45, scale=1.3,
                  candidates=4, beta=200, ratio=1.6, snap=35, endpoints=5000),
}
SHORT = 150.0          # 直線がこれより短い区間は、比ではなく「直線＋300m 以内」で見る
DETOUR = 800.0         # 比が上限を超えても、回り道が 800m 以内なら認める（インターの輪・交差点の回り込み）
CELL = 0.002           # 候補探しの格子（度）

def hav(a, b):
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))

class Graph:
    def __init__(self, mode):
        self.mode = mode
        self.xy = {}                 # node -> (lat, lon)
        self.adj = {}                # node -> [(to, cost, length)]
        self.cycle_fallback = set()  # edge indices using vehicle permissions
        self.edges = []              # (u, v, length, weight, fwd_ok, back_ok)
        self.grid = {}               # (ci, cj) -> [edge index]

    @classmethod
    def load(cls, tiles_dir, bbox, mode="motor"):
        g = cls(mode)
        m = MODES[mode]
        la0, lo0, la1, lo1 = bbox
        seen = set()
        for ti in range(math.floor(la0 * 10) - 1, math.floor(la1 * 10) + 2):
            for tj in range(math.floor(lo0 * 10) - 1, math.floor(lo1 * 10) + 2):
                f = os.path.join(tiles_dir, f"{ti}_{tj}.npz")
                if not os.path.exists(f):
                    continue
                z = np.load(f)
                fallback = z["cycle_fallback"] if "cycle_fallback" in z else None
                rows = zip(z["uv"], z["coords"], z["length"], z["w"], z["oneway"])
                for i, ((u, v), (la, oa, lb, ob), ln, w, ow) in enumerate(rows):
                    # Older tile sets have the shared motor and foot weights.
                    column = m["col"] if m["col"] < len(w) else (2 if len(w) >= 3 else 0)
                    wt = float(w[column])
                    if wt < 0:
                        continue
                    u, v = int(u), int(v)
                    if (u, v) in seen:
                        continue
                    seen.add((u, v))
                    fwd = (ow != -1) or not m["oneway"]
                    back = (ow == 0) or not m["oneway"]
                    if mode == "cycle" and (len(w) < 4 or (fallback is not None and fallback[i])):
                        g.cycle_fallback.add(len(g.edges))
                    g.add_edge(u, v, (float(la), float(oa)), (float(lb), float(ob)), float(ln), wt, fwd, back)
        return g

    def add_edge(self, u, v, pu, pv, length, wt, fwd, back):
        self.xy[u], self.xy[v] = pu, pv
        k = len(self.edges)
        self.edges.append((u, v, length, wt, fwd, back))
        if fwd:
            self.adj.setdefault(u, []).append((v, length * wt, length, k))
        if back:
            self.adj.setdefault(v, []).append((u, length * wt, length, k))
        for ci in range(int(math.floor(min(pu[0], pv[0]) / CELL)), int(math.floor(max(pu[0], pv[0]) / CELL)) + 1):
            for cj in range(int(math.floor(min(pu[1], pv[1]) / CELL)), int(math.floor(max(pu[1], pv[1]) / CELL)) + 1):
                self.grid.setdefault((ci, cj), []).append(k)

    def candidates(self, lat, lon, radius):
        kx = math.cos(math.radians(lat)) * math.pi * R / 180
        ky = math.pi * R / 180
        r = int(math.ceil(radius / (ky * CELL))) + 1
        ci, cj = int(math.floor(lat / CELL)), int(math.floor(lon / CELL))
        found = {}
        for a in range(ci - r, ci + r + 1):
            for b in range(cj - r, cj + r + 1):
                for k in self.grid.get((a, b), ()):
                    if k in found:
                        continue
                    u, v, ln, wt, fwd, back = self.edges[k]
                    (ua, uo), (va, vo) = self.xy[u], self.xy[v]
                    ux, uy = (uo - lon) * kx, (ua - lat) * ky
                    vx, vy = (vo - lon) * kx, (va - lat) * ky
                    dx, dy = vx - ux, vy - uy
                    L2 = dx * dx + dy * dy
                    f = 0.0 if L2 == 0 else max(0.0, min(1.0, -(ux * dx + uy * dy) / L2))
                    px, py = ux + f * dx, uy + f * dy
                    d = math.hypot(px, py)
                    if d <= radius:
                        found[k] = (d, f, (lat + py / ky, lon + px / kx))
        best = sorted(found.items(), key=lambda kv: kv[1][0])[:MODES[self.mode]["candidates"]]
        return [{"edge": k, "dist": d, "f": f, "pt": pt} for k, (d, f, pt) in best]

    def route(self, a, b, limit):
        """候補 a から候補 b への最短経路（重み付き）。(実際の長さ, 座標の列, 自転車で車両用の辺を使用) か None。"""
        ua, va, la, wa, fa, ba = self.edges[a["edge"]]
        ub, vb, lb, wb, fb, bb = self.edges[b["edge"]]
        if a["edge"] == b["edge"]:
            if b["f"] >= a["f"] and fa:
                return (b["f"] - a["f"]) * la, [a["pt"], b["pt"]], a["edge"] in self.cycle_fallback
            if b["f"] <= a["f"] and ba:
                return (a["f"] - b["f"]) * la, [a["pt"], b["pt"]], a["edge"] in self.cycle_fallback
        # 出発：辺の上から両端へ
        start = []
        if fa:
            start.append((va, (1 - a["f"]) * la * wa, (1 - a["f"]) * la))
        if ba:
            start.append((ua, a["f"] * la * wa, a["f"] * la))
        # 到着：両端から b の位置へ
        goal = {}
        if fb:
            goal[ub] = (b["f"] * lb * wb, b["f"] * lb)
        if bb:
            goal[vb] = ((1 - b["f"]) * lb * wb, (1 - b["f"]) * lb)
        dist, length, prev, fallback = {}, {}, {}, {}
        pq = []
        for n, c, l in start:
            if c < dist.get(n, 1e18):
                dist[n], length[n], prev[n] = c, l, None
                fallback[n] = l > 0 and a["edge"] in self.cycle_fallback
                heapq.heappush(pq, (c, n))
        best, best_end = 1e18, None
        while pq:
            c, n = heapq.heappop(pq)
            if c > dist.get(n, 1e18) or c > limit:
                continue
            if c >= best:
                break
            if n in goal:
                tot = c + goal[n][0]
                if tot < best:
                    best, best_end = tot, n
            for m, cw, ln, edge in self.adj.get(n, ()):
                nc = c + cw
                if nc < dist.get(m, 1e18):
                    dist[m], length[m], prev[m] = nc, length[n] + ln, n
                    fallback[m] = fallback[n] or edge in self.cycle_fallback
                    heapq.heappush(pq, (nc, m))
        if best_end is None:
            return None
        path, n = [], best_end
        while n is not None:
            path.append(self.xy[n])
            n = prev[n]
        path.reverse()
        tail = goal[best_end][1]
        used_fallback = fallback[best_end] or (tail > 0 and b["edge"] in self.cycle_fallback)
        return length[best_end] + tail, [a["pt"]] + path + [b["pt"]], used_fallback

def match(g, points, mode="motor"):
    m = MODES[mode]
    pts, dropped = [], 0
    for i, (t, lat, lon, acc) in enumerate(points):
        radius = max(m["radius"], (acc or 0) * m["scale"])
        c = g.candidates(lat, lon, radius)
        if c:
            pts.append((i, t, (lat, lon), max(10.0, acc or 10.0), c))
        else:
            dropped += 1
    # Viterbi（つながらない所で鎖を切る）
    chains, cur = [], None
    for k, (i, t, p, sigma, cands) in enumerate(pts):
        emis = [-0.5 * (c["dist"] / sigma) ** 2 for c in cands]
        if cur is None:
            cur = {"steps": [(i, t, p, cands, emis, [(e, None, None) for e in emis])]}
            continue
        pi, pt_, pp, pc, _, pscore = cur["steps"][-1]
        gc = hav(pp, p)
        limit = (gc * 3 + 2000) * 2.5
        score = []
        for cb, eb in zip(cands, emis):
            best = (-1e18, None, None)
            for ka, ca in enumerate(pc):
                if pscore[ka][0] <= -1e17:
                    continue
                r = g.route(ca, cb, limit)
                if r is None:
                    continue
                s = pscore[ka][0] + eb - abs(r[0] - gc) / m["beta"]
                if s > best[0]:
                    best = (s, ka, r)
            score.append(best)
        if all(s[0] <= -1e17 for s in score):
            chains.append(cur)
            cur = {"steps": [(i, t, p, cands, emis, [(e, None, None) for e in emis])]}
        else:
            cur["steps"].append((i, t, p, cands, emis, score))
    if cur:
        chains.append(cur)
    # 後ろからたどって区間を作る
    segments, offsets = [], []
    for ch in chains:
        steps = ch["steps"]
        k = max(range(len(steps[-1][5])), key=lambda q: steps[-1][5][q][0])
        picked = []
        for s in range(len(steps) - 1, 0, -1):
            offsets.append(steps[s][3][k]["dist"])
            _, ka, r = steps[s][5][k]
            picked.append((steps[s - 1], steps[s], r))
            k = ka
        offsets.append(steps[0][3][k]["dist"])
        picked.reverse()
        for a, b, r in picked:
            gc = hav(a[2], b[2])
            dt = max(1.0, b[1] - a[1])
            ok = r is not None
            if ok:
                ok = (r[0] <= gc + 300) if gc < SHORT else (r[0] / gc <= m["ratio"] or r[0] - gc <= DETOUR)
                v = r[0] / dt * 3.6
                if mode in ("foot", "cycle"):
                    ok = r[0] <= gc * m["ratio"] and m["speed"][0] <= v <= m["speed"][1]
                else:
                    ok = ok and (gc < SHORT or m["speed"][0] <= v <= m["speed"][1])
            segments.append({"kind": "road" if ok else "gap", "i": a[0], "j": b[0],
                             "cycle_fallback": bool(ok and r[2]),
                             "coords": r[1] if ok else [a[2], b[2]],
                             "route_m": round(r[0]) if r else None, "line_m": round(gc),
                             "kmh": round((r[0] if r else gc) / dt * 3.6, 1)})
    # 鎖の切れ目もつなぎで埋める
    segments.sort(key=lambda s: s["i"])
    filled = []
    for s in segments:
        if filled and filled[-1]["j"] != s["i"]:
            a, b = filled[-1], s
            filled.append({"kind": "gap", "i": a["j"], "j": b["i"], "coords": [a["coords"][-1], b["coords"][0]],
                           "route_m": None, "line_m": round(hav(a["coords"][-1], b["coords"][0])), "kmh": None})
        filled.append(s)
    basis = {"road": sum(s["kind"] == "road" for s in filled), "gap": sum(s["kind"] == "gap" for s in filled),
             "snapped": len(pts), "dropped": dropped}
    return {"segments": filled, "basis": basis, "offsets": offsets}
