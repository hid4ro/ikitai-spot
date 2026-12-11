import type { DiaryItem, TransitLeg } from "../shared/diary";
import { projectSection } from "../shared/rail-projection";
import type { LineGeometryMap } from "../client/src/line-geometry";
import { serviceIsLoop } from "../shared/service-master";
import { DIARY_RAIL_SERVICES, diaryRailStations } from "../shared/diary-rail-master";
import { diaryTransitGeometry } from "../client/src/diary-transit";
import { haversineKm, type LngLat } from "../client/src/line-geometry";
import { resolveHomonymousStations, selectDiaryEvidence, type ContextEvidence } from "./diary-evidence";

type Row = { id: string; start: number; end: number; kind: "move" | "stay" | "gap"; text: string;
  from?: string; to?: string; displayKm?: number };
type Leg = { line: string; lineId: string; from: string; to: string; via: string[]; km: number };
type Candidate = { legs: Leg[]; minutes: number; railKm: number; matches: number;
  sources: Pick<ContextEvidence,"kind"|"at"|"ref">[] };
const reference = ({kind,at,ref}:ContextEvidence)=>({kind,at,ref});
export type Anchor = { point: LngLat; source: string; uncertaintyM?: number; precision?: "fix" | "address" | "facility" | "locality" };
type AddressAnchor = Anchor & { address: string; precision: "fix" | "address" | "facility" | "locality" };
export type RunOptions = { anchors: Record<string, Anchor>; excluded?: string[]; addresses?: AddressAnchor[];
  geometries?: LineGeometryMap; network?: RailNetwork; context?: ContextEvidence[] };

const precision = { fix: 0, address: 1, facility: 2, locality: 3 };
function normalizeAddress(text: string) {
  return text.normalize("NFKC").replace(/[−‐‑‒–—ー](?=\d)/g,"-")
    .replace(/(\d+)丁目\s*(\d+)/g,"$1-$2")
    .replace(/(\d+)番(?:地)?\s*(\d+)/g,"$1-$2")
    .replace(/(\d+)号(?=\s|$)/g,"$1").replace(/\s+/g,"").trim();
}

