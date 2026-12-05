import { expect, test } from "bun:test";
import { diaryEntrySchema, type DiaryItem } from "../../shared/diary";
import { diaryFeatures } from "./diary-map";
import { diaryItems, diaryTime, touringSummary } from "./diary-view";
import { variantPaintOps } from "./map-variant";

const jst = (clock: string) => "2026-01-10T" + clock + ":00+09:00";
const stay = (start: string, end: string, place: string): DiaryItem => ({
  kind: "stay", start: jst(start), end: jst(end), address: place,
  place, municipality: place, isHome: false, lat: 35, lng: 139,
});
const ride = (start: string, end: string, from: string, to: string, distanceKm: number, reverse = false): DiaryItem => ({
  kind: "move", start: jst(start), end: jst(end), mode: "bike", modeSource: "estimate",
  distanceKm, fromMunicipality: from, toMunicipality: to,
  path: reverse ? [[139.2, 35], [139.1, 35], [139, 35]] : [[139, 35], [139.1, 35], [139.2, 35]],
});

test("touring totals use the bike segments and the stays between them", () => {
  const items: DiaryItem[] = [
    stay("08:00", "09:00", "出発市"),
    ride("09:00", "09:45", "出発市", "目的市", 21.4),
    stay("09:45", "10:00", "途中市"),
    { kind: "gap", start: jst("10:00"), end: jst("10:30") },
    { kind: "move", start: jst("10:30"), end: jst("10:40"), path: [], distanceKm: 0.5, mode: "walk", modeSource: "speed" },
    stay("10:40", "11:40", "目的市"),
    ride("11:40", "12:25", "目的市", "出発市", 20.6, true),
  ];
  expect(touringSummary(items)).toEqual({
    route: ["出発市", "目的市", "出発市"], minutes: 90, distance: 42, stops: 2, estimated: true,
  });
  expect(touringSummary(items.filter((item) => item.kind !== "move" || item.mode !== "bike"))).toBeNull();
  const lines = diaryFeatures(items).features.filter((feature) => feature.geometry.type === "LineString");
  expect(lines.map(({ properties }) => properties.returning)).toEqual([false, false, true, true]);
  expect(diaryTime("2026-01-11T01:40:00+09:00", "2026-01-10")).toBe("翌1:40");
});

test("diary layer switching hides and restores the other overlays", () => {
  const visibility = (variant: "diary" | "spots" | "municipalities") =>
    variantPaintOps(variant).layout.find(({ layer }) => layer === "visited-areas-fill")?.value;
  expect(visibility("diary")).toBe("none");
  expect(visibility("spots")).toBe("visible");
  expect(visibility("municipalities")).toBe("visible");
});

test("a Markdown-only diary preserves its timeline and hides address annotations", () => {
  const date = "2026-01-10";
  const markdown = [
    "# 自動日記 " + date,
    "## 時系列",
    "- 04:00〜05:00 架空市みどり町。端末の返した住所欄は座標と一致するため採用に滞在",
    "- 05:00〜05:30 移動: 架空市みどり町 → ひかり町（約2.5km、30分）",
    "- 05:30〜06:00 記録なし（位置が取得できなかった時間帯）",
    "- 翌01:40〜翌02:00 ひかり町に滞在",
    "## 台帳の記録",
  ].join("\n");
  const entry = diaryEntrySchema.parse({ date, generatedAt: null, status: "ok",
    coverage: null, markdown, digest: null, firsts: [], items: [] });
  const items = diaryItems(entry);
  expect(items.map((item) => item.kind)).toEqual(["stay", "move", "gap", "stay"]);
  expect(items[0]).toMatchObject({ place: "架空市みどり町" });
  expect(items[3]?.start).toBe("2026-01-10T16:40:00.000Z");
  expect(entry.markdown).toBe(markdown);
});
