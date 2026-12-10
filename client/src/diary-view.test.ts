import { expect, test } from "bun:test";
import { diaryEntrySchema, saveDiarySchema, type DiaryItem, type DiaryMove, type TransitLeg } from "../../shared/diary";
import { diaryFeatures } from "./diary-map";
import { diaryTransitGeometry } from "./diary-transit";
import { haversineKm, type LngLat } from "./line-geometry";
import { diaryRailStations } from "../../shared/diary-rail-master";
import { diaryItems, diaryTime, touringSummary } from "./diary-view";
import { variantPaintOps } from "./map-variant";

const jst = (clock: string) => "2026-01-10T" + clock + ":00+09:00";
const stay = (start: string, end: string, place: string): DiaryItem => ({
  kind: "stay", start: jst(start), end: jst(end), address: place,
  place, municipality: place, isHome: false, lat: 35, lng: 139,
});
const ride = (start: string, end: string, from: string, to: string, distanceKm: number, reverse = false): DiaryMove => ({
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
  expect(lines.filter(line => line.properties.confidence === "routed").map(line => line.geometry.coordinates))
    .toEqual([ride("09:00", "09:45", "", "", 1).path, ride("11:40", "12:25", "", "", 1, true).path]);
  expect(diaryTime("2026-01-11T01:40:00+09:00", "2026-01-10")).toBe("翌1:40");
});