function resolveAnchor(addresses: AddressAnchor[], text: string, fallback?: Anchor) {
  const key = normalizeAddress(text);
  const matches = addresses.filter((entry) => normalizeAddress(entry.address) === key)
    .sort((a,b) => precision[a.precision]-precision[b.precision] || (a.uncertaintyM??Infinity)-(b.uncertaintyM??Infinity));
  const best=matches[0];
  if (!best || (fallback && best.precision==="locality" &&
    (best.uncertaintyM??Infinity)>=(fallback.uncertaintyM??Infinity))) return fallback;
  if (matches.some(entry=>entry.precision===best.precision &&
    haversineKm(entry.point,best.point)>0.1)) return fallback;
  return best;
}
const clock = (h: string, m: string) => (+h + (+h < 4 ? 24 : 0)) * 60 + +m;
export const defaultRailNetwork = DIARY_RAIL_SERVICES.map((service) => ({
  service, stations: diaryRailStations(service.id), loop: serviceIsLoop(service.id),
})).filter(({ stations }) => stations.length >= 2);
export function readTimeline(markdown: string): Row[] {
  const lines = (markdown.split(/^## 時系列\s*$/m)[1] ?? "").split(/^## /m)[0] ?? "";
  return lines.split("\n").flatMap((line) => {
    const m = /^- (翌?)(\d{1,2}):(\d{2})[〜～](翌?)(\d{1,2}):(\d{2}) (.+)$/.exec(line);
    if (!m) return [];
    const [,nextStart,h="",min="",nextEnd,hh="",mm="",text=""] = m;
    const move = /^移動[:：]\s*(.*?) → (.*?)（約([\d.]+)km[、，]/.exec(text);
    const start = clock(h,min) + (nextStart && Number(h) >= 4 ? 1440 : 0);
    const end = clock(hh,mm) + (Number(hh) >= 4 && (nextEnd || (hh === "04" && mm === "00" && start > 240)) ? 1440 : 0);
    const row: Row = { id: h.padStart(2,"0")+":"+min, start, end,
      kind: move ? "move" : text.startsWith("記録なし") ? "gap" : "stay", text };
    return [move ? { ...row, from: move[1], to: move[2], displayKm: Number(move[3]) } : row];
  });
}

export type RailNetwork = readonly {
  service: Pick<typeof DIARY_RAIL_SERVICES[number], "id" | "displayName" | "ledgerNames" | "segments">;
  stations: ReturnType<typeof diaryRailStations>;
  loop: boolean;
}[];

const routeMinutes=(km:number, transfers:number)=>km/40*60+transfers*5;

function trialFor(network: RailNetwork) {
const stations = [...new Map(network.flatMap((n) => n.stations).map((s) => [s.id,s])).values()];

function namedStations(text: string) {
  const mentions = Array.from(text.matchAll(/駅/g)).flatMap(match => {
    const prefix = text.slice(0, match.index);
    const matches = stations.filter(station => prefix.endsWith(station.name));
    const longest = Math.max(0, ...matches.map(station => station.name.length));
    return matches.filter(station => station.name.length === longest);
  });
  return [...new Map(mentions.map(station => [station.id, station])).values()];
}

function stationDistrict(text: string) {
  const normalized = text.normalize("NFKC");
  // A named station district is a candidate, even without the 駅 suffix.
  // Requiring the numbered address form avoids matching city and ward names alone.
  const matches = stations.filter(({name}) => {
    const index = normalized.lastIndexOf(name);
    const suffix = normalized.slice(index + name.length);
    const sameNamedTown = normalized.includes(name + "市" + name + "町") && /^町\s*\d+丁目/.test(suffix);
    return index >= 0 && !/[東西南北上下中]/.test(normalized[index - 1] ?? "") &&
      (/^\s*\d+丁目/.test(suffix) || sameNamedTown);
  });
  const longest = Math.max(0,...matches.map((s)=>s.name.length));
  return matches.filter((s)=>s.name.length===longest);
}

function endpointObservation(rows: Row[], row: Row, side: "from" | "to") {
  const neighbor = rows[rows.indexOf(row)+(side==="from"?-1:1)];
  if (neighbor?.kind!=="stay") return;
  const delta=side==="from" ? row.start-neighbor.end : neighbor.start-row.end;
  if (delta < 0 || delta > 15) return;
  const stationMatches=namedStations(neighbor.text);
  if(stationMatches.length!==1) return;
  return { row:neighbor.id, station:stationMatches[0]!, minutes:delta };
}

function endpointCandidates(text: string, side: "from" | "to", anchor?: Anchor,
  observation?: ReturnType<typeof endpointObservation>, context: ContextEvidence[] = [],
  namedLineIds: string[] = []) {
  const precise=anchor?.precision==="fix" || anchor?.precision==="address";
  const distance=(station: typeof stations[number])=>anchor ? haversineKm(anchor.point,[station.lng,station.lat]):0;
  const places=(names:string[])=>stations.filter(s=>names.includes(s.name));
  const pick=(source:string, entries:typeof stations)=>({source,
    entries: resolveHomonymousStations(entries.filter(s=>!anchor || distance(s)<=(precise ? 0.8 : 3)),
      station=>network.some(n=>namedLineIds.includes(n.service.id) && n.stations.some(s=>s.id===station.id)))
      .map(station=>({station,km: precise ? distance(station) : 0})),
  });
  const explicit=namedStations(text);
  if(explicit.length) return pick("endpoint-station",explicit);
  // Preserve an explicitly written station even when the current master lacks it.
  if (/(?:^|[\s(、])[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+駅/u.test(text.replace(/道の駅/g,""))) {
    return pick("station-not-in-master",[]);
  }
  if(observation && (!anchor || distance(observation.station)<=3)) return pick("adjacent-stay",[observation.station]);
  const spoken=places(context.filter(c=>c.kind==="conversation"||c.kind==="transcript").flatMap(c=>c[side]?[c[side]!]:[]));
  if(spoken.length) return pick("spoken",spoken);
  const fixNear=precise?stations.filter(s=>distance(s)<=0.3):[];
  if(fixNear.length) return pick("fix-300m",fixNear);
  const pattern=places(context.filter(c=>c.kind==="pattern").flatMap(c=>c[side]?[c[side]!]:[]));
  const calendar=side==="to" ? places(context.filter(c=>c.kind==="calendar").flatMap(c=>c.to?[c.to]:[])) : [];
  const corroborating=new Set([...stationDistrict(text),...pattern,...calendar].map(s=>s.id));
  const fixSupported=precise?stations.filter(s=>distance(s)<=0.8 && corroborating.has(s.id)):[];
  if(fixSupported.length) return pick("fix-800m-supported",fixSupported);
  if(pattern.length) return pick("pattern",pattern);
  if(calendar.length) return pick("calendar",calendar);
  return pick("missing",[]);
}

function candidates(from: string, to: string, fromAnchor: Anchor | undefined, toAnchor: Anchor | undefined,
  minutes: number, observedKm: number, routeText: string, fromObservation?: ReturnType<typeof endpointObservation>,
  toObservation?: ReturnType<typeof endpointObservation>, context: ContextEvidence[] = []) {
  const markdownLines=network.filter(({service})=>[service.displayName,...service.ledgerNames]
    .some(name=>routeText.includes(name))).map(n=>n.service.id);
  const fromCandidates=endpointCandidates(from,"from",fromAnchor,fromObservation,context,markdownLines);
  const toCandidates=endpointCandidates(to,"to",toAnchor,toObservation,context,markdownLines);
  const starts=fromCandidates.entries, ends=toCandidates.entries;
  const fixedStations=namedStations(routeText).map(station=>station.name);

  const containsOrdered=(path:string[], ordered:string[])=>{
    let index=-1;
    return ordered.every(station=>{
      index=path.indexOf(station,index+1);
      return index>=0;
    });
  };
  const choices: Candidate[]=[];
  function extend(id: string, legs: Leg[], used: Set<string>, walk: number, rail: number, boardingId: string) {
    if (legs.length) {
      const goal=ends.find(({station})=>station.id===id);
      if (goal) {
        const travel=routeMinutes(rail,legs.length-1);
        const estimate=travel+(walk+goal.km)*15;
        const order=[legs[0]!.from,...legs.flatMap(leg=>[...leg.via,leg.to])];
        if (new Set(order).size!==order.length) return;
        if (observedKm>0 && Math.abs(rail-observedKm)<=observedKm*.4 &&
          estimate<=minutes*2 && minutes<=estimate*2 &&
          containsOrdered(order,fixedStations) && markdownLines.every(line=>legs.some(leg=>leg.lineId===line))) {
          const supports=(item:ContextEvidence)=> item.kind!=="calendar" &&
            (!item.from || item.from===order[0]) && (!item.to || item.to===order.at(-1)) &&
            containsOrdered(order,item.stations??[]) &&
            (item.lines??[]).every(line=>legs.some(leg=>leg.line===line));
          const usedEvidence=context.filter(item=>{
            if (item.kind==="calendar") return toCandidates.source==="calendar" && item.to===order.at(-1);
            return Boolean(item.from||item.to||item.lines?.length||item.stations?.length) && supports(item);
          });
          const matches=usedEvidence.some(item=>(item.kind==="conversation"||item.kind==="transcript")&&
            Boolean(item.lines?.length || item.stations?.length)) ? 2 :
            usedEvidence.some(item=>item.kind==="pattern") ? 1 : 0;
          choices.push({legs,minutes:travel,railKm:rail,matches,sources:usedEvidence.map(reference)});
        }
        return;
      }
    }
    if (!(observedKm>0 && minutes>0) || rail>observedKm*1.4 ||
      routeMinutes(rail,Math.max(0,legs.length-1))>minutes*2) return;
    const visited=new Set(legs.flatMap(leg=>[leg.from,...leg.via,leg.to]));
    for(const {service,stations:ordered,loop} of network){
      if(used.has(service.id)) continue;
      const list=loop ? ordered.slice(0,-1):ordered;
      const start=list.findIndex(s=>s.id===id);
      if(start<0) continue;
      for(const step of [-1,1]){
        const from=list[start]!;
        const via:string[]=[];
        let prior=from, km=0;
        for(let i=1;i<list.length;i++){
          const idx=start+i*step;
          const next=list[loop?(idx+list.length)%list.length:idx];
          if(!next || visited.has(next.name)) break;
          km+=haversineKm([prior.lng,prior.lat],[next.lng,next.lat]);
          if(next.id!==from.id){
            const leg={line:service.displayName,lineId:service.id,from:from.name,to:next.name,via:[...via],km};
            extend(next.id,[...legs,leg],new Set([...used,service.id]),walk,rail+km,boardingId);
          }
          via.push(next.name);
          prior=next;
        }
      }
    }
  }
  for(const start of starts) extend(start.station.id,[],new Set(),start.km,0,start.station.id);
  choices.sort((a,b)=>b.matches-a.matches || a.minutes-b.minutes);
  return { starts:starts.map(s=>s.station.name), ends:ends.map(s=>s.station.name),
    endpointSources: { from:fromCandidates.source, to:toCandidates.source },
    candidates:choices.slice(0,8), totalCandidates:choices.length,
    selected: choices[0] && (!choices[1] || choices[0].matches!==choices[1].matches ||
      Math.abs(choices[0].minutes-choices[1].minutes)>1e-6) ? choices[0] : null };
}

function runTrial(markdown: string, options: RunOptions) {
  const rows=readTimeline(markdown);
  const moves=rows.filter(r=>r.kind==="move");
  const date=/^# 自動日記 (\d{4}-\d{2}-\d{2})/m.exec(markdown)?.[1];
  const dayBase=date ? Date.parse(date+"T00:00:00+09:00") : NaN;
  const results=moves.map(row=>{
    const from=resolveAnchor(options.addresses??[],row.from??"",options.anchors[row.id+".from"]);
    const to=resolveAnchor(options.addresses??[],row.to??"",options.anchors[row.id+".to"]);
    const fromObservation=endpointObservation(rows,row,"from");
    const toObservation=endpointObservation(rows,row,"to");
    const evidence=rows.filter(r=>r.kind!=="gap" && r.start<=row.end+60 && r.end>=row.start-60);
    const context=selectDiaryEvidence(options.context??[],dayBase,row.start,row.end,row.displayKm??0);
    const ignored=options.excluded?.includes(row.id) ?? false;
    const result=ignored?null:candidates(row.from??"",row.to??"",from,to,row.end-row.start,row.displayKm??0,row.text,fromObservation,toObservation,context);
    return {id:row.id,endMinute:row.end,ignored,recordedStations:{from:namedStations(row.from??"").map(s=>s.name),
      to:namedStations(row.to??"").map(s=>s.name)},
      contextReferences:context.map(reference),fromSource:from?.source,toSource:to?.source,fromUncertaintyM:from?.uncertaintyM,toUncertaintyM:to?.uncertaintyM,
      endpointObservations:{from:fromObservation && {row:fromObservation.row, station:fromObservation.station.name},
        to:toObservation && {row:toObservation.row, station:toObservation.station.name}},evidence:evidence.map(r=>r.id),
      overlappingGaps:rows.filter(r=>r.kind==="gap" && r.start<row.end && r.end>row.start).map(r=>r.id),
      ...result, confidence:result?.selected?"inferred":"unknown",
      drawable:result?.selected?.legs.map(l=>Boolean(diaryTransitGeometry({...l,confidence:"inferred"})))??[]};
  });
  const possibleContinuations=moves.flatMap((first,index)=>{
    const second=moves[index+1];
    if(!second || second.start-first.end<0 || second.start-first.end>30 ||
      options.excluded?.some(id=>id===first.id||id===second.id)) return [];
    const between=rows.slice(rows.indexOf(first)+1,rows.indexOf(second));
    if(between.some(row=>row.kind==="gap" || /自宅|勤務先/.test(row.text)) ||
      rows.some(row=>row.kind==="gap" && row.start<second.start && row.end>first.end)) return [];
    const a=resolveAnchor(options.addresses??[],first.to??"",options.anchors[first.id+".to"]);
    const b=resolveAnchor(options.addresses??[],second.from??"",options.anchors[second.id+".from"]);
    const left=namedStations(first.to??"");
    const right=namedStations(second.from??"");
    const sameStation=left.some(station=>right.some(other=>station.id===other.id));
    const nearby=Boolean(a && b && haversineKm(a.point,b.point)<2);
    if(!sameStation && !nearby) return [];
    return [{ rows:[first.id,second.id], between:between.map(row=>row.id),
      basis:sameStation?"same-station":"nearby-endpoints", minutes:second.start-first.end }];
  });
  return {results, possibleContinuations, displayedRowKm:Math.round(moves.filter(r=>!options.excluded?.includes(r.id)).reduce((sum,r)=>sum+(r.displayKm??0),0)*10)/10};
}


  return { runTrial, namedStations, candidates };
}
const standard = trialFor(defaultRailNetwork);
export const namedStations = standard.namedStations;
export function runTrial(markdown: string, options: RunOptions) {
  return (options.network ? trialFor(options.network) : standard).runTrial(markdown, options);
}

// Reuse the trial search when the sidecar has coordinates but no matching Markdown row.
export function inferArrival(move: import("../shared/diary").DiaryMove, wait: DiaryItem, options:RunOptions) {
  const to=startPoint(wait), from=move.path[0];
  if (!to || !from || wait.kind!=="stay") return;
  const trial=options.network ? trialFor(options.network) : standard;
  const minutes=(Date.parse(move.end)-Date.parse(move.start))/60000;
  const anchor=(point:LngLat):Anchor=>({point,precision:"fix",source:"fix"});
  const result=trial.candidates("","",anchor(from),anchor(to),minutes,move.distanceKm,"");
  return result.selected?.legs.map(({line,lineId,from,to,via})=>({
    line,lineId,from,to,via,confidence:"inferred" as const,
  }));
}

if(import.meta.main){
  const [markdown,options]=Bun.argv.slice(2);
  if(!markdown||!options) throw new Error("Usage: bun scripts/trial-diary-routes.ts diary.md anchors.json");
  console.log(JSON.stringify(runTrial(await Bun.file(markdown).text(),await Bun.file(options).json()),null,2));
}



function startPoint(item: DiaryItem | undefined): LngLat | undefined {
  if (item?.kind === "move") return item.path[0];
  if (item?.kind === "stay" && item.lng !== null && item.lat !== null) return [item.lng, item.lat];
}

export function findTurnback(leg: TransitLeg, wait: DiaryItem, next: DiaryItem,
  network: RailNetwork = defaultRailNetwork, manual=false, assets?: LineGeometryMap):
  {x:LngLat; y:LngLat; km:number; back:TransitLeg; extension?: TransitLeg} | undefined {
  const x = startPoint(wait), y = startPoint(next);
  if (wait.kind !== "stay" || !x || !y || Date.parse(wait.end)-Date.parse(wait.start)>45*60000) return;
  const minutes = (Date.parse(next.start)-Date.parse(wait.end))/60000;
  const plausible = (km: number) => minutes >= routeMinutes(km,0)*0.5 && minutes <= routeMinutes(km,0)*2.5+2;
  const lines = network.filter(({service}) => service.displayName===leg.line && (!leg.lineId || service.id===leg.lineId));
  if (lines.length !== 1) return;
  const {service, stations} = lines[0]!;
  const names = [leg.from, ...leg.via, leg.to];
  const points = names.map(name => stations.find(s => s.name===name)).map((s): LngLat | undefined => s && [s.lng,s.lat]);
  const end = points.at(-1);
  if (!end) return;
  if (haversineKm(x,end)>0.3) {
    const prior = points.at(-2);
    if (!manual || !prior || haversineKm(y,end)>0.3 || haversineKm(x,end)<0.5) return;
    const keySet = new Set(service.segments.map(s=>s.formalLineKey));
    for (const lineKey of keySet) {
      const tail = projectSection(lineKey,end,x,assets);
      if (!tail || tail.km<0.3 || tail.km>8 || !plausible(tail.km)) continue;
      // The shortest approach must pass through Y, not reverse before it.
      const approach = projectSection(lineKey,prior,end,assets);
      const whole = projectSection(lineKey,prior,x,assets);
      if (!approach || !whole || Math.abs(whole.km-approach.km-tail.km)>0.01) continue;
      const stationName = [wait.place,wait.address].map(t=>t.normalize("NFKC")
        .match(/([^\s、/()駅]{1,190})駅/u)?.[1]).find(Boolean);
      const nearby = stations.filter(s=>haversineKm(x,[s.lng,s.lat])<=0.3);
      const known = resolveHomonymousStations(nearby,s=>s.name===stationName);
      const match = known.length===1 ? known[0] : known.find(s=>s.name===stationName);
      const name = match?.name ?? stationName ?? (leg.to.slice(0,170)+" の先（約 "+tail.km.toFixed(1)+"km）");
      const {fromPoint,toPoint}=tail;
      const base = {line:leg.line,lineId:service.id,via:[],confidence:"inferred" as const};
      return {x,y,km:tail.km,
        extension:{...base,from:leg.to,to:name,offMaster:match ? undefined : {lineKey,fromPoint,toPoint,stationName}},
        back:{...base,from:name,to:leg.to,offMaster:match ? undefined : {lineKey,fromPoint:toPoint,toPoint:fromPoint,stationName}}};
    }
    return;
  }
  let km = 0;
  for (let i=points.length-2; i>=0; --i) {
    const point = points[i];
    if (!point) return;
    const segment = service.segments.map(s=>projectSection(s.formalLineKey,point,points[i+1]!,assets)).find(Boolean);
    km += segment?.km ?? haversineKm(point,points[i+1]!);
    if (haversineKm(y,point)<=0.3 && haversineKm(point,end)>=0.5 && plausible(km)) {
      return { x, y, km, back: { line:leg.line, lineId:service.id, from:leg.to, to:names[i]!,
        via:names.slice(i+1,-1).reverse(), confidence:"inferred" as const } };
    }
  }
}
