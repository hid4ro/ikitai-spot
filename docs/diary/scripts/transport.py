"""Classify Stage 1 transit fixes using offline evidence."""

from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime
import json
import math
from statistics import median

from parse_fixes import haversine_m


CELL_SIZE = 0.02
RAIL_RADIUS_M = 120


class Railways:
    def __init__(self, asset):
        self.cells = defaultdict(list)
        self.names = []
        for route, (name, lines) in enumerate(line_geometries(asset)):
            self.names.append(name)
            for line in lines:
                for (x1, y1), (x2, y2) in zip(line, line[1:]):
                    segment = (route, x1, y1, x2, y2)
                    for x in range(cell(min(x1, x2)), cell(max(x1, x2)) + 1):
                        for y in range(cell(min(y1, y2)), cell(max(y1, y2)) + 1):
                            self.cells[x, y].append(segment)

    def nearby_routes(self, fix):
        x, y = fix["lng"], fix["lat"]
        metres_x = 111_195 * math.cos(math.radians(y))
        dx = RAIL_RADIUS_M / metres_x
        dy = RAIL_RADIUS_M / 111_195
        nearby = set()
        for i in range(cell(x - dx), cell(x + dx) + 1):
            for j in range(cell(y - dy), cell(y + dy) + 1):
                for route, x1, y1, x2, y2 in self.cells.get((i, j), ()):
                    if min(x1, x2) - dx <= x <= max(x1, x2) + dx and min(y1, y2) - dy <= y <= max(y1, y2) + dy:
                        if segment_distance(x, y, metres_x, x1, y1, x2, y2) <= RAIL_RADIUS_M:
                            nearby.add(route)
        return nearby

    def match(self, fixes):
        if len(fixes) < 3:
            return None
        matches = [self.nearby_routes(fix) for fix in fixes]
        votes = Counter(route for routes in matches for route in routes)
        leaders = votes.most_common(2)
        if leaders and leaders[0][1] >= 3 and leaders[0][1] / len(matches) >= 0.7:
            route, count = leaders[0]
            return ("rail", self.names[route] if len(leaders) == 1 or count > leaders[1][1] else None)
        return None


def cell(coordinate):
    return math.floor(coordinate / CELL_SIZE)


def segment_distance(x, y, metres_x, x1, y1, x2, y2):
    px, py = (x - x1) * metres_x, (y - y1) * 111_195
    tx, ty = (x2 - x1) * metres_x, (y2 - y1) * 111_195
    length_sq = tx * tx + ty * ty
    progress = min(1, max(0, (px * tx + py * ty) / length_sq)) if length_sq else 0
    return math.hypot(px - progress * tx, py - progress * ty)


def line_geometries(value, name=None):
    if isinstance(value, dict):
        if value.get("type") == "MultiLineString":
            yield name, value["coordinates"]
        elif value.get("type") == "LineString":
            yield name, [value["coordinates"]]
        else:
            for child in value.values():
                yield from line_geometries(child, value.get("name") or (value.get("properties") or {}).get("name") or name)
    elif isinstance(value, list):
        for child in value:
            yield from line_geometries(child, name)


def load_railways(path):
    text = path.read_text(encoding="utf-8")
    if path.suffix == ".ts":
        # The existing Space asset embeds the same GeoJSON as a JSON literal.
        declaration = text.split("export const RIDDEN_LINE_GEOMETRIES:", 1)[1]
        asset, _ = json.JSONDecoder().raw_decode(declaration.split("=", 1)[1].lstrip())
    else:
        asset = json.loads(text)
    railways = Railways(asset)
    if not railways.cells:
        raise ValueError("鉄道ジオメトリがありません")
    return railways


def load_ride_hint(path, win_start, win_end):
    if not path.is_file():
        return None
    hint = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(hint, dict):
        raise ValueError("バイク走行の手掛かりは JSON オブジェクトにしてください")
    origin, destination = hint.get("from"), hint.get("to")
    if isinstance(origin, str) and origin.strip() and isinstance(destination, str) and destination.strip():
        return lambda start, end, from_addr, to_addr: (
            origin.strip() in from_addr and destination.strip() in to_addr
        )
    if isinstance(hint.get("startedAt"), str) and isinstance(hint.get("endedAt"), str):
        start, end = (datetime.fromisoformat(hint[key]) for key in ("startedAt", "endedAt"))
        if start.tzinfo and end.tzinfo and win_start <= start < end <= win_end:
            return lambda t0, t1, from_addr, to_addr: start <= t0 and t1 <= end
    raise ValueError("走行区間の from/to、または日記の範囲内の startedAt/endedAt が必要です")


@dataclass
class Motion:
    speed: float
    distance_km: float
    fast_fixes: list
    p90: float
    short: bool


def measure(fixes, known_stays=False):
    speeds, fast_fixes = [], {}
    distance_m = covered_seconds = 0.0
    duration = (fixes[-1]["ts_end"] - fixes[0]["ts"]).total_seconds()
    for first, second in zip(fixes, fixes[1:]):
        seconds = (second["ts"] - first["ts_end"]).total_seconds()
        if not 10 <= seconds <= 180 or any((fix.get("acc_m") or 0) > 150 for fix in (first, second)):
            continue
        metres = haversine_m(first["lat"], first["lng"], second["lat"], second["lng"])
        speed = metres * 3.6 / seconds
        if speed > 360:
            continue
        speeds.append(speed)
        distance_m += metres
        covered_seconds += seconds
        if speed >= 10:
            fast_fixes[first["ts"]], fast_fixes[second["ts"]] = first, second
    short = len(speeds) == 1
    if short:
        direct = haversine_m(fixes[0]["lat"], fixes[0]["lng"], fixes[-1]["lat"], fixes[-1]["lng"])
        if not known_stays or direct < 300:
            return None
    elif not speeds or covered_seconds < duration * 0.4:
        return None
    return Motion(median(speeds), distance_m / 1000, list(fast_fixes.values()),
                  sorted(speeds)[math.ceil(len(speeds) * .9) - 1], short)


def classify(fixes, from_addr, to_addr, railways=None, ride_hint=None, dt01_connected=None, *, known_stays=None):
    """Return a mode, its evidence, and a railway line name when identifiable.

    dt01_connected(start, end) can be wired to a future connection log. It
    returns True for a connection, False for observed disconnection, or None.
    """
    start, end = fixes[0]["ts"], fixes[-1]["ts_end"]
    if known_stays is None:
        known_stays = all(addr and addr not in ("不明", "不明な場所") for addr in (from_addr, to_addr))
    motion = measure(fixes, known_stays)
    if motion is None:
        return "unknown", "none", None
    rail = railways.match(motion.fast_fixes) if railways and motion.speed >= 12 else None
    if rail:
        return "train", "rail", rail[1]
    source = "speed-short" if motion.short else "speed"
    if 12 <= motion.speed <= 110 or (motion.speed > 7 and motion.p90 > 35):
        dt01 = dt01_connected(start, end) if dt01_connected else None
        if dt01 is True:
            return "bike", "intercom", None
        if dt01 is None and motion.distance_km >= 1.2 and ride_hint and ride_hint(start, end, from_addr, to_addr):
            return "bike", "estimate", None
        return "road", source, None
    if 1 <= motion.speed <= 7:
        return "walk", source, None
    if 7 < motion.speed <= 22 and motion.p90 <= 28 and not (railways and railways.match(fixes)):
        return "cycle", source, None
    return "unknown", "none", None
