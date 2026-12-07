import type { SwellTrain } from './types';

/**
 * Surfline's LOTUS archive ("Historical" toggle on surfline.com) for the
 * user's own Premium account — swell partitions as Surfline shows them, for
 * the exact hour of a photo. Calls go straight from the browser to
 * services.surfline.com: Surfline's edge blocks non-browser clients (Node,
 * Python, PowerShell all got a Cloudflare 403 on 2026-10-11), so a proxy
 * can't help — only the real browser gets through. The token is the
 * `access_token` cookie from www.surfline.com, sent as a query parameter so
 * the request stays a "simple" CORS request (no preflight).
 *
 * Private use only: the user holds a Surfline Premium subscription; the
 * app never shares or multiplies these calls (one request per photo).
 */

const BASE = 'https://services.surfline.com';
const TOKEN_STORAGE = 'sv.surfline.token';

export function getSurflineToken(): string {
  try {
    return localStorage.getItem(TOKEN_STORAGE) ?? '';
  } catch {
    return '';
  }
}

export function setSurflineToken(token: string): void {
  try {
    if (token.trim()) localStorage.setItem(TOKEN_STORAGE, token.trim());
    else localStorage.removeItem(TOKEN_STORAGE);
  } catch {
    /* convenience only */
  }
}

export interface SurflineSwells {
  /** Epoch ms of the archive hour used (nearest to the capture time). */
  atMs: number;
  /** Surfline's local-time offset for the spot, hours. */
  utcOffset: number;
  /** Non-zero partitions, tallest first (what Surfline lists as primary/secondary/…). */
  trains: (SwellTrain & { power: number })[];
  /** Total swell power Surfline reports for that hour (kJ-ish units). */
  power: number | null;
  fetchedAt: string;
  /** Set when Surfline cannot cover this hour (before the 2010 archive, or no record) — don't ask again. */
  unavailable?: string;
}

export const SURFLINE_ARCHIVE_START_MS = Date.UTC(2010, 0, 3);

/** A stored "Surfline has nothing for this hour" marker. */
export function surflineUnavailable(reason: string): SurflineSwells {
  return { atMs: 0, utcOffset: 0, trains: [], power: null, fetchedAt: new Date().toISOString(), unavailable: reason };
}

/** Does this record carry real partitions (vs. an "unavailable" marker)? */
export function hasSurflineData(s: SurflineSwells | undefined | null): s is SurflineSwells {
  return !!s && !s.unavailable && s.trains.length > 0;
}

export interface SurflineSpotHit {
  id: string;
  name: string;
  breadcrumbs: string;
  lat: number | null;
  lon: number | null;
}

export class SurflineError extends Error {
  constructor(
    message: string,
    readonly kind: 'blocked' | 'auth' | 'http' | 'nodata',
  ) {
    super(message);
    this.name = 'SurflineError';
  }
}

async function surflineGet(path: string, params: Record<string, string>): Promise<unknown> {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
  } catch (e) {
    // A browser reports a CORS refusal (or a Cloudflare challenge the fetch
    // couldn't follow) as a bare network error.
    throw new SurflineError(
      `The browser could not reach Surfline (${e instanceof Error ? e.message : e}). Surfline's servers may not allow this site to call them directly.`,
      'blocked',
    );
  }
  const ct = res.headers.get('content-type') ?? '';
  if (res.status === 401 || res.status === 403) {
    throw new SurflineError(
      ct.includes('json')
        ? 'Surfline rejected the token — copy a fresh access_token cookie from surfline.com (Premium account).'
        : 'Surfline blocked the request (bot protection). Try again from the browser you use for surfline.com, logged in.',
      ct.includes('json') ? 'auth' : 'blocked',
    );
  }
  if (!res.ok) throw new SurflineError(`Surfline answered HTTP ${res.status}`, 'http');
  if (!ct.includes('json')) throw new SurflineError('Surfline answered with a page instead of data (bot protection).', 'blocked');
  return res.json();
}

interface SearchHit {
  _id: string;
  _type?: string;
  _index?: string;
  _source: Record<string, unknown>;
}

/** Any array of hit-like objects anywhere in the response (the grouping has changed before). */
function collectHits(node: unknown, out: SearchHit[], depth = 0): void {
  if (!node || depth > 6) return;
  if (Array.isArray(node)) {
    for (const n of node) collectHits(n, out, depth + 1);
    return;
  }
  if (typeof node !== 'object') return;
  const o = node as Record<string, unknown>;
  if (typeof o._id === 'string' && o._source && typeof o._source === 'object') {
    out.push(o as unknown as SearchHit);
    return;
  }
  for (const v of Object.values(o)) collectHits(v, out, depth + 1);
}

