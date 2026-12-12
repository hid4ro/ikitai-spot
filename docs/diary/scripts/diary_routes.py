"""Local route enrichment shared by the daily generator and historical batch."""

from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
import argparse
import json
import os
from statistics import median
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROAD_MODES = {"walk": "foot", "cycle": "cycle", "road": "car", "bike": "motor"}
RAIL_STAGE = HERE.parents[2] / "scripts" / "stage-diary-transit.ts"


def epoch(value):
    return datetime.fromisoformat(value).timestamp()


def enrich(day, evidence_dir, tiles, tracks=None, *, markdown_only=False, stats=None):
    tracks = {epoch(start): fixes for start, fixes in (tracks or {}).items()}
    options = {"anchors": {}}
    config = evidence_dir / day["date"] / "routes.json"
    if config.is_file():
        try:
            options.update(json.loads(config.read_text()))
        except (OSError, ValueError, TypeError):
            print("経路の材料を読み込めませんでした", file=sys.stderr)
    options["anchors"] = dict(options.get("anchors") or {})
    for item in day.get("items", []):
        fixes = tracks.get(epoch(item["start"])) if item["kind"] == "move" else None
        if fixes and len(fixes) >= 2 and item["mode"] in ("train", "unknown"):
            clock = datetime.fromtimestamp(epoch(item["start"]), timezone(timedelta(hours=9))).strftime("%H:%M")
            for end, fix in (("from", fixes[0]), ("to", fixes[-1])):
                options["anchors"][clock + "." + end] = {
                    "point": [fix[2], fix[1]], "source": "fix", "precision": "fix",
                }
    try:
        result = subprocess.run(
            [os.environ.get("DIARY_BUN", "bun"), str(RAIL_STAGE), "--stdin"],
            input=json.dumps({"day": day, "evidence": options, "markdownOnly": markdown_only}),
            capture_output=True, text=True, check=True, timeout=60,
        )
        day = json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        print("鉄道経路の推測をスキップしました", file=sys.stderr)
        if markdown_only:
            raise

    if not tiles.is_dir():
        return day
    gaps = [(epoch(item["start"]), epoch(item["end"]))
            for item in day.get("items", []) if item["kind"] == "gap"]
    for index, item in enumerate(day.get("items", [])):
        if item["kind"] != "move" or item["mode"] not in ROAD_MODES:
            continue
        if item.get("transit", {}).get("legs"):
            # The rail evidence covers part of a mixed move, while its raw
            # endpoint bounds do not isolate the car portion.
            continue
        item.pop("roadRoute", None)
        points = tracks.get(epoch(item["start"]), [])
        path = item.get("path", [])
        if len(points) < 2 and len(path) >= 2:
            points = [(epoch(item[key]), lat, lng, None)
                      for key, (lng, lat) in (("start", path[0]), ("end", path[-1]))]
        if len(points) < 2:
            continue
        try:
            mode = ROAD_MODES[item["mode"]]
            # Known car endpoints support an estimated route even with no
            # intermediate fixes. Road and bike fix sequences retain gaps.
            covered_gaps = [] if mode in ("car", "foot", "cycle") and len(points) == 2 else gaps
            result = road_route(points, covered_gaps, tiles, mode)
            if accepted(result, points, mode, path):
                item["roadRoute"] = {"geometry": result["geometry"], "basis": result["basis"]}
            elif stats is not None:
                stats["rejected"] += 1
                counts = stats.setdefault("rejected_by_mode", dict.fromkeys(ROAD_MODES, 0))
                counts[item["mode"]] += 1
        except Exception:
            print(f"道路経路の推測をスキップしました（区間 {index + 1}）", file=sys.stderr)
    return day


