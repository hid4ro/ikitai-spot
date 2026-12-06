import { SERVICE_MASTER, serviceIsLoop, serviceOrderedStations } from "../shared/service-master";
import { diaryTransitGeometry } from "../client/src/diary-transit";
import { haversineKm, type LngLat } from "../client/src/line-geometry";

type Row = { id: string; start: number; end: number; kind: "move" | "stay" | "gap"; text: string;
  from?: string; to?: string; displayKm?: number };
type Leg = { line: string; lineId: string; from: string; to: string; via: string[]; km: number };
type Candidate = { legs: Leg[]; min: number; max: number; matches: number };
export type Anchor = { point: LngLat; source: string; uncertaintyM?: number };
type RunOptions = { anchors: Record<string, Anchor>; excluded?: string[] };
const clock = (h: string, m: string) => (+h + (+h < 4 ? 24 : 0)) * 60 + +m;
const network = SERVICE_MASTER.map((service) => ({
  service, stations: serviceOrderedStations(service.id), loop: serviceIsLoop(service.id),
})).filter(({ stations }) => stations.length >= 2);
const stations = [...new Map(network.flatMap((n) => n.stations).map((s) => [s.id,s])).values()];

export function readTimeline(markdown: string): Row[] {
  const lines = (markdown.split(/^## 時系列\s*$/m)[1] ?? "").split(/^## /m)[0] ?? "";
  return lines.split("\n").flatMap((line) => {
    const m = /^- (\d{2}):(\d{2})[〜～](\d{2}):(\d{2}) (.+)$/.exec(line);
    if (!m) return [];
    const [,h="",min="",hh="",mm="",text=""] = m;
    const move = /^移動[:：]\s*(.*?) → (.*?)（約([\d.]+)km[、，]/.exec(text);
    const row: Row = { id: h+":"+min, start: clock(h,min), end: clock(hh,mm),
      kind: move ? "move" : text.startsWith("記録なし") ? "gap" : "stay", text };
    return [move ? { ...row, from: move[1], to: move[2], displayKm: Number(move[3]) } : row];
  });
}

function nearby(text: string, anchor?: Anchor) {
  const explicit = stations.filter((s) => text.includes(s.name + "駅"));
  const longest = Math.max(0,...explicit.map((s)=>s.name.length));
  if (longest) return explicit.filter((s)=>s.name.length === longest)
    .map((station)=>({station, km: anchor ? haversineKm(anchor.point,[station.lng,station.lat]) : 0}))
    .filter(({km})=>km <= 0.8);
  if (!anchor) return [];
  return stations.map((station)=>({station, km:haversineKm(anchor.point,[station.lng,station.lat])}))
    .filter(({km})=>km <= 0.8);
}

function candidates(from: string, to: string, fromAnchor: Anchor | undefined, toAnchor: Anchor | undefined,
  minutes: number, materials: Row[]) {
  const starts=nearby(from,fromAnchor), ends=nearby(to,toAnchor);
  const words=materials.map((r)=>r.text);
  const referencedLines = new Set(network.filter(({service})=>words.some((w)=>[service.displayName,...service.ledgerNames].some((n)=>w.includes(n)))).map(n=>n.service.id));
  const referencedStations = new Set(stations.filter((s)=>words.some((w)=>w.includes(s.name+"駅"))).map(s=>s.name));
  const choices: Candidate[]=[];
  function extend(id: string, legs: Leg[], used: Set<string>, walk: number, rail: number) {
    if (legs.length) {
      const goal=ends.find(({station})=>station.id===id);
      if (goal) {
        // Coarse screening interval, including walking and wait/transfer time.
        const walking=(walk+goal.km)*15;
        const min=rail/65*60+walking+3+(legs.length-1)*3;
        const max=rail/24*60+walking+12+(legs.length-1)*9;
        if(min<=minutes*1.25 && max>=minutes*0.75){
          const matches=legs.reduce((score,l)=>score+Number(referencedLines.has(l.lineId))*3+
            Number(referencedStations.has(l.from))+Number(referencedStations.has(l.to)),0);
          choices.push({legs,min,max,matches});
        }
        return;
      }
    }
    if (legs.length===3 || rail/65*60>minutes*1.25) return;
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
          if(!next) break;
          km+=haversineKm([prior.lng,prior.lat],[next.lng,next.lat]);
          if(next.id!==from.id){
            const leg={line:service.displayName,lineId:service.id,from:from.name,to:next.name,via:[...via],km};
            extend(next.id,[...legs,leg],new Set([...used,service.id]),walk,rail+km);
          }
          via.push(next.name);
          prior=next;
        }
      }
    }
  }
  for(const start of starts) extend(start.station.id,[],new Set(),start.km,0);
  choices.sort((a,b)=>b.matches-a.matches || a.legs.length-b.legs.length);
  return { starts:starts.map(s=>s.station.name), ends:ends.map(s=>s.station.name),
    candidates:choices.slice(0,8), totalCandidates:choices.length,
    selected:choices.length && (choices.length===1 || choices[0]!.matches>choices[1]!.matches ||
      choices[0]!.legs.length<choices[1]!.legs.length) ? choices[0] : null };
}

export function runTrial(markdown: string, options: RunOptions) {
  const rows=readTimeline(markdown);
  const moves=rows.filter(r=>r.kind==="move");
  const results=moves.map(row=>{
    const from=options.anchors[row.id+".from"], to=options.anchors[row.id+".to"];
    const evidence=rows.filter(r=>r.kind!=="gap" && r.start<=row.end+60 && r.end>=row.start-60);
    const ignored=options.excluded?.includes(row.id) ?? false;
    const result=ignored?null:candidates(row.from??"",row.to??"",from,to,row.end-row.start,evidence);
    return {id:row.id,ignored,fromSource:from?.source,toSource:to?.source,fromUncertaintyM:from?.uncertaintyM,toUncertaintyM:to?.uncertaintyM,evidence:evidence.map(r=>r.id),
      overlappingGaps:rows.filter(r=>r.kind==="gap" && r.start<row.end && r.end>row.start).map(r=>r.id),
      ...result, confidence:result?.selected?"inferred":"unknown",
      drawable:result?.selected?.legs.map(l=>Boolean(diaryTransitGeometry({...l,confidence:"inferred"})))??[]};
  });
  return {results, displayedRowKm:Math.round(moves.filter(r=>!options.excluded?.includes(r.id)).reduce((sum,r)=>sum+(r.displayKm??0),0)*10)/10};
}

if(import.meta.main){
  const [markdown,options]=Bun.argv.slice(2);
  if(!markdown||!options) throw new Error("Usage: bun scripts/trial-diary-routes.ts diary.md anchors.json");
  console.log(JSON.stringify(runTrial(await Bun.file(markdown).text(),await Bun.file(options).json()),null,2));
}
