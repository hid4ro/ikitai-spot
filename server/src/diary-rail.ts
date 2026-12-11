import { ledgerChanges, type Ride, type Rules } from "./diary-ledger";
import { eq, sql } from "drizzle-orm";
import type { LibSQLDatabase } from "drizzle-orm/libsql";
import { haversineKm, type LngLat } from "../../client/src/line-geometry";
import { DIARY_RAIL_SERVICES, diaryRailStations } from "../../shared/diary-rail-master";
import type { DiaryItem, TransitLeg } from "../../shared/diary";
import { serviceOrderedStations, type StationRef } from "../../shared/service-master";
import { resolveHomonymousStations } from "../../scripts/diary-evidence";
import * as schema from "./schema";

export type DiaryDB = LibSQLDatabase<typeof schema>;
type Line = {ledgerName?:string;id:string; name:string; keys:string[]; stations:readonly StationRef[]};
export const railCatalog: Line[] = DIARY_RAIL_SERVICES.map(service=>({
  id:service.id,name:service.displayName,ledgerName:service.ledgerNames[0],keys:service.segments.map(s=>s.formalLineKey),
  stations:serviceOrderedStations(service.id),
}));
const normalize = (s:string)=>s.normalize("NFKC").replace(/\s|\([^)]*\)/g,"").replace(/駅前?$/,"");

function endpoint(line: Line | undefined, name:string, point?:LngLat) {
  if (!line) return;
  const unique = [...new Map(line.stations.map(s=>[s.id,s])).values()];
  const nearby = unique.filter(s=>!point || haversineKm(point,[s.lng,s.lat])<=0.3);
  const named = nearby.filter(s=>normalize(name)===normalize(s.name));
  const choices = resolveHomonymousStations(named.length ? named : point ? nearby : [],()=>true);
  return choices.length===1 ? choices[0] : undefined;
}

export async function resolveDay(db:DiaryDB,date:string,items:DiaryItem[],catalog=railCatalog) {
  const candidates=await db.select().from(schema.stationCandidates);
  const rides:Ride[]=[];
  const pending:TransitLeg[]=[];
  const resolved = new Set<number>();
  const output=structuredClone(items);
  for (const item of output) {
    if (item.kind!=="move" || !item.transit) continue;
    for (const leg of item.transit.legs) {
      const off=leg.offMaster;
      const sameLine=catalog.filter(l=>l.name===leg.line && (!off || l.keys.includes(off.lineKey)));
      const line=sameLine.find(l=>l.id===leg.lineId) ?? (sameLine.length===1 ? sameLine[0] : undefined);
      const serviceId=line?.id ?? leg.lineId;
      const stations=serviceId && catalog===railCatalog ? diaryRailStations(serviceId) : [];
      if (leg.confidence==="unknown") continue;
      const resolveEndpoint = async (side:"from"|"to")=>{
        const name=leg[side];
        const station=stations.find(s=>s.name===name);
        const point:LngLat|undefined=off?.[side==="from"?"fromPoint":"toPoint"] ?? (station && [station.lng,station.lat]);
        const found=endpoint(line,name,point);
        const key=off?.lineKey ?? line?.keys[0];
        if (!key || !point) return found;
        const [lng,lat]=point;
        const isTurnback = (leg.overrunTo && side==="to") || (item.role && side==="from");
        const stationName=isTurnback && off?.stationName ? off.stationName : name.includes(" の先（約") ? null : name;
        const existing=candidates.find(c=>c.lineKey===key && (
          (stationName && c.stationName && normalize(c.stationName)===normalize(stationName)) ||
          haversineKm(point,[c.lng,c.lat])<=0.2));
        if (found) {
          if(existing && !existing.resolved) resolved.add(existing.id);
          return found;
        }
        if (!existing) {
          const category=!line && catalog.some(l=>l.keys.includes(key)) ? "D" :
            !line?.stations.length ? "A" : stationName && normalize(stationName)!==stationName ? "C" : "B";
          const reason={A:"系統未収録",B:"駅未収録",C:"駅名の表記",D:"系統名と線形の不一致"}[category];
          const source=leg.overrunTo || item.role ? "stay":"move";
          // Concurrent imports can see the same empty snapshot. Repeat the proximity guard at write time.
          const xScale=111195*Math.cos(lat*Math.PI/180);
          await db.run(sql`INSERT INTO diary_station_candidates
            (date,line,line_key,station_name,lng,lat,source,category,reason)
            SELECT ${date},${leg.line},${key},${stationName},${lng},${lat},${source},${category},${reason}
            WHERE NOT EXISTS (SELECT 1 FROM diary_station_candidates WHERE line_key=${key} AND
              (station_name=${stationName} OR
               (lng-${lng})*(lng-${lng})*${xScale*xScale}+(lat-${lat})*(lat-${lat})*111195*111195<=40000))`);
          const current=await db.select().from(schema.stationCandidates).where(eq(schema.stationCandidates.lineKey,key));
          candidates.push(...current.filter(c=>!candidates.some(prior=>prior.id===c.id)));
        }
        return undefined;
      };
      const from=await resolveEndpoint("from"), to=await resolveEndpoint("to");
      if (!line || !from || !to || from.id===to.id) {
        pending.push(leg);
        continue;
      }
      rides.push({id:line.id,name:line.ledgerName ?? line.name,from:from.id,to:to.id,fromName:from.name,toName:to.name,
        via:leg.via.flatMap(n=>line.stations.filter(s=>s.name===n).map(s=>s.id))});
      if (off) {
        leg.from=from.name;
        leg.to=to.name;
        leg.lineId=line.id;
        if (leg.overrunTo) leg.overrunTo=to.name;
        delete leg.offMaster;
      }
    }
  }
  return {items:output,pending,resolved,rides};
}

export async function syncRail(db:DiaryDB, incoming?:{date:string;items:DiaryItem[]},catalog=railCatalog,rules?:Rules) {
  // Retry only dates with unresolved endpoints, including on the first import after an upgrade.
  const dates=await db.selectDistinct({date:schema.pendingSections.date}).from(schema.pendingSections);
  const days=new Map<string,DiaryItem[]>();
  if (incoming) days.set(incoming.date,incoming.items);
  for (const {date} of dates) {
    if (days.has(date)) continue;
    const [day]=await db.select().from(schema.diaryEntries).where(eq(schema.diaryEntries.date,date));
    if (day) days.set(date,day.items);
  }
  for (const [date,items] of days) {
    const result=await resolveDay(db,date,items,catalog);
    const changes=await ledgerChanges(db,date,result.rides,rules);
    await db.batch([
      db.update(schema.diaryEntries).set({items:result.items}).where(eq(schema.diaryEntries.date,date)),
      db.delete(schema.pendingSections).where(eq(schema.pendingSections.date,date)),
      ...changes,
      ...result.pending.map(leg=>db.insert(schema.pendingSections).values({date,leg})),
      ...Array.from(result.resolved,id=>db.update(schema.stationCandidates).set({resolved:true}).where(eq(schema.stationCandidates.id,id))),
    ]);
  }
}
