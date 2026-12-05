import { diaryModes, type DiaryItem } from "../../shared/diary";
import type { MapLibreLike } from "./map-helpers.mjs";

export type DiaryFocus = "bike" | number | null;
type Position = [number, number];
type Edge = [Position, Position];

const PATH_SOURCE = "diary-path";
const DAY_LAYERS = ["diary-track", "diary-return", "diary-stays"];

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
  for (const [index, item] of items.entries()) {
    if (item.kind === "gap") continue;
    if (item.kind === "stay") {
      if (item.lat !== null && item.lng !== null) {
        features.push({ type: "Feature", geometry: { type: "Point", coordinates: [item.lng, item.lat] }, properties: { index } });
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
        properties: { index, mode: item.mode, returning: returningEdge(edge, previous) },
      });
    }
    previous.push(...edges);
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
    { id: DAY_LAYERS[0], returning: false },
    { id: DAY_LAYERS[1], returning: true },
  ];
  for (const { id, returning } of tracks) {
    if (!id) continue;
    if (!map.getLayer(id)) {
      map.addLayer({
        id, type: "line", source: PATH_SOURCE,
        filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "returning"], returning]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": lineColor, "line-width": lineWidth, "line-opacity": lineOpacity,
          ...(returning ? { "line-dasharray": [1 / 6, 7 / 6], "line-offset": 7 } : {}) },
      });
    }
    map.setLayoutProperty(id, "visibility", visibility);
    map.setPaintProperty(id, "line-color", lineColor);
    map.setPaintProperty(id, "line-width", lineWidth);
    map.setPaintProperty(id, "line-opacity", lineOpacity);
  }
  const stays = "diary-stays";
  if (!map.getLayer(stays)) {
    map.addLayer({ id: stays, type: "circle", source: PATH_SOURCE,
      filter: ["==", ["geometry-type"], "Point"],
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
      points.push(...item.path);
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
  const framing = {
    padding: { left: 48, right: 48, top: 48, bottom: bottomPadding },
    maxZoom: 15,
  };
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const camera = reduced ? map.cameraForBounds?.(bounds, framing) : undefined;
  if (camera && map.jumpTo) map.jumpTo(camera);
  else map.fitBounds(bounds, { ...framing, duration: reduced ? 0 : 600 });
}
