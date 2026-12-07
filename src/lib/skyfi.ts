import { fetchJson } from './fetchJson';
import type { Spot } from './types';

/**
 * SkyFi commercial-archive availability check ("did a real satellite shoot
 * my firing day?"). Uses the user's own API key (entered on the Account
 * page, stored locally). Archive SEARCH is free — only ordering costs — and
 * the strip thumbnails are plain <img>-loadable. The web app's zoomable
 * preview tiles are session-gated (probed 2026-09-09: blank via API key),
 * so detailed evaluation pairs the hit with OUR same-day Sentinel-2 image,
 * and purchase happens on skyfi.com.
 */

const KEY_STORAGE = 'sv.skyfi.key';
const PROXY_STORAGE = 'sv.skyfi.proxy';

/**
 * Where the CORS-less SkyFi API is reached. The dev/preview server proxies
 * `/skyfi-api` itself; a static host (GitHub Pages) has no server, so the
 * user points this at their own free Cloudflare Worker (see
 * `serverless/skyfi-proxy/`). Empty on a static host = SkyFi check disabled.
 */
export function getSkyfiProxy(): string {
  try {
    const stored = localStorage.getItem(PROXY_STORAGE);
    if (stored) return stored.replace(/\/+$/, '');
  } catch {
    /* fall through to the default */
  }
  return import.meta.env.DEV ? '/skyfi-api' : '';
}

export function setSkyfiProxy(url: string): void {
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (clean) localStorage.setItem(PROXY_STORAGE, clean);
    else localStorage.removeItem(PROXY_STORAGE);
  } catch {
    /* convenience only */
  }
}

export function skyfiAvailable(): boolean {
  return !!getSkyfiKey() && !!getSkyfiProxy();
}

export function getSkyfiKey(): string {
  try {
    return localStorage.getItem(KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

export function setSkyfiKey(key: string): void {
  try {
    if (key.trim()) localStorage.setItem(KEY_STORAGE, key.trim());
    else localStorage.removeItem(KEY_STORAGE);
  } catch {
    /* convenience only */
  }
}

export interface SkyfiHit {
  archiveId: string;
  timestamp: string;
  provider: string;
  gsdCm: number;
  cloudPct: number;
  priceKm2: number;
  minKm2: number;
  openData: boolean;
  thumbUrl: string | null;
}

/** ~1.5 km box around the spot as WKT (SkyFi wants an AOI polygon). */
export function spotAoiWkt(spot: Pick<Spot, 'lat' | 'lon'>, halfKm = 0.75): string {
  const dLat = halfKm / 111.32;
  const dLon = halfKm / (111.32 * Math.cos((spot.lat * Math.PI) / 180));
  const w = (spot.lon - dLon).toFixed(5);
  const e = (spot.lon + dLon).toFixed(5);
  const s = (spot.lat - dLat).toFixed(5);
  const n = (spot.lat + dLat).toFixed(5);
  return `POLYGON((${w} ${s},${e} ${s},${e} ${n},${w} ${n},${w} ${s}))`;
}

interface RawArchive {
  archiveId?: unknown;
  productType?: unknown;
  provider?: unknown;
  captureTimestamp?: unknown;
  gsd?: unknown;
  cloudCoveragePercent?: unknown;
  priceForOneSquareKm?: unknown;
  minSqKm?: unknown;
  openData?: unknown;
  thumbnailUrls?: Record<string, unknown>;
}

interface ArchivesResponse {
  archives?: RawArchive[];
}

/** Pure mapper: optical (DAY) commercial hits, best (lowest cloud) first. */
export function parseArchiveHits(res: ArchivesResponse): SkyfiHit[] {
  const hits: SkyfiHit[] = [];
  for (const a of res.archives ?? []) {
    if (a.productType !== 'DAY') continue; // optical only — SAR/MS covered by our own pipeline
    if (typeof a.archiveId !== 'string' || typeof a.captureTimestamp !== 'string') continue;
    const thumb = a.thumbnailUrls?.['300x300'];
    hits.push({
      archiveId: a.archiveId,
      timestamp: a.captureTimestamp,
      provider: typeof a.provider === 'string' ? a.provider : '?',
      gsdCm: typeof a.gsd === 'number' ? Math.round(a.gsd) : 0,
      cloudPct: typeof a.cloudCoveragePercent === 'number' ? Math.round(a.cloudCoveragePercent) : 100,
      priceKm2: typeof a.priceForOneSquareKm === 'number' ? a.priceForOneSquareKm : 0,
      minKm2: typeof a.minSqKm === 'number' ? a.minSqKm : 0,
      openData: a.openData === true,
      thumbUrl: typeof thumb === 'string' ? thumb : null,
    });
  }
  return hits.filter((h) => !h.openData).sort((x, y) => x.cloudPct - y.cloudPct);
}

const cache = new Map<string, Promise<SkyfiHit[]>>();

/** Commercial optical captures over the spot on this day (±12 h). */
export function searchSkyfiDay(spot: Spot, dayIso: string, apiKey: string): Promise<SkyfiHit[]> {
  const cacheKey = `${spot.id}|${dayIso}`;
  let p = cache.get(cacheKey);
  if (!p) {
    const from = new Date(Date.parse(`${dayIso}T00:00:00Z`) - 12 * 3600e3).toISOString();
    const to = new Date(Date.parse(`${dayIso}T00:00:00Z`) + 36 * 3600e3).toISOString();
    const proxy = getSkyfiProxy();
    if (!proxy) {
      return Promise.reject(
        new Error('No SkyFi proxy configured — set one on the Account page (needed when the app is hosted).'),
      );
    }
    p = fetchJson<ArchivesResponse>(`${proxy}/archives`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Skyfi-Api-Key': apiKey },
      body: JSON.stringify({ aoi: spotAoiWkt(spot), fromDate: from, toDate: to }),
    }).then(parseArchiveHits);
    p.catch(() => cache.delete(cacheKey));
    cache.set(cacheKey, p);
  }
  return p;
}
