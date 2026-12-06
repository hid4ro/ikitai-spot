#!/usr/bin/env python3
"""Build the diary's offline road graph from an OpenStreetMap XML extract."""
import argparse
import gzip
import hashlib
import json
import math
from pathlib import Path
from tempfile import NamedTemporaryFile
from xml.etree import ElementTree

from parse_fixes import haversine_m

EARTH_RADIUS_M = 6_371_000
PADDING_M = 5_000
MOTOR_ROADS = {
    "trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link",
    "tertiary", "tertiary_link", "unclassified", "residential", "living_street",
    "service", "track", "road",
}
ACTIVE_ROADS = (MOTOR_ROADS - {"trunk", "trunk_link"}) | {
    "pedestrian", "path", "footway", "cycleway", "steps", "bridleway",
}
HIGHWAYS = MOTOR_ROADS | ACTIVE_ROADS
MODES = ("bicycle", "walk", "motorcycle")
ACCESS_KEYS = {
    "bicycle": ("bicycle", "vehicle", "access"),
    "walk": ("foot", "access"),
    "motorcycle": ("motorcycle", "motor_vehicle", "vehicle", "access"),
}
ALLOWED = {"yes", "designated", "official", "permissive"}


def diary_bounds(paths):
    west, south, east, north = math.inf, math.inf, -math.inf, -math.inf
    for path in paths:
        day = json.loads(path.read_text(encoding="utf-8"))
        for item in day["items"]:
            if item["kind"] != "move" or item.get("mode") not in {"bike", "walk"}:
                continue
            for lon, lat in item.get("path", []):
                if not (-180 <= lon <= 180 and -90 <= lat <= 90):
                    raise ValueError("invalid diary coordinate")
                west, south = min(west, lon), min(south, lat)
                east, north = max(east, lon), max(north, lat)
    if not math.isfinite(west):
        raise ValueError("no bike or walk coordinates in diary input")
    lat_pad = math.degrees(PADDING_M / EARTH_RADIUS_M)
    south, north = south - lat_pad, north + lat_pad
    if south <= -90 or north >= 90:
        raise ValueError("polar bounds are unsupported")
    sin_half_arc = math.sin(PADDING_M / (2 * EARTH_RADIUS_M))
    ratio = sin_half_arc / math.cos(math.radians(max(abs(south), abs(north))))
    if ratio >= 1:
        raise ValueError("polar bounds are unsupported")
    lon_pad = math.degrees(2 * math.asin(ratio))
    return checked_bounds((west - lon_pad, south, east + lon_pad, north))


def checked_bounds(bounds):
    west, south, east, north = bounds
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90 and east - west < 180):
        raise ValueError("invalid bounds or unsupported antimeridian crossing")
    return bounds


def permits(tags, mode):
    highway = tags["highway"]
    if (highway in {"motorway", "motorway_link"} or tags.get("area") == "yes"
            or tags.get("motorroad") == "yes" and mode != "motorcycle"):
        return False
    keys = ACCESS_KEYS[mode]
    if tags.get(keys[0]) in ALLOWED:
        return True
    access = next((tags[key] for key in keys if key in tags), "yes")
    if access not in ALLOWED:
        return False
    if mode == "motorcycle":
        return highway in MOTOR_ROADS
    if mode == "walk":
        return highway in ACTIVE_ROADS - {"cycleway", "bridleway"}
    return highway in ACTIVE_ROADS - {"footway", "steps", "bridleway"}


def directions(tags, mode):
    if not permits(tags, mode):
        return False, False
    if mode == "walk":
        oneway = tags.get("oneway:foot")
    else:
        oneway = next((tags[f"oneway:{key}"] for key in ACCESS_KEYS[mode]
                       if f"oneway:{key}" in tags), tags.get("oneway"))
        if oneway is None and tags.get("junction") in {"roundabout", "circular"}:
            oneway = "yes"
    return oneway != "-1", oneway not in {"yes", "1", "true"}


