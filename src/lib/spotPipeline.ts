import type { PipelineState, SatItem, Spot, SpotImagery, TideFit } from './types';
import { searchImagery, IMAGERY_START } from './stacClient';
import { screenItem } from './cloudScreen';
import { cacheCrop } from './cogReader';
import {
  fetchYearData, extractConditions, fetchRecentSeaLevel, fetchMeanWaveHeight, condIsEmpty, type GeoPoint,
} from './marineClient';
import { fitTide } from './tideHarmonics';
import {
  loadImagery, saveImagery, loadTideFit, saveTideFit, purgeSpotData,
  loadOffshorePoint, saveOffshorePoint, loadMeanHs, saveMeanHs, saveCropBlob, K,
} from './storage';
import { del } from 'idb-keyval';
import { computeOffshorePoint, offshoreCandidates, pickByExposure, type OffshorePoint } from './offshore';
import { loadLandPolygons, isOnLand } from './landWater';
import { isMock, mockConditions, mockScreen, mockTideFit } from './mock';

const SCREEN_CONCURRENCY = 4;

/**
 * Crop pre-caching is latency-bound (several range requests per scene), so
 * on a phone two workers left the connection mostly idle. Browsers cap
 * concurrent connections per host at six anyway; back off only on a
 * connection that says it is slow or metered.
 */
function cacheConcurrency(): number {
  const c = (navigator as { connection?: { effectiveType?: string; saveData?: boolean } }).connection;
  if (c?.saveData) return 2;
  if (c?.effectiveType === '2g' || c?.effectiveType === 'slow-2g') return 2;
  if (c?.effectiveType === '3g') return 4;
  return 6;
}
const PERSIST_EVERY = 8;
/** Look for newly published scenes at most this often. */
const REFRESH_MS = 12 * 3600e3;

export interface PipelineSnapshot {
  state: PipelineState;
  items: SatItem[];
}

interface Entry {
  state: PipelineState;
  items: SatItem[];
  /** Stable identity for useSyncExternalStore; replaced only in notify(). */
  snapshot: PipelineSnapshot;
  running: boolean;
  listeners: Set<() => void>;
}

const entries = new Map<string, Entry>();

function entry(spotId: string): Entry {
  let e = entries.get(spotId);
  if (!e) {
    const state: PipelineState = {
      status: 'idle', total: 0, screened: 0, kept: 0, condDone: 0, condTotal: 0, cacheDone: 0, cacheTotal: 0,
    };
    const items: SatItem[] = [];
    e = { state, items, snapshot: { state, items }, running: false, listeners: new Set() };
    entries.set(spotId, e);
  }
  return e;
}

export function subscribePipeline(spotId: string, cb: () => void): () => void {
  const e = entry(spotId);
  e.listeners.add(cb);
  return () => e.listeners.delete(cb);
}

export function getPipelineSnapshot(spotId: string): PipelineSnapshot {
  return entry(spotId).snapshot;
}

function notify(e: Entry): void {
  e.snapshot = { state: { ...e.state }, items: [...e.items] };
  for (const cb of e.listeners) cb();
}

function recount(e: Entry): void {
  e.state.total = e.items.length;
  e.state.screened = e.items.filter((i) => i.screen).length;
  e.state.kept = e.items.filter((i) => i.screen?.verdict === 'keep').length;
  const kept = e.items.filter((i) => i.screen?.verdict === 'keep');
  e.state.condTotal = kept.length;
  e.state.condDone = kept.filter((i) => i.cond).length;
}

async function persist(spotId: string, e: Entry, complete: boolean, lastSearchIso: string): Promise<void> {
  const imagery: SpotImagery = {
    updatedAt: new Date().toISOString(),
    complete,
    lastSearchIso,
    items: e.items,
  };
  await saveImagery(spotId, imagery);
}

/**
 * The "best offshore buoy": marine conditions are sampled at the most
 * EXPOSED open-water point near the spot — candidates come from the land
 * polygons, the winner from the wave model's own climatology (mean Hs over
 * ~4 months). Pure geometry picked sheltered cells on reef coasts (Siargao:
 * 0.4 m where Surfline said 1.3 m). Failures are not persisted as final:
 * a geometric/failed result is retried on the next run.
 */
