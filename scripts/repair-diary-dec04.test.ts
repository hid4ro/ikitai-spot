import { expect, test } from "bun:test";
import { diaryEntrySchema } from "../shared/diary";
import { diaryFeatures } from "../client/src/diary-map";
import { auditSavedDiaries, repairDec04 } from "./repair-diary-dec04";

test("12/4 repair preserves fixes, draws three rail legs, and only locates supported stays", () => {
  const date = "2026-12-04";
  const jst = (clock: string) => date + "T" + clock + ":00+09:00";
  const entry = diaryEntrySchema.parse({
    date, markdown: "- 04:15〜06:05 移動: 勤務先 → 自宅", status: "ok",
    generatedAt: null, coverage: null, digest: null, firsts: [],
    items: [
      { kind: "move", start: jst("04:15"), end: jst("06:05"), mode: "train", modeSource: "rail",
        path: [[139.74, 35.60], [139.48, 35.67]], distanceKm: 28.4 },
      { kind: "gap", start: jst("04:38"), end: jst("05:39") },
      { kind: "stay", start: jst("07:00"), end: jst("08:00"), place: "自宅", address: "", municipality: "",
        isHome: true, lat: null, lng: null },
      { kind: "stay", start: jst("09:00"), end: jst("10:00"), place: "不明", address: "", municipality: "",
        isHome: false, lat: null, lng: null },
    ],
  });
  const repair = repairDec04(entry);
  expect(repair.items?.[0]).toMatchObject({ path: [[139.74, 35.60], [139.48, 35.67]], transit: {
    legs: [{ lineId: "rinkai" }, { lineId: "yamanote" }, { lineId: "keio" }],
  } });
  expect(repair.items?.[2]).toMatchObject({ lat: 35.67, lng: 139.48 });
  expect(repair.items?.[3]).toMatchObject({ lat: null, lng: null });
  expect(diaryFeatures(repair.items ?? []).features.some(feature =>
    feature.geometry.type === "LineString" && feature.properties.confidence === "routed")).toBe(true);
  expect(auditSavedDiaries({ [date]: { entry } }).find(row => row.date === date)).toMatchObject({
    legacy: true, twoPoint: 1, stays: 2, locatedStays: 0,
  });
});