/** Spot search (public endpoint) — pick the Surfline spot that matches ours. */
export async function searchSurflineSpots(query: string): Promise<SurflineSpotHit[]> {
  const body = await surflineGet('/search/site', { q: query, querySize: '10', suggestionSize: '10' });
  const hits: SearchHit[] = [];
  collectHits(body, hits);
  const out: SurflineSpotHit[] = [];
  for (const h of hits) {
    const s = h._source;
    const loc = (s.location as { lat?: number; lon?: number } | undefined) ?? {};
    // A spot: typed as one, indexed as one, or simply a named thing with coordinates.
    const isSpot =
      h._type === 'spot' || (h._index ?? '').includes('spot') || (typeof s.name === 'string' && typeof loc.lat === 'number');
    if (!isSpot) continue;
    out.push({
      id: h._id,
      name: String(s.name ?? ''),
      breadcrumbs: ((s.breadCrumbs as string[] | undefined) ?? []).join(' › '),
      lat: typeof loc.lat === 'number' ? loc.lat : null,
      lon: typeof loc.lon === 'number' ? loc.lon : null,
    });
  }
  if (out.length === 0) {
    // Tell the user (and me) what the response looked like so the parser can be fixed.
    const groups = Array.isArray(body) ? (body as Record<string, unknown>[]) : [];
    const summary = groups
      .map((g, i) => {
        const h = g.hits as { total?: unknown; hits?: unknown[] } | undefined;
        const total = typeof h?.total === 'object' && h.total ? (h.total as { value?: number }).value : h?.total;
        const first = (h?.hits?.[0] as SearchHit | undefined)?._index ?? '';
        const sug = g.suggest && typeof g.suggest === 'object' ? Object.keys(g.suggest as object).join('+') : '';
        return `#${i}: ${h?.hits?.length ?? 0} hits (total ${total ?? '?'})${first ? ` [${first}]` : ''}${sug ? ` suggest:${sug}` : ''}`;
      })
      .join(' · ');
    throw new SurflineError(
      hits.length === 0
        ? `No Surfline results for "${query}" — ${summary || 'unexpected response'}`
        : `Surfline returned ${hits.length} hits but none looked like a spot — ${summary}`,
      'nodata',
    );
  }
  return out;
}

interface SwellRecord {
  timestamp: number;
  utcOffset: number;
  power?: number | null;
  swells?: { height: number; period: number; direction: number; power?: number }[];
}

const fmtDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Swell partitions at the archive hour nearest `captureIso`. Surfline's
 * `start` is the spot's LOCAL date, so two days from the UTC date before
 * the capture always bracket it (one request per photo).
 */
export async function fetchSurflineSwells(spotId: string, captureIso: string): Promise<SurflineSwells> {
  const token = getSurflineToken();
  if (!token) throw new SurflineError('No Surfline token — add it on the Account page.', 'auth');
  const captureMs = Date.parse(captureIso);
  if (captureMs < SURFLINE_ARCHIVE_START_MS) throw new SurflineError("Surfline's archive starts 2 Jan 2010.", 'nodata');
  const body = (await surflineGet('/kbyg/spots/forecasts/swells', {
    spotId,
    days: '2',
    intervalHours: '1',
    start: fmtDate(captureMs - 86400e3),
    'units[swellHeight]': 'M',
    cacheEnabled: 'true',
    accesstoken: token,
  })) as { data?: Record<string, SwellRecord[]> };
  const recs = body.data ? body.data[Object.keys(body.data)[0]] : undefined;
  if (!recs?.length) throw new SurflineError('Surfline has no swell record for that day.', 'nodata');
  const rec = recs.reduce((a, b) => (Math.abs(b.timestamp * 1000 - captureMs) < Math.abs(a.timestamp * 1000 - captureMs) ? b : a));
  const trains = (rec.swells ?? [])
    .filter((s) => s.height > 0 && s.period > 0)
    .sort((a, b) => b.height - a.height)
    .slice(0, 3)
    .map((s) => ({ height: s.height, period: s.period, direction: s.direction, power: s.power ?? 0 }));
  return {
    atMs: rec.timestamp * 1000,
    utcOffset: rec.utcOffset,
    trains,
    power: typeof rec.power === 'number' ? rec.power : null,
    fetchedAt: new Date().toISOString(),
  };
}
