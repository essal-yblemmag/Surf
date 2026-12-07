import { get, set, del, keys } from 'idb-keyval';
import type { ImageMark, Spot, SpotImagery, TideFit } from './types';
import type { OffshorePoint } from './offshore';

const SCHEMA_KEY = 'sv.schema';
const SCHEMA_VERSION = 15;

export const K = {
  spots: 'sv.spots.v1',
  seeded: 'sv.seeded.v1',
  imagery: (spotId: string) => `sv.imagery.v1.${spotId}`,
  tide: (spotId: string) => `sv.tide.v2.${spotId}`,
  offshore: (spotId: string) => `sv.offshore.v1.${spotId}`,
  notes: (spotId: string) => `sv.notes.v1.${spotId}`,
  /**
   * Crops MUST be keyed by spot AND scene: nearby spots share Sentinel-2
   * scene ids, but each spot's crop is centred differently — a scene-only
   * key served one spot's imagery to another.
   */
  crop: (spotId: string, itemId: string) => `sv.crop.v3.${spotId}:${itemId}`,
  cropIndex: 'sv.cropidx.v3',
  /**
   * The user's own photos live OUTSIDE the crop LRU: a satellite crop can be
   * evicted and re-rendered from the archive, a Google Earth grab cannot be
   * re-fetched from anywhere.
   */
  photo: (spotId: string, itemId: string) => `sv.photo.v1.${spotId}:${itemId}`,
};

/** User-photo item ids are minted as `user-…` (see userPhotos.ts). */
export const isUserPhotoId = (itemId: string) => itemId.startsWith('user-');

/** Strip per-image conditions (screening verdicts stay) so they refetch. */
async function markConditionsStale(allKeys: IDBValidKey[]): Promise<void> {
  for (const k of allKeys) {
    if (typeof k !== 'string' || !k.startsWith('sv.imagery.v1.')) continue;
    const img = (await get(k)) as SpotImagery | undefined;
    if (img?.items) {
      for (const item of img.items) delete item.cond;
      img.complete = false;
      await set(k, img);
    }
  }
}

