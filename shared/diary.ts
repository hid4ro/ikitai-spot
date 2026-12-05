import { z } from "zod";

export const diaryDateSchema = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const text = z.string().max(200);

export const diaryModes = ["train", "walk", "road", "bike", "unknown"] as const;
export type DiaryMode = typeof diaryModes[number];

const interval = { start: instant, end: instant };
const item = z.discriminatedUnion("kind", [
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
    mode: z.enum(diaryModes),
    modeSource: z.enum(["intercom", "estimate", "rail", "speed", "none"]),
    distanceKm: z.number().nonnegative(),
    lineName: text.optional(),
    fromMunicipality: text.optional(),
    toMunicipality: text.optional(),
    path: z.array(z.tuple([longitude, latitude])).max(1440),
  }),
  z.object({ kind: z.literal("gap"), ...interval }),
]);

export type DiaryItem = z.infer<typeof item>;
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

export const diaryEntrySchema = z.object({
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

export const saveDiarySchema = diaryEntrySchema.partial({ generatedAt: true, status: true, coverage: true, digest: true, firsts: true, items: true })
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
