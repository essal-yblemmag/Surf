import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import { point } from '@turf/helpers';
import type { Feature, Polygon, MultiPolygon, FeatureCollection } from 'geojson';

interface IndexedFeature {
  feature: Feature<Polygon | MultiPolygon>;
  bbox: [number, number, number, number];
}

let indexed: IndexedFeature[] | null = null;
let loading: Promise<void> | null = null;

function featureBbox(f: Feature<Polygon | MultiPolygon>): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const scan = (coords: unknown): void => {
    if (typeof (coords as number[])[0] === 'number') {
      const [x, y] = coords as [number, number];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    } else {
      for (const c of coords as unknown[]) scan(c);
    }
  };
  scan(f.geometry.coordinates);
  return [minX, minY, maxX, maxY];
}

/** Kick this off when create mode opens so it's ready before the user settles. */
export function loadLandPolygons(): Promise<void> {
  if (indexed) return Promise.resolve();
  if (!loading) {
    loading = (async () => {
      const res = await fetch(`${import.meta.env.BASE_URL}data/ne_land.json`);
      if (!res.ok) throw new Error(`coastline data HTTP ${res.status}`);
      const fc = (await res.json()) as FeatureCollection<Polygon | MultiPolygon>;
      indexed = fc.features.map((feature) => ({ feature, bbox: featureBbox(feature) }));
    })().catch((e) => {
      loading = null; // allow retry
      throw e;
    });
  }
  return loading;
}

export function landPolygonsReady(): boolean {
  return indexed !== null;
}

/** Requires loadLandPolygons() resolved; throws otherwise. */
export function isOnLand(lon: number, lat: number): boolean {
  if (!indexed) throw new Error('land polygons not loaded');
  const p = point([lon, lat]);
  for (const { feature, bbox } of indexed) {
    if (lon < bbox[0] || lon > bbox[2] || lat < bbox[1] || lat > bbox[3]) continue;
    if (booleanPointInPolygon(p, feature)) return true;
  }
  return false;
}
