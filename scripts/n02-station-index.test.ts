import { describe, expect, test } from "bun:test";
import { SERVICE_MASTER } from "../shared/service-master";
import stations from "./data/n02-2025-stations.json";

// Key the exceptions by the exact dictionary occurrence so that a new variant
// of an existing ID still fails, including a third coordinate for 船橋.
const coordinateExceptions = new Map([
  ["003006:139.64717:35.84559", {
    lng: 139.6474, lat: 35.84573,
    reason: "武蔵浦和: 全地物を等重みで平均すると辞書との差は25.9m。辞書値の算出方法は未特定。",
  }],
  ["003589:139.98437:35.7021", {
    lng: 139.98422, lat: 35.70195,
    reason: "船橋: 野田線側の辞書値は手で足した時に乗った路線（野田線）の地物だけで平均した値と一致（21.5m差）。総武線側の辞書値は全地物平均と一致。",
  }],
  ["002984:139.97046:35.86198", {
    lng: 139.97074, lat: 35.86209,
    reason: "柏: 辞書値は手で足した時に乗った路線（野田線）の地物だけで平均した値と一致し、全地物平均とは28.0m差。",
  }],
  ["002785:139.75238:35.98", {
    lng: 139.75259, lat: 35.98003,
    reason: "春日部: 辞書値は手で足した時に乗った路線（野田線）の地物だけで平均した値と一致し、全地物平均とは19.2m差。",
  }],
]);

const masterRefs = SERVICE_MASTER.flatMap(({ segments, blocks }) => [
  ...segments.flatMap(({ from, to, via }) => [from, to, ...(via ?? [])]),
  ...blocks.flatMap(({ from, to, stations }) => [from, to, ...(stations ?? [])]),
]);
const keyFor = ({ id, lng, lat }: (typeof masterRefs)[number]) => `${id}:${lng}:${lat}`;
const samples = [...new Map(masterRefs.map((station) => [keyFor(station), station])).values()];

describe("N02 2025 station index", () => {
  test.each(samples.map((station) => {
    const exception = coordinateExceptions.get(keyFor(station));
    return [`${station.id} ${station.name}`, exception?.reason ?? "辞書と一致", station] as const;
  }))("%s — %s", (_label, _reason, expected) => {
    const rows = stations.filter(({ id }) => id === expected.id);
    // Official N02 writes 笹塚 while the master writes 笹塚.
    const n02Name = expected.id === "003806" ? "笹塚" : expected.name;
    expect(rows.some(({ name }) => name === n02Name)).toBe(true);
    const known = coordinateExceptions.get(keyFor(expected));
    for (const { id, lng, lat } of rows) {
      expect({ id, lng, lat }).toEqual({
        id: expected.id,
        lng: known?.lng ?? expected.lng,
        lat: known?.lat ?? expected.lat,
      });
    }
  });

  test("all known coordinate exceptions still refer to the master", () => {
    const sampleKeys = new Set(samples.map(keyFor));
    expect([...coordinateExceptions.keys()].filter((key) => !sampleKeys.has(key))).toEqual([]);
  });

  test("transfer rows include the same station group on JR and other operators", () => {
    const linesFor = (id: string) =>
      stations.filter((station) => station.id === id).map((station) => station.formalLineKey);

    expect(linesFor("003700")).toContain("山手線|東日本旅客鉄道");
    expect(linesFor("003700")).toContain("京王線|京王電鉄");
    expect(linesFor("003187")).toContain("武蔵野線|東日本旅客鉄道");
    expect(linesFor("003187")).toContain("北総線|北総鉄道");
  });
});
