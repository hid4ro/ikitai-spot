import { z } from "zod";
import { diaryNamedStationPoint } from "../shared/diary-rail-master";
import { diaryEntrySchema, diaryTransitSchema, saveDiarySchema } from "../shared/diary";
import { diaryTransitGeometry } from "../client/src/diary-transit";

const transit = diaryTransitSchema.parse({
  version: 1, confidence: "inferred", basis: "geo-time", sources: [],
  legs: [
    { line: "りんかい線", lineId: "rinkai", from: "品川シーサイド", to: "大崎", via: [], confidence: "inferred" },
    { line: "山手線", lineId: "yamanote", from: "大崎", to: "新宿", via: ["渋谷"], confidence: "inferred" },
    { line: "京王線", lineId: "keio", from: "新宿", to: "府中", via: [], confidence: "inferred" },
  ],
});

export function repairDec04(input: unknown) {
  const entry = diaryEntrySchema.parse(input);
  if (entry.date !== "2026-12-04" || entry.status !== "ok") throw new Error("12/4の保存済み日記が必要です");
  const start = Date.parse("2026-12-04T04:15+09:00");
  const end = Date.parse("2026-12-04T06:05+09:00");
  const matching = entry.items.filter(item => item.kind === "move" && item.mode === "train" &&
    Math.floor(Date.parse(item.start) / 60_000) === start / 60_000 &&
    Math.floor(Date.parse(item.end) / 60_000) === end / 60_000);
  const move = matching[0];
  if (matching.length !== 1 || move?.kind !== "move") throw new Error("04:15〜06:05の電車移動を一意に特定できません");
  if (!move.transit && !transit.legs.every(leg => diaryTransitGeometry(leg))) {
    throw new Error("3区間の路線形状が揃いません");
  }

  // Recording gaps may separate the arrival and the first observed stay.
  // Any intervening movement or other stay rules out using this fix as home.
  const arrival = Date.parse(move.end);
  const next = entry.items.filter(item => item.kind !== "gap" && Date.parse(item.start) >= arrival)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))[0];
  const home = next?.kind === "stay" && next.isHome ? move.path.at(-1) : undefined;
  const items = entry.items.map(item => {
    if (item === move) return move.transit ? move : { ...move, transit };
    if (item.kind !== "stay" || (item.lat !== null && item.lng !== null)) return item;
    const point = item.isHome && Date.parse(item.start) >= arrival ? home :
      diaryNamedStationPoint(item.address) ?? diaryNamedStationPoint(item.place);
    return point ? { ...item, lng: point[0], lat: point[1] } : item;
  });
  return saveDiarySchema.parse({ date: entry.date, markdown: entry.markdown, items });
}

const snapshot = z.record(z.string(), z.object({ entry: diaryEntrySchema.nullable() }));
export function auditSavedDiaries(input: unknown) {
  const byDay = snapshot.parse(input);
  return Array.from({ length: 9 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 10, 27 + index)).toISOString().slice(0, 10);
    const row = byDay[date];
    if (!row?.entry) return { date, status: row ? "missing" : "unchecked" };
    if (row.entry.date !== date) throw new Error("取得結果の日付が一致しません");
    const moves = row.entry.items.filter(item => item.kind === "move");
    const stays = row.entry.items.filter(item => item.kind === "stay");
    const twoPoint = moves.filter(move => move.path.length === 2 &&
      !move.transit?.legs.some(leg => diaryTransitGeometry(leg)) &&
      !move.roadRoute?.geometry.some(part => part.kind === "road")).length;
    const locatedStays = stays.filter(stay => stay.lat !== null && stay.lng !== null).length;
    return { date, status: row.entry.status, twoPoint, stays: stays.length, locatedStays,
      legacy: twoPoint > 0 && stays.length > 0 && locatedStays === 0 };
  });
}

if (import.meta.main) {
  const [command, file] = Bun.argv.slice(2);
  if (!file || (command !== "repair" && command !== "audit")) {
    throw new Error("Usage: bun scripts/repair-diary-dec04.ts repair|audit owner-export.json");
  }
  const value = await Bun.file(file).json();
  const result = command === "repair" ? repairDec04(value.entry ?? value) : auditSavedDiaries(value);
  console.log(JSON.stringify(result, null, 2));
}
