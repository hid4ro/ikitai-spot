import { expect, test } from "bun:test";
import type { MapLibreLike } from "./map-helpers.mjs";
import { DIARY_LAYER_ORDER, diaryFeatures, paintDiary } from "./diary-map";

/* paintDiary reads the mode colors from CSS custom properties;
   the test only cares about layer order, so any color will do. */
(globalThis as { document?: unknown }).document ??= { documentElement: {} };
(globalThis as { getComputedStyle?: unknown }).getComputedStyle ??= () => ({ getPropertyValue: () => "#000" });

function fakeMap() {
  const order: string[] = [];
  const sources = new Map<string, { setData: (data: unknown) => void }>();
  const map = {
    addSource: (id: string) => sources.set(id, { setData: () => {} }),
    getSource: (id: string) => sources.get(id),
    addLayer: (layer: Record<string, unknown>, beforeId?: string) => {
      const id = String(layer.id);
      const at = beforeId ? order.indexOf(beforeId) : -1;
      if (at >= 0) order.splice(at, 0, id);
      else order.push(id);
    },
    getLayer: (id: string) => (order.includes(id) ? {} : undefined),
    moveLayer: (id: string, beforeId?: string) => {
      order.splice(order.indexOf(id), 1);
      const at = beforeId ? order.indexOf(beforeId) : -1;
      if (at >= 0) order.splice(at, 0, id);
      else order.push(id);
    },
    setPaintProperty: () => {},
    setLayoutProperty: () => {},
  };
  return { map: map as unknown as MapLibreLike, order };
}

const items = diaryFeatures([
  { kind: "move", start: "2026-01-10T09:00:00+09:00", end: "2026-01-10T09:30:00+09:00", mode: "walk", modeSource: "speed",
    distanceKm: 1, path: [[139, 35], [139.01, 35]] },
]);

test("the footprints stay above a record layer that joined after them (2026-12-09)", () => {
  const { map, order } = fakeMap();
  map.addLayer({ id: "visited-areas-fill" });
  paintDiary(map, items, null);
  expect(order.slice(-4)).toEqual([...DIARY_LAYER_ORDER]);
  // A ghost layer added on top later (a background load, a reused map).
  map.addLayer({ id: "ghost-spots-circle" });
  map.addLayer({ id: "visited-lines-color" });
  paintDiary(map, items, null);
  expect(order.slice(-4)).toEqual([...DIARY_LAYER_ORDER]);
  expect(order.indexOf("ghost-spots-circle")).toBeLessThan(order.indexOf("diary-unknown"));
});

test("with no diary data the order is left alone", () => {
  const { map, order } = fakeMap();
  paintDiary(map, items, null);
  map.addLayer({ id: "ghost-spots-circle" });
  paintDiary(map, null, null);
  expect(order.at(-1)).toBe("ghost-spots-circle");
});
