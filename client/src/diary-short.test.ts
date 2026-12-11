import { expect, test } from "bun:test";
import { saveDiarySchema } from "../../shared/diary";
import { diaryFeatures } from "./diary-map";
import { diaryModeLabels } from "./diary-view";

test("legacy paths stay solid and cycling endpoint estimates use a separate map layer",()=>{
  const old:{date:string;markdown:string;items:import("../../shared/diary").DiaryMove[]}={date:"2035-02-01",markdown:"original",items:[{kind:"move",mode:"walk",modeSource:"speed",
    start:"2035-02-01T01:00:00Z",end:"2035-02-01T01:05:00Z",distanceKm:.4,path:[[1,1],[1.004,1]]}]};
  expect(saveDiarySchema.parse(old)).toEqual(old);
  expect(diaryFeatures(saveDiarySchema.parse(old).items!).features[0]?.properties).toMatchObject({confidence:"routed"});
  const day=saveDiarySchema.parse({...old,items:[{...old.items[0],mode:"cycle",modeSource:"speed-short",
    roadRoute:{basis:{road:1,gap:0,snapped:2,dropped:0,estimate:"endpoints"},
      geometry:[{kind:"road",coords:old.items[0]!.path}]}}]});
  expect(diaryModeLabels.cycle).toBe("自転車");
  expect(diaryFeatures(day.items!).features[0]?.properties).toMatchObject({confidence:"endpoints",mode:"cycle"});
});
