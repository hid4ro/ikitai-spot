import { diaryModes, diaryTransitService, type DiaryItem } from "../../shared/diary";
import { diaryNamedStationPoint, diaryRailStations } from "../../shared/diary-rail-master";
import { diaryTransitGeometry } from "./diary-transit";
import { haversineKm } from "./line-geometry";
import type { MapLibreLike } from "./map-helpers.mjs";

export type DiaryFocus = "bike" | number | null;
type Position = [number, number];
type ConnectorConfidence = "unknown" | "routed";

const PATH_SOURCE = "diary-path";
const MAX_WALKABLE_TRANSFER_KM = 0.5;


function unknownConnector(first: Position, last: Position): Position[] {
  const dx=last[0]-first[0];
  const dy=last[1]-first[1];
  // A shallow schematic arc. Both recorded endpoints stay fixed.
  const scale=Math.cos((first[1]+last[1])*Math.PI/360);
  const length=Math.hypot(dx*scale,dy);
  if (!length || scale<0.01) return [first,last];
  const bend=Math.min(length*0.08,0.004);
  return Array.from({length:17},(_,index)=>{
    if (index === 0) return first;
    if (index === 16) return last;
    const t=index/16;
    const offset=4*t*(1-t)*bend;
    return [first[0]+dx*t-dy/length*offset/scale,
      first[1]+dy*t+dx*scale/length*offset];
  });
}

export function diaryFeatures(items: readonly DiaryItem[]) {
  const features = [];
  const connectors = new Set<string>();
  const connect = (index: number, mode: string, first?: Position, last?: Position,
    confidence: ConnectorConfidence = "unknown") => {
    if (!first || !last) return;
    const [a, b] = [first, last].map(p => p.join(","));
    if (a === b) return;
    const key = JSON.stringify([index, mode, a, b, confidence]);
    if (connectors.has(key)) return;
    connectors.add(key);
    features.push({
      type: "Feature", geometry: {
        type: "LineString",
        coordinates: confidence === "routed" ? [first, last] : unknownConnector(first, last),
      },
      properties: { index, mode, confidence },
    });
  };
  let last: Position | undefined;
  let pending: { index: number; mode: string } | undefined;
  let afterMove = false;
  const reach = (index: number, mode: string, point?: Position,
    confidence: ConnectorConfidence = "unknown") => {
    if (!point) return;
    connect(pending?.index ?? index, pending?.mode ?? mode, last, point, pending ? "unknown" : confidence);
    last = point;
    pending = undefined;
  };
  for (const [index, item] of items.entries()) {
    if (item.kind === "gap") {
      // Never infer a stay or a return home from a recording gap.
      pending ??= { index, mode: "unknown" };
      continue;
    }
    if (item.kind === "stay") {
      const point: Position | undefined = item.lat !== null && item.lng !== null
        ? [item.lng, item.lat] : diaryNamedStationPoint(item.address);
      if (point) {
        if (pending || afterMove) reach(index, "unknown", point);
        last = point;
        afterMove = false;
        features.push({ type: "Feature", geometry: { type: "Point", coordinates: point }, properties: { index } });
      }
      continue;
    }
    afterMove = true;
    if (item.roadRoute?.geometry.length && !item.transit?.legs.length) {
      reach(index, item.mode, item.path[0]);
      for (const segment of item.roadRoute.geometry) {
        reach(index, item.mode, segment.coords[0]);
        if (segment.kind === "gap") {
          connect(index, item.mode, segment.coords[0], segment.coords.at(-1));
        } else {
          features.push({
            type: "Feature", geometry: { type: "LineString", coordinates: segment.coords },
            properties: { index, mode: item.mode, confidence: "routed" },
          });
        }
        last = segment.coords.at(-1);
      }
      reach(index, item.mode, item.path.at(-1));
      continue;
    }
    if (item.transit?.legs.length) {
      if (item.mode === "road") reach(index, item.mode, item.path[0]);
      let drewRoute = false;
      let previousLegEnd: string | undefined;
      for (const [legIndex, leg] of item.transit.legs.entries()) {
        const transferFrom = previousLegEnd;
        previousLegEnd = undefined;
        const reachLegStart = (point: Position) => {
          const walkable = last && haversineKm(last, point) <= MAX_WALKABLE_TRANSFER_KM;
          const confidence = transferFrom !== undefined && (transferFrom === leg.from || walkable)
            ? "routed" : "unknown";
          reach(index, "train", point, confidence);
        };
        const geometry = diaryTransitGeometry(leg);
        if (!geometry) {
          const service = diaryTransitService(leg);
          const stations = service ? diaryRailStations(service.id) : [];
          const points = [leg.from, ...leg.via, leg.to].map(name =>
            stations.find(station => station.name === name));
          for (const [i, station] of points.entries()) {
            if (!station) continue;
            const coordinates: Position = [station.lng, station.lat];
            if (i === 0) reachLegStart(coordinates);
            else reach(index, "train", coordinates);
            if (i === points.length - 1) previousLegEnd = leg.to;
            features.push({
              type: "Feature", geometry: { type: "Point", coordinates },
              properties: { index, mode: "train", station: true, confidence: "unknown",
                radius: i === 0 || i === points.length - 1 ? 5 : 2 },
            });
            drewRoute = true;
          }
          continue;
        }
        drewRoute = true;
        reachLegStart(geometry.points[0]!);
        for (const line of geometry.lines) {
          reach(index, "train", line[0], "routed");
          if (line.length >= 2) {
            features.push({
              type: "Feature", geometry: { type: "LineString", coordinates: line },
              properties: { index, mode: "train", confidence: "routed" },
            });
            last = line.at(-1);
          }
        }
        reach(index, "train", geometry.points.at(-1), "routed");
        previousLegEnd = leg.to;
        geometry.points.forEach((coordinates, i, points) => {
          const endpoint = i === 0 || i === points.length - 1;
          const transfer = (i === 0 && legIndex > 0) ||
            (i === points.length - 1 && legIndex < item.transit!.legs.length - 1);
          features.push({
            type: "Feature", geometry: { type: "Point", coordinates },
            properties: { index, mode: "train", station: true, confidence: "routed", radius: endpoint ? (transfer ? 7 : 5) : 2 },
          });
        });
      }
      if (drewRoute) {
        // The tail from the last station to the recorded destination is a road connector.
        if (item.mode === "road") reach(index, "road", item.path.at(-1));
        continue;
      }
    }
    reach(index, item.mode, item.path[0]);
    if (item.path.length >= 2) {
      if (item.mode === "bike" || item.mode === "walk" || item.mode === "road") {
        features.push({
          type: "Feature", geometry: { type: "LineString", coordinates: item.path },
          properties: { index, mode: item.mode, confidence: "routed" },
        });
        last = item.path.at(-1);
      } else {
        reach(index, item.mode, item.path.at(-1));
      }
    } else pending ??= { index, mode: item.mode };
  }
  return { type: "FeatureCollection", features };
}