def road_route(points, gaps, tiles, mode):
    if str(HERE / "road-matching") not in sys.path:
        sys.path.insert(0, str(HERE / "road-matching"))
    from match import Graph, MODES, SHORT, hav, match

    if any(a[0] >= b[0] for a, b in zip(points, points[1:])):
        raise ValueError("fix times must increase")
    lat = [point[1] for point in points]
    lng = [point[2] for point in points]
    graph = Graph.load(tiles, (min(lat), min(lng), max(lat), max(lng)), mode)
    if not graph.edges:
        raise ValueError("no covering road tiles")
    chains = [[points[0]]]
    for a, b in zip(points, points[1:]):
        if any(a[0] < end and start < b[0] for start, end in gaps):
            chains.append([])
        chains[-1].append(b)
    geometry, offsets = [], []
    basis = dict(road=0, gap=0, snapped=0, dropped=0)
    for chain in chains:
        if len(chain) < 2:
            continue
        result = match(graph, chain, mode)
        offsets.extend(result["offsets"])
        basis["snapped"] += result["basis"]["snapped"]
        basis["dropped"] += result["basis"]["dropped"]
        cursor = 0

        def connector(i, j):
            if i < j:
                basis["gap"] += 1
                geometry.append({"kind": "gap", "coords": [chain[i][1:3][::-1], chain[j][1:3][::-1]]})

        for segment in result["segments"]:
            i, j = segment["i"], segment["j"]
            connector(cursor, i)
            raw_distance = hav(chain[i][1:3], chain[j][1:3])
            routed_distance = sum(hav(a, b) for a, b in zip(segment["coords"], segment["coords"][1:]))
            if segment["kind"] == "road" and (raw_distance < SHORT or routed_distance <= raw_distance * MODES[mode]["ratio"]):
                if mode == "cycle":
                    basis.setdefault("cycleAccess", "cycle-column")
                    if segment.get("cycle_fallback"):
                        basis["cycleAccess"] = "vehicle-fallback"
                basis["road"] += 1
                geometry.append({"kind": "road", "coords": [[lng, lat] for lat, lng in segment["coords"]]})
            else:
                connector(i, j)
            cursor = j
        connector(cursor, len(chain) - 1)
    if len(points) == 2:
        basis["estimate"] = "endpoints"
    return {"geometry": geometry, "basis": basis, "offsets": offsets}


def accepted(result, points, mode, path):
    """Gate the entire move. Never serialize matcher diagnostics."""
    from match import MODES, hav
    params = MODES[mode]
    basis = result["basis"]
    offsets = result.get("offsets", [])
    if not offsets or median(offsets) > params["snap"]:
        return False
    if not basis["road"] or basis["road"] < .6 * (basis["road"] + basis["gap"]):
        return False

    if mode in ("car", "motor"):
        return True
    if all((p[3] or 0) >= 150 for p in points):
        return False

    def length(coords):
        return sum(hav(a[::-1], b[::-1]) for a, b in zip(coords, coords[1:]))

    original = length(path if len(path) >= 2 else [p[1:3][::-1] for p in points])
    routed = sum(length(part["coords"]) for part in result["geometry"])
    if len(points) == 2 and params["endpoints"]:
        direct = hav(points[0][1:3], points[1][1:3])
        if direct > params["endpoints"] or routed > direct * 1.4:
            return False
    return original > 0 and .8 * original <= routed <= 1.4 * original


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="directory of original YYYY-MM-DD.json files")
    parser.add_argument("destination", type=Path, help="separate directory for enriched copies")
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--tiles", type=Path, required=True)
    parser.add_argument("--tracks", type=Path, help="optional directory of dated fix tracks keyed by move start")
    parser.add_argument("--markdown-only", action="store_true", help="reconstruct a local trial from *-input.md")
    args = parser.parse_args()
    if args.source.resolve() == args.destination.resolve():
        parser.error("choose a separate destination")
    args.destination.mkdir(mode=0o700, parents=True, exist_ok=True)
    files = sorted(args.source.glob("????-??-??-input.md" if args.markdown_only else "????-??-??.json"))
    for source in files:
        date = source.name[:10]
        target = args.destination / (date + ".json")
        if target.exists():
            print(date, "already staged")
            continue
        day = (dict(date=date, markdown=source.read_text(), generatedAt=None, status="ok",
                    coverage=None, digest=None, firsts=[], items=[]) if args.markdown_only else json.loads(source.read_text()))
        fix_file = args.tracks / (date + ".json") if args.tracks else None
        tracks = json.loads(fix_file.read_text()) if fix_file and fix_file.is_file() else None
        stats = {"rejected": 0, "rejected_by_mode": dict.fromkeys(ROAD_MODES, 0)}
        staged = enrich(day, args.evidence, args.tiles, tracks, markdown_only=args.markdown_only, stats=stats)
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=args.destination, delete=False) as output:
            temporary = Path(output.name)
            json.dump(staged, output, ensure_ascii=False, allow_nan=False)
        try:
            os.link(temporary, target)
        finally:
            temporary.unlink()
        moves = [item for item in staged.get("items", []) if item["kind"] == "move"]
        print(date, len(moves), sum(bool(item.get("transit", {}).get("legs")) for item in moves),
              sum(item.get("role") == "overrun-return" for item in moves),
              sum(bool(item.get("roadRoute", {}).get("geometry")) for item in moves), stats["rejected"],
              *(f"{mode}={count}" for mode, count in stats["rejected_by_mode"].items()))


if __name__ == "__main__":
    main()
