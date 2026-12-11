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
