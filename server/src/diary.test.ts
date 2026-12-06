import { createClient } from "@libsql/client";
import { expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/libsql";
import { readdir } from "node:fs/promises";
import type { DiaryMove } from "../../shared/diary";
import { Actions } from "./actions";
import * as schema from "./schema";

type ActionContext = Parameters<typeof Actions.saveDiary.handler>[0];
const diary = { date: "2026-01-10", markdown: "# 日記\n- 移動" };
const ride: DiaryMove = {
  kind: "move", start: "2026-01-09T23:00:00Z", end: "2026-01-09T23:20:00Z",
  distanceKm: 12, mode: "bike", modeSource: "estimate", path: [[139, 35], [139.1, 35.1]],
};

const train: DiaryMove = {
  ...ride, start: "2026-01-10T00:00:00Z", end: "2026-01-10T00:20:00Z",
  mode: "train", modeSource: "rail", transit: {
    legs: [{ line: "京王線", lineId: "keio", from: "府中", to: "調布", via: [], confidence: "confirmed" }],
    confidence: "confirmed", basis: "ledger", sources: [{ kind: "ledger", at: "2026-01-10T00:10:00Z" }],
    version: 1,
  },
};

test("the day is upserted and a Markdown-only retry preserves transport data", async () => {
  const client = createClient({ url: ":memory:" });
  try {
    const directory = new URL("../../drizzle/", import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort()) {
      await client.executeMultiple(await Bun.file(new URL(file, directory)).text());
    }
    const db = drizzle(client, { schema });
    const ctx = { db: () => db, viewer: { isOwner: true }, invalidateQueries() {} } as unknown as ActionContext;
    await Actions.saveDiary.handler(ctx, Actions.saveDiary.request.parse(diary));
    expect((await Actions.getDiary.handler(ctx, { date: diary.date })).entry?.items).toEqual([]);

    const enriched = Actions.saveDiary.request.parse({ ...diary, items: [ride, train] });
    await Promise.all([Actions.saveDiary.handler(ctx, enriched), Actions.saveDiary.handler(ctx, enriched)]);
    const revised = { ...diary, markdown: diary.markdown + "\n- 帰宅" };
    await Actions.saveDiary.handler(ctx, revised);
    expect((await Actions.getDiary.handler(ctx, { date: diary.date })).entry).toMatchObject({
      ...revised, items: [ride, train],
    });
    await Actions.saveDiary.handler(ctx, { date: "2026-01-11", status: "failed", markdown: "" });
    expect(await Actions.listDiaryDays.handler(ctx, {})).toEqual({ days: [
      { date: "2026-01-11", status: "failed", modeMinutes: {} },
      { date: diary.date, status: "ok", modeMinutes: { bike: 20, train: 20 } },
    ] });
    expect(await Actions.listDiaryDays.handler(ctx, { through: "2026-02-10" })).toEqual({ days: [] });
  } finally {
    client.close();
  }
});

test("a guest or missing viewer cannot read or write diary data", async () => {
  for (const viewer of [undefined, { isOwner: false }]) {
    const ctx = { viewer, db() { throw new Error("unauthorized DB access"); } } as unknown as ActionContext;
    expect(await Actions.listDiaryDays.handler(ctx, {})).toEqual({ days: null });
    expect(await Actions.getDiary.handler(ctx, { date: diary.date })).toEqual({ entry: null });
    await expect(Actions.saveDiary.handler(ctx, diary)).rejects.toThrow("オーナー");
  }
});

test("day validation includes the following morning until 04:00 JST", () => {
  const request = Actions.saveDiary.request;
  expect(request.safeParse({ ...diary, items: [ride] }).success).toBe(true);
  expect(request.safeParse({ ...diary, date: "2026-01-09", items: [ride] }).success).toBe(false);
  expect(request.safeParse({ ...diary, date: "2026-02-30" }).success).toBe(false);
  const afterMidnight = { ...ride, start: "2026-01-11T03:15:00+09:00", end: "2026-01-11T03:40:00+09:00" };
  const nextDay = { ...afterMidnight, start: "2026-01-11T04:00:00+09:00", end: "2026-01-11T04:10:00+09:00" };
  expect(request.safeParse({ ...diary, items: [afterMidnight] }).success).toBe(true);
  expect(request.safeParse({ ...diary, items: [nextDay] }).success).toBe(false);
});