/* Bottom to top: the dotted unknown legs, the routed legs, the
   stations, the stays. */
export const DIARY_LAYER_ORDER = ["diary-unknown", "diary-routed", "diary-stations", "diary-stays"] as const;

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
        paint: dash ? { "line-dasharray": dash } : {},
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
  const stationOpacity = typeof focus === "number"
    ? ["case", ["==", ["get", "index"], focus], 1, 0.3] : lineOpacity;
  map.setPaintProperty(stations, "circle-opacity", stationOpacity);
  map.setPaintProperty(stations, "circle-stroke-opacity", stationOpacity);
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
  // The footprints always sit above the ghost underlay (record fills,
  // ridden lines, unvisited spots), even when one of those was added
  // after the diary layers: lift them to the top in drawing order.
  if (data) for (const id of DIARY_LAYER_ORDER) if (map.getLayer(id)) map.moveLayer?.(id);
  map.getSource(PATH_SOURCE)?.setData(data ?? diaryFeatures([]));
}

export function fitDiary(map: MapLibreLike, items: readonly DiaryItem[], focus: DiaryFocus) {
  const points = diaryFeatures(items).features.flatMap(feature => {
    if (typeof focus === "number" && feature.properties.index !== focus) return [];
    if (focus === "bike" && feature.properties.mode !== "bike") return [];
    return feature.geometry.type === "Point"
      ? [feature.geometry.coordinates as Position]
      : feature.geometry.coordinates as Position[];
  });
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