async function ensureOffshorePoint(spot: Spot): Promise<OffshorePoint> {
  if (spot.marineRef) {
    const manual: OffshorePoint = { lat: spot.marineRef.lat, lon: spot.marineRef.lon, moved: true, method: 'manual', meanHs: null };
    await saveOffshorePoint(spot.id, manual);
    return manual;
  }
  const stored = await loadOffshorePoint(spot.id);
  if (stored?.method === 'exposure') return stored;
  if (isMock()) return { lat: spot.lat, lon: spot.lon, moved: false, method: 'exposure', meanHs: null };

  let isLand: ((lon: number, lat: number) => boolean) | null = null;
  try {
    await loadLandPolygons();
    isLand = (lon, lat) => isOnLand(lon, lat);
  } catch (err) {
    console.warn('coastline data unavailable — sampling marine data at the spot for now', err);
    return stored ?? { lat: spot.lat, lon: spot.lon, moved: false, method: 'geometric' };
  }

  const cands = offshoreCandidates(spot.lat, spot.lon, isLand);
  if (cands.length > 0) {
    // Climatology is per model cell and changes slowly — cache it so
    // neighbouring spots (and re-runs) don't each burn 24 four-month requests
    // of Open-Meteo quota.
    const meanHs = await Promise.all(
      cands.map(async (c) => {
        const cached = await loadMeanHs(c);
        if (cached !== undefined) return cached;
        try {
          const v = await fetchMeanWaveHeight(c);
          await saveMeanHs(c, v);
          return v;
        } catch {
          return null;
        }
      }),
    );
    const i = pickByExposure(cands, meanHs);
    if (i !== null) {
      const c = cands[i];
      const point: OffshorePoint = {
        lat: c.lat,
        lon: c.lon,
        moved: c.km > 0,
        method: 'exposure',
        meanHs: meanHs[i] ?? null,
      };
      await saveOffshorePoint(spot.id, point);
      return point;
    }
  }
  // Climatology unavailable (or no open-water candidate): geometric for now, retry later.
  const geo = computeOffshorePoint(spot.lat, spot.lon, isLand);
  await saveOffshorePoint(spot.id, geo);
  return geo;
}

async function ensureTideFit(spot: Spot, marinePoint: GeoPoint): Promise<TideFit | null> {
  const stored = await loadTideFit(spot.id);
  if (stored) {
    if (stored.mllwOffset === undefined || stored.latOffset === undefined) {
      // Older fit from before the datum offsets: derive them from the
      // stored constituents — no refetch needed.
      const { computeDatumOffsets } = await import('./tideHarmonics');
      const datums = computeDatumOffsets(stored);
      stored.mllwOffset = datums.mllw;
      stored.latOffset = datums.lat;
      await saveTideFit(spot.id, stored);
    }
    return stored;
  }
  if (isMock()) {
    const fit = mockTideFit();
    await saveTideFit(spot.id, fit);
    return fit;
  }
  try {
    const { timesMs, heights } = await fetchRecentSeaLevel(marinePoint);
    const fit = fitTide(timesMs, heights);
    await saveTideFit(spot.id, fit);
    return fit;
  } catch (err) {
    console.warn('tide fit unavailable', err);
    return null; // spot may be outside the sea-level model's grid
  }
}

async function runScreening(spot: Spot, e: Entry, lastSearchIso: string): Promise<void> {
  const todo = e.items.filter((i) => !i.screen);
  let sincePersist = 0;
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const idx = cursor++;
      if (idx >= todo.length) return;
      const item = todo[idx];
      item.screen = isMock() ? mockScreen(item) : await screenItem(item, spot);
      recount(e);
      sincePersist++;
      if (sincePersist >= PERSIST_EVERY) {
        sincePersist = 0;
        await persist(spot.id, e, false, lastSearchIso);
      }
      notify(e);
    }
  };
  await Promise.all(Array.from({ length: SCREEN_CONCURRENCY }, worker));
  await persist(spot.id, e, false, lastSearchIso);
}

