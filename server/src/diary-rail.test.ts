import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { readdir } from "node:fs/promises";
import { expect, test } from "bun:test";
import type { DiaryMove, TransitLeg } from "../../shared/diary";
import * as schema from "./schema";
import { syncRail } from "./diary-rail";

const date="2035-02-01";
const key="mock";
const stations=["仮甲","仮乙","仮丙"].map((name,i)=>({id:String(i+1),name,lat:1,lng:1+i*.0135}));
const line={id:"mock",name:"試験線α",keys:[key],stations};
const outbound:TransitLeg={line:line.name,lineId:line.id,from:"仮乙",to:"仮丙",via:[],confidence:"inferred",overrunTo:"仮丙",
  offMaster:{lineKey:key,fromPoint:[1.0135,1],toPoint:[1.027,1],stationName:"仮丙"}};
const back:TransitLeg={...outbound,from:"仮丙",to:"仮乙",overrunTo:undefined,
  offMaster:{...outbound.offMaster!,fromPoint:[1.027,1],toPoint:[1.0135,1]}};
function ride(leg:TransitLeg):DiaryMove {
  return {kind:"move",mode:"train",modeSource:"rail",start:date+"T01:00:00Z",end:date+"T01:03:00Z",
    path:[],distanceKm:1.5,transit:{version:1,confidence:"inferred",basis:"geo-time",sources:[],legs:[leg]}};
}

async function database(){
  const client=createClient({url:":memory:"});
  const dir=new URL("../../drizzle/",import.meta.url);
  for (const file of (await readdir(dir)).filter(f=>f.endsWith(".sql")).sort())
    await client.executeMultiple(await Bun.file(new URL(file,dir)).text());
  return {client,db:drizzle(client,{schema})};
}

test("one station for both directions, retries resolve the saved day",async()=>{
  const {client,db}=await database();
  try {
    const items=[ride(outbound),ride(back)];
    await db.insert(schema.diaryEntries).values({date,items,markdown:"original"});
    await Promise.all([0,1].map(()=>syncRail(db,{date,items},[{...line,stations:stations.slice(0,2)}])));
    expect(await db.select().from(schema.stationCandidates)).toHaveLength(1);
    expect(await db.select().from(schema.pendingSections)).toHaveLength(2);
    await syncRail(db,undefined,[line],rules);
    expect(await db.select().from(schema.riddenLineSections)).toHaveLength(1);
    expect(await db.select().from(schema.pendingSections)).toHaveLength(0);
    expect((await db.select().from(schema.stationCandidates))[0]?.resolved).toBe(true);
    const [day]=await db.select().from(schema.diaryEntries);
    expect(JSON.stringify(day?.items)).not.toContain("offMaster");
    expect(day?.markdown).toBe("original");
  } finally {client.close();}
});

import type { Rules } from "./diary-ledger";
const rules:Rules={
  canCreate:()=>true,linked:(row,id)=>row.serviceId===id,
  validate:r=>({fromStationId:r.from,toStationId:r.to,direction:null}),
  same:(_,a,b)=>[a.fromStationId,a.toStationId].sort().join() === [b.fromStationId,b.toStationId].sort().join(),
  fits:()=>true,
};

test("full rows and manual sections are preserved, identical diary dates reuse their section",async()=>{
  const {client,db}=await database();
  try {
    const items=[ride({...outbound,offMaster:undefined})];
    const save=(day=date,data=items)=>syncRail(db,{date:day,items:data},[line],rules);
    const sections=()=>db.select().from(schema.riddenLineSections);
    await db.insert(schema.riddenLines).values({name:line.name,serviceId:line.id,firstRiddenOn:date,rideState:"full"});
    await save();
    expect(await sections()).toHaveLength(0);
    await db.update(schema.riddenLines).set({rideState:"unknown"});
    await db.insert(schema.riddenLineSections).values({riddenLineId:1,fromStationId:"1",toStationId:"2"});
    const [manual]=await sections();
    await save();
    const saved=await sections();
    expect(saved).toHaveLength(2);
    expect((await db.select().from(schema.riddenLines))[0]?.rideState).toBe("partial");
    await save();
    expect(await sections()).toEqual(saved);
    await save("2035-02-02");
    await save(date,[]);
    expect((await sections())[1]?.diaryDate).toBe("2035-02-02");
    await save("2035-02-02",[]);
    expect(await sections()).toEqual([manual!]);
  } finally {client.close();}
});

test("concurrent retries retain one ledger section and skip unknown confidence",async()=>{
  const {client,db}=await database();
  try {
    const items=[ride({...back,offMaster:undefined})];
    await Promise.all([0,1].map(()=>syncRail(db,{date,items},[line],rules)));
    expect(await db.select().from(schema.riddenLines)).toHaveLength(1);
    expect(await db.select().from(schema.riddenLineSections)).toHaveLength(1);
    await syncRail(db,{date,items:[ride({...back,confidence:"unknown"})]},[line],rules);
    expect(await db.select().from(schema.riddenLineSections)).toHaveLength(0);
  } finally {client.close();}
});

const second = "2035-02-02", third = "2035-02-03";
function dailyRide(day: string) {
  const item = ride({...outbound, offMaster:undefined});
  return {...item, start:item.start.replace(date,day), end:item.end.replace(date,day)};
}

for (const seeded of [false,true]) {
  test(`concurrent dates share a ${seeded ? "previously recorded" : "new"} section through cancellation`,async()=>{
    const {client,db}=await database();
    try {
      const save=(day:string, cancel=false)=>syncRail(db,{date:day,items:cancel ? [] : [dailyRide(day)]},[line],rules);
      const check=async (...days:string[])=>{
        const sections=await db.select().from(schema.riddenLineSections);
        expect(sections).toHaveLength(1);
        expect(sections[0]!.diaryDates?.slice().sort()).toEqual(days);
        expect(sections[0]!.diaryDate).toBe(sections[0]!.diaryDates![0]!);
      };
      if (seeded) await save(date);
      await Promise.all([save(second),save(third)]);
      if (seeded) {
        await check(date,second,third);
        await save(date,true);
      }
      await check(second,third);
      await save(second,true);
      await check(third);
      await Promise.all([save(third,true),save(second)]);
      await check(second);
      await save(third);
      await Promise.all([save(second,true),save(third,true)]);
      expect(await db.select().from(schema.riddenLineSections)).toHaveLength(0);
    } finally { client.close(); }
  });
}

test("retry after diary upsert succeeds but the section write fails",async()=>{
  const {client,db}=await database();
  try {
    const items=[dailyRide(date)];
    const save=async ()=>{
      await db.insert(schema.diaryEntries).values({date,items,markdown:"original"})
        .onConflictDoUpdate({target:schema.diaryEntries.date,set:{items}});
      await syncRail(db,{date,items},[line],rules);
    };
    await client.execute(`CREATE TRIGGER fail_section BEFORE INSERT ON ridden_line_sections
      BEGIN SELECT RAISE(ABORT, 'simulated ledger failure'); END`);
    await expect(save()).rejects.toThrow();
    expect(await db.select().from(schema.diaryEntries)).toHaveLength(1);
    expect(await db.select().from(schema.riddenLineSections)).toHaveLength(0);
    await client.execute("DROP TRIGGER fail_section");
    await save();
    await save();
    expect(await db.select().from(schema.diaryEntries)).toHaveLength(1);
    expect(await db.select().from(schema.riddenLines)).toMatchObject([{rideState:"partial"}]);
    expect(await db.select().from(schema.riddenLineSections)).toMatchObject([{diaryDate:date,diaryDates:[date]}]);
  } finally { client.close(); }
});
