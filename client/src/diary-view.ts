import { itemMinutes, type DiaryEntry, type DiaryItem, type DiaryMode, type DiaryMove, type DiaryStay } from "../../shared/diary";

export const diaryModeLabels: Record<DiaryMode, string> = {
  train: "電車", walk: "徒歩", cycle: "自転車", road: "道路移動", bike: "バイク", unknown: "不明",
};

export function modeColor(mode: DiaryMode): string {
  return "var(--mode-" + mode + ")";
}

export function durationLabel(minutes: number): string {
  const whole = Math.round(minutes);
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
}

const japanClock = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", hour: "numeric", minute: "2-digit", hourCycle: "h23",
});
const japanDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo", dateStyle: "short" });

export function diaryToday(): string {
  return japanDay.format(Date.now());
}

export function diaryTime(instant: string, day: string): string {
  const ms = Date.parse(instant);
  return (japanDay.format(ms) > day ? "翌" : "") + japanClock.format(ms);
}

export function shortDate(day: string): string {
  const date = new Date(day);
  return (date.getUTCMonth() + 1) + "月" + date.getUTCDate() + "日";
}

export function touringSummary(items: readonly DiaryItem[]) {
  const rides = items.filter((item): item is DiaryMove => item.kind === "move" && item.mode === "bike");
  const first = rides[0];
  const last = rides.at(-1);
  if (!first || !last) return null;
  const stays = items.filter((item): item is DiaryStay => item.kind === "stay");
  const visits = stays.filter((item) => Date.parse(item.start) >= Date.parse(first.end) && Date.parse(item.end) <= Date.parse(last.start));
  const longest = [...visits].sort((a, b) => itemMinutes(b) - itemMinutes(a))[0];
  const prior = [...stays].reverse().find((item) => Date.parse(item.end) <= Date.parse(first.start));
  const later = stays.find((item) => Date.parse(item.start) >= Date.parse(last.end));
  const route = [
    first.fromMunicipality || prior?.municipality,
    longest?.municipality,
    last.toMunicipality || later?.municipality,
  ].filter((name): name is string => Boolean(name));
  return {
    route: route.filter((name, index) => name !== route[index - 1]),
    distance: rides.reduce((total, ride) => total + ride.distanceKm, 0),
    minutes: rides.reduce((total, ride) => total + itemMinutes(ride), 0),
    stops: visits.length,
    estimated: rides.some((item) => item.modeSource !== "intercom"),
  };
}

export function cleanDiaryAddress(address: string): string {
  return address.split(/[。．、\s（(]*端末の返した住所欄は/, 1)[0]?.trim() ?? "";
}

export function diaryItems(entry: DiaryEntry): DiaryItem[] {
  if (entry.items.length > 0 || entry.generatedAt !== null) return entry.items;
  const timeline = entry.markdown.split(/^## 時系列\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  const result: DiaryItem[] = [];
  const base = Date.parse(entry.date + "T00:00:00+09:00");
  for (const row of timeline.split("\n")) {
    const match = /^- (翌?\d{1,2}:\d{2})[〜～](翌?\d{1,2}:\d{2})\s+(.+)$/.exec(row);
    if (!match) continue;
    const [, from = "", to = "", label = ""] = match;
    const time = (value: string) => {
      const [hours = 0, minutes = 0] = value.replace(/^翌/, "").split(":").map(Number);
      return base + (hours + (value.startsWith("翌") || hours < 4 ? 24 : 0)) * 3_600_000 + minutes * 60_000;
    };
    const start = new Date(time(from)).toISOString();
    const endMs = time(to);
    const nextBoundary = to === "04:00" && endMs < time(from) ? endMs + 86_400_000 : endMs;
    const end = new Date(Math.max(nextBoundary, time(from))).toISOString();
    if (label.startsWith("記録なし")) {
      result.push({ kind: "gap", start, end });
    } else if (/^移動[:：]/.test(label)) {
      result.push({ kind: "move", start, end, mode: "unknown", modeSource: "none", path: [],
        distanceKm: Number(/約\s*([\d.]+)\s*km/i.exec(label)?.[1] ?? 0) });
    } else {
      const stay = /^(.*?)に滞在(?:（(.*)）)?$/.exec(label);
      if (!stay) continue;
      const name = cleanDiaryAddress(stay[1] ?? "");
      const address = cleanDiaryAddress(stay[2] ?? name);
      const local = address.replace(/^(東京都|北海道|京都府|大阪府|[^\s]{2,3}県)/, "");
      const municipality = /^(.+?[市区町村])/.exec(local)?.[1] ?? "";
      const rest = local.slice(municipality.length);
      const place = /[\d０-９][\s　]+([^\d０-９].+)$/.exec(rest)?.[1] ??
        /^.*?[\d０-９]+丁目/.exec(rest)?.[0] ?? name;
      result.push({ kind: "stay", start, end, place: name === "自宅" ? name : place, address, municipality,
        isHome: name === "自宅", lat: null, lng: null });
    }
  }
  return result;
}

export function timelineRows(items: readonly DiaryItem[]) {
  const rows: { item: DiaryItem; index: number; repeats: number }[] = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    const prev = rows.at(-2);
    const across = rows.at(-1)?.item;
    if (!item) continue;
    if (item.kind === "stay" && prev?.item.kind === "stay" && across?.kind === "move" &&
      across.mode !== "cycle" && across.mode !== "bike" && across.mode !== "train" && across.distanceKm < 1 && itemMinutes(across) < 15 &&
      prev.item.place === item.place && prev.item.municipality === item.municipality) {
      rows.pop();
      prev.item = { ...prev.item, end: item.end };
      prev.repeats++;
    } else {
      rows.push({ item, index, repeats: 1 });
    }
  }
  return rows;
}

export function turnbackLabel(items: readonly DiaryItem[], index: number) {
  const item = items[index];
  const back = items.slice(index+1).find(i => i.kind !== "gap" && (item?.kind==="stay" || i.kind==="move"));
  if (back?.kind !== "move" || !back.role) return;
  const leg = back.transit?.legs[0];
  if (!leg) return;
  if (item?.kind==="stay") return `${leg.from} で折り返し（待ち ${Math.round(itemMinutes(item))} 分）`;
  if (item?.kind==="move" && item.transit?.legs.at(-1)?.overrunTo)
    return `${leg.to} で降りるつもりが ${leg.from} まで乗り過ごし`;
}
