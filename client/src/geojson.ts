// Minimal GeoJSON geometry types shared by the client (bundled boundary
// asset + map overlay construction). Coordinates are [lng, lat] pairs,
// GeoJSON order — the map runtime takes overlay data in GeoJSON form.
export type GeoJsonGeometry =
  | { type: "Polygon"; coordinates: number[][][] }
  | { type: "MultiPolygon"; coordinates: number[][][][] };

/* Railway line geometry from the bundled lines asset (visited-lines.ts):
   every line is a MultiLineString in [lng, lat] coordinate order. */
export type GeoJsonLineGeometry = {
  type: "MultiLineString";
  coordinates: number[][][];
};

type RailGeometry = GeoJsonLineGeometry | { type: "LineString"; coordinates: number[][] };

/* Readonly variant: line-geometry.ts builds leg features with readonly
   coordinate tuples (readonly [number, number][]), and those features flow
   into drawableRailFeatures. This function only reads coordinates, so it
   accepts the readonly form too; the result keeps the mutable RailGeometry
   shape, which callers rely on (e.g. pushing station endpoints into the
   returned coordinates). */
export type ReadonlyRailGeometry =
  | { type: "MultiLineString"; coordinates: readonly (readonly (readonly number[])[])[] }
  | { type: "LineString"; coordinates: readonly (readonly number[])[] };

// The bundled Japan rail data includes broken ordinates such as [139, 0]
// and [10, 35]. Break the line at those points without joining the gap or
// moving any of its valid vertices. This is independent of the viewport.
export function drawableRailGeometry(geometry: RailGeometry | ReadonlyRailGeometry): RailGeometry {
  // Read-only use of the input: coordinates are never mutated here, so the
  // readonly form can be viewed through the mutable shape.
  const source = geometry as RailGeometry;
  const paths = source.type === "LineString" ? [source.coordinates] : source.coordinates;
  const valid = ([lng = NaN, lat = NaN]: number[]) =>
    lng >= 120 && lng <= 155 && lat >= 15 && lat <= 50;
  if (paths.every((path) => path.every(valid))) return source;
  const coordinates: number[][][] = [];
  for (const path of paths) {
    let run: number[][] = [];
    for (const point of path) {
      if (valid(point)) run.push(point);
      else {
        if (run.length >= 2) coordinates.push(run);
        run = [];
      }
    }
    if (run.length >= 2) coordinates.push(run);
  }
  return { type: "MultiLineString", coordinates };
}

export function drawableRailFeatures<Feature extends { geometry: RailGeometry | ReadonlyRailGeometry }>(
  features: readonly Feature[],
) {
  return features.map((feature) => ({
    ...feature,
    geometry: drawableRailGeometry(feature.geometry),
  }));
}
