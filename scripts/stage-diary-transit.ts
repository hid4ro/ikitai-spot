import { diaryItems } from "../client/src/diary-view";
import { diaryEntrySchema, diarySchemas } from "../shared/diary";
import type { DiaryItem, DiaryMove } from "../shared/diary";
import { findTurnback, inferArrival, runTrial, type RunOptions } from "./trial-diary-routes";

function jstClock(value: string) {
  return new Date(Date.parse(value)+9*3_600_000).toISOString().slice(11,16);
}

const evidenceRank: Record<string, number> = {
  "endpoint-station": 1, "adjacent-stay": 1, spoken: 2, "fix-300m": 3,
  "fix-800m-supported": 3, pattern: 4, calendar: 5,
};

type StageOptions = RunOptions & { observedRail?: Record<string, unknown> };

export function stageDiaryTransit(input: unknown, options: StageOptions) {
  const {saveDiarySchema,diaryTransitSchema}=diarySchemas(options.network && (leg=>{
    if (leg.offMaster) return Object.hasOwn(options.geometries ?? {},leg.offMaster.lineKey);
    return leg.from!==leg.to && options.network!.filter(({service,stations})=>
      service.displayName===leg.line && (!leg.lineId || service.id===leg.lineId) &&
      [leg.from,...leg.via,leg.to].every(name=>stations.some(station=>station.name===name))).length===1;
  }));
  const day=saveDiarySchema.parse(input);
  const trial=runTrial(day.markdown,options);
  const moves=day.items?.filter(item=>item.kind==="move")??[];
  const candidates=new Map(trial.results.filter(row=>row.selected).map(row=>[row.id,row]));
  const gaps=day.items?.filter(item=>item.kind==="gap")??[];
  const items=day.items?.map(item=>{
    if (item.kind!=="move" || item.transit?.legs.length) return item;
    const clock=jstClock(item.start);
    // A separately corroborated rail segment can survive a recording gap.
    // Keep both the original recorded path and the separate gap item.
    const observed = diaryTransitSchema.safeParse(options.observedRail?.[new Date(item.start).toISOString()]);
    if (observed.success && observed.data.legs.length && observed.data.sources.length &&
      observed.data.confidence !== "unknown") {
      if (item.mode === "road") return {...item, transit:observed.data};
      if (item.mode === "train" || item.mode === "unknown") {
        return {...item, mode:"train" as const, modeSource:"rail" as const, transit:observed.data};
      }
    }
    if (item.mode !== "train" && item.mode !== "unknown") return item;
    const candidate=candidates.get(clock);
    if (!candidate?.selected || candidate.overlappingGaps.length ||
      moves.filter(move=>jstClock(move.start)===clock).length!==1) return item;
    const [hour="0",minute="0"]=jstClock(item.end).split(":");
    if (Number(hour)*60+Number(minute)!==candidate.endMinute%1440) return item;
    if (gaps.some(gap=>Date.parse(gap.start)<Date.parse(item.end) && Date.parse(item.start)<Date.parse(gap.end))) return item;
    const sources=candidate.selected.sources.slice(0,100);
    const basis=sources.some(ref=>ref.kind==="conversation"||ref.kind==="transcript") ? "words" :
      sources.some(ref=>ref.kind==="pattern") ? "pattern" :
      sources.some(ref=>ref.kind==="calendar") ? "calendar" : "geo-time";
    const fromBasis = evidenceRank[candidate.endpointSources?.from ?? ""];
    const toBasis = evidenceRank[candidate.endpointSources?.to ?? ""];
    const endpointBasis = fromBasis && toBasis ? { from: fromBasis, to: toBasis } : undefined;
    return {...item,mode:"train" as const,modeSource:"rail" as const,transit:{
      version:1 as const,confidence:"inferred" as const,basis,sources,endpointBasis,
      legs:candidate.selected.legs.map(({line,lineId,from,to,via})=>({
        line,lineId,from,to,via,confidence:"inferred" as const,
      })),
    }};
  });
  const staged = saveDiarySchema.parse({...day,items});
  return saveDiarySchema.parse({...staged, items:staged.items && addReturns(staged.items,options)});
}

export function addReturns(items: DiaryItem[], options: StageOptions): DiaryItem[] {
  const output = [...items];
  const events = items.flatMap((item,i)=>item.kind==="gap" ? [] : [i]);
  // Insert backwards so the original event indices stay stable, including gaps.
  for (let n=events.length-3; n>=0; n--) {
    const i=events[n]!, j=events[n+1]!, k=events[n+2]!;
    let move=items[i]!;
    const wait=items[j]!, next=items[k]!;
    if (move.kind!=="move" || move.role || wait.kind!=="stay" ||
        (next.kind==="move" && next.role) || Date.parse(move.end)>Date.parse(wait.start)) continue;
    if (!move.transit?.legs.length) {
      if ((move.mode!=="train" && move.mode!=="unknown") || options.excluded?.includes(jstClock(move.start))) continue;
      const start=Date.parse(move.start), end=Date.parse(move.end);
      if (items.some(g=>g.kind==="gap" && Date.parse(g.start)<end && Date.parse(g.end)>start)) continue;
      const legs=inferArrival(move,wait,options);
      if (!legs?.length || legs.length>20 || legs.some(l=>l.via.length>100)) continue;
      move={...move,mode:"train",modeSource:"rail",transit:{legs,version:1,confidence:"inferred",basis:"geo-time",sources:[]}};
    }
    if (!move.transit) continue;
    const leg=move.transit.legs.at(-1);
    if (!leg || leg.overrunTo || leg.confidence==="unknown") continue;
    const observed=options.observedRail?.[new Date(move.start).toISOString()] as DiaryMove["transit"];
    const lastObserved=observed?.legs?.at?.(-1);
    const manual=move.transit.basis==="words" || Boolean(lastObserved && lastObserved.line===leg.line &&
      lastObserved.from===leg.from && lastObserved.to===leg.to && observed?.sources?.length);
    const turn=findTurnback(leg,wait,next,options.network,manual,options.geometries);
    if (!turn || output.length>=500) continue;
    const legs=turn.extension ? [...move.transit.legs,turn.extension] : [...move.transit.legs];
    if (legs.length>20) continue;
    legs[legs.length-1]={...legs.at(-1)!,overrunTo:turn.back.from};
    output[i]={...move,transit:{...move.transit,legs,confidence:turn.extension ? "inferred" : move.transit.confidence}};
    const back: DiaryMove={ kind:"move", role:"overrun-return", mode:"train", modeSource:"rail",
      start:wait.end, end:next.start, path:[turn.x,turn.y], distanceKm:turn.km,
      transit:{version:1, confidence:"inferred",basis:"geo-time",sources:[],legs:[turn.back]} };
    output.splice(j+1,0,back);
  }
  return output;
}

if(import.meta.main){
  const [input,options]=Bun.argv.slice(2);
  if (input === "--stdin") {
    const { day, evidence, markdownOnly } = await Bun.stdin.json();
    const source = markdownOnly ? { ...day, items: diaryItems(diaryEntrySchema.parse(day))
      .filter(item => Date.parse(item.end) > Date.parse(item.start)) } : day;
    console.log(JSON.stringify(stageDiaryTransit(source, evidence)));
  } else {
    if(!input||!options) throw new Error("Usage: bun scripts/stage-diary-transit.ts diary.json anchors.json");
    console.log(JSON.stringify(stageDiaryTransit(await Bun.file(input).json(),await Bun.file(options).json()),null,2));
  }
}
