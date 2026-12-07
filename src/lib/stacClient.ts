import { fetchJson } from './fetchJson';
import type { SatItem } from './types';
import type { Spot } from './types';
import { isMock, mockSatItems } from './mock';

const STAC_URL = 'https://earth-search.aws.element84.com/v1/search';
// Sentinel-2A flew from mid-2015; Earth Search's L2A archive is thin before
// 2018 but whatever exists is worth having (ERA5 waves/wind cover any date).
export const IMAGERY_START = '2016-01-01T00:00:00Z';
// Coarse pre-filter only — real screening is per-spot (SCL). 80 keeps even
// mostly-cloudy tiles whose gap might sit exactly over the spot (user request
// 2026-09-08; was 50).
const TILE_CLOUD_LT = 80;
const PAGE_LIMIT = 200;
// 10 years × ~90 tile-filtered scenes (duplicates included) must fit one sweep.
const MAX_PAGES = 8;

interface StacFeature {
  id: string;
  bbox?: unknown;
  properties: Record<string, unknown>;
  assets: Record<string, { href: string; [k: string]: unknown } | undefined>;
}

interface StacResponse {
  features: StacFeature[];
  links?: { rel: string; body?: Record<string, unknown>; merge?: boolean }[];
}

function isStacResponse(v: unknown): v is StacResponse {
  return !!v && typeof v === 'object' && Array.isArray((v as StacResponse).features);
}

export function normalizeFeature(f: StacFeature): SatItem | null {
  const dt = f.properties?.datetime;
  const cloud = f.properties?.['eo:cloud_cover'];
  const epsg =
    f.properties?.['proj:epsg'] ??
    f.assets?.visual?.['proj:epsg'] ??
    f.assets?.scl?.['proj:epsg'];
  const visual = f.assets?.visual?.href;
  const scl = f.assets?.scl?.href;
  const thumb = f.assets?.thumbnail?.href ?? '';
  if (
    typeof f.id !== 'string' || typeof dt !== 'string' || typeof cloud !== 'number' ||
    typeof epsg !== 'number' || typeof visual !== 'string' || typeof scl !== 'string'
  ) {
    return null;
  }
  const bbox =
    Array.isArray(f.bbox) && f.bbox.length >= 4 && f.bbox.every((n) => typeof n === 'number')
      ? (f.bbox as number[])
      : undefined;
  return {
    id: f.id,
    datetime: dt,
    cloudCover: cloud,
    bbox,
    epsg,
    visualHref: visual,
    sclHref: scl,
    thumbHref: typeof thumb === 'string' ? thumb : '',
  };
}

/** Distance (deg) from the spot to the nearest granule-footprint edge. */
function bboxMargin(item: SatItem, spot: Spot): number | null {
  const b = item.bbox;
  if (!b || b.length < 4) return null;
  const is3d = b.length >= 6;
  const [w, s] = [b[0], b[1]];
  const e = is3d ? b[3] : b[2];
  const n = is3d ? b[4] : b[3];
  return Math.min(spot.lon - w, e - spot.lon, spot.lat - s, n - spot.lat);
}

/** ~half the crop view (2.56 km) in degrees — enough margin to frame the spot fully. */
const MARGIN_DEG = 0.03;

/**
 * Same-day duplicates (overlapping UTM granules): prefer the granule that
 * contains the spot WITH MARGIN — a spot near a granule edge gets a padded,
 * partial view from that granule — then the lower tile cloud.
 */
export function dedupePerDay(items: SatItem[], spot?: Spot): SatItem[] {
  const hasMargin = (i: SatItem) => {
    if (!spot) return true;
    const m = bboxMargin(i, spot);
    return m === null || m >= MARGIN_DEG;
  };
  const byDay = new Map<string, SatItem>();
  for (const item of items) {
    const day = item.datetime.slice(0, 10);
    const cur = byDay.get(day);
    if (!cur) {
      byDay.set(day, item);
      continue;
    }
    const curOk = hasMargin(cur);
    const itemOk = hasMargin(item);
    if (itemOk !== curOk ? itemOk : item.cloudCover < cur.cloudCover) byDay.set(day, item);
  }
  return [...byDay.values()].sort((a, b) => b.datetime.localeCompare(a.datetime)); // newest first
}

/** All candidate scenes covering the spot, newest first, deduped per day. */
export async function searchImagery(spot: Spot, fromIso: string = IMAGERY_START): Promise<SatItem[]> {
  if (isMock()) return mockSatItems(spot);

  let body: Record<string, unknown> = {
    collections: ['sentinel-2-l2a'],
    intersects: { type: 'Point', coordinates: [spot.lon, spot.lat] },
    datetime: `${fromIso}/${new Date().toISOString()}`,
    query: { 'eo:cloud_cover': { lt: TILE_CLOUD_LT } },
    sortby: [{ field: 'properties.datetime', direction: 'desc' }],
    limit: PAGE_LIMIT,
  };

  const collected: SatItem[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetchJson<StacResponse>(
      STAC_URL,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      isStacResponse,
    );
    for (const f of res.features) {
      const item = normalizeFeature(f);
      if (item) collected.push(item);
    }
    const next = res.links?.find((l) => l.rel === 'next');
    if (!next?.body || res.features.length < PAGE_LIMIT) break;
    body = next.merge === false ? next.body : { ...body, ...next.body };
  }
  return dedupePerDay(collected, spot);
}
