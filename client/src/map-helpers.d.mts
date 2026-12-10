// Types for the bundled map helpers (map-helpers.mjs, copied from the
// platform's map runtime assets with ONE local deviation, documented in
// map-helpers.mjs itself: the unavailable callback receives the failure
// reason). Only the entry points this app uses are declared.
//
// The bundled runtime (assets/hatch-maps.js) also carries local patches,
// re-apply them if it is ever re-copied from the platform original:
// (1) the mount handle's getMap / fitBounds / flyTo passthroughs (see
// PlaceListMapHandle below), (2) the worker-probe timeout Q7 raised
// from 3 s to 10 s, so a busy main thread on a phone cannot fail the
// probe — and with it every mount — on a slow first load, and
// (3) the marker-content renderer (rD) renders a string as React text
// children instead of dangerouslySetInnerHTML: marker content derives
// from stored place labels, so a crafted spot name must display as
// text, never execute as markup. Callers that need styled marker
// content return an HTMLElement (the runtime moves the node in).

export type MapPlace = {
  label: string;
  lat: number;
  lng: number;
  [key: string]: unknown;
};

export type MapOverlay = {
  id: string;
  data: unknown;
  layers: {
    id: string;
    type: string;
    source: string;
    paint?: Record<string, unknown>;
    layout?: Record<string, unknown>;
    filter?: unknown[];
    /* Zoom gates (boundary hierarchy, 2026-11-22): the border
       layers appear at different zooms — municipality outlines
       only from zoom 7 / 7.5, so wide views show prefecture
       borders alone. Passed through to MapLibre's addLayer. */
    minzoom?: number;
    maxzoom?: number;
  }[];
};

/* Minimal shape of the underlying MapLibre map the runtime hands back
   through the patched handle (see the note in App.tsx): only the camera
   and source/layer calls the visited-map focus feature uses. */
export type MapLibreLike = {
  fitBounds: (
    bounds: [[number, number], [number, number]],
    options?: Record<string, unknown>,
  ) => void;
  flyTo: (options: Record<string, unknown>) => void;
  /* Stop any in-flight camera animation (MapLibre's Map.stop): a
     deliberate camera move first stops the previous tab's
     animation instead of fighting it (review round 1, finding 7).
     Optional: the declared shape is minimal, and a runtime
     without it simply skips the stop. */
  stop?: () => void;
  isStyleLoaded: () => boolean;
  once: (event: string, cb: () => void) => void;
  /* For the persistent focus highlight's tap handling: press start
     (mousedown / touchstart) and click both carry the canvas
     `point`, and the tap-vs-drag decision compares those points
     (tap-guard.ts) so a drag does not count as a tap while a tap
     made during a camera animation still does. The click's `point`
     also feeds the painted-shape hit test via
     queryRenderedFeatures; `lngLat` carries the tapped ground
     coordinate (the distribution map sorts its tap candidates by
     distance from it). */
  on: (
    event: string,
    cb: (e: { point?: unknown; lngLat?: { lng: number; lat: number } }) => void,
  ) => void;
  getCenter: () => { lng: number; lat: number };
  getBounds?: () => { getWest: () => number; getEast: () => number; getSouth: () => number; getNorth: () => number };
  unproject?: (point: [number, number]) => { lng: number; lat: number };
  project?: (coordinates: [number, number]) => { x: number; y: number };
  getBearing?: () => number;
  getPitch?: () => number;
  jumpTo?: (options: Record<string, unknown>) => void;
  setPadding?: (padding: { top: number; bottom: number; left: number; right: number }) => void;
  getPadding?: () => { top: number; bottom: number; left: number; right: number };
  cameraForBounds?: (bounds: [[number, number], [number, number]], options: Record<string, unknown>) => Record<string, unknown> | undefined;
  off?: (event: string, callback: () => void) => void;
  /* The map canvas element; the distribution map flips its cursor to
     a pointer while the reader hovers a dot. */
  getCanvas: () => { style: { cursor: string } };
  queryRenderedFeatures: (
    point: unknown,
    options?: { layers?: string[] },
  ) => { properties?: Record<string, unknown> | null }[];
  /* Re-measure the container after it was hidden (display:none) behind
     the other map sub-view and shown again. */
  resize: () => void;
  getSource: (id: string) => { setData: (data: unknown) => void } | undefined;
  /* Swap a layer's filter at runtime: the focus highlight hides
     the focused municipality from the NORMAL fill layers (its
     focus fill replaces it, so the two never stack darker), while
     the separate opacity-0 hit layers keep it tappable. */
  setFilter: (layerId: string, filter: unknown) => void;
  /* Repaint a layer in place: the 市区町村 / 路線 tab split swaps
     which overlay family is the hero and which is the ghost
     underlay by adjusting opacity / width on the live layers —
     no remount, no data reload (see map-variant.ts). */
  setPaintProperty: (layerId: string, name: string, value: unknown) => void;
  /* Show / hide a whole layer in place (the unridden-lines ghost
     only exists on the 路線 tab) — the layout twin of the paint
     swap above. */
  setLayoutProperty: (layerId: string, name: string, value: unknown) => void;
  addSource: (id: string, source: Record<string, unknown>) => void;
  /* beforeId inserts the layer below an existing one instead of on
     top — the boundary layers that arrive after the mount (background
     prefecture loads) use it to keep the boundary paint order. */
  addLayer: (layer: Record<string, unknown>, beforeId?: string) => void;
  getLayer: (id: string) => unknown;
  /* Raise a layer (to the top without beforeId): the 日記 tab lifts
     its footprints above the ghost underlay every paint, since a
     record layer added later (a background load, a remount reusing
     the map) would otherwise land on top of them. Optional so the
     minimal fakes in tests need not carry it. */
  moveLayer?: (id: string, beforeId?: string) => void;
};

