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
  const result = runTrial(markdown,{anchors:{"07:00.to":{point:[140,36],source:"fixture"}}});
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
  const far = runTrial(sample,{anchors:{"07:00.to":{point:[140,36],source:"fix"}}});
  expect(far.results[0]?.endpointObservations.to).toBeUndefined();
  expect(far.results[0]?.selected).toBeNull();
});
