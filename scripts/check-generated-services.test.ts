import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import {
  canonicalLedgerName, SERVICE_MASTER, serviceBoardingStationIds,
  serviceFullPathSnapshot, serviceOrderedStations, stationRefById,
  validateRideEndpoints, validateSectionEndpoints, type ServiceMasterEntry,
} from "../shared/service-master";
import { GENERATED_SERVICES } from "../shared/service-master.generated";
import { connectLine, distance, generateService, pathForLine, project } from "./generate-service";
import index from "./data/n02-2025-stations.json";

const [draft] = GENERATED_SERVICES;
const [segment] = draft.segments;
const [block] = draft.blocks;
const stations = [block.from, ...(block.stations ?? []), block.to];
const existing = SERVICE_MASTER.map(({ id }) => id);
const stationNames = (items: typeof stations) => items.map(({ name }) => name.replaceAll("ケ", "ヶ"));

// 京成電鉄「停車駅ご案内」2025年4月1日現在、KS88〜KS66・KS26。
// https://www.keisei.co.jp/keisei/tetudou/railmap/railmap.php
const operatorOrder = "松戸 上本郷 松戸新田 みのり台 八柱 常盤平 五香 元山 くぬぎ山 北初富 新鎌ヶ谷 初富 鎌ヶ谷大仏 二和向台 三咲 滝不動 高根公団 高根木戸 北習志野 習志野 薬園台 前原 新津田沼 京成津田沼".split(" ");

test("the draft reproduces from N02 and matches the operator's 24 stations in order", () => {
  expect(GENERATED_SERVICES).toHaveLength(1);
  expect(draft.segments).toHaveLength(1);
  expect(draft.blocks).toHaveLength(1);
  expect([draft.verificationStatus, draft.verifiedAt]).toEqual(["draft", null]);
  expect(generateService({
    formalLineKey: segment.formalLineKey,
    id: draft.id,
    displayName: "京成松戸線",
    ledgerNames: ["京成松戸線", "新京成線"],
    fromId: "003136",
    toId: "003747",
    note: "京成津田沼から先の千葉線への直通は対象外。",
  })).toEqual(draft);
  expect(stationNames(stations)).toEqual(operatorOrder);
});

test("the draft has unique identifiers and all coordinates come from N02 or the current dictionary", () => {
  expect(existing).not.toContain(draft.id);
  expect(SERVICE_MASTER.map(({ pathId }) => pathId)).not.toContain(draft.pathId);
  const names = new Set(SERVICE_MASTER.flatMap(({ ledgerNames }) => ledgerNames));
  const canonical = new Set([...names].map(canonicalLedgerName));
  expect(new Set(draft.ledgerNames.map(canonicalLedgerName)).size).toBe(draft.ledgerNames.length);
  for (const name of draft.ledgerNames) {
    expect(names.has(name)).toBe(false);
    expect(canonical.has(canonicalLedgerName(name))).toBe(false);
  }
  for (const station of stations) {
    const row = index.find(({ id, formalLineKey }) => id === station.id && formalLineKey === segment.formalLineKey);
    expect(row).toBeDefined();
    const source = stationRefById(station.id) ?? row!;
    expect([station.lng, station.lat]).toEqual([source.lng, source.lat]);
  }
  const transferKeys = index.filter(({ id }) => id === "003146").map(({ formalLineKey }) => formalLineKey);
  expect(transferKeys).toContain("北総線|北総鉄道");
  expect(transferKeys).toContain("野田線|東武鉄道");
  expect(stations.map(({ id }) => id)).not.toContain("003106");
});

test("all stations project in order within 300 m and the pilot segment ratio is in range", () => {
  const path = pathForLine(segment.formalLineKey);
  const positions = stations.map((station) => project(station, path));
  const sign = Math.sign(positions.at(-1)!.offset - positions[0].offset);
  for (const [i, position] of positions.entries()) {
    expect(position.distance).toBeLessThanOrEqual(300);
    if (i === 0) continue;
    const gap = sign * (position.offset - positions[i - 1].offset);
    expect(gap).toBeGreaterThanOrEqual(300);
    expect(gap).toBeLessThanOrEqual(10000);
  }
  const [from, to] = ["003146", "003105"].map((id) => stations.find((station) => station.id === id)!);
  const straight = distance([from.lng, from.lat], [to.lng, to.lat]);
  const route = Math.abs(project(from, path).offset - project(to, path).offset);
  expect(route / straight).toBeGreaterThanOrEqual(1);
  expect(route / straight).toBeLessThanOrEqual(1.6);
});

test("the pilot segment resolves in memory and existing candidates and snapshots stay byte-identical", () => {
  const fingerprint = () => createHash("sha256").update(JSON.stringify(existing.map((id) => [
    id, [...serviceBoardingStationIds(id)], serviceOrderedStations(id),
    serviceFullPathSnapshot(id, "2026-11-27"),
  ]))).digest("hex");
  expect(fingerprint()).toBe("603c70430da3933e27f043b6c69a7b9fcef0b64a82f92d097ec9aa689f3114cd");
  const master = SERVICE_MASTER as ServiceMasterEntry[];
  master.push(draft);
  try {
    expect(validateSectionEndpoints(draft.id, "003146", "003105")).toBeNull();
    expect(validateRideEndpoints(draft.id, "003146", "003105")).toBeNull();
    expect(fingerprint()).toBe("603c70430da3933e27f043b6c69a7b9fcef0b64a82f92d097ec9aa689f3114cd");
  } finally {
    master.pop();
  }
});

test("line gaps, branches and loops require review", () => {
  expect(() => connectLine([[[0, 0], [1, 0]], [[2, 0], [3, 0]]])).toThrow("切れ目");
  expect(() => connectLine([[[0, 0], [1, 0], [2, 0]], [[1, 0], [1, 1]]])).toThrow("枝分かれ");
  expect(() => connectLine([[[0, 0], [1, 0], [1, 1], [0, 0]]])).toThrow("環状");
});

test("the reversed Echizen key reads canonical stations and unknown lines report missing data", () => {
  const input = {
    formalLineKey: "えちぜん鉄道|三国芦原線", id: "probe", displayName: "三国芦原線",
    ledgerNames: ["三国芦原線"], fromId: "", toId: "",
  };
  // This geometry has a gap. The alias must get past the missing-station check.
  expect(() => generateService(input)).toThrow("切れ目");
  expect(() => generateService({ ...input, formalLineKey: "不明|不明" })).toThrow("駅データなし");
});
