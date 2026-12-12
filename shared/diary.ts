import { RIDDEN_LINE_GEOMETRIES } from "../client/src/assets/visited-lines";
import { z } from "zod";
import { DIARY_RAIL_SERVICES, diaryRailStations } from "./diary-rail-master";

export const diaryDateSchema = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const text = z.string().max(200);

export const diaryModes = ["train", "walk", "cycle", "road", "bike", "unknown"] as const;
export type DiaryMode = typeof diaryModes[number];

const confidence = z.enum(["confirmed", "inferred", "unknown"]);
const transitLeg = z.object({
  offMaster: z.object({
    lineKey: text.min(1), fromPoint: z.tuple([longitude,latitude]),
    toPoint: z.tuple([longitude,latitude]), stationName: text.min(1).optional(),
  }).optional(),
  overrunTo: text.min(1).optional(),
  line: text.min(1),
  lineId: text.min(1).optional(),
  from: text.min(1),
  to: text.min(1),
  via: z.array(text.min(1)).max(100),
  confidence,
});

export type TransitLeg = z.infer<typeof transitLeg>;

export function diaryTransitService(leg: TransitLeg) {
  const candidates = DIARY_RAIL_SERVICES.filter(service =>
    (leg.lineId === undefined || leg.lineId === service.id) && service.displayName === leg.line);

  const matching = candidates.filter((service) => {
    if (service.displayName !== leg.line || leg.from === leg.to) return false;
    const names = new Set(diaryRailStations(service.id).map((station) => station.name));
    return [leg.from, ...leg.via, leg.to].every((name) => names.has(name));
  });
  return matching.length === 1 ? matching[0] : undefined;
}

const validLeg = (leg:TransitLeg) => leg.offMaster
  ? Object.hasOwn(RIDDEN_LINE_GEOMETRIES,leg.offMaster.lineKey) : Boolean(diaryTransitService(leg));

const transitFor = (validate: typeof validLeg) => z.object({
  legs: z.array(transitLeg).max(20),
  confidence,
  basis: z.enum(["words", "ledger", "calendar", "pattern", "geo-time", "none"]),
  endpointBasis: z.object({
    from: z.number().int().min(1).max(5),
    to: z.number().int().min(1).max(5),
  }).optional(),
  sources: z.array(z.object({
    kind: z.enum(["conversation", "transcript", "calendar", "pattern", "ledger"]),
    at: instant,
    ref: text.optional(),
  })).max(100),
  version: z.literal(1),
}).refine((route) => {
  const confidenceOrder = ["unknown", "inferred", "confirmed"] as const;
  if (route.legs.length === 0) return route.confidence === "unknown" && route.basis === "none";
  const lowest = Math.min(...route.legs.map((leg) => confidenceOrder.indexOf(leg.confidence)));
  return route.confidence === confidenceOrder[lowest] && route.legs.every(validate);
}, { message: "日記の路線・駅と確からしさを確認してください" });

const roadRoute = z.object({
  geometry: z.array(z.object({
    kind: z.enum(["road", "gap"]),
    coords: z.array(z.tuple([longitude, latitude])).min(2),
  })),
  basis: z.object({
    cycleAccess: z.enum(["vehicle-fallback", "cycle-column"]).optional(),
    estimate: z.literal("endpoints").optional(), road: z.number().int().nonnegative(), gap: z.number().int().nonnegative(),
    snapped: z.number().int().nonnegative(), dropped: z.number().int().nonnegative() }),
});

