import { diaryModes, diaryTransitService, type DiaryItem } from "../../shared/diary";
import { diaryNamedStationPoint, diaryRailStations } from "../../shared/diary-rail-master";
import { diaryTransitGeometry } from "./diary-transit";
import type { MapLibreLike } from "./map-helpers.mjs";

export type DiaryFocus = "bike" | number | null;
type Position = [number, number];

const PATH_SOURCE = "diary-path";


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
  const connect = (index: number, mode: string, first?: Position, last?: Position) => {
    if (!first || !last) return;
    const [a, b] = [first, last].map(p => p.join(","));
    if (a === b) return;
    const key = JSON.stringify([index, mode, a, b]);
    if (connectors.has(key)) return;
    connectors.add(key);
    features.push({
      type: "Feature", geometry: { type: "LineString", coordinates: unknownConnector(first, last) },
      properties: { index, mode, confidence: "unknown" },
    });
  };
  let last: Position | undefined;
  let pending: { index: number; mode: string } | undefined;
  let afterMove = false;
  const reach = (index: number, mode: string, point?: Position) => {
    if (!point) return;
    connect(pending?.index ?? index, pending?.mode ?? mode, last, point);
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
      for (const [legIndex, leg] of (item.transit?.legs ?? []).entries()) {
        const geometry = diaryTransitGeometry(leg);
        if (!geometry) {
          const service = diaryTransitService(leg);
          const stations = service ? diaryRailStations(service.id) : [];
          const points = [leg.from, ...leg.via, leg.to].map(name =>
            stations.find(station => station.name === name));
          for (const [i, station] of points.entries()) {
            if (!station) continue;
            const coordinates: Position = [station.lng, station.lat];
            reach(index, "train", coordinates);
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
        reach(index, item.mode, geometry.points[0]);
        for (const line of geometry.lines) {
          reach(index, item.mode, line[0]);
          if (line.length >= 2) {
            features.push({
              type: "Feature", geometry: { type: "LineString", coordinates: line },
              properties: { index, mode: "train", confidence: "routed" },
            });
            last = line.at(-1);
          }
        }
        reach(index, item.mode, geometry.points.at(-1));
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
        if (item.mode === "road") reach(index, item.mode, item.path.at(-1));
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
  map.getSource(PATH_SOURCE)?.setData(data ?? diaryFeatures([]));
}

export function fitDiary(
  map: MapLibreLike, items: readonly DiaryItem[], focus: DiaryFocus, bottomPadding: number,
  pane?: { clientWidth: number; clientHeight: number },
) {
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
  const side = Math.min(48, Math.floor((pane?.clientWidth ?? 240) / 5));
  const verticalLimit = Math.floor((pane?.clientHeight ?? 320) * 0.3);
  map.stop?.();
  map.fitBounds([[west, south], [east, north]], {
    padding: { left: side, right: side, top: Math.min(48, verticalLimit), bottom: Math.min(bottomPadding, verticalLimit) },
    duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 600,
    maxZoom: 15,
  });
}
