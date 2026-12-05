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

export function diaryFeatures(items: readonly DiaryItem[]) {
  const features = [];
  const previous: Edge[] = [];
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
              properties: { index, mode: item.mode, returning, confidence: leg.confidence },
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
            properties: { index, station: true, confidence: leg.confidence, radius: endpoint ? (transfer ? 7 : 5) : 2 },
          });
        });
      }
      if (!drewRoute) {
        const first = item.path[0];
        const last = item.path.at(-1);
        if (first && last && (first[0] !== last[0] || first[1] !== last[1])) {
          features.push({
            type: "Feature", geometry: { type: "LineString", coordinates: [first, last] },
            properties: { index, mode: "unknown", returning: false, confidence: "unknown" },
          });
          for (const coordinates of [first, last]) {
            features.push({
              type: "Feature", geometry: { type: "Point", coordinates },
              properties: { index, station: true, confidence: "unknown", radius: 2 },
            });
          }
        }
      }
      continue;
    }
    const edges: Edge[] = [];
    for (let point = 1; point < item.path.length; point++) {
      const a = item.path[point - 1];
      const b = item.path[point];
      if (!a || !b || (a[0] === b[0] && a[1] === b[1])) continue;
      const edge: Edge = [a, b];
      edges.push(edge);
      features.push({
        type: "Feature", geometry: { type: "LineString", coordinates: edge },
        properties: { index, mode: item.mode, returning: returningEdge(edge, previous), confidence: "track" },
      });
    }
    previous.push(...edges);
  }
  return { type: "FeatureCollection", features };
}

function inferredStationRing(map: MapLibreLike, color: string) {
  if (!map.addImage || !map.hasImage || !color) return;
  const id = "diary-inferred-ring-" + color;
  if (map.hasImage(id)) return id;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = 5;
  ctx.setLineDash([5, 3]);
  ctx.arc(16, 16, 10, 0, Math.PI * 2);
  ctx.stroke();
  map.addImage(id, ctx.getImageData(0, 0, 32, 32), { pixelRatio: 2 });
  return id;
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
    { id: "diary-track", confidence: "track" },
    { id: "diary-unknown", confidence: "unknown", dash: [2 / 1.5, 6 / 1.5] },
    { id: "diary-confirmed", confidence: "confirmed" },
    { id: "diary-inferred-base", confidence: "inferred", background: true },
    { id: "diary-inferred", confidence: "inferred", dash: [8 / 6, 6 / 6] },
  ];
  for (const { id, confidence, dash, background } of tracks) {
    if (!map.getLayer(id)) {
      map.addLayer({
        id, type: "line", source: PATH_SOURCE,
        filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "confidence"], confidence]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { ...(dash ? { "line-dasharray": dash } : {}),
          ...(confidence === "confirmed" || confidence === "inferred"
            ? { "line-offset": ["case", ["get", "returning"], 5, 0] } : {}) },
      });
    }
    map.setLayoutProperty(id, "visibility", visibility);
    map.setPaintProperty(id, "line-color", background ? css.getPropertyValue("--accent-soft").trim() || css.getPropertyValue("--surface-alt").trim() : lineColor);
    map.setPaintProperty(id, "line-width", confidence === "unknown" ? 1.5 : lineWidth);
    map.setPaintProperty(id, "line-opacity", lineOpacity);
  }
  const stations = "diary-stations";
  const stationColor = css.getPropertyValue("--mode-train").trim();
  const ring = data ? inferredStationRing(map, stationColor) : undefined;
  if (!map.getLayer(stations)) {
    map.addLayer({ id: stations, type: "circle", source: PATH_SOURCE,
      filter: ["all", ["==", ["geometry-type"], "Point"], ["has", "station"]],
      paint: { "circle-radius": ["get", "radius"] },
    });
  }
  const terminal = [">", ["get", "radius"], 2];
  map.setPaintProperty(stations, "circle-stroke-width", ["case",
    ring ? ["all", terminal, ["!=", ["get", "confidence"], "inferred"]] : terminal, 2.5, 0]);
  map.setPaintProperty(stations, "circle-color", ["case", ["==", ["get", "confidence"], "unknown"],
    css.getPropertyValue("--mode-unknown").trim(), css.getPropertyValue("--diary-stay").trim()]);
  map.setPaintProperty(stations, "circle-stroke-color", stationColor);
  map.setLayoutProperty(stations, "visibility", visibility);

  const rings = "diary-inferred-station-rings";
  if (ring) {
    if (!map.getLayer(rings)) {
      map.addLayer({ id: rings, type: "symbol", source: PATH_SOURCE,
        filter: ["all", ["==", ["geometry-type"], "Point"], ["has", "station"],
          ["==", ["get", "confidence"], "inferred"], terminal],
        layout: { "icon-image": ring, "icon-size": ["/", ["get", "radius"], 5], "icon-allow-overlap": true },
      });
    }
    map.setLayoutProperty(rings, "icon-image", ring);
  }
  if (map.getLayer(rings)) map.setLayoutProperty(rings, "visibility", ring ? visibility : "none");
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

export function fitDiary(map: MapLibreLike, items: readonly DiaryItem[], focus: DiaryFocus, bottomPadding: number) {
  const points: Position[] = [];
  for (const [index, item] of items.entries()) {
    if (typeof focus === "number" && index !== focus) continue;
    if (item.kind === "stay" && focus !== "bike" && item.lng !== null && item.lat !== null) {
      points.push([item.lng, item.lat]);
    } else if (item.kind === "move" && (focus !== "bike" || item.mode === "bike")) {
      const route = item.transit?.legs.flatMap((leg) => diaryTransitGeometry(leg)?.lines.flat() ?? []) ?? [];
      points.push(...(route.length ? route : item.path));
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
  map.fitBounds([[west, south], [east, north]], {
    padding: { left: 48, right: 48, top: 48, bottom: bottomPadding },
    duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 600,
    maxZoom: 15,
  });
}