const interval = { start: instant, end: instant };
const itemFor = (diaryTransitSchema: ReturnType<typeof transitFor>) => z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("stay"),
    ...interval,
    place: text,
    address: z.string().max(500),
    municipality: text,
    isHome: z.boolean(),
    lat: latitude.nullable(),
    lng: longitude.nullable(),
  }),
  z.object({
    kind: z.literal("move"),
    ...interval,
    role: z.literal("overrun-return").optional(),
    mode: z.enum(diaryModes),
    modeSource: z.enum(["intercom", "estimate", "rail", "speed", "speed-short", "none"]),
    distanceKm: z.number().nonnegative(),
    lineName: text.optional(),
    transit: diaryTransitSchema.optional(),
    roadRoute: roadRoute.optional(),
    fromMunicipality: text.optional(),
    toMunicipality: text.optional(),
    path: z.array(z.tuple([longitude, latitude])).max(1440),
  }),
  z.object({ kind: z.literal("gap"), ...interval }),
]).refine((item) => item.kind !== "move" || item.transit === undefined || item.mode === "train" || item.mode === "road", {
  message: "路線の記録は電車または鉄道を含む道路移動に追加してください",
}).refine(item => item.kind !== "move" || !item.roadRoute || item.mode === "cycle" || item.mode === "bike" || item.mode === "walk" || item.mode === "road", {
  message: "道路形状は車、バイク、自転車または徒歩の移動に追加してください",
});

export type DiaryItem = z.infer<ReturnType<typeof itemFor>>;
export type DiaryMove = Extract<DiaryItem, { kind: "move" }>;
export type DiaryStay = Extract<DiaryItem, { kind: "stay" }>;

export const diaryModeTimes = z.partialRecord(z.enum(diaryModes), z.number().nonnegative());
export type DiaryModeTimes = z.infer<typeof diaryModeTimes>;

export function itemMinutes(item: DiaryItem): number {
  return (Date.parse(item.end) - Date.parse(item.start)) / 60_000;
}

export function diaryModeMinutes(items: readonly DiaryItem[]): DiaryModeTimes {
  const minutes: DiaryModeTimes = {};
  for (const item of items) {
    if (item.kind === "move") minutes[item.mode] = (minutes[item.mode] ?? 0) + itemMinutes(item);
  }
  return minutes;
}

export const diaryStatus = z.enum(["ok", "failed"]);
const coverage = z.object({ fixes: z.number().int().nonnegative(), coveredMin: z.number().nonnegative(), gapMin: z.number().nonnegative() });
export type DiaryCoverage = z.infer<typeof coverage>;
const first = z.object({ kind: z.enum(["municipality", "line", "spot"]), label: text, refId: z.string().max(100).optional() });
export type DiaryFirst = z.infer<typeof first>;

const entryFor = (item: ReturnType<typeof itemFor>) => z.object({
  date: diaryDateSchema,
  generatedAt: instant.nullable(),
  status: diaryStatus,
  coverage: coverage.nullable(),
  markdown: z.string().max(100_000),
  digest: z.string().max(100_000).nullable(),
  firsts: z.array(first).max(200),
  items: z.array(item).max(500),
});
export type DiaryEntry = z.infer<typeof diaryEntrySchema>;

const DAY_MS = 86_400_000;
export function diaryDateOffset(date: string, days: number): string {
  return new Date(Date.parse(date) + DAY_MS * days).toISOString().slice(0, 10);
}

const saveFor = (diaryEntrySchema: ReturnType<typeof entryFor>) => diaryEntrySchema.partial({ generatedAt: true, status: true, coverage: true, digest: true, firsts: true, items: true })
  .refine(({ markdown, status }) => status === "failed" || markdown.trim().length > 0, {
    path: ["markdown"],
    message: "日記の本文を入力してください",
  })
  .refine(({ date, items }) => {
    const start = Date.parse(date + "T04:00:00+09:00");
    return items?.every((item) => {
      const from = Date.parse(item.start);
      const to = Date.parse(item.end);
      return start <= from && from < to && to <= start + DAY_MS;
    }) ?? true;
  }, {
    path: ["items"],
    message: "区間の開始と終了を日記の日付の04:00から翌04:00までに収めてください（日本時間）",
  });

export function diarySchemas(validate: typeof validLeg = validLeg) {
  const diaryTransitSchema = transitFor(validate);
  const diaryEntrySchema = entryFor(itemFor(diaryTransitSchema));
  return { diaryTransitSchema, diaryEntrySchema, saveDiarySchema:saveFor(diaryEntrySchema) };
}

export const {diaryTransitSchema,diaryEntrySchema,saveDiarySchema}=diarySchemas();