export async function migrate(): Promise<void> {
  const v = ((await get(SCHEMA_KEY)) as number | undefined) ?? 0;
  if (v >= SCHEMA_VERSION) return;
  const allKeys = await keys();
  if (v < 2) {
    // v2: crops became spot-centred composed frames (old framing was wrong
    // near granule edges) — old crops are invalid.
    for (const k of allKeys) {
      if (typeof k === 'string' && (k.startsWith('sv.crop.v1.') || k === 'sv.cropidx.v1')) await del(k);
    }
  }
  if (v < 3) {
    // v3: harmonic tide fits gained nodal corrections + multi-year Rayleigh-
    // safe windows (old fits under-separated K1–P1/S2–K2), and conditions
    // moved to the offshore reference point → refit tides, refetch conditions.
    for (const k of allKeys) {
      if (typeof k === 'string' && (k.startsWith('sv.tide.v1.') || k.startsWith('sv.tide.v2.'))) await del(k);
    }
    await markConditionsStale(allKeys);
  }
  if (v === 3) {
    // v4: tide datum moved from MSL to MLLW — recompute conditions (the
    // stored tide fit is reused; only its MLLW offset is derived lazily).
    await markConditionsStale(allKeys);
  }
  if (v === 4) {
    // v5: display datum corrected MLLW → LAT (Irish/European chart datum).
    await markConditionsStale(allKeys);
  }
  if (v === 5) {
    // v6: the Sentinel-1 SAR experiment was removed (too coarse to show wave
    // breaking) — purge stored SAR items and their cached crops.
    for (const k of allKeys) {
      if (typeof k !== 'string' || !k.startsWith('sv.imagery.v1.')) continue;
      const img = (await get(k)) as SpotImagery | undefined;
      if (!img?.items) continue;
      const sar = img.items.filter((i) => (i as { source?: string }).source === 's1');
      if (sar.length === 0) continue;
      img.items = img.items.filter((i) => (i as { source?: string }).source !== 's1');
      for (const s of sar) await del(`sv.crop.v2.${s.id}`);
      await set(k, img);
    }
  }
  if (v < 7) {
    // v7: crop cache re-keyed by spot+scene (scene-only keys let nearby
    // spots serve each other's imagery) — old entries are ambiguous, drop
    // them; the pipeline's caching stage rebuilds per spot.
    for (const k of allKeys) {
      if (typeof k === 'string' && (k.startsWith('sv.crop.v2.') || k === 'sv.cropidx.v2')) await del(k);
    }
  }
  if (v === 12) {
    // v13: conditions gained the ERA5 peak period — refetch (v<12 users
    // already refetch via the offshore re-placement below).
    await markConditionsStale(allKeys);
  }
  if (v < 15 && v > 0) {
    // v15: user photos were stored inside the crop LRU and got evicted like
    // any crop ("couldn't load this image") — move the survivors out of it.
    const idx = ((await get(K.cropIndex)) as string[] | undefined) ?? [];
    const keep: string[] = [];
    for (const key of idx) {
      const m = /^sv\.crop\.v3\.([^:]+):(user-.+)$/.exec(key);
      if (!m) {
        keep.push(key);
        continue;
      }
      const blob = await get(key);
      if (blob) await set(K.photo(m[1], m[2]), blob);
      await del(key);
    }
    if (keep.length !== idx.length) await set(K.cropIndex, keep);
  }
  if (v < 14 && v > 0) {
    // v14: imagery now starts 2016 (was 2021) — rewind every spot's search
    // cursor so the next open sweeps the older scenes in; existing analysis
    // is kept (the merge admits only new scenes).
    for (const k of allKeys) {
      if (typeof k !== 'string' || !k.startsWith('sv.imagery.v1.')) continue;
      const img = (await get(k)) as SpotImagery | undefined;
      if (img) {
        img.lastSearchIso = '2016-01-01T00:00:00Z';
        await set(k, img);
      }
    }
  }
  if (v < 12 && v > 0) {
    // v12: offshore reference points are now chosen by wave exposure (model
    // climatology), not geometry — the old picks could be sheltered cells
    // (Siargao: 0.4 m vs 1.3 m). Re-place every point and refetch conditions.
    for (const k of allKeys) {
      if (typeof k === 'string' && k.startsWith('sv.offshore.v1.')) await del(k);
    }
    await markConditionsStale(allKeys);
  }
  if (v < 11 && v > 0) {
    // v11: wind now comes from ~2 km archived forecast models (2022+) with
    // ERA5 fallback, and carries a source tag — refetch conditions.
    await markConditionsStale(allKeys);
  }
  if (v < 10 && v > 0) {
    // v10: screening window re-tuned to a spot-centric 2 km (user request) —
    // re-screen EVERYTHING so frame-cloudy-but-spot-clear images rejected by
    // the brief 5 km rule come back, and spot-clouded ones go. Conditions
    // stay attached; re-kept items that never had conditions get them in the
    // normal conditions stage.
    for (const k of allKeys) {
      if (typeof k !== 'string' || !k.startsWith('sv.imagery.v1.')) continue;
      const img = (await get(k)) as SpotImagery | undefined;
      if (!img?.items?.length) continue;
      for (const item of img.items) delete item.screen;
      await set(k, img);
    }
  }
  if (v < 9 && v > 0) {
    // v9: cloud screening now judges the full 5.12 km displayed frame (with
    // granule padding as nodata + a ≥35% clear-frame rule) — re-screen the
    // KEPT items under the stricter rule; conditions stay attached, so a
    // re-kept item needs no marine refetch.
    for (const k of allKeys) {
      if (typeof k !== 'string' || !k.startsWith('sv.imagery.v1.')) continue;
      const img = (await get(k)) as SpotImagery | undefined;
      if (!img?.items) continue;
      let changed = false;
      for (const item of img.items) {
        if (item.screen?.verdict === 'keep') {
          delete item.screen;
          changed = true;
        }
      }
      if (changed) await set(k, img);
    }
  }
  if (v < 8 && v > 0) {
    // v8: tile-cloud pre-filter widened 50 → 80 — rewind each spot's search
    // cursor so the next visit does one full catalog sweep; the merge logic
    // admits only the newly eligible scenes (existing analysis untouched).
    for (const k of allKeys) {
      if (typeof k !== 'string' || !k.startsWith('sv.imagery.v1.')) continue;
      const img = (await get(k)) as SpotImagery | undefined;
      if (img) {
        img.lastSearchIso = '2021-01-01T00:00:00Z';
        await set(k, img);
      }
    }
  }
  await set(SCHEMA_KEY, SCHEMA_VERSION);
}

/** Stored vs. current schema version — shown in the debug panel to confirm migrations ran. */
export async function schemaVersions(): Promise<{ stored: number; current: number }> {
  return { stored: ((await get(SCHEMA_KEY)) as number | undefined) ?? 0, current: SCHEMA_VERSION };
}

export async function loadSpots(): Promise<Spot[]> {
  return ((await get(K.spots)) as Spot[] | undefined) ?? [];
}

export async function saveSpots(spots: Spot[]): Promise<void> {
  await set(K.spots, spots);
}

export async function loadImagery(spotId: string): Promise<SpotImagery | undefined> {
  return (await get(K.imagery(spotId))) as SpotImagery | undefined;
}

export async function saveImagery(spotId: string, imagery: SpotImagery): Promise<void> {
  await set(K.imagery(spotId), imagery);
}

export async function loadTideFit(spotId: string): Promise<TideFit | undefined> {
  return (await get(K.tide(spotId))) as TideFit | undefined;
}

export async function saveTideFit(spotId: string, fit: TideFit): Promise<void> {
  await set(K.tide(spotId), fit);
}

// ---- stars & notes (the user's guidebook) --------------------------------

export async function loadMarks(spotId: string): Promise<Record<string, ImageMark>> {
  return ((await get(K.notes(spotId))) as Record<string, ImageMark> | undefined) ?? {};
}

