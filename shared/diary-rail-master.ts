import { MIGRATED_RIDES, SERVICE_MASTER, serviceOrderedStations, stationRefById, type ServiceMasterEntry, type StationRef } from "./service-master";

// Route-only station keys use verified operator station numbers. They are
// never written to the ride ledger as N02 group codes. Coordinates are
// N02-25 station points from rail-gap-map's Tokyo extract.
// https://github.com/isshiki/rail-gap-map/blob/main/web/data/tokyo/stations.geojson
const ledgerStations = [
  ...SERVICE_MASTER.flatMap(service => serviceOrderedStations(service.id)),
  ...Object.values(MIGRATED_RIDES).flatMap(ride => [ride.from, ride.to]),
];

function diaryStation(station: StationRef): StationRef {
  const distance = (candidate: StationRef) =>
    Math.hypot((candidate.lng - station.lng) * 91_000, (candidate.lat - station.lat) * 111_195);
  return ledgerStations
    .filter((candidate): candidate is StationRef => Boolean(candidate && candidate.name === station.name))
    .filter(candidate => distance(candidate) <= 300)
    .sort((a, b) => a.id.localeCompare(b.id))[0] ?? station;
}

const harajuku: StationRef = diaryStation({ id:"diary:JY19",name:"原宿",lng:139.70269,lat:35.67132 });
const ebisu: StationRef = diaryStation({ id:"diary:JY21",name:"恵比寿",lng:139.70873,lat:35.64701 });
const gotanda: StationRef = diaryStation({ id:"diary:JY23",name:"五反田",lng:139.72404,lat:35.625 });
const teleport: StationRef = diaryStation({ id:"diary:R04",name:"東京テレポート",lng:139.77806,lat:35.62709 });
const shimbamba: StationRef = diaryStation({ id:"diary:KK03",name:"新馬場",lng:139.74151,lat:35.61658 });
const kitashinagawa: StationRef = diaryStation({ id:"diary:KK02",name:"北品川",lng:139.73928,lat:35.62244 });
const aomonoyokocho: StationRef = diaryStation({ id:"diary:KK04",name:"青物横丁",lng:139.74313,lat:35.60919 });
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

// N02 北総線, in the operator's station order from 東松戸 (HS05).
// https://www.hokuso-railway.co.jp/railway/station/
const hokusoAfterHigashiMatsudo = [
  { id: "diary:HS06", name: "松飛台", lng: 139.95757, lat: 35.775333 },
  { id: "diary:HS07", name: "大町", lng: 139.97334, lat: 35.77515 },
  { id: "diary:HS08", name: "新鎌ヶ谷", lng: 139.998355, lat: 35.77961 },
  { id: "diary:HS09", name: "西白井", lng: 140.031745, lat: 35.78444 },
  { id: "diary:HS10", name: "白井", lng: 140.054075, lat: 35.78475 },
  { id: "diary:HS11", name: "小室", lng: 140.076063, lat: 35.787038 },
  { id: "diary:HS12", name: "千葉ニュータウン中央", lng: 140.116263, lat: 35.80022 },
].map(diaryStation);

export const DIARY_RAIL_SERVICES: readonly ServiceMasterEntry[] = [...SERVICE_MASTER,keikyu];

export function diaryRailStations(serviceId: string): readonly StationRef[] {
  if(serviceId===keikyu.id) return [shinagawa,kitashinagawa,shimbamba,aomonoyokocho];
  const ordered=serviceOrderedStations(serviceId).map(diaryStation);
  if (serviceId === "hokuso") return ordered.flatMap(station =>
    station.name === "東松戸" ? [station, ...hokusoAfterHigashiMatsudo] : [station]);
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

export function diaryNamedStationPoint(label: string): [number, number] | undefined {
  const normalized = label.trim();
  const stations = DIARY_RAIL_SERVICES.flatMap(service => diaryRailStations(service.id))
    .filter(station => normalized.endsWith(station.name + "駅"));
  const longest = Math.max(0, ...stations.map(station => station.name.length));
  const matches = stations.filter(station => station.name.length === longest);
  const first = matches[0];
  if (first && matches.every(station =>
    Math.hypot(station.lng - first.lng, station.lat - first.lat) <= 0.003)) {
    return [first.lng, first.lat];
  }
}
