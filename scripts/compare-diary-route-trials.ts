import { resolve } from "node:path";
import { runTrial, type RunOptions } from "./trial-diary-routes";

function summarize(trial: ReturnType<typeof runTrial>) {
  return {
    accepted: trial.results.filter(row=>row.confidence==="inferred").length,
    unknown: trial.results.filter(row=>!row.ignored&&row.confidence==="unknown").length,
    excluded: trial.results.filter(row=>row.ignored).length,
    drawable: trial.results.filter(row=>row.drawable.length && row.drawable.every(Boolean)).length,
    displayedRowKm: trial.displayedRowKm,
  };
}

if (import.meta.main) {
  const [directory, oldScript, start, end] = Bun.argv.slice(2);
  if (!directory || !oldScript || !start || !end) {
    throw new Error("Usage: bun scripts/compare-diary-route-trials.ts directory old-script start-date end-date");
  }
  const baseline = (await import(resolve(oldScript))).runTrial as typeof runTrial;
  for (let d=Date.parse(start); d<=Date.parse(end); d+=86_400_000) {
    const date=new Date(d).toISOString().slice(0,10);
    const file=Bun.file(resolve(directory,date+"-input.md"));
    if(!await file.exists()) {
      console.log(JSON.stringify({date,status:"missing-markdown"}));
      continue;
    }
    const optionFile=Bun.file(resolve(directory,date+"-anchors.json"));
    const options:RunOptions=await optionFile.exists() ? await optionFile.json() : {anchors:{}};
    const markdown=await file.text();
    const before=baseline(markdown,options);
    const after=runTrial(markdown,options);
    console.log(JSON.stringify({date,before:summarize(before),after:summarize(after),
      changed:after.results.flatMap((row,i)=>JSON.stringify(row.selected)===JSON.stringify(before.results[i]?.selected) &&
        JSON.stringify(row.drawable)===JSON.stringify(before.results[i]?.drawable) ? [] : [{
          id:row.id,confidence:row.confidence,drawable:row.drawable,
          legs:row.selected?.legs.map(({line,from,to})=>({line,from,to})),
        }])}));
  }
}
