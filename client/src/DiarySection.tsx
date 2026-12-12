import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  diaryDateOffset, diaryModeMinutes, diaryModes, itemMinutes, saveDiarySchema,
  type DiaryFirst, type DiaryItem, type DiaryMode, type DiaryModeTimes,
} from "../../shared/diary";
import { api } from "./api";
import { turnbackLabel, diaryItems, diaryModeLabels, diaryTime, diaryToday, durationLabel, modeColor, shortDate, timelineRows, touringSummary } from "./diary-view";
import { diaryTransitLineColor } from "./diary-transit";
import "./diary.css";

export type DiaryFocus = "bike" | number | null;
const EMPTY_ITEMS: DiaryItem[] = [];

function sortedModes(minutes: DiaryModeTimes) {
  return diaryModes.filter((mode) => (minutes[mode] ?? 0) > 0)
    .sort((a, b) => (minutes[b] ?? 0) - (minutes[a] ?? 0));
}

async function readDiaryFile(file: File) {
  if (file.size > 1_048_576) throw new Error("1 MB 以下の日記ファイルを選んでください");
  const markdownDate = /^(\d{4}-\d{2}-\d{2})\.md$/i.exec(file.name)?.[1];
  const text = await file.text();
  if (markdownDate) return saveDiarySchema.parse({ date: markdownDate, markdown: text });
  if (/\.json$/i.test(file.name)) return saveDiarySchema.parse(JSON.parse(text));
  throw new Error("YYYY-MM-DD.md または日記データの JSON を選んでください");
}

export function useDiary(active: boolean) {
  const today = diaryToday();
  const [picked, setPicked] = useState<string>();
  const [focus, setFocus] = useState<DiaryFocus>(null);
  useEffect(() => { if (!active) setFocus(null); }, [active]);
  const through = picked && picked < diaryDateOffset(today, -29) ? picked : today;
  const days = useQuery({
    queryKey: ["diaryDays", through],
    queryFn: active ? () => api.listDiaryDays({ through }) : skipToken,
  });
  const date = picked ?? days.data?.days?.find(({ status }) => status === "ok")?.date ?? days.data?.days?.[0]?.date;
  const diary = useQuery({
    queryKey: ["diary", date],
    queryFn: active && date && days.data?.days ? () => api.getDiary({ date }) : skipToken,
  });
  const entry = diary.data?.entry;
  const items = useMemo(() => entry && entry.status === "ok" ? diaryItems(entry) : EMPTY_ITEMS, [entry]);
  function pick(day: string) {
    setPicked(day);
    setFocus(null);
  }
  return { today, through, date, days, diary, entry, items, focus, setFocus, pick };
}

export function DiaryIcon({ mode }: { mode: DiaryMode | "book" }) {
  const paths = {
    train: "M6 3h12a1 1 0 0 1 1 1v12H5V4a1 1 0 0 1 1-1ZM5 10h14M8 16l-3 4m11-4 3 4M8 13h.1m7.9 0h.1",
    walk: "M12 8l-3 3-3 1m6-4 3 4h3m-6-4-1 7 4 6m-4-6-4 6M15 4a1 1 0 1 0-2 0 1 1 0 1 0 2 0",
    road: "m3 11 2-5h14l2 5v6H3Zm0 0h18M5 17v2m14-2v2M7 14h.1m9.9 0h.1",
    cycle: "M2 17a4 4 0 1 0 8 0 4 4 0 1 0-8 0Zm12 0a4 4 0 1 0 8 0 4 4 0 1 0-8 0ZM6 17l4-8h6l-4 8H6Zm6 0L8 6H6m12 11L15 5h3",
    bike: "M2 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0Zm14 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0ZM5 17l4-5h5l5 5-3-9h-3m-4 4-2-2H5",
    book: "M12 5v16m0-16C9 3 5 3 3 4v15c3-1 6-1 9 2 3-3 6-3 9-2V4c-2-1-6-1-9 1Z",
    unknown: "M12 12h.1",
  };
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[mode]} /></svg>;
}