export type PlaceListMapHandle = {
  selectPlace: (index: number | null) => void;
  destroy: () => void;
  /* Added by this artifact's local patch to hatch-maps.js: the stock
     handle only exposes selectPlace, which never moves the camera. */
  getMap: () => MapLibreLike | null;
  fitBounds: (
    bounds: [[number, number], [number, number]],
    options?: Record<string, unknown>,
  ) => void;
  flyTo: (options: Record<string, unknown>) => void;
};

/* Plain map mount (no place list): used by the all-spots distribution
   map, which draws every spot as an overlay dot and needs an explicit
   initial camera instead of the place-fit the list map performs. The
   runtime reads `center` as a { lat, lng } object. */
export function mountMap(
  container: HTMLElement,
  options: {
    center?: { lat: number; lng: number };
    zoom?: number;
    baseStyle?: "light" | "dark" | "grayscale";
    overlays?: MapOverlay[];
  },
  /* Receives the failure reason when the helper can name one:
     `unsupported:worker` / `unsupported:webgl` from the capability
     check, or the runtime's fatal-error message verbatim. */
  onUnavailable: (reason?: string) => void,
): PlaceListMapHandle | null;

export function mountPlaceListMap(
  container: HTMLElement,
  options: {
    places: MapPlace[];
    rows: HTMLElement[];
    baseStyle?: "light" | "dark" | "grayscale";
    selectedClass?: string;
    overlays?: MapOverlay[];
    /* Explicit initial camera (unification, subtask 1460): the
       runtime honors center/zoom when given and skips its
       place-fit — the unified map passes the spot tab's
       whole-country camera at mount time so it opens exactly
       as the old spot map did. Passed through to mountMap with
       the other options (see map-helpers.mjs). */
    center?: { lat: number; lng: number };
    zoom?: number;
    /* Replaces the default numbered-pin renderer; return "" to draw
       no marker at all (the visited map does this so wide-zoom fills
       stay visible, and selects via taps on the painted shapes).
       A returned string is rendered as plain text, never as HTML
       (local patch 3 above); return an HTMLElement for styled
       marker content. */
    marker?: (
      place: MapPlace,
      index: number,
      selected: boolean,
    ) => string | HTMLElement;
  },
  /* Same reason contract as mountMap's callback. */
  onUnavailable: (reason?: string) => void,
): PlaceListMapHandle | null;
