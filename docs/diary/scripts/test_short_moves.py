from datetime import datetime, timedelta
from transport import classify, measure


def fixes(distances, seconds=60):
    points = []
    for i, metres in enumerate(distances):
        stamp = datetime(2035, 2, 1) + timedelta(seconds=i * seconds)
        points.append(dict(ts=stamp, ts_end=stamp, lat=metres / 111195, lng=1, acc_m=15))
    return points


def test_one_speed_requires_distance_and_stays():
    assert classify(fixes([0, 600], 180), "A", "B")[1] == "speed-short"
    assert classify(fixes([0, 200], 180), "A", "B")[0] == "unknown"
    assert classify(fixes([0, 600], 180), "", "B")[0] == "unknown"
    assert measure(fixes([0, 20, 40], 10))


def test_speed_overlap_is_conservative():
    assert classify(fixes([0, 250, 500, 833]), "", "")[0] == "road"
    assert classify(fixes([0, 250, 500, 1250]), "", "")[0] == "road"
    assert classify(fixes([0, 150, 300, 450]), "", "")[0] == "cycle"


def test_parallel_paths_and_rejection(tmp_path):
    import numpy as np
    from diary_routes import accepted, road_route

    np.savez(tmp_path / "10_10.npz", uv=[[1, 2], [3, 4]],
             coords=[[1, 1, 1, 1.005], [1.0003, 1, 1.0003, 1.005]],
             length=[556, 556], w=[[1] * 4] * 2, oneway=[0, 0])
    points = [(i * 180, 1.00008, 1 + i * .002, 15) for i in range(3)]
    route = road_route(points, [], tmp_path, "foot")
    assert accepted(route, points, "foot", [])
    assert all(y == 1 for s in route["geometry"] for x, y in s["coords"])
    assert not accepted(route, [(*p[:3], 150) for p in points], "foot", [])
    assert not accepted({**route, "offsets": [26, 27]}, points, "foot", [])
    assert not accepted({**route, "basis": {"road": 1, "gap": 1}}, points, "foot", [])
    assert not accepted(route, points, "foot", [[1, 1], [1.02, 1]])


def test_cycle_estimate_and_old_permissions(tmp_path):
    import numpy as np
    from diary_routes import accepted, road_route

    points = [(0, 1, 1, 5), (1000, 1, 1.027, 5)]
    for weights in ([1, -1], [-1, -1, 1], [-1, -1, -1, 1]):
        np.savez(tmp_path / "10_10.npz", uv=[[1, 2]], coords=[[1, 1, 1, 1.027]],
                 length=[3002], w=[weights], oneway=[0])
        route = road_route(points, [], tmp_path, "cycle")
        assert accepted(route, points, "cycle", [])
        assert route["basis"]["estimate"] == "endpoints"
        assert route["basis"]["cycleAccess"] == ("vehicle-fallback" if len(weights) < 4 else "cycle-column")
        assert not accepted(route, points, "foot", [])


def test_low_precision_falls_back_without_changing_path(tmp_path, monkeypatch):
    import numpy as np
    import json
    from types import SimpleNamespace
    from diary_routes import enrich, epoch
    np.savez(tmp_path / "10_10.npz", uv=[[1, 2]], coords=[[1, 1, 1, 1.004]],
             length=[445], w=[[1, 1]], oneway=[0])
    start = "2035-02-01T01:00:00Z"
    path = [[1, 1], [1.004, 1]]
    item = dict(kind="move", mode="walk", start=start, end="2035-02-01T01:06:00Z", path=path)
    day = dict(date="2035-02-01", items=[item])
    monkeypatch.setattr("diary_routes.subprocess.run", lambda *a, **kw: SimpleNamespace(stdout=json.dumps(day)))
    tracks = {start: [(epoch(start), 1, 1, 150), (epoch(start)+360, 1, 1.004, 150)]}
    stats = {"rejected": 0}
    assert enrich(day, tmp_path, tmp_path, tracks, stats=stats) == day
    assert stats["rejected"] == 1


def test_walk_survives_one_600m_jump():
    points = fixes([0, 80, 160, 760, 840, 920])
    motion = measure(points)
    assert round(motion.speed, 1) == 4.8
    assert round(motion.p90, 1) == 36.0
    assert classify(points, "", "") == ("walk", "speed", None)