test("diary layer switching hides and restores the other overlays", () => {
  const visibility = (variant: "diary" | "spots" | "municipalities", layer: string) =>
    variantPaintOps(variant).layout.find(op => op.layer === layer && op.name === "visibility")?.value;
  // The 日記 tab keeps the visited fill as a faint underlay (2026-12-09).
  expect(visibility("diary", "visited-areas-fill")).toBe("visible");
  expect(visibility("spots", "visited-areas-fill")).toBe("visible");
  expect(visibility("municipalities", "visited-areas-fill")).toBe("visible");
  expect(visibility("diary", "visited-areas-outline")).toBe("visible");
  expect(visibility("municipalities", "visited-areas-outline")).toBe("visible");
  expect(visibility("spots", "visited-areas-outline")).toBe("visible");
  for (const variant of ["diary", "municipalities", "spots", "lines"] as const) {
    const { layout, paint } = variantPaintOps(variant);
    expect(layout.filter(op => op.layer === "unvisited-areas-outline" && op.name === "visibility"))
      .toEqual([{ layer: "unvisited-areas-outline", name: "visibility", value: "visible" }]);
    expect(paint.filter(op => op.layer === "unvisited-areas-outline")).toEqual([]);
  }
  const outlineOpacity = (variant: "diary" | "municipalities") =>
    variantPaintOps(variant).paint.find(op => op.layer === "visited-areas-outline" && op.name === "line-opacity")?.value;
  expect(outlineOpacity("diary")).toEqual(outlineOpacity("municipalities"));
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

test("confirmed and inferred rail use the same presentation, with joined geometry", () => {
  const outward = {
    ...ride("08:00", "09:00", "", "", 19),
    kind: "move" as const, mode: "train" as const, modeSource: "rail" as const,
    transit: {
      legs: [{ line: "京王線", lineId: "keio", from: "新宿", to: "府中",
        via: ["調布"], confidence: "confirmed" as const }],
      confidence: "confirmed" as const, basis: "ledger" as const, version: 1 as const,
      sources: [{ kind: "ledger" as const, at: jst("08:00") }],
    },
  };
  const back = { ...outward, start: jst("11:00"), end: jst("12:00"),
    transit: { ...outward.transit, confidence: "inferred" as const, basis: "geo-time" as const,
      sources: [], legs: [{ ...outward.transit.legs[0]!, from: "府中", to: "新宿", confidence: "inferred" as const }] } };
  const day = { date: "2026-01-10", status: "ok", markdown: "fixture", items: [outward, back] };
  expect(saveDiarySchema.safeParse(day).success).toBe(true);
  expect(JSON.stringify(saveDiarySchema.parse(day))).toContain('"confidence":"inferred"');
  const parsed = saveDiarySchema.parse({ ...day, items: [{
    ...outward, transit: { ...outward.transit, sources: [{
      ...outward.transit.sources[0]!, excerpt: "private fixture",
    }] },
  }] });
  expect(JSON.stringify(parsed)).not.toContain("private fixture");
  const forged = { ...outward, transit: { ...outward.transit, legs: [
    { ...outward.transit.legs[0]!, to: "マスターにない駅" },
  ] } };
  expect(saveDiarySchema.safeParse({ ...day, items: [forged] }).success).toBe(false);
  const lines = diaryFeatures([outward, back]).features.filter((feature) => feature.geometry.type === "LineString");
  expect(lines.some((line) => line.properties.confidence === "routed" && line.geometry.coordinates.length > 2)).toBe(true);
  expect(lines.some((line) => line.properties.confidence === "routed" && line.properties.index === 1)).toBe(true);
  const unknown = diaryFeatures([{ ...outward, transit: undefined }]).features[0];
  expect(unknown?.properties.confidence).toBe("unknown");
  const connector = unknown?.geometry.coordinates;
  expect(connector).toHaveLength(17);
  expect(connector?.[0]).toEqual(outward.path[0]);
  expect(connector?.at(-1)).toEqual(outward.path.at(-1));
  expect((connector?.[8] as [number, number] | undefined)?.[1]).not.toBe(outward.path[0]?.[1]);
  expect(diaryFeatures([outward, { kind: "gap", start: jst("08:10"), end: jst("08:20") }])
    .features.some(feature => feature.properties.confidence === "routed")).toBe(true);
});

test("diary-only station additions retain route order and validate against the diary schema", async () => {
  const {diaryRailStations}=await import("../../shared/diary-rail-master");
  const {serviceOrderedStations}=await import("../../shared/service-master");
  expect(diaryRailStations("yamanote").map(s=>s.name).slice(0,9))
    .toEqual(["品川","大崎","五反田","目黒","恵比寿","渋谷","原宿","新宿","池袋"]);
  expect(diaryRailStations("rinkai").map(s=>s.name)).toContain("東京テレポート");
  expect(diaryRailStations("diary-keikyu-main").map(s=>s.name))
    .toEqual(["品川","北品川","新馬場","青物横丁"]);
  expect(serviceOrderedStations("yamanote").some(s=>s.name==="原宿")).toBe(false);
  expect(saveDiarySchema.safeParse({date:"2026-01-10",markdown:"fixture",items:[
    {...ride("08:00","08:20","","",2),mode:"train",transit:{
      version:1,confidence:"inferred",basis:"geo-time",sources:[],
      legs:[{line:"京急本線",lineId:"diary-keikyu-main",from:"品川",to:"新馬場",via:["北品川"],confidence:"inferred"}],
    }},
  ]}).success).toBe(true);
});

test("road shapes join observed endpoints and offline links remain dotted", () => {
  const move: DiaryMove = {
    ...ride("09:00", "09:45", "出発市", "目的市", 10), mode: "road",
    roadRoute: { basis: { road: 2, gap: 0, snapped: 4, dropped: 0 }, geometry: [
      { kind: "road", coords: [[139.001, 35], [139.03, 35.01], [139.08, 35]] },
      { kind: "road", coords: [[139.09, 35], [139.14, 35.01], [139.199, 35]] },
    ] },
  };
  const lines = diaryFeatures([move]).features.filter(feature => feature.geometry.type === "LineString");
  expect(lines.map(line => line.properties.confidence)).toEqual(["unknown", "routed", "unknown", "routed", "unknown"]);
  for (let i = 1; i < lines.length; i++) {
    expect(lines[i - 1]!.geometry.coordinates.at(-1)).toEqual(lines[i]!.geometry.coordinates[0]);
  }
});

test("road observations retain closed loops and connector directions", () => {
  const bike = { ...ride("09:00", "09:45", "", "", 10), path: [[139, 35], [139.1, 35.1], [139, 35]] } satisfies DiaryMove;
  const loop = diaryFeatures([bike]).features[0];
  expect(loop?.geometry.coordinates).toEqual(bike.path);
  const train = { ...bike, mode: "train", path: [[139, 35], [139.1, 35]] } satisfies DiaryMove;
  const reverse = { ...train, start: jst("10:00"), end: jst("10:20"), path: [...train.path].reverse() };
  const connectors = diaryFeatures([train, reverse]).features;
  expect(connectors.map(feature => feature.properties.index)).toEqual([0, 1]);
});

test("Hokuso station order and shape work in both directions", () => {
  const names = diaryRailStations("hokuso").map(station => station.name);
  expect(names.slice(names.indexOf("東松戸"), names.indexOf("印西牧の原") + 1)).toEqual([
    "東松戸", "松飛台", "大町", "新鎌ヶ谷", "西白井", "白井", "小室", "千葉ニュータウン中央", "印西牧の原",
  ]);
  const outward = { line: "北総線", lineId: "hokuso", from: "東松戸", to: "西白井",
    via: ["松飛台", "大町", "新鎌ヶ谷"], confidence: "inferred" } as const;
  const forward = diaryTransitGeometry({ ...outward, via: [...outward.via] })!;
  const reverse = diaryTransitGeometry({ ...outward, from: outward.to, to: outward.from, via: [...outward.via].reverse() })!;
  expect(forward.lines.flat().length).toBeGreaterThan(5);
  expect(reverse.lines.flat()).toEqual([...forward.lines.flat()].reverse());
});

test("an unspecified Yamanote leg takes the shorter drawable arc", () => {
  const leg = { line: "山手線", lineId: "yamanote", from: "大崎", to: "新宿", confidence: "inferred" } as const;
  const automatic = diaryTransitGeometry({ ...leg, via: [] })!;
  const west = diaryTransitGeometry({ ...leg, via: ["渋谷"] })!;
  expect(automatic.lines).toEqual(west.lines);
});

test("unavailable rail geometry marks via stations and joins a mixed move to its final fix", () => {
  const move = { ...ride("09:00", "09:45", "", "", 10), mode: "road",
    transit: { version: 1, confidence: "unknown", basis: "none", sources: [], legs: [
      { line: "北総線", lineId: "hokuso", from: "東松戸", to: "西白井", via: ["松飛台", "大町"], confidence: "unknown" },
    ] } } satisfies DiaryMove;
  const features = diaryFeatures([move]).features;
  expect(features.filter(feature => feature.properties.station)).toHaveLength(4);
  const lines = features.filter(feature => feature.geometry.type === "LineString");
  expect(lines).toHaveLength(5);
  expect(lines.map(line => line.properties.mode)).toEqual(["train", "train", "train", "train", "road"]);
  expect(lines.map(line => line.properties.confidence)).toEqual(Array(5).fill("unknown"));
  expect(lines.at(-1)?.geometry.coordinates.at(-1)).toEqual(move.path.at(-1));
});


const chuoLeg = (from: string, to: string): TransitLeg => ({
  line: "JR中央線（快速）", lineId: "jr-chuo-rapid", from, to, via: [], confidence: "inferred",
});

test.each([["新宿", "立川"], ["立川", "国分寺"]])("diary draws the Chuo rapid shape from %s to %s", (from, to) => {
  const geometry = diaryTransitGeometry(chuoLeg(from, to));
  expect(geometry?.lines.flat().length ?? 0).toBeGreaterThan(2);
});

test("Nov 27 rail corridors stay solid and the long Kokubunji transfer stays dotted", () => {
  const move = (legs: TransitLeg[]): DiaryMove => ({
    kind: "move", start: "2026-11-27T08:00:00+09:00", end: "2026-11-27T09:00:00+09:00",
    mode: "train", modeSource: "rail", distanceKm: 0, path: [],
    transit: { version: 1, confidence: "inferred", basis: "geo-time", sources: [], legs },
  });
  const yamanote: TransitLeg = {
    line: "山手線", lineId: "yamanote", from: "渋谷", to: "新宿", via: ["原宿"], confidence: "inferred",
  };
  const musashino: TransitLeg = {
    line: "JR武蔵野線", lineId: "jr-musashino", from: "北府中", to: "東松戸", via: [], confidence: "inferred",
  };
  const lines = diaryFeatures([
    move([yamanote, chuoLeg("新宿", "立川")]),
    move([chuoLeg("立川", "国分寺"), musashino]),
  ]).features.filter(feature => feature.geometry.type === "LineString");
  const dotted = lines.filter(line => line.properties.confidence === "unknown");

  const parts = diaryTransitGeometry(yamanote)!.lines;
  const seams = parts.slice(1).map((part, i) => [parts[i]!.at(-1)!, part[0]!] as const);
  const seam = seams.find(([from, to]) => Math.abs(haversineKm(from, to) - 0.856) < 0.01);
  expect(seam).toBeDefined();
  expect(lines).toContainEqual({
    type: "Feature", geometry: { type: "LineString", coordinates: seam },
    properties: { index: 0, mode: "train", confidence: "routed" },
  });

  const stationPoint = (id: string, name: string): LngLat => {
    const station = diaryRailStations(id).find(station => station.name === name)!;
    return [station.lng, station.lat];
  };
  const transfer = [stationPoint("jr-chuo-rapid", "国分寺"), stationPoint("jr-musashino", "北府中")];
  expect(dotted).toHaveLength(1);
  expect(dotted[0]!.properties).toMatchObject({ index: 1, mode: "train" });
  expect(dotted[0]!.geometry.coordinates[0]).toEqual(transfer[0]);
  expect(dotted[0]!.geometry.coordinates.at(-1)).toEqual(transfer[1]);
});
