import { RIDDEN_LINE_GEOMETRIES } from "../client/src/assets/visited-lines";
import { buildLineGraph, getLineGraph, graphSectionLegs, projectOnGraph, type LineGeometryMap, type LngLat } from "../client/src/line-geometry";

export function projectSection(key: string, a: LngLat, b: LngLat, assets: LineGeometryMap = RIDDEN_LINE_GEOMETRIES) {
  if (!Object.hasOwn(assets,key)) return;
  const graph = assets === RIDDEN_LINE_GEOMETRIES ? getLineGraph(key,assets) : buildLineGraph(key,assets[key]!.geometry);
  if (!graph) return;
  const section = graphSectionLegs(graph,a,b);
  if (!section || section.maxProjM > 300 || !section.lengthKm) return;
  const fromPoint = projectOnGraph(graph,a)!.point, toPoint = projectOnGraph(graph,b)!.point;
  const lines = section.legs.map(l => l.reversed ? [...l.coords].reverse() : l.coords);
  return {fromPoint,toPoint,lines,km:section.lengthKm};
}
