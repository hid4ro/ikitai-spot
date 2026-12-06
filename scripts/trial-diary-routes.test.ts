import { expect, test } from "bun:test";
import { readTimeline, runTrial } from "./trial-diary-routes";
import { scoreTrial } from "./score-diary-route-trial";

const markdown = `# 日記
## 時系列
- 07:00〜07:42 移動: 府中駅 → 新宿駅（約20km、42分）
- 07:43〜08:00 新宿駅に滞在
- 15:15〜15:31 移動: 地点A → 地点B（約25.7km、16分）
- 23:51〜00:44 記録なし
## 概要
`;

test("parses overnight times and preserves excluded movement rows without counting distance", () => {
  expect(readTimeline(markdown).at(-1)).toMatchObject({start:1431,end:1484,kind:"gap"});
  const result = runTrial(markdown,{anchors:{},excluded:["15:15"]});
  expect(result.displayedRowKm).toBe(20);
  expect(result.results.find(r=>r.id==="15:15")?.ignored).toBe(true);
  expect(result.results[0]?.selected?.legs[0]).toMatchObject({line:"京王線",from:"府中",to:"新宿"});
  expect(result.results[0]?.drawable).toEqual([true]);
});

test("800 m endpoint filter and time screening abstain when there is no compatible route", () => {
  const result = runTrial(markdown,{anchors:{"07:00.to":{point:[140,36],source:"fixture",precision:"fix"}}});
  expect(result.results[0]?.ends).toEqual([]);
  expect(result.results[0]?.confidence).toBe("unknown");
  const short = runTrial(markdown.replace("07:42","07:01"),{anchors:{}});
  expect(short.results[0]?.confidence).toBe("unknown");
});

test("scores line and both stations separately and excludes unknown ground-truth fields", () => {
  const answer = [{id:"a",rows:["a","b"],legs:[{line:"A",from:"X"},{line:"B",to:"Y"}],split:"one-rail-move" as const}];
  const trial = {results:[{id:"a",selected:{legs:[{line:"A",from:"Z",to:"W"}]}},{id:"b",selected:null}]};
  const result = scoreTrial(trial,answer);
  expect(result.totals).toEqual({
    line:{match:1,mismatch:0,unknown:1},from:{match:0,mismatch:1,unknown:0},to:{match:0,mismatch:0,unknown:1},
  });
  expect(result.groups[0]?.split?.result).toBe("incomplete");
});

test("normalized address matches prefer verified coordinates to a coarse endpoint", () => {
  const sample = markdown.replace("府中駅 →", "架空市若葉町１丁目１０−５ →");
  const result = runTrial(sample, {
    anchors: {"07:00.from": {point:[140,36],source:"coarse"}},
    addresses: [{address:"架空市 若葉町1-10-5",precision:"address",point:[139.4801,35.67219],source:"fixture geocode"}],
  });
  expect(result.results[0]?.fromSource).toBe("fixture geocode");
  expect(result.results[0]?.selected?.legs[0]?.from).toBe("府中");
});

test("an adjacent station stay can anchor missing endpoints, but a gap or far fix blocks it", () => {
  const sample = markdown.replace("- 07:00", "- 06:46〜06:57 府中駅に滞在\n- 07:00")
    .replace("府中駅 → 新宿駅", "出発地 → 到着地");
  const result = runTrial(sample,{anchors:{}});
  expect(result.results[0]?.selected?.legs[0]).toMatchObject({from:"府中",to:"新宿"});
  expect(result.results[0]?.endpointObservations.to?.row).toBe("07:43");
  const gap = sample.replace("- 07:43", "- 07:42〜07:43 記録なし\n- 07:43");
  expect(runTrial(gap,{anchors:{}}).results[0]?.ends).toEqual([]);
  const far = runTrial(sample,{anchors:{"07:00.to":{point:[140,36],source:"fix",precision:"fix"}}});
  expect(far.results[0]?.ends).toEqual([]);
  expect(far.results[0]?.selected).toBeNull();
});

test("written endpoints and adjacent station stays take precedence over coarse coordinates", () => {
  const sample = markdown.replace("→ 新宿駅","→ 到着地").replace("07:43〜08:00","07:53〜08:00");
  const result = runTrial(sample,{anchors:{
    "07:00.from":{point:[139.5,35.68],source:"coarse"},
    "07:00.to":{point:[139.71,35.69],source:"coarse"},
  }});
  expect(result.results[0]?.endpointSources).toEqual({from:"endpoint-station",to:"adjacent-stay"});
  expect(result.results[0]?.selected?.legs[0]).toMatchObject({from:"府中",to:"新宿"});
});

test("a named station district remains distinct from a prior station stay", () => {
  const sample = markdown.replace("- 07:00","- 06:45〜06:56 新宿駅に滞在\n- 07:00")
    .replace("府中駅 → 新宿駅","東京都渋谷区笹塚１丁目５０−１６ → 到着地");
  const result=runTrial(sample,{anchors:{}});
  expect(result.results[0]?.starts).toEqual(["新宿"]);
  expect(result.results[0]?.endpointObservations.from?.station).toBe("新宿");
});

test("a distant previous station and a partial district name do not stand in for an endpoint", () => {
  const sample = markdown.replace("- 07:00","- 06:45〜06:56 新宿駅に滞在\n- 07:00")
    .replace("府中駅 → 新宿駅","東京都品川区北品川５丁目６−１６ → 新宿駅");
  const result=runTrial(sample,{anchors:{"07:00.from":{point:[139.736,35.617],source:"coarse"}}});
  expect(result.results[0]?.endpointSources?.from).toBe("missing");
  expect(result.results[0]?.endpointObservations.from?.station).toBe("新宿");
});

