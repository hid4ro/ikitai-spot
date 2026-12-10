import { writeFile } from "node:fs/promises";
import { RIDDEN_LINE_GEOMETRIES } from "../client/src/assets/visited-lines";
import { stationRefById, type ServiceMasterEntry, type StationRef } from "../shared/service-master";
import index from "./data/n02-2025-stations.json";

const lineAliases = new Map([
  ["えちぜん鉄道|三国芦原線", "三国芦原線|えちぜん鉄道"],
]);
const source = "国土数値情報「鉄道データ」N02（2025年度版）";
const generatorVersion = "1";
type Point = [number, number];

export function distance(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h = Math.sin((b[1] - a[1]) * rad / 2) ** 2 +
    Math.cos(a[1] * rad) * Math.cos(b[1] * rad) *
    Math.sin((b[0] - a[0]) * rad / 2) ** 2;
  return 6371008.8 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function connectLine(parts: Point[][]): Point[] {
  const points = new Map<string, Point>();
  const neighbors = new Map<string, Set<string>>();
  for (const part of parts) {
    for (const point of part) {
      const key = point.join(",");
      points.set(key, point);
      if (!neighbors.has(key)) neighbors.set(key, new Set());
    }
    for (let i = 1; i < part.length; i++) {
      const a = part[i - 1].join(",");
      const b = part[i].join(",");
      if (a === b) continue;
      neighbors.get(a)!.add(b);
      neighbors.get(b)!.add(a);
    }
  }
  if ([...neighbors.values()].some((edges) => edges.size > 2)) {
    throw new Error("線形状に枝分かれがあります");
  }
  const ends = [...neighbors].filter(([, edges]) => edges.size === 1);
  if (ends.length === 0 && neighbors.size > 0 &&
      [...neighbors.values()].every((edges) => edges.size === 2)) {
    throw new Error("線形状が環状です");
  }
  if (ends.length !== 2) throw new Error("線形状に切れ目があります");

  const path: Point[] = [];
  let previous: string | undefined;
  let current: string | undefined = ends[0][0];
  while (current !== undefined) {
    path.push(points.get(current)!);
    const next: string | undefined = [...neighbors.get(current)!].find((key) => key !== previous);
    previous = current;
    current = next;
  }
  if (path.length !== neighbors.size) throw new Error("線形状に切れ目があります");
  return path;
}

export function project(station: StationRef, path: Point[]) {
  const point: Point = [station.lng, station.lat];
  const scale = Math.cos(station.lat * Math.PI / 180);
  let nearest = { offset: 0, distance: Infinity };
  let offset = 0;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const dx = (b[0] - a[0]) * scale;
    const dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1,
      ((point[0] - a[0]) * scale * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy),
    ));
    const projection: Point = [a[0] + t * (b[0] - a[0]), a[1] + t * dy];
    const error = distance(point, projection);
    const length = distance(a, b);
    if (error < nearest.distance) nearest = { offset: offset + t * length, distance: error };
    offset += length;
  }
  return nearest;
}

export function pathForLine(key: string): Point[] {
  const shape = RIDDEN_LINE_GEOMETRIES[key]?.geometry;
  if (!shape) throw new Error(`${key} の線形状がありません`);
  return connectLine(shape.type === "LineString" ? [shape.coordinates] : shape.coordinates);
}

type GenerationInput = {
  formalLineKey: string;
  id: string;
  displayName: string;
  ledgerNames: string[];
  fromId: string;
  toId: string;
  note?: string;
};

export function generateService(input: GenerationInput): ServiceMasterEntry {
  const formalLineKey = lineAliases.get(input.formalLineKey) ?? input.formalLineKey;
  const rows = index.filter((station) => station.formalLineKey === formalLineKey);
  if (rows.length === 0) throw new Error(`${formalLineKey}: 駅データなし`);
  const path = pathForLine(formalLineKey);
  const ordered = rows.map(({ id, name, lng, lat }) => {
    const known = stationRefById(id);
    const station = { id, name, lng: known?.lng ?? lng, lat: known?.lat ?? lat };
    return { station, ...project(station, path) };
  }).sort((a, b) => a.offset - b.offset);
  const start = ordered.findIndex(({ station }) => station.id === input.fromId);
  const end = ordered.findIndex(({ station }) => station.id === input.toId);
  if (start < 0 || end < 0 || start === end) throw new Error("両端には路線上の異なる駅IDが必要です");
  const section = ordered.slice(Math.min(start, end), Math.max(start, end) + 1);
  if (start > end) section.reverse();
  const [from, ...stations] = section.map(({ station }) => station);
  const to = stations.pop()!;
  const [formalLineName, operator] = formalLineKey.split("|");
  return {
    id: input.id,
    pathId: input.id,
    displayName: input.displayName,
    ledgerNames: input.ledgerNames,
    operator,
    segments: [{ formalLineName, formalLineKey, from, to }],
    blocks: [{ id: `${input.id}/b1`, from, to, stations }],
    sources: [source],
    verifiedAt: null,
    verificationStatus: "draft",
    note: [`generate-service.ts v${generatorVersion}、N02 2025年度版。`, input.note].filter(Boolean).join(" "),
  };
}

async function main(args: string[]) {
  const [formalLineKey, id, displayName, fromId, toId, ...ledgerNames] = args;
  if (!toId || ledgerNames.length === 0 || args.some((arg) => !arg.trim())) {
    throw new Error("Usage: bun scripts/generate-service.ts <line-key> <id> <display-name> <from-id> <to-id> <ledger-name> [alias ...]");
  }
  const note = formalLineKey === "松戸線|京成電鉄"
    ? "京成津田沼から先の千葉線への直通は対象外。"
    : undefined;
  const entry = generateService({ formalLineKey, id, displayName, fromId, toId, ledgerNames, note });
  const output = `// Generated by scripts/generate-service.ts.\nimport type { ServiceMasterEntry } from "./service-master";\n\nexport const GENERATED_SERVICES: readonly ServiceMasterEntry[] = ${JSON.stringify([entry], null, 2)};\n`;
  await writeFile(new URL("../shared/service-master.generated.ts", import.meta.url), output);
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: Error) => {
    console.error(`要確認: ${error.message}`);
    process.exitCode = 1;
  });
}
