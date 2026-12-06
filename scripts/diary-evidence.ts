export type ContextEvidence = {
  kind: "conversation" | "transcript" | "calendar" | "pattern";
  at: string;
  ref?: string;
  stations?: string[];
  lines?: string[];
  from?: string;
  to?: string;
  distanceKm?: number;
};

const jstDay = (ms: number) => new Date(ms + 9 * 3_600_000);
const weekdayBand = (date: Date) => date.getUTCDay() % 6 !== 0;

export function selectDiaryEvidence(
  evidence: ContextEvidence[], dayBase: number, start: number, end: number, km: number,
) {
  const startMs=dayBase+start*60_000;
  const endMs=dayBase+end*60_000;
  const current=jstDay(startMs);
  const signature=(item: ContextEvidence)=>JSON.stringify([item.from,item.to,item.stations,item.lines]);
  const history=new Map<string,Set<string>>();
  const selected=evidence.filter(item=>{
    const at=Date.parse(item.at);
    if (!Number.isFinite(at)) return false;
    if (item.kind!=="pattern") return at>=startMs-30*60_000 && at<=endMs+30*60_000;
    if (!(km>0 && at<startMs && at>=startMs-30*86_400_000 &&
      item.distanceKm!==undefined && Math.abs(item.distanceKm-km)<=km*.25 &&
      item.from && item.to)) return false;
    const prior=jstDay(at);
    const timeDelta=Math.abs(prior.getUTCHours()*60+prior.getUTCMinutes()-start%1440);
    if (weekdayBand(prior)!==weekdayBand(current) || Math.min(timeDelta,1440-timeDelta)>45) return false;
    const key=signature(item);
    const days=history.get(key)??new Set<string>();
    days.add(prior.toISOString().slice(0,10));
    history.set(key,days);
    return true;
  });
  return selected.filter(item=>item.kind!=="pattern" || (history.get(signature(item))?.size??0)>=3);
}

export function resolveHomonymousStations<T extends {name:string}>(stations: T[], onNamedLine: (station:T)=>boolean) {
  const grouped = new Map<string,T[]>();
  for (const station of stations) {
    const sameName=grouped.get(station.name)??[];
    sameName.push(station);
    grouped.set(station.name,sameName);
  }
  return [...grouped.values()].flatMap(group=>{
    if(group.length===1) return group;
    const onLine=group.filter(onNamedLine);
    return onLine.length===1 ? onLine : [];
  });
}
