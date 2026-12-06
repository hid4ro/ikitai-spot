"""架空の格子の道路で、照合の動きを確かめる（実際の位置は使わない）。"""
import math, unittest
from match import Graph, match

def grid_graph(mode="motor"):
    # 北緯35.0、東経135.0 の付近に 200m 間隔の 6×6 の格子。真ん中の東西の道だけ重み1.0、他は1.6。
    g = Graph(mode)
    dlat, dlon = 200 / 111195, 200 / (111195 * math.cos(math.radians(35)))
    nid = lambda i, j: i * 10 + j
    for i in range(6):
        for j in range(6):
            p = (35 + i * dlat, 135 + j * dlon)
            if j < 5:
                q = (35 + i * dlat, 135 + (j + 1) * dlon)
                g.add_edge(nid(i, j), nid(i, j + 1), p, q, 200.0, 1.0 if i == 3 else 1.6, True, True)
            if i < 5:
                q = (35 + (i + 1) * dlat, 135 + j * dlon)
                g.add_edge(nid(i, j), nid(i + 1, j), p, q, 200.0, 1.6, True, True)
    return g, dlat, dlon

class T(unittest.TestCase):
    def test_along_main_road(self):
        g, dlat, dlon = grid_graph()
        pts = [(0, 35 + 3 * dlat + 0.0001, 135 + 0.2 * dlon, 5), (60, 35 + 3 * dlat - 0.0001, 135 + 2.5 * dlon, 5),
               (120, 35 + 3 * dlat, 135 + 4.8 * dlon, 5)]
        r = match(g, pts)
        self.assertEqual(r["basis"]["road"], 2)
        for s in r["segments"]:
            self.assertTrue(all(abs(c[0] - (35 + 3 * dlat)) < 1e-6 for c in s["coords"][1:-1]))

    def test_far_point_dropped(self):
        g, dlat, dlon = grid_graph()
        pts = [(0, 35 + 3 * dlat, 135 + 0.5 * dlon, 5), (60, 36.0, 136.0, 5), (120, 35 + 3 * dlat, 135 + 3.5 * dlon, 5)]
        r = match(g, pts)
        self.assertEqual(r["basis"]["dropped"], 1)

    def test_too_fast_is_gap(self):
        g, dlat, dlon = grid_graph()
        pts = [(0, 35 + 3 * dlat, 135 + 0.5 * dlon, 5), (2, 35 + 3 * dlat, 135 + 4.5 * dlon, 5)]
        r = match(g, pts)
        self.assertEqual(r["segments"][0]["kind"], "gap")

    def test_oneway_respected_for_motor_only(self):
        g = Graph("motor")
        g.add_edge(1, 2, (35.0, 135.0), (35.0, 135.01), 911.0, 1.0, True, False)
        a = g.candidates(35.0, 135.002, 60)[0]
        b = g.candidates(35.0, 135.008, 60)[0]
        self.assertIsNotNone(g.route(a, b, 1e9))
        self.assertIsNone(g.route(b, a, 1e9))

    def test_interchange_loop_detour_allowed(self):
        # 直線 600m・経路 1300m（比 2.2、回り道 700m）はインターの輪として認める。回り道 1000m は認めない。
        g = Graph("motor")
        k = 1 / (111195 * __import__("math").cos(__import__("math").radians(35)))
        a, b = (35.0, 135.0), (35.0, 135.0 + 600 * k)
        mid = (35.0 + 350 / 111195, 135.0 + 300 * k)
        g.add_edge(1, 2, a, mid, 650.0, 1.0, True, True)
        g.add_edge(2, 3, mid, b, 650.0, 1.0, True, True)
        r = match(g, [(0, a[0], a[1], 5), (80, b[0], b[1], 5)])
        self.assertEqual(r["segments"][0]["kind"], "road")
        g2 = Graph("motor")
        g2.add_edge(1, 2, a, mid, 800.0, 1.0, True, True)
        g2.add_edge(2, 3, mid, b, 800.0, 1.0, True, True)
        r2 = match(g2, [(0, a[0], a[1], 5), (80, b[0], b[1], 5)])
        self.assertEqual(r2["segments"][0]["kind"], "gap")

if __name__ == "__main__":
    unittest.main()
