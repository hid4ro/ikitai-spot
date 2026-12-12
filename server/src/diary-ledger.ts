import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  resolveLoopSectionDirection, sectionsAreSameRide, serviceIsLoop, usableRiddenService,
  validateSectionEndpoints, resolveRiddenService, SERVICE_MASTER_VERSION, SERVICE_MATCH_VERSION,
  recordedSectionFitsService,
} from "../../shared/service-master";
import type { DiaryDB } from "./diary-rail";
import { riddenLines as lines, riddenLineSections as sections } from "./schema";

type Row=typeof lines.$inferSelect;
// Evaluate against the row SQLite locks, including legacy single-date sources.
const dates = sql`coalesce(${sections.diaryDates}, json_array(${sections.diaryDate}))`;
export type Ride={id:string;name:string;from:string;to:string;fromName:string;toName:string;via:string[]};
type Direction="inner"|"outer"|null;
type Pair={fromStationId:string;toStationId:string;direction:Direction};
export type Rules={
  canCreate:(ride:Ride)=>boolean;
  linked:(row:Row,id:string)=>boolean;
  validate:(ride:Ride)=>Pair|undefined;
  same:(id:string,a:Pair,b:Pair)=>boolean;
  fits:(id:string,s:Pair & {recordedServiceId:string|null})=>boolean;
};
const rules:Rules={
  canCreate:r=>r.name.length<=100 && resolveRiddenService({name:r.name}).service?.id===r.id,
  linked:(row,id)=>usableRiddenService(row)?.id===id,
  validate:r=>{
    const loop=serviceIsLoop(r.id);
    const direction=loop ? resolveLoopSectionDirection(r.id,r.from,r.via[0] ?? r.to) : null;
    if (validateSectionEndpoints(r.id,r.from,r.to,direction)) return;
    const flip=!loop && r.from>r.to;
    return {fromStationId:flip?r.to:r.from,toStationId:flip?r.from:r.to,direction};
  },
  same:sectionsAreSameRide,
  fits:recordedSectionFitsService,
};

// Keep an existing section id across retries, and release it only after its last diary source goes away.
export async function ledgerChanges(db:DiaryDB,date:string,rides:Ride[],policy=rules) {
  const rows=await db.select().from(lines);
  const saved=await db.select().from(sections);
  const changes:BatchItem<"sqlite">[]=[];
  const keep=new Set<number>();
  const added=new Map<number,Pair[]>();
  const hasDate=sql`exists (select 1 from json_each(${dates}) where value = ${date})`;
  for(const ride of rides) {
    const pair=policy.validate(ride);
    if(!pair) continue;
    let row=rows.find(r=>policy.linked(r,ride.id));
    if(!row && !rows.some(r=>r.name===ride.name) && policy.canCreate(ride)) {
      // The legacy name column has no unique index. Check and insert in one SQLite statement.
      await db.run(sql`INSERT INTO ridden_lines
        (name,first_ridden_on,service_id,service_link_source,service_match_version,master_version,created_at)
        SELECT ${ride.name},${date},${ride.id},'auto',${SERVICE_MATCH_VERSION},${SERVICE_MASTER_VERSION},${Date.now()}
        WHERE NOT EXISTS (SELECT 1 FROM ridden_lines WHERE name=${ride.name} OR service_id=${ride.id})`);
      const [winner]=await db.select().from(lines).where(eq(lines.name,ride.name));
      if(winner && policy.linked(winner,ride.id)) row=winner;
      if(row) rows.push(row);
    }
    if(!row || row.rideState==="full") continue;
    const riddenLineId=row.id;
    if(row.fromStationId && row.toStationId) {
      const primary={fromStationId:row.fromStationId,toStationId:row.toStationId,direction:null,recordedServiceId:row.recordedServiceId};
      if(policy.fits(ride.id,primary) && policy.same(ride.id,primary,pair)) continue;
    }
    const existing=saved.find(s=>s.riddenLineId===riddenLineId && policy.same(ride.id,
      {...s,direction:s.direction as Direction},pair));
    if(existing) {
      if(!existing.diaryDate || keep.has(existing.id)) continue;
      keep.add(existing.id);
    }
    const pairs=added.get(riddenLineId) ?? [];
    if(pairs.some(p=>policy.same(ride.id,p,pair))) continue;
    added.set(riddenLineId,[...pairs,pair]);
    // Reuse the stored orientation. A concurrent cancellation may have just
    // removed the last source, in which case this must insert again.
    const key=existing ?? pair;
    const flip=key.fromStationId!==ride.from;
    changes.push(db.insert(sections).values({
      riddenLineId,fromStationId:key.fromStationId,toStationId:key.toStationId,direction:key.direction,
      diaryDate:date,diaryDates:[date],recordedServiceId:ride.id,
      fromStationName:flip?ride.toName:ride.fromName,toStationName:flip?ride.fromName:ride.toName,
    }).onConflictDoUpdate({
      target:[sections.riddenLineId,sections.fromStationId,sections.toStationId,sql`coalesce(direction, '')`],
      set:{diaryDates:sql`json_insert(${dates}, '$[#]', ${date})`},
      setWhere:and(isNotNull(sections.diaryDate),sql`not ${hasDate}`),
    }));
    if(row.rideState==="unknown") {
      changes.push(db.update(lines).set({rideState:"partial"}).where(and(eq(lines.id,riddenLineId),eq(lines.rideState,"unknown"))));
    }
  }
  for(const section of saved) {
    if(rows.some(r=>r.id===section.riddenLineId && r.rideState==="full")) continue;
    if(!section.diaryDate || keep.has(section.id) ||
      !(section.diaryDates ?? [section.diaryDate]).includes(date)) continue;
    const where=and(eq(sections.id,section.id),isNotNull(sections.diaryDate),hasDate);
    const remaining=sql`(select json_group_array(value) from json_each(${dates}) where value <> ${date})`;
    // Both statements run in syncRail's atomic batch. Never drop another date
    // added after the snapshot, or a section since adopted by hand.
    changes.push(db.delete(sections).where(and(where,sql`json_array_length(${remaining}) = 0`)),
      db.update(sections).set({diaryDate:sql`json_extract(${remaining}, '$[0]')`,diaryDates:remaining}).where(where));
  }
  return changes;
}