function TouringCard({ items, active, onToggle }: { items: DiaryItem[]; active: boolean; onToggle: () => void }) {
  const tour = touringSummary(items);
  if (!tour) return null;
  return (
    <button type="button" className="diary-tour" aria-pressed={active} onClick={onToggle}>
      <span className="diary-tour-header">
        <span className="diary-tour-tag"><DiaryIcon mode="bike" />ツーリング{tour.estimated ? "?" : ""}</span>
        <span>{tour.estimated ? "速さから推定" : "インカムの接続で判定"}</span>
      </span>
      {tour.route.length > 0 && <span className="diary-tour-route">
        {tour.route.map((name, index) => (
          <Fragment key={index}>{index > 0 && <span aria-hidden="true"> → </span>}{name}</Fragment>
        ))}
      </span>}
      <span className="diary-tour-stats">
        <span>走った距離<strong>約{tour.distance.toFixed(1)}<small> km</small></strong></span>
        <span>乗っていた時間<strong>{durationLabel(tour.minutes)}</strong></span>
        <span>寄ったところ<strong>{tour.stops}<small>か所</small></strong></span>
      </span>
    </button>
  );
}

const firstLabels = { municipality: "市区町村", line: "路線", spot: "スポット" };
const weekdays = ["日", "月", "火", "水", "木", "金", "土"];