export async function saveAllMarks(spotId: string, marks: Record<string, ImageMark>): Promise<void> {
  await set(K.notes(spotId), marks);
}

/** Merge one image's mark; empty marks (no star, no note) are pruned. */
export async function saveMark(spotId: string, itemId: string, mark: ImageMark): Promise<Record<string, ImageMark>> {
  const all = await loadMarks(spotId);
  const merged: ImageMark = { ...all[itemId], ...mark };
  if (!merged.star && !merged.note?.trim()) delete all[itemId];
  // Stamped so the newer of two devices' edits wins when syncing.
  else all[itemId] = { star: merged.star || undefined, note: merged.note?.trim() || undefined, updatedAt: new Date().toISOString() };
  await saveAllMarks(spotId, all);
  const { scheduleSync } = await import('./autoSync');
  scheduleSync();
  return all;
}

// ---- wave climatology cache (per 1/12° model cell) -----------------------

const MEAN_HS_TTL_MS = 30 * 86400e3;
const cellKey = (p: { lat: number; lon: number }) => `sv.meanhs.v1.${Math.round(p.lat * 12)}:${Math.round(p.lon * 12)}`;

/** undefined = not cached (or expired); null = cached "no data". */
export async function loadMeanHs(p: { lat: number; lon: number }): Promise<number | null | undefined> {
  const rec = (await get(cellKey(p))) as { v: number | null; at: number } | undefined;
  if (!rec || Date.now() - rec.at > MEAN_HS_TTL_MS) return undefined;
  return rec.v;
}

export async function saveMeanHs(p: { lat: number; lon: number }, v: number | null): Promise<void> {
  await set(cellKey(p), { v, at: Date.now() });
}

export async function loadOffshorePoint(spotId: string): Promise<OffshorePoint | undefined> {
  return (await get(K.offshore(spotId))) as OffshorePoint | undefined;
}

export async function saveOffshorePoint(spotId: string, p: OffshorePoint): Promise<void> {
  await set(K.offshore(spotId), p);
}

/** Remove everything belonging to a spot (imagery, tide fit, cached crops). */
export async function purgeSpotData(spotId: string): Promise<void> {
  const imagery = await loadImagery(spotId);
  await del(K.imagery(spotId));
  await del(K.tide(spotId));
  await del(K.offshore(spotId));
  await del(K.notes(spotId));
  if (imagery) {
    for (const item of imagery.items) {
      await del(isUserPhotoId(item.id) ? K.photo(spotId, item.id) : K.crop(spotId, item.id));
    }
  }
}

export async function wasSeeded(): Promise<boolean> {
  return ((await get(K.seeded)) as boolean | undefined) ?? false;
}

export async function markSeeded(): Promise<void> {
  await set(K.seeded, true);
}

export async function requestPersistentStorage(): Promise<void> {
  try {
    if (navigator.storage?.persist) await navigator.storage.persist();
  } catch {
    /* best-effort */
  }
}

/** true = the browser promised not to evict this site's data under storage pressure. */
export async function isStoragePersistent(): Promise<boolean | null> {
  try {
    if (!navigator.storage?.persisted) return null;
    return await navigator.storage.persisted();
  } catch {
    return null;
  }
}

export async function storageStats(): Promise<{ usageMB: number; quotaMB: number; keys: number }> {
  let usageMB = 0;
  let quotaMB = 0;
  try {
    const est = await navigator.storage.estimate();
    usageMB = (est.usage ?? 0) / 1e6;
    quotaMB = (est.quota ?? 0) / 1e6;
  } catch {
    /* unsupported */
  }
  const allKeys = await keys();
  return { usageMB, quotaMB, keys: allKeys.length };
}

// ---- Rendered-crop blob cache (LRU) --------------------------------------

// Sized so the user's whole collection stays offline-instant: 40 spots ×
// ~150 kept scenes à ~100 KB ≈ 600 MB. At 1000 the cache thrashed — every
// spot opened evicted other spots' crops, which then re-downloaded.
const CROP_CACHE_MAX = 8000;

export async function loadCropBlob(spotId: string, itemId: string): Promise<Blob | undefined> {
  const key = isUserPhotoId(itemId) ? K.photo(spotId, itemId) : K.crop(spotId, itemId);
  return (await get(key)) as Blob | undefined;
}

export async function saveCropBlob(spotId: string, itemId: string, blob: Blob): Promise<void> {
  if (isUserPhotoId(itemId)) {
    await set(K.photo(spotId, itemId), blob); // never in the LRU, never evicted
    return;
  }
  const key = K.crop(spotId, itemId);
  await set(key, blob);
  let idx = ((await get(K.cropIndex)) as string[] | undefined) ?? [];
  idx = idx.filter((k) => k !== key);
  idx.push(key);
  while (idx.length > CROP_CACHE_MAX) {
    const evict = idx.shift()!;
    await del(evict);
  }
  await set(K.cropIndex, idx);
}

export async function clearCropCache(): Promise<void> {
  const idx = ((await get(K.cropIndex)) as string[] | undefined) ?? [];
  for (const key of idx) await del(key);
  await del(K.cropIndex);
}