def read_osm(path):
    nodes, ways = {}, []
    events = iter(ElementTree.iterparse(path, events=("start", "end")))
    _, root = next(events)
    if root.tag != "osm":
        raise ValueError("expected an OpenStreetMap XML document")
    depth = 0
    for event, element in events:
        if event == "start":
            depth += 1
            continue
        if depth == 1:
            if element.tag == "node":
                nodes[int(element.attrib["id"])] = (
                    float(element.attrib["lon"]), float(element.attrib["lat"]),
                )
            elif element.tag == "way":
                tags = {tag.attrib["k"]: tag.attrib["v"] for tag in element.findall("tag")}
                if tags.get("highway") in HIGHWAYS:
                    refs = [int(node.attrib["ref"]) for node in element.findall("nd")]
                    ways.append((int(element.attrib["id"]), refs, tags))
            root.remove(element)
        depth -= 1
    return nodes, ways


def build_graph(osm, bounds):
    west, south, east, north = bounds
    nodes, ways = read_osm(osm)
    vertex_ids, vertices, edges = {}, [], []
    for _, refs, tags in sorted(ways):
        weights = [directions(tags, mode) for mode in MODES]
        if not any(forward or reverse for forward, reverse in weights):
            continue
        for start, end in zip(refs, refs[1:]):
            if start not in nodes or end not in nodes:
                raise ValueError("OSM extract is missing a referenced road node")
            lon1, lat1 = nodes[start]
            lon2, lat2 = nodes[end]
            if (max(lon1, lon2) < west or min(lon1, lon2) > east
                    or max(lat1, lat2) < south or min(lat1, lat2) > north):
                continue
            distance = round(haversine_m(lat1, lon1, lat2, lon2) * 100)
            if start == end:
                continue
            for node in (start, end):
                if node not in vertex_ids:
                    vertex_ids[node] = len(vertices)
                    vertices.append([node, *nodes[node]])
            # Zero-length segments can connect distinct OSM nodes at the same coordinate.
            costs = [[distance if forward else None, distance if reverse else None]
                     for forward, reverse in weights]
            edges.append([vertex_ids[start], vertex_ids[end], distance, tags["highway"], *costs])
    if not edges:
        raise ValueError("no routable roads in the selected bounds")
    with osm.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    return {
        "version": 1,
        "bounds": list(bounds),
        "source": {"data": "OpenStreetMap", "license": "ODbL-1.0", "sha256": digest},
        "costUnit": "cm",
        "modes": list(MODES),
        "nodes": vertices,
        "edges": edges,
    }


def write_graph(path, graph):
    with NamedTemporaryFile(dir=path.parent, delete=False) as target:
        temporary = Path(target.name)
        try:
            with gzip.GzipFile(fileobj=target, filename="", mode="wb", mtime=0) as compressed:
                compressed.write(json.dumps(graph, separators=(",", ":"), allow_nan=False).encode())
            target.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    region = parser.add_mutually_exclusive_group(required=True)
    region.add_argument("--diary", type=Path, nargs="+", help="local daily diary JSON sidecars")
    region.add_argument("--bbox", type=float, nargs=4, metavar=("WEST", "SOUTH", "EAST", "NORTH"))
    parser.add_argument("--osm", type=Path, help="local OSM XML extract with complete ways")
    parser.add_argument("--output", type=Path, help="output graph JSON.gz")
    args = parser.parse_args()
    if bool(args.osm) != bool(args.output):
        parser.error("--osm and --output must be supplied together")
    try:
        bounds = diary_bounds(args.diary) if args.diary else checked_bounds(args.bbox)
        if args.osm:
            graph = build_graph(args.osm, bounds)
            write_graph(args.output, graph)
            print(json.dumps({
                "nodes": len(graph["nodes"]), "edges": len(graph["edges"]),
                "bytes": args.output.stat().st_size,
                "routableEdges": {
                    mode: sum(any(cost is not None for cost in edge[4 + index])
                              for edge in graph["edges"])
                    for index, mode in enumerate(MODES)
                },
            }))
        else:
            print(json.dumps(bounds))
    except (OSError, ValueError, KeyError, TypeError, ElementTree.ParseError) as error:
        parser.exit(1, f"road graph: {error}\n")


if __name__ == "__main__":
    main()
