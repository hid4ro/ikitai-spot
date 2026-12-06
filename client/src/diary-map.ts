import { diaryModes, type DiaryItem } from "../../shared/diary";
import { diaryTransitGeometry } from "./diary-transit";
import type { MapLibreLike } from "./map-helpers.mjs";

export type DiaryFocus = "bike" | number | null;
type Position = [number, number];
type Edge = [Position, Position];

const PATH_SOURCE = "diary-path";


function returningEdge([a, b]: Edge, previous: Edge[]): boolean {
  const x = (a[0] + b[0]) / 2;
  const y = (a[1] + b[1]) / 2;
  const dx = (b[0] - a[0]) * 85_000;
  const dy = (b[1] - a[1]) * 111_195;
  const length = Math.hypot(dx, dy);
  if (length < 15) return false;
  return previous.some(([c, d]) => {
    if (x < Math.min(c[0], d[0]) - 0.0012 || x > Math.max(c[0], d[0]) + 0.0012 ||
      y < Math.min(c[1], d[1]) - 0.0012 || y > Math.max(c[1], d[1]) + 0.0012) return false;
    const vx = (d[0] - c[0]) * 85_000;
    const vy = (d[1] - c[1]) * 111_195;
    const norm = Math.hypot(vx, vy);
    if (norm < 15 || dx * vx + dy * vy > -0.6 * length * norm) return false;
    const px = (x - c[0]) * 85_000;
    const py = (y - c[1]) * 111_195;
    const progress = Math.min(1, Math.max(0, (px * vx + py * vy) / (norm * norm)));
    return Math.hypot(px - progress * vx, py - progress * vy) < 100;
  });
}

function unknownConnector(first: Position, last: Position): Position[] {
  const dx=last[0]-first[0];
  const dy=last[1]-first[1];
  // A shallow schematic arc. Both recorded endpoints stay fixed.
  const scale=Math.cos((first[1]+last[1])*Math.PI/360);
  const length=Math.hypot(dx*scale,dy);
  if (!length || scale<0.01) return [first,last];
  const bend=Math.min(length*0.08,0.004);
  return Array.from({length:17},(_,index)=>{
    const t=index/16;
    const offset=4*t*(1-t)*bend;
    return [first[0]+dx*t-dy/length*offset/scale,
      first[1]+dy*t+dx*scale/length*offset];
  });
}

export function diaryFeatures(items: readonly DiaryItem[]) {
  const features = [];
  const connectors = new Set<string>();
  const connect = (index: number, mode: string, first?: Position, last?: Position) => {
    if (!first || !last) return;
    const [a, b] = [first, last].map(p => p.map(value => value.toFixed(5)).join(",")).sort();
    if (a === b) return;
    const key = a + ";" + b;
    if (connectors.has(key)) return;
    connectors.add(key);
    features.push({
      type: "Feature", geometry: { type: "LineString", coordinates: unknownConnector(first, last) },
      properties: { index, mode, returning: false, confidence: "unknown" },
    });
  };
  const previousRail = new Map<string, Edge[]>();
  const gaps = items.filter((item) => item.kind === "gap");
  const overlapsGap = (item: DiaryItem) => gaps.some((gap) =>
    Date.parse(item.start) < Date.parse(gap.end) && Date.parse(gap.start) < Date.parse(item.end),
  );
  for (const [index, item] of items.entries()) {
    if (item.kind === "gap") continue;
    if (item.kind === "stay") {
      if (item.lat !== null && item.lng !== null) {
        features.push({ type: "Feature", geometry: { type: "Point", coordinates: [item.lng, item.lat] }, properties: { index } });
      }
      continue;
    }
    if (item.roadRoute) {
      for (const segment of item.roadRoute.geometry) {
        if (segment.kind === "gap") {
          connect(index, item.mode, segment.coords[0], segment.coords.at(-1));
        } else {
          features.push({
            type: "Feature", geometry: { type: "LineString", coordinates: segment.coords },
            properties: { index, mode: item.mode, returning: false, confidence: "routed" },
          });
        }
      }
      continue;
    }
    if (overlapsGap(item)) continue;
    if (item.mode === "train" || item.mode === "unknown") {
      let drewRoute = false;
      for (const [legIndex, leg] of (item.transit?.legs ?? []).entries()) {
        const geometry = diaryTransitGeometry(leg);
        if (!geometry) continue;
        drewRoute = true;
        const earlier = previousRail.get(geometry.serviceId) ?? [];
        const serviceEdges: Edge[] = [];
        for (const line of geometry.lines) {
          // Split only where the return offset changes. Each run keeps a
          // continuous dash pattern through the vertices of the rail shape.
          let run: Position[] = [];
          let returning = false;
          const emit = () => {
            if (run.length < 2) return;
            features.push({
              type: "Feature", geometry: { type: "LineString", coordinates: run },
              properties: { index, mode: item.mode, returning, confidence: "routed" },
            });
          };
          for (let i = 1; i < line.length; i++) {
            const edge: Edge = [line[i - 1]!, line[i]!];
            const next = returningEdge(edge, earlier);
            if (run.length === 0 || next !== returning) {
              emit();
              run = [edge[0]];
              returning = next;
            }
            run.push(edge[1]);
            serviceEdges.push(edge);
          }
          emit();
        }
        previousRail.set(geometry.serviceId, [...earlier, ...serviceEdges]);
        geometry.points.forEach((coordinates, i, points) => {
          const endpoint = i === 0 || i === points.length - 1;
          const transfer = (i === 0 && legIndex > 0) ||
            (i === points.length - 1 && legIndex < item.transit!.legs.length - 1);
          features.push({
            type: "Feature", geometry: { type: "Point", coordinates },
            properties: { index, station: true, confidence: "routed", radius: endpoint ? (transfer ? 7 : 5) : 2 },
          });
        });
      }
      if (!drewRoute) connect(index, item.mode, item.path[0], item.path.at(-1));
      continue;
    }
    connect(index, item.mode, item.path[0], item.path.at(-1));
  }
  return { type: "FeatureCollection", features };
}

