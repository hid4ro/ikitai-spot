import { diaryTransitService, type TransitLeg } from "../../shared/diary";
import { serviceIsLoop } from "../../shared/service-master";
import { diaryRailStations } from "../../shared/diary-rail-master";
import { RIDDEN_LINE_GEOMETRIES } from "./assets/visited-lines";
import { buildServicePath, clipServicePath, type LngLat, type ServicePath } from "./line-geometry";

const paths = new Map<string, ServicePath>();

export function diaryTransitLineColor(leg: TransitLeg) {
  const service = diaryTransitService(leg);
  const key = service?.paintColorKey ?? service?.segments[0]?.formalLineKey;
  return key ? RIDDEN_LINE_GEOMETRIES[key]?.color : undefined;
}

export function diaryTransitGeometry(leg: TransitLeg) {
  if (leg.confidence === "unknown") return;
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
  if ((!forward && !reverse) || (loop && forward && reverse)) return;
  let full = paths.get(service.id);
  if (!full) {
    full = buildServicePath(service, RIDDEN_LINE_GEOMETRIES);
    paths.set(service.id, full);
  }
  const clipped = clipServicePath(full, from, to, loop ? (forward ? "outer" : "inner") : undefined);
  if (!clipped || clipped.approximate) return;

  const lines = clipped.legs.map((part) => part.reversed ? [...part.coords].reverse() : part.coords);
  const directed = !loop && reverse ? lines.reverse().map((line) => [...line].reverse()) : lines;
  const points: LngLat[] = selected.map((index) => [stations[index]!.lng, stations[index]!.lat]);
  return { serviceId: service.id, lines: directed, points };
}