async function runConditions(spot: Spot, e: Entry, lastSearchIso: string): Promise<void> {
  // Swell-less conditions (a failed/rate-limited fetch that slipped through)
  // count as not computed — they get another go every run.
  const kept = e.items.filter((i) => i.screen?.verdict === 'keep' && (!i.cond || condIsEmpty(i.cond)));
  if (kept.length === 0) return;

  if (isMock()) {
    for (const item of kept) item.cond = mockConditions(item);
    recount(e);
    notify(e);
    await persist(spot.id, e, false, lastSearchIso);
    return;
  }

  const offshore = await ensureOffshorePoint(spot);
  const tideFit = await ensureTideFit(spot, offshore);
  const byYear = new Map<number, SatItem[]>();
  for (const item of kept) {
    const y = new Date(item.datetime).getUTCFullYear();
    const arr = byYear.get(y) ?? [];
    arr.push(item);
    byYear.set(y, arr);
  }
  // Newest years first — the default view is the most recent images.
  const years = [...byYear.keys()].sort((a, b) => b - a);
  for (const year of years) {
    const yd = await fetchYearData(spot, year, offshore);
    if (yd.marineFailed) {
      // Keep what earlier years produced; leave this and later years
      // uncomputed so the next run (or Retry) picks them up.
      await persist(spot.id, e, false, lastSearchIso);
      throw new Error(yd.marineError ?? 'Wave data request failed');
    }
    for (const item of byYear.get(year)!) {
      item.cond = extractConditions(yd, item.datetime, tideFit);
    }
    recount(e);
    notify(e);
    await persist(spot.id, e, false, lastSearchIso);
  }
}

/**
 * Final stage: pre-render every kept image into the IndexedDB crop cache so
 * pressing next/prev never waits on the network. Resumable — already-cached
 * crops are skipped in milliseconds.
 */
async function runCropCache(spot: Spot, e: Entry, lastSearchIso: string): Promise<void> {
  if (isMock()) return;
  const kept = e.items.filter((i) => i.screen?.verdict === 'keep' && i.source !== 'user');
  e.state.cacheTotal = kept.length;
  e.state.cacheDone = 0;
  notify(e);
  let demoted = false;
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const idx = cursor++;
      if (idx >= kept.length) return;
      const item = kept[idx];
      try {
        await cacheCrop(item, spot);
        item.cacheFails = undefined;
      } catch {
        // One bad scene must not stop the backfill — but a scene whose
        // visual asset fails twice is dead (broken archive file): demote it
        // out of the timeline instead of showing "couldn't load" forever.
        item.cacheFails = (item.cacheFails ?? 0) + 1;
        if (item.cacheFails >= 2 && item.screen) {
          item.screen = { ...item.screen, verdict: 'error' };
          demoted = true;
        }
      }
      e.state.cacheDone++;
      if (e.state.cacheDone % 3 === 0 || e.state.cacheDone === kept.length) notify(e);
    }
  };
  await Promise.all(Array.from({ length: cacheConcurrency() }, worker));
  if (demoted) {
    recount(e);
    notify(e);
  }
  await persist(spot.id, e, true, lastSearchIso);
}

/**
 * Idempotent, resumable compute for a spot. Safe to call on every visit:
 * loads persisted progress, finishes what's missing, checks for new scenes
 * at most every 12 h, and never re-does completed work.
 */
export async function ensurePipeline(spot: Spot): Promise<void> {
  const e = entry(spot.id);
  if (e.running) return;
  e.running = true;
  try {
    e.state.status = 'loading';
    notify(e);

    const stored = await loadImagery(spot.id);
    if (stored) e.items = stored.items;
    recount(e);
    notify(e);

    let lastSearchIso = stored?.lastSearchIso ?? new Date().toISOString();
    const searchStale = !stored || Date.now() - Date.parse(stored.lastSearchIso) > REFRESH_MS;

    if (searchStale) {
      e.state.status = 'searching';
      notify(e);
      const fromIso = stored?.lastSearchIso ?? IMAGERY_START;
      const found = await searchImagery(spot, fromIso);
      const have = new Set(e.items.map((i) => i.id));
      // A user photo on some day must not block the Sentinel scene of that day.
      const haveDays = new Set(e.items.filter((i) => i.source !== 'user').map((i) => i.datetime.slice(0, 10)));
      const fresh = found.filter((i) => !have.has(i.id) && !haveDays.has(i.datetime.slice(0, 10)));
      e.items = [...fresh, ...e.items].sort((a, b) => b.datetime.localeCompare(a.datetime));
      lastSearchIso = new Date().toISOString();
      recount(e);
      await persist(spot.id, e, false, lastSearchIso);
      notify(e);
    }

    e.state.status = 'screening';
    notify(e);
    await runScreening(spot, e, lastSearchIso);

    e.state.status = 'conditions';
    notify(e);
    await runConditions(spot, e, lastSearchIso);

    await persist(spot.id, e, true, lastSearchIso);

    e.state.status = 'caching';
    notify(e);
    await runCropCache(spot, e, lastSearchIso);

    e.state.status = 'done';
    e.state.error = undefined;
    notify(e);
  } catch (err) {
    e.state.status = 'error';
    e.state.error = err instanceof Error ? err.message : String(err);
    notify(e);
  } finally {
    e.running = false;
  }
}

