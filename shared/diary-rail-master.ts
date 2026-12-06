import { SERVICE_MASTER, serviceOrderedStations, stationRefById, type ServiceMasterEntry, type StationRef } from "./service-master";

// Route-only station keys use verified operator station numbers. They are
// never written to the ride ledger as N02 group codes. Coordinates are
// N02-25 station points from rail-gap-map's Tokyo extract.
// https://github.com/isshiki/rail-gap-map/blob/main/web/data/tokyo/stations.geojson
const harajuku: StationRef = { id:"diary:JY19",name:"原宿",lng:139.70269,lat:35.67132 };
const ebisu: StationRef = { id:"diary:JY21",name:"恵比寿",lng:139.70873,lat:35.64701 };
const gotanda: StationRef = { id:"diary:JY23",name:"五反田",lng:139.72404,lat:35.625 };
const teleport: StationRef = { id:"diary:R04",name:"東京テレポート",lng:139.77806,lat:35.62709 };
const shimbamba: StationRef = { id:"diary:KK03",name:"新馬場",lng:139.74151,lat:35.61658 };
const kitashinagawa: StationRef = { id:"diary:KK02",name:"北品川",lng:139.73928,lat:35.62244 };
const aomonoyokocho: StationRef = { id:"diary:KK04",name:"青物横丁",lng:139.74313,lat:35.60919 };
const shinagawa=stationRefById("004095")!;

// Only the verified local section of the Keikyu Main Line is connected here.
// https://www.keikyu.co.jp/ride/kakueki/KK03.html
const keikyu: ServiceMasterEntry = {
  id:"diary-keikyu-main",pathId:"diary-keikyu-main",displayName:"京急本線",ledgerNames:["京急本線"],
  operator:"京浜急行電鉄",segments:[{formalLineName:"本線",formalLineKey:"本線|京浜急行電鉄",
    from:shinagawa,to:aomonoyokocho}],
  blocks:[{id:"diary-keikyu-main/local",from:shinagawa,to:aomonoyokocho,stations:[kitashinagawa,shimbamba]}],
  sources:["https://www.keikyu.co.jp/ride/kakueki/KK03.html"],
  verifiedAt:null,verificationStatus:"draft",
};

export const DIARY_RAIL_SERVICES: readonly ServiceMasterEntry[] = [...SERVICE_MASTER,keikyu];

export function diaryRailStations(serviceId: string): readonly StationRef[] {
  if(serviceId===keikyu.id) return [shinagawa,kitashinagawa,shimbamba,aomonoyokocho];
  const ordered=serviceOrderedStations(serviceId);
  // https://www.jreast.co.jp/map/pdf/map_tokyo.pdf
  if(serviceId==="yamanote") return ordered.flatMap(station=>{
    if(station.name==="大崎") return [station,gotanda];
    if(station.name==="目黒") return [station,ebisu];
    if(station.name==="渋谷") return [station,harajuku];
    return [station];
  });
  if(serviceId==="jr-saikyo") return ordered.flatMap(station=>station.name==="大崎" ? [station,ebisu]:[station]);
  // The bundled order runs from 新木場 toward 大崎.
  // https://www.twr.co.jp/route/tabid/102/Default.aspx
  if(serviceId==="rinkai") return ordered.flatMap(station=>station.name==="品川シーサイド" ? [teleport,station]:[station]);
  return ordered;
}
