import unittest
from unittest.mock import patch

from diary_routes import road_route


class RoadRouteTest(unittest.TestCase):
    def test_interchange_over_ratio_becomes_connector_and_gap_stays_blank(self):
        from diary_routes import HERE
        import sys

        directory = str(HERE / "road-matching")
        if directory not in sys.path:
            sys.path.insert(0, directory)
        from match import Graph

        a, b = (35.0, 135.0), (35.0, 135.006)
        mid = (35.005, 135.003)
        c, d = (35.02, 135.0), (35.02, 135.003)
        graph = Graph("motor")
        graph.add_edge(1, 2, a, mid, 610, 1, True, True)
        graph.add_edge(2, 3, mid, b, 610, 1, True, True)
        graph.add_edge(4, 5, c, d, 273, 1, True, True)
        points = [(stamp, *coord, 5) for stamp, coord in zip((0, 80, 250, 310), (a, b, c, d))]
        with patch.object(Graph, "load", return_value=graph):
            route = road_route(points, [(80, 250)], None, "motor")
        self.assertEqual([part["kind"] for part in route["geometry"]], ["gap", "road"])
        self.assertEqual(route["geometry"][0]["coords"], [a[::-1], b[::-1]])
        self.assertEqual(route["basis"], {"road": 1, "gap": 1, "snapped": 4, "dropped": 0})

    def test_two_point_car_route_uses_car_tile_weights(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        import numpy as np

        with TemporaryDirectory() as directory:
            tiles = Path(directory)
            np.savez(tiles / "350_1350.npz", uv=[[1, 2], [2, 3]],
                     coords=[[35, 135, 35.001, 135.003],
                             [35.001, 135.003, 35, 135.006]],
                     length=[295, 295], w=[[-1, 1, 1], [-1, 1, 1]], oneway=[0, 0])
            route = road_route([(0, 35, 135, 5), (90, 35, 135.006, 5)], [], tiles, "car")
        self.assertEqual(route["basis"]["road"], 1)
        self.assertIn([135.003, 35.001], route["geometry"][0]["coords"])

    def test_utc_track_keys_and_single_fix_fallback(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from types import SimpleNamespace
        import json
        from diary_routes import enrich, epoch

        start = "2026-12-06T05:00:00Z"
        end = "2026-12-06T05:01:00Z"
        rail = dict(kind="move", mode="train", start=start, end=end)
        car = dict(kind="move", mode="road", start=end, end="2026-12-06T05:02:00Z",
                   path=[[135, 35], [135.003, 35]])
        tracks = {
            "2026-12-06T14:00:00+09:00": [(epoch(start), 35, 135, 5), (epoch(end), 35, 135.003, 5)],
            "2026-12-06T14:01:00+09:00": [(epoch(end), 35, 135, 5)],
        }
        day = dict(date="2026-12-06", items=[rail, car])
        with TemporaryDirectory() as directory, patch("diary_routes.subprocess.run") as run, patch("diary_routes.road_route") as road:
            run.return_value = SimpleNamespace(stdout=json.dumps(day))
            road.return_value = {"geometry": [], "basis": {}}
            enrich(day, Path(directory), Path(directory), tracks)
        self.assertIn("14:00.from", json.loads(run.call_args.kwargs["input"])["evidence"]["anchors"])
        self.assertEqual(road.call_args.args[0], [(epoch(end), 35, 135, None),
                                                (epoch(car["end"]), 35, 135.003, None)])

    def test_short_road_detour_keeps_matcher_allowance(self):
        from diary_routes import HERE
        import sys

        directory = str(HERE / "road-matching")
        if directory not in sys.path:
            sys.path.insert(0, directory)
        from match import Graph, hav

        a, b, mid = (35, 135), (35, 135.001), (35.001, 135.0005)
        graph = Graph("motor")
        graph.add_edge(1, 2, a, mid, hav(a, mid), 1, True, True)
        graph.add_edge(2, 3, mid, b, hav(mid, b), 1, True, True)
        with patch.object(Graph, "load", return_value=graph):
            route = road_route([(0, *a, 5), (30, *b, 5)], [], None, "motor")
        self.assertEqual(route["geometry"][0]["kind"], "road")
