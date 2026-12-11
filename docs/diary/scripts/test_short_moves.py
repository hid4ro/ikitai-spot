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