export function paintDiary(map: MapLibreLike, data: ReturnType<typeof diaryFeatures> | null, focus: DiaryFocus) {
  if (data && !map.getSource(PATH_SOURCE)) map.addSource(PATH_SOURCE, { type: "geojson", data });
  if (!map.getSource(PATH_SOURCE)) return;
  const css = getComputedStyle(document.documentElement);
  const lineColor = ["match", ["get", "mode"], ...diaryModes.flatMap((mode) => [mode, css.getPropertyValue("--mode-" + mode).trim()]),
    css.getPropertyValue("--mode-unknown").trim()];
  const lineWidth = typeof focus === "number" ? ["case", ["==", ["get", "index"], focus], 9, 6] : 6;
  const lineOpacity = focus === "bike" ? ["case", ["==", ["get", "mode"], "bike"], 1, 0.3] : 1;
  const visibility = data ? "visible" : "none";
  const tracks = [
    { id: "diary-unknown", confidence: "unknown", dash: [0, 2] },
    { id: "diary-routed", confidence: "routed" },
  ];
  for (const { id, confidence, dash } of tracks) {
    if (!map.getLayer(id)) {
      map.addLayer({
        id, type: "line", source: PATH_SOURCE,
        filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "confidence"], confidence]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { ...(dash ? { "line-dasharray": dash } : {}),
          ...(confidence === "routed"
            ? { "line-offset": ["case", ["get", "returning"], 5, 0] } : {}) },
      });
    }
    map.setLayoutProperty(id, "visibility", visibility);
    map.setPaintProperty(id, "line-color", lineColor);
    map.setPaintProperty(id, "line-width", confidence === "unknown" ? (typeof lineWidth === "number" ? lineWidth / 2 : ["*", lineWidth, 0.5]) : lineWidth);
    map.setPaintProperty(id, "line-opacity", confidence === "unknown"
      ? (typeof lineOpacity === "number" ? 0.5 : ["*", lineOpacity, 0.5]) : lineOpacity);
  }
  const stations = "diary-stations";
  const stationColor = css.getPropertyValue("--mode-train").trim();
  if (!map.getLayer(stations)) {
    map.addLayer({ id: stations, type: "circle", source: PATH_SOURCE,
      filter: ["all", ["==", ["geometry-type"], "Point"], ["has", "station"]],
      paint: { "circle-radius": ["get", "radius"] },
    });
  }
  map.setPaintProperty(stations, "circle-stroke-width", ["case", [">", ["get", "radius"], 2], 2.5, 0]);
  map.setPaintProperty(stations, "circle-color", ["case", ["==", ["get", "confidence"], "unknown"],
    css.getPropertyValue("--mode-unknown").trim(), css.getPropertyValue("--diary-stay").trim()]);
  map.setPaintProperty(stations, "circle-stroke-color", stationColor);
  map.setLayoutProperty(stations, "visibility", visibility);

  const stays = "diary-stays";
  if (!map.getLayer(stays)) {
    map.addLayer({ id: stays, type: "circle", source: PATH_SOURCE,
      filter: ["all", ["==", ["geometry-type"], "Point"], ["!", ["has", "station"]]],
      paint: { "circle-radius": 6, "circle-stroke-width": 2.5, "circle-color": css.getPropertyValue("--diary-stay").trim(),
        "circle-stroke-color": css.getPropertyValue("--accent").trim() },
    });
  }
  map.setPaintProperty(stays, "circle-radius", typeof focus === "number" ? ["case", ["==", ["get", "index"], focus], 9, 6] : 6);
  map.setPaintProperty(stays, "circle-stroke-color", css.getPropertyValue("--accent").trim());
  map.setLayoutProperty(stays, "visibility", visibility);
  map.getSource(PATH_SOURCE)?.setData(data ?? diaryFeatures([]));
}

export function fitDiary(map: MapLibreLike, items: readonly DiaryItem[], focus: DiaryFocus) {
  const points: Position[] = [];
  for (const [index, item] of items.entries()) {
    if (typeof focus === "number" && index !== focus) continue;
    if (item.kind === "stay" && focus !== "bike" && item.lng !== null && item.lat !== null) {
      points.push([item.lng, item.lat]);
    } else if (item.kind === "move" && (focus !== "bike" || item.mode === "bike")) {
      const route = item.transit?.legs.flatMap((leg) => diaryTransitGeometry(leg)?.lines.flat() ?? []) ?? [];
      const road = item.roadRoute?.geometry.flatMap(segment => segment.coords);
      points.push(...(road?.length ? road : route.length ? route : item.path));
    }
  }
  const first = points[0];
  if (!first) return;
  let [west, south] = first;
  let [east, north] = first;
  for (const [lng, lat] of points) {
    west = Math.min(west, lng);
    east = Math.max(east, lng);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  map.stop?.();
  const bounds: [[number, number], [number, number]] = [[west, south], [east, north]];
  const framing = { maxZoom: focus === null ? 14 : 15 };
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const camera = reduced ? map.cameraForBounds?.(bounds, framing) : undefined;
  if (camera && map.jumpTo) map.jumpTo(camera);
  else map.fitBounds(bounds, { ...framing, duration: reduced ? 0 : 600 });
}
