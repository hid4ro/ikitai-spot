import { expect, test } from "bun:test";
import { findTurnback, type RailNetwork } from "./trial-diary-routes";
import type { DiaryStay, TransitLeg } from "../shared/diary";

const network: RailNetwork = [{
  service:{id:"mock", displayName:"試験線α",ledgerNames:[],segments:[]},
  stations:["仮甲","仮乙","仮丙"].map((name,i)=>({name,id:String(i),lat:1,lng:1+i*.0135})),loop:false,
}];
const leg:TransitLeg={line:"試験線α",lineId:"mock",from:"仮甲",via:["仮乙"],to:"仮丙",confidence:"confirmed"};
const time=(m:number)=>new Date(Date.UTC(2035,1,1,1,m)).toISOString();
const stay:DiaryStay={kind:"stay",start:time(10),end:time(22),lat:1,lng:1.027,place:"",address:"",municipality:"",isHome:false};
const next={...stay,start:time(25),end:time(90),lng:1.0135};
test("turn back only along the incoming service within spatial and time limits",()=>{
  expect(findTurnback(leg,stay,next,network)?.back).toMatchObject({from:"仮丙",to:"仮乙"});
  expect(findTurnback(leg,{...stay,end:time(70)},{...next,start:time(73)},network)).toBeUndefined();
  expect(findTurnback({...leg,lineId:"other"},stay,next,network)).toBeUndefined();
  expect(findTurnback({...leg,via:[]},stay,next,network)).toBeUndefined();
  expect(findTurnback(leg,stay,{...next,start:time(50)},network)).toBeUndefined();
  const near = network.map(n=>({...n,stations:n.stations.map(s=>s.name==="仮乙"?{...s,lng:1.0243}:s)}));
  expect(findTurnback(leg,stay,{...next,lng:1.0243,start:time(23)},near)).toBeUndefined();
});

import { addReturns } from "./stage-diary-transit";
import { turnbackLabel } from "../client/src/diary-view";
import type { DiaryMove } from "../shared/diary";
const move: DiaryMove={kind:"move",mode:"train",modeSource:"rail",start:time(0),end:time(10),distanceKm:3,
  path:[[1,1],[1.027,1]],transit:{version:1,basis:"words",confidence:"confirmed",sources:[],legs:[leg]}};
test("stage once and preserve the original observations",()=>{
  const gap={kind:"gap" as const,start:time(23),end:time(24)};
  const original=[move,stay,gap,next];
  const before=JSON.stringify(original);
  const options={anchors:{},network};
  const result=addReturns(original,options);
  expect(result[0]).toMatchObject({path:move.path,transit:{legs:[{...leg,overrunTo:"仮丙"}]}});
  expect(result[2]).toMatchObject({role:"overrun-return",start:stay.end,end:next.start,path:[[1.027,1],[1.0135,1]]});
  expect(result.slice(1).filter(i=>i.kind!=="move")).toEqual([stay,gap,next]);
  expect(JSON.stringify(original)).toBe(before);
  expect(addReturns(result,options)).toEqual(result);
  expect(turnbackLabel(result,0)).toContain("仮乙 で降りるつもりが 仮丙");
  expect(turnbackLabel(result,1)).toContain("待ち 12 分");
});

import type { LineGeometryMap } from "../client/src/line-geometry";
const geometries:LineGeometryMap={mock:{name:"試験線α",operator:"仮",color:"#aaa",
  geometry:{type:"MultiLineString",coordinates:[[[1,1],[1.04,1]]]}}};
const pair=network[0]!.stations.slice(0,2);
const short=[{...network[0]!,stations:pair,service:{...network[0]!.service,segments:[
  {formalLineName:"試験線α",formalLineKey:"mock",from:pair[0]!,to:pair[1]!}]}}];
test("off-master inference requires forward projection, a close fix and manual evidence",()=>{
  const incoming={...leg,via:[],to:"仮乙"};
  const detect=(at:DiaryStay,manual=true)=>findTurnback(incoming,at,next,short,manual,geometries);
  expect(detect({...stay,place:"仮丁駅前"})?.back.offMaster?.stationName).toBe("仮丁");
  expect(detect(stay)?.back.from).toContain("1.5km");
  expect(detect({...stay,lat:1.006})).toBeUndefined();
  expect(detect({...stay,lng:1.001})).toBeUndefined();
  expect(detect(stay,false)).toBeUndefined();
  const result=addReturns([{...move,transit:{...move.transit!,legs:[incoming]}},stay,next],
    {anchors:{},network:short,geometries});
  expect(result[0]).toMatchObject({transit:{confidence:"inferred",legs:[incoming,{overrunTo:detect(stay)!.back.from}]}});
});

import { stageDiaryTransit } from "./stage-diary-transit";
test("the complete staging path uses the injected network even without Markdown legs",()=>{
  const day={date:"2035-02-01",markdown:"original",items:[{...move,start:time(5),transit:undefined},stay,next]};
  const staged=stageDiaryTransit(day,{network,anchors:{}});
  expect(staged.markdown).toBe(day.markdown);
  expect(staged.items?.[2]).toMatchObject({role:"overrun-return"});
  expect(stageDiaryTransit(staged,{network,anchors:{}})).toEqual(staged);
  const observedRail={[time(5)]:{...move.transit,basis:"ledger",legs:[{...leg,via:[],to:"仮乙"}],
    sources:[{kind:"ledger",at:time(5)}]}};
  const estimated=stageDiaryTransit(day,{network:short,geometries,observedRail,anchors:{}});
  expect(estimated.items?.[2]).toMatchObject({role:"overrun-return",transit:{legs:[{offMaster:{lineKey:"mock"}}]}});
  expect(()=>stageDiaryTransit(estimated,{network:short,geometries:{},anchors:{}})).toThrow();
});
