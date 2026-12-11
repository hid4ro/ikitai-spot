import { projectSection } from "../../shared/rail-projection";
import { diaryTransitService, type TransitLeg } from "../../shared/diary";
import { serviceIsLoop } from "../../shared/service-master";
import { diaryRailStations } from "../../shared/diary-rail-master";
import { RIDDEN_LINE_GEOMETRIES } from "./assets/visited-lines";
import { buildServicePath, clipServicePath, type LngLat, type ServicePath } from "./line-geometry";

const paths = new Map<string, ServicePath>();

function drawnLength(lines: LngLat[][]) {
  let length = 0;
  for (const part of lines) {
    for (let i = 1; i < part.length; i++) {
      const previous = part[i - 1]!;
      const point = part[i]!;
      length += Math.hypot((point[0] - previous[0]) * Math.cos(point[1] * Math.PI / 180),
        point[1] - previous[1]);
    }
  }
  return length;
}

export function diaryTransitLineColor(leg: TransitLeg) {
  const service = diaryTransitService(leg);
  const key = leg.offMaster?.lineKey ?? service?.paintColorKey ?? service?.segments[0]?.formalLineKey;
  return key ? RIDDEN_LINE_GEOMETRIES[key]?.color : undefined;
}

export function diaryTransitGeometry(leg: TransitLeg) {
  if (leg.confidence === "unknown") return;
  if (leg.offMaster) {
    const {lineKey,fromPoint,toPoint}=leg.offMaster;
    const section=projectSection(lineKey,fromPoint,toPoint);
    if (!section) return;
    return {serviceId:leg.lineId ?? lineKey,lines:section.lines,points:[section.fromPoint,section.toPoint]};
  }
  const service = diaryTransitService(leg);
  if (!service) return;
  const ordered = diaryRailStations(service.id);
  const loop = serviceIsLoop(service.id);
  const stations = loop ? ordered.slice(0, -1) : ordered;
  const selected = [leg.from, ...leg.via, leg.to].map((name) => stations.findIndex((station) => station.name === name));
  if (selected.some((index) => index < 0)) return;

  const from = stations[selected[0]!]!;
  const to = stations[selected.at(-1)!]!;
  const fits = (step: number) => {
    const start = selected[0]!;
    const positions = selected.map((index) => (index - start) * step)
      .map((index) => loop ? (index + stations.length) % stations.length : index);
    return positions.every((index, i) => i === 0 || index > positions[i - 1]!);
  };
  const forward = fits(1);
  const reverse = fits(-1);
  if (!forward && !reverse) return;
  let full = paths.get(service.id);
  if (!full) {
    full = buildServicePath(service, RIDDEN_LINE_GEOMETRIES);
    paths.set(service.id, full);
  }
  const directions = loop
    ? [forward ? "outer" as const : null, reverse ? "inner" as const : null]
    : [undefined];
  const lines = directions.flatMap(direction => {
    if (direction === null) return [];
    const candidate = clipServicePath(full, from, to, direction);
    if (!candidate || candidate.approximate) return [];
    // This Japanese rail asset can contain missing latitudes encoded as 0.
    // Keep the surrounding legs; the map bridges the missing geometry.
    const parts = candidate.legs.map(part => {
      const coords = part.coords.filter(point => point[1] !== 0);
      return part.reversed ? coords.reverse() : coords;
    }).filter(part => part.length > 0);
    return parts.some(part => part.length > 1) ? [parts] : [];
  }).sort((a, b) => drawnLength(a) - drawnLength(b))[0];
  if (!lines) return;
  const directed = !loop && reverse ? [...lines].reverse().map((line) => [...line].reverse()) : lines;
  const points: LngLat[] = selected.map((index) => [stations[index]!.lng, stations[index]!.lat]);
  return { serviceId: service.id, lines: directed, points };
}