test("context references are windowed and continuity preserves the original movement rows", () => {
  const source = `# 自動日記 2026-01-10
## 時系列
- 07:00〜07:42 移動: 府中駅 → 新宿駅（約20km、42分）
- 07:43〜07:50 新宿駅に滞在
- 07:52〜08:05 移動: 新宿駅 → 渋谷駅（約5km、13分）
`;
  const result=runTrial(source,{anchors:{},context:[
    {kind:"conversation",at:jstForTrial("07:30"),ref:"near",stations:["府中","新宿"],lines:["京王線"]},
    {kind:"calendar",at:jstForTrial("13:00"),ref:"outside",stations:["府中"]},
  ]});
  expect(result.results.map(row=>row.id)).toEqual(["07:00","07:52"]);
  expect(result.results[0]?.contextReferences).toEqual([
    {kind:"conversation",at:jstForTrial("07:30"),ref:"near"},
  ]);
  expect(result.possibleContinuations[0]).toMatchObject({rows:["07:00","07:52"],basis:"same-station"});
  expect(runTrial(source.replace("- 07:52", "- 07:50〜07:52 記録なし\n- 07:52"),{anchors:{}})
    .possibleContinuations).toEqual([]);
});

function jstForTrial(clock: string) {
  return "2026-01-10T"+clock+":00+09:00";
}

test("context eligibility checks the 30-minute window and three distinct historical days", async () => {
  const {selectDiaryEvidence}=await import("./diary-evidence");
  const base=Date.parse("2026-01-10T00:00:00+09:00");
  const patterns=["2026-01-03","2026-01-04","2026-01-04","2025-12-28"].map(day=>({
    kind:"pattern" as const,at:day+"T07:30:00+09:00",from:"府中",to:"新宿",distanceKm:20,
  }));
  expect(selectDiaryEvidence(patterns,base,420,460,20)).toHaveLength(4);
  expect(selectDiaryEvidence(patterns.slice(0,3),base,420,460,20)).toEqual([]);
  expect(selectDiaryEvidence(patterns,base,420,460,40)).toEqual([]);
  expect(selectDiaryEvidence([{kind:"conversation",at:"2026-01-10T06:29:00+09:00"}],base,420,460,20)).toEqual([]);
});

test("route screening rejects mileage, elapsed time, and written station order conflicts", () => {
  const day = (move:string) => "# 自動日記 2026-01-10\n## 時系列\n- "+move;
  const trip = "07:00〜07:42 移動: 府中駅 → 新宿駅（約20km、42分）";
  expect(runTrial(day(trip.replace("20km","2km")),{anchors:{}}).results[0]?.selected).toBeNull();
  expect(runTrial(day(trip.replace("07:42","10:00")),{anchors:{}}).results[0]?.selected).toBeNull();
  const reversedVia = trip.replace("→ 新宿駅","→ 新宿駅（途中は京王線・調布駅）");
  expect(runTrial(day(reversedVia),{anchors:{}}).results[0]?.selected).toBeNull();
});

test("the offline staging pass keeps original coordinates and can be rerun without changes", async () => {
  const {stageDiaryTransit}=await import("./stage-diary-transit");
  const move={kind:"move",start:"2026-01-10T07:00:00+09:00",end:"2026-01-10T07:42:00+09:00",
    mode:"unknown",modeSource:"none",distanceKm:20,path:[[139.4801,35.67219],[139.69993,35.6898]]};
  const day={date:"2026-01-10",markdown,items:[move]};
  const staged=stageDiaryTransit(day,{anchors:{}});
  expect(staged.items?.[0]).toMatchObject({mode:"train",path:move.path,transit:{legs:[{line:"京王線"}]}});
  expect(stageDiaryTransit(staged,{anchors:{}})).toEqual(staged);
  const gap={kind:"gap",start:"2026-01-10T07:15:00+09:00",end:"2026-01-10T07:20:00+09:00"};
  expect(stageDiaryTransit({...day,items:[move,gap]},{anchors:{}}).items?.[0]).toEqual(move);
});

test("same-name stations need a unique geographic or line match", async () => {
  const {resolveHomonymousStations}=await import("./diary-evidence");
  const entries=[{id:"a",name:"同名"},{id:"b",name:"同名"},{id:"c",name:"別名"}];
  expect(resolveHomonymousStations(entries,()=>false).map(s=>s.id)).toEqual(["c"]);
  expect(resolveHomonymousStations(entries,s=>s.id==="b").map(s=>s.id)).toEqual(["b","c"]);
});

test("station suffixes are resolved independently at each mention", async () => {
  const { namedStations } = await import("./trial-diary-routes");
  expect(namedStations("白井駅→西白井駅、北品川駅→品川駅").map(station => station.name))
    .toEqual(["白井", "西白井", "北品川", "品川"]);
});

test("Ebisu has one ID on Yamanote and Saikyo, so both legs share a transfer node", async () => {
  const { diaryRailStations } = await import("../shared/diary-rail-master");
  const { namedStations } = await import("./trial-diary-routes");
  const station = (line: string) => diaryRailStations(line).find(item => item.name === "恵比寿")?.id;
  expect(station("yamanote")).toBeDefined();
  expect(station("yamanote")).toBe(station("jr-saikyo"));
  expect(namedStations("恵比寿駅")).toHaveLength(1);
});