/**
 * The marine reference point changed (manual pick set/cleared): drop every
 * image's conditions, the stored point and the tide fit (tide is sampled at
 * the same point), keep imagery/screening/crops, and recompute.
 */
export async function refetchConditions(spot: Spot): Promise<void> {
  await stripConditions(spot);
  void runWhenFree(spot);
}

/** Same for several spots at once; recomputes run one after another. */
export async function refetchConditionsAll(spots: Spot[]): Promise<void> {
  for (const s of spots) await stripConditions(s);
  void (async () => {
    for (const s of spots) await runWhenFree(s);
  })();
}

// Strip both the persisted and the live copies: a run in progress keeps
// persisting its own items, and the viewer that mounts next must not pick
// up stale conditions from either.
async function stripConditions(spot: Spot): Promise<void> {
  const e = entry(spot.id);
  for (const item of e.items) delete item.cond;
  const stored = await loadImagery(spot.id);
  if (stored) {
    for (const item of stored.items) delete item.cond;
    stored.complete = false;
    await saveImagery(spot.id, stored);
  }
  await del(K.offshore(spot.id));
  await del(K.tide(spot.id));
  recount(e);
  notify(e);
}

async function runWhenFree(spot: Spot): Promise<void> {
  const e = entry(spot.id);
  while (e.running) await new Promise((r) => setTimeout(r, 500));
  await ensurePipeline(spot);
}

/**
 * Attach a user photo (already squared) to the spot's timeline: stored like
 * a cached crop, listed like a kept scene, conditions fetched by the normal
 * stage on the run this kicks off.
 */
export async function addUserPhoto(spot: Spot, item: SatItem, blob: Blob): Promise<void> {
  void import('./autoSync').then((m) => m.scheduleSync());
  await saveCropBlob(spot.id, item.id, blob);
  const stored = (await loadImagery(spot.id)) ?? {
    updatedAt: new Date().toISOString(),
    complete: false,
    lastSearchIso: IMAGERY_START,
    items: [],
  };
  stored.items = [item, ...stored.items.filter((i) => i.id !== item.id)].sort((a, b) => b.datetime.localeCompare(a.datetime));
  stored.complete = false;
  stored.updatedAt = new Date().toISOString();
  await saveImagery(spot.id, stored);
  const e = entry(spot.id);
  e.items = stored.items;
  recount(e);
  notify(e);
  void runWhenFree(spot);
}

/** Attach (or clear) Surfline's partitions on one item — live copy and store. */
export async function setItemSurfline(spot: Spot, itemId: string, data: SatItem['surfline'] | undefined): Promise<void> {
  const e = entry(spot.id);
  const live = e.items.find((i) => i.id === itemId);
  if (live) live.surfline = data;
  const stored = await loadImagery(spot.id);
  if (stored) {
    const it = stored.items.find((i) => i.id === itemId);
    if (it) {
      it.surfline = data;
      await saveImagery(spot.id, stored);
    }
  }
  if (live) notify(e);
}

export async function removeUserPhoto(spot: Spot, itemId: string): Promise<void> {
  // Tombstone first: without it the other device would re-add the photo.
  const { noteDeleted } = await import('./syncRunner');
  await noteDeleted('photos', itemId);
  void import('./autoSync').then((m) => m.scheduleSync());
  await del(K.photo(spot.id, itemId));
  const stored = await loadImagery(spot.id);
  if (stored) {
    stored.items = stored.items.filter((i) => i.id !== itemId);
    await saveImagery(spot.id, stored);
  }
  const e = entry(spot.id);
  e.items = e.items.filter((i) => i.id !== itemId);
  recount(e);
  notify(e);
}

/** Debug helper: forget screening/conditions and run the pipeline again. */
export async function rerunPipeline(spot: Spot): Promise<void> {
  const e = entry(spot.id);
  if (e.running) return;
  e.items = [];
  e.state = { status: 'idle', total: 0, screened: 0, kept: 0, condDone: 0, condTotal: 0, cacheDone: 0, cacheTotal: 0 };
  await purgeSpotData(spot.id);
  notify(e);
  await ensurePipeline(spot);
}