def test_vehicle_detours_use_only_snap_and_road_share(tmp_path):
    import numpy as np
    from diary_routes import accepted, road_route

    # A two-edge detour about 1.5 times the direct distance.
    np.savez(tmp_path / "10_10.npz", uv=[[1, 2], [2, 3]],
             coords=[[1, 1, 1.00224, 1.002], [1.00224, 1.002, 1, 1.004]],
             length=[334, 334], w=[[1] * 4] * 2, oneway=[0, 0])
    points = [(0, 1, 1, 5), (90, 1, 1.004, 5)]
    for mode in ("car", "motor"):
        route = road_route(points, [], tmp_path, mode)
        assert route["basis"]["road"] == 1
        assert accepted(route, points, mode, [])
        assert accepted(route, points, mode, [[1, 1], [1.02, 1]])
        assert accepted(route, [(*p[:3], 150) for p in points], mode, [])
        assert not accepted({**route, "offsets": [46, 46]}, points, mode, [])
        assert not accepted({**route, "basis": {"road": 1, "gap": 1}}, points, mode, [])
        for slow in ("foot", "cycle"):
            assert not accepted(route, points, slow, [])


def test_rejections_are_counted_by_diary_mode(tmp_path, monkeypatch):
    import json
    from types import SimpleNamespace
    from diary_routes import enrich
    item = dict(kind="move", start="2035-02-01T01:00:00Z", end="2035-02-01T01:06:00Z",
                path=[[1, 1], [1.004, 1]])
    modes = ["walk", "cycle", "road", "bike", "bike", "unknown"]
    day = dict(date="2035-02-01", items=[dict(item, mode=mode) for mode in modes])
    monkeypatch.setattr("diary_routes.subprocess.run", lambda *a, **kw: SimpleNamespace(stdout=json.dumps(day)))
    monkeypatch.setattr("diary_routes.road_route", lambda *a: {})
    monkeypatch.setattr("diary_routes.accepted", lambda *a: False)
    stats = {"rejected": 0}
    enrich(day, tmp_path, tmp_path, stats=stats)
    assert stats["rejected"] == 5
    assert stats["rejected_by_mode"] == {"walk": 1, "cycle": 1, "road": 1, "bike": 2}


def test_three_short_matches_and_two_long_gaps_count_as_sixty_percent():
    # About 30 m matched and 2 km unmatched. The threshold counts intervals.
    import sys
    from diary_routes import HERE, accepted
    directory = str(HERE / "road-matching")
    if directory not in sys.path:
        sys.path.insert(0, directory)
    path = [[1, y] for y in (1, 1.0001, 1.0002, 1.0003, 1.0093, 1.0183)]
    points = [(i * 60, y, x, 10) for i, (x, y) in enumerate(path)]
    result = {"offsets": [2, 3, 4, 5], "basis": {"road": 3, "gap": 2},
              "geometry": [{"kind": "road" if i < 3 else "gap", "coords": path[i:i+2]}
                           for i in range(5)]}
    assert accepted(result, points, "foot", path)
    result["geometry"][2]["kind"] = "gap"
    result["basis"] = {"road": 2, "gap": 3}
    assert not accepted(result, points, "foot", path)


def test_cycle_fallback_follows_traversed_edges_only(tmp_path):
    import numpy as np
    from diary_routes import road_route

    # Only the middle edge was padded from an older tile.
    np.savez(tmp_path / "10_10.npz", uv=[[1, 2], [2, 3], [3, 4]],
             coords=[[1, 1+i*.003, 1, 1+(i+1)*.003] for i in range(3)],
             length=[334]*3, w=[[1]*4]*3, oneway=[0]*3, cycle_fallback=[False, True, False])
    start = (0, 1, 1.0005, 5)
    across = road_route([start, (300, 1, 1.0085, 5)], [], tmp_path, "cycle")
    local = road_route([start, (75, 1, 1.0025, 5)], [], tmp_path, "cycle")
    assert across["basis"]["cycleAccess"] == "vehicle-fallback"
    assert local["basis"]["cycleAccess"] == "cycle-column"
