import { resolve } from "node:path";
import { DIARY_RAIL_SERVICES, diaryRailStations } from "../shared/diary-rail-master";
import { readTimeline } from "./trial-diary-routes";

const master = new Set(DIARY_RAIL_SERVICES.flatMap(service => diaryRailStations(service.id))
  .map(station => station.name));

export function auditStationCoverage(diaries: { date: string; markdown: string }[]) {
  const sightings = new Map<string, Set<string>>();
  for (const { date, markdown } of diaries) {
    for (const row of readTimeline(markdown)) {
      // Audit names written separately from their address. Ambiguous
      // address-glued station names need a richer dictionary to extract.
      for (const match of row.text.normalize("NFKC").matchAll(/(?:^|[\s(、])([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+)駅/gu)) {
        const name=match[1]!;
        if (name.endsWith("道の")) continue;
        const dates=sightings.get(name)??new Set<string>();
        dates.add(date);
        sightings.set(name,dates);
      }
    }
  }
  return {
    masterNames:master.size,
    matched:[...sightings.keys()].filter(name=>master.has(name)).sort(),
    missing:[...sightings.entries()].filter(([name])=>!master.has(name))
      .map(([name,dates])=>({name,dates:[...dates].sort()})),
  };
}

if (import.meta.main) {
  const [directory]=Bun.argv.slice(2);
  if(!directory) throw new Error("Usage: bun scripts/audit-diary-station-coverage.ts directory");
  const paths=Array.from(new Bun.Glob("????-??-??-input.md").scanSync({cwd:directory})).sort();
  const diaries=await Promise.all(paths.map(async file=>({
    date:file.slice(0,10),markdown:await Bun.file(resolve(directory,file)).text(),
  })));
  console.log(JSON.stringify(auditStationCoverage(diaries),null,2));
}