export function DiarySection({ model, onOpenFirst }: { model: ReturnType<typeof useDiary>; onOpenFirst: (first: DiaryFirst) => void }) {
  const queryClient = useQueryClient();
  const { days, diary, entry, items, focus, setFocus, date, through, today, pick } = model;
  const selectedDay = useRef<HTMLButtonElement>(null);
  const [calendar, setCalendar] = useState(false);
  const [address, setAddress] = useState<number | null>(null);
  const [copied, setCopied] = useState<string>();
  const save = useMutation({
    async mutationFn(file: File) {
      const payload = await readDiaryFile(file);
      await api.saveDiary(payload);
      return payload.date;
    },
    async onSuccess(day) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["riddenLines"] }),
        queryClient.invalidateQueries({ queryKey: ["diaryDays"] }),
        queryClient.invalidateQueries({ queryKey: ["diary", day] }),
      ]);
      pick(day);
    },
    onError() {},
  });

  useEffect(() => {
    selectedDay.current?.scrollIntoView({ block: "nearest", inline: "center" });
    setAddress(null);
    setCopied(undefined);
  }, [date]);

  const pickDate = (day: string) => {
    pick(day);
    setCalendar(false);
  };

  if (days.data?.days === null) return <p className="diary-message">日記はスペースのオーナーが閲覧できます。</p>;

  const dayByDate = new Map(days.data?.days?.map((day) => [day.date, day]));
  const summary = diaryModeMinutes(items);
  const modes = sortedModes(summary);
  const gapMinutes = entry?.coverage?.gapMin ?? items.reduce((minutes, item) => minutes + (item.kind === "gap" ? itemMinutes(item) : 0), 0);
  const totalMinutes = modes.reduce((minutes, mode) => minutes + (summary[mode] ?? 0), 0);
  const distance = items.reduce((km, item) => km + (item.kind === "move" ? item.distanceKm : 0), 0);
  const message = entry?.status === "failed" ? "この日の日記は作れませんでした" :
    date && diary.isSuccess && !entry ? shortDate(date) + "の分は、翌朝4:30にできます" : null;
  const digest = entry?.digest ?? entry?.markdown.split(/^## 会話の記録.*$/m)[1]?.split(/^※ 台帳/m)[0]?.trim();

  return (
    <section aria-label="日記" className="diary-panel">
      <div className="diary-dates">
        <div className="diary-date-strip" aria-label="日記の日付">
          {Array.from({ length: 30 }, (_, index) => diaryDateOffset(through, index - 29)).map((day) => {
            const meta = dayByDate.get(day);
            const value = new Date(day);
            return (
              <button type="button" key={day} ref={day === (date ?? today) ? selectedDay : undefined}
                aria-label={shortDate(day) + (meta?.status === "failed" ? " 生成失敗" : "")}
                aria-current={day === date ? "date" : undefined} data-missing={!meta || meta.status === "failed" || undefined}
                onClick={() => pickDate(day)}>
                <span>{weekdays[value.getUTCDay()]}</span><strong>{value.getUTCDate()}</strong>
                <span className="diary-dots">
                  {meta?.status === "failed" ? "!" : meta && sortedModes(meta.modeMinutes).slice(0, 3).map((mode) =>
                    <i key={mode} style={{ background: modeColor(mode) }} />)}
                </span>
              </button>
            );
          })}
        </div>
        <button type="button" className="diary-calendar" aria-expanded={calendar} onClick={() => setCalendar(!calendar)}>月の一覧</button>
      </div>
      {calendar && <label className="diary-import">日付を選ぶ <input type="date" max={today} value={date ?? ""} onChange={(event) => {
        if (event.target.value) pickDate(event.target.value);
      }} /></label>}
      {(days.isPending || (date && diary.isPending && !days.isError)) && <p role="status" className="diary-message">日記を読み込み中…</p>}
      {(days.isError || diary.isError) && <p role="alert" className="diary-message">
        日記を読み込めませんでした。{" "}
        <button type="button" className="underline" onClick={() => void (days.isError ? days.refetch() : diary.refetch())}>再試行</button>
      </p>}
      {message && <p role="status" className="diary-message">{message}</p>}
      {!date && days.isSuccess && <p className="diary-message">日記はまだありません</p>}
      {entry?.status === "ok" && (
        <>
          <TouringCard items={items} active={focus === "bike"} onToggle={() => setFocus(focus === "bike" ? null : "bike")} />
          <section aria-label="1日の合計" className="diary-total">
            <div><span>動いた距離</span><strong>約{distance.toFixed(1)} <small>km</small></strong></div>
            <div>滞在 {items.filter((item) => item.kind === "stay").length}か所<br />移動 {durationLabel(totalMinutes)}</div>
          </section>
          {(modes.length > 0 || gapMinutes > 0) && (
            <>
              <div aria-hidden="true" className="diary-mix">
                {modes.map((mode) => <i key={mode} style={{ flex: summary[mode], background: modeColor(mode) }} />)}
                {gapMinutes > 0 && <i className="diary-gap-fill" style={{ flex: gapMinutes }} />}
              </div>
              <div className="diary-legend">
                {modes.map((mode) => <span key={mode}><i style={{ background: modeColor(mode) }} />{diaryModeLabels[mode]} {durationLabel(summary[mode] ?? 0)}</span>)}
                {gapMinutes > 0 && <span><i className="diary-gap-fill" />記録なし {durationLabel(gapMinutes)}</span>}
              </div>
            </>
          )}
          {entry.coverage && entry.coverage.coveredMin < 720 && <p className="diary-message">位置が取れていない時間が長い日です（記録なし {durationLabel(gapMinutes)}）</p>}
          <section className="diary-firsts">
            <h3>この日の初めて <span title="台帳は午前0時で日付が変わるため、日記とは最大4時間ずれます" aria-label="台帳の日付は最大4時間ずれます">ⓘ</span></h3>
            {entry.firsts.length === 0 ? <p>新しい記録はありません</p> : (
              <div>{entry.firsts.map((record, index) => <button key={index} type="button" onClick={() => onOpenFirst(record)}>
                {firstLabels[record.kind]}　{record.label}
              </button>)}</div>
            )}
          </section>
          <ol className="diary-timeline" aria-label="時系列">
            {timelineRows(items).map(({ item, index, repeats }) => (
              <li key={index} data-kind={item.kind}>
                <time dateTime={item.start}>{diaryTime(item.start, entry.date)}</time>
                {item.kind === "gap" && <span>記録なし {diaryTime(item.start, entry.date)}〜{diaryTime(item.end, entry.date)}</span>}
                {item.kind === "stay" && (
                  <button type="button" className="diary-stay" aria-expanded={address === index}
                    onClick={() => { setAddress(address === index ? null : index); setFocus(focus === index ? null : index); }}>
                    <strong>{turnbackLabel(items,index) ?? item.place}</strong>
                    <span>{item.municipality}　{durationLabel(itemMinutes(item))}{repeats > 1 ? "　" + repeats + "回に分かれて記録" : ""}</span>
                    {address === index && <span>{item.address}　{diaryTime(item.start, entry.date)}〜{diaryTime(item.end, entry.date)}</span>}
                  </button>
                )}
                {item.kind === "move" && (
                  <div className="diary-move-row">
                    <button type="button" className="diary-move" aria-pressed={focus === index}
                      onClick={() => setFocus(focus === index ? null : index)}>
                      <span className="diary-mode" style={{ "--move-color": modeColor(item.mode) } as CSSProperties}>
                        <DiaryIcon mode={item.mode} />{diaryModeLabels[item.mode]}{item.modeSource === "estimate" ? "?" : ""}
                      </span>
                      <span>{durationLabel(itemMinutes(item))}　約{item.distanceKm.toFixed(1)} km{item.lineName && !item.transit?.legs.length && "　" + item.lineName}</span>
                    </button>
                    {item.mode === "cycle" && item.roadRoute?.basis.cycleAccess === "vehicle-fallback" &&
                      <span className="diary-transit">旧地図の車両用データで推定（自転車の通行可否は未確認）</span>}
                    {item.transit?.legs.length ? (
                      <div className="diary-transit">
                        {turnbackLabel(items,index)}
                        <div className="diary-transit-lines">{item.transit.legs.map((leg, i) => (
                          <Fragment key={i}>
                            {i > 0 && <span aria-hidden="true">›</span>}
                            <span className="diary-transit-line" style={{ "--diary-line-color": diaryTransitLineColor(leg) } as CSSProperties}>{leg.line}</span>
                            {leg.confidence === "unknown" && <span>経路不明</span>}
                          </Fragment>
                        ))}</div>
                        <span>{item.transit.legs.map((leg, i, legs) => (
                          <Fragment key={i}>
                            {i === 0 && leg.from}
                            {i > 0 && leg.from !== legs[i - 1]?.to && <> → <strong>{leg.from}</strong></>}
                            {" → "}{i < legs.length - 1 ? <strong>{leg.to}</strong> : leg.to}
                          </Fragment>
                        ))}</span>
                      </div>
                    ) : (item.mode === "train" || item.mode === "unknown") &&
                      <span className="diary-transit diary-transit-unknown">経路不明</span>}
                  </div>
                )}
              </li>
            ))}
          </ol>
          {digest && <details className="diary-text"><summary>会話の記録</summary><p>{digest}</p></details>}
          <details className="diary-text">
            <summary>日記の文章</summary>
            <button type="button" onClick={() => void navigator.clipboard.writeText(entry.markdown)
              .then(() => setCopied("コピーしました"), () => setCopied("コピーできませんでした"))}>コピー</button>
            {copied && <span role="status">{copied}</span>}
            <p>{entry.markdown}</p>
          </details>
        </>
      )}
      {days.data?.days && (
        <label className="diary-import">日記ファイルを取り込む
          <input type="file" accept=".md,.json" disabled={save.isPending} onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) save.mutate(file);
          }} />
        </label>
      )}
      {save.isPending && <p role="status" className="diary-message">取り込み中…</p>}
      {save.isError && <p role="alert" className="diary-message">日記ファイルを取り込めませんでした。日付と形式を確認してください。</p>}
    </section>
  );
}
