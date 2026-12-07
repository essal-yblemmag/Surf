import { get, set, keys } from 'idb-keyval';
import type { ImageMark, SatItem, Spot, SpotImagery } from './types';
import { K, loadSpots, saveSpots, loadMarks, saveAllMarks, loadImagery, saveImagery, loadCropBlob, saveCropBlob } from './storage';
import { IMAGERY_START } from './stacClient';
import { mergeDocs, emptyDoc, type SyncDoc, type SyncPhoto, type Tombstone } from './sync';
import * as gh from './githubSync';

/**
 * Ties the merge engine to this device's storage: build a document from
 * IndexedDB, merge it with the one on GitHub, then write back both ways.
 *
 * Only the irreplaceable things travel — spots, stars, notes and attached
 * photos. Satellite imagery, conditions and crops stay local: they rebuild
 * from free sources, and syncing 550 MB would be absurd.
 */

const K_TOMBS = 'sv.sync.tombstones';
const K_LAST = 'sv.sync.last';

interface Tombs {
  spots: Tombstone[];
  photos: Tombstone[];
  marks: Tombstone[];
}

const emptyTombs = (): Tombs => ({ spots: [], photos: [], marks: [] });

async function loadTombs(): Promise<Tombs> {
  return ((await get(K_TOMBS)) as Tombs | undefined) ?? emptyTombs();
}

async function saveTombs(t: Tombs): Promise<void> {
  await set(K_TOMBS, t);
}

/** Record a deletion so the other device doesn't hand the record back. */
export async function noteDeleted(kind: keyof Tombs, id: string): Promise<void> {
  const t = await loadTombs();
  t[kind] = [...t[kind].filter((x) => x.id !== id), { id, deletedAt: new Date().toISOString() }];
  await saveTombs(t);
}

export interface SyncStatus {
  at: string;
  summary: string;
}

export function lastSync(): SyncStatus | null {
  try {
    const raw = localStorage.getItem(K_LAST);
    return raw ? (JSON.parse(raw) as SyncStatus) : null;
  } catch {
    return null;
  }
}

function setLastSync(summary: string): void {
  try {
    localStorage.setItem(K_LAST, JSON.stringify({ at: new Date().toISOString(), summary }));
  } catch {
    /* cosmetic */
  }
}

/** Every user photo on this device, with the data the other device needs. */
async function localPhotos(): Promise<{ entry: SyncPhoto; spotId: string }[]> {
  const out: { entry: SyncPhoto; spotId: string }[] = [];
  for (const spot of await loadSpots()) {
    const img = await loadImagery(spot.id);
    for (const item of img?.items ?? []) {
      if (item.source !== 'user') continue;
      out.push({
        spotId: spot.id,
        entry: {
          spotId: spot.id,
          itemId: item.id,
          datetime: item.datetime,
          label: item.label,
          surfline: item.surfline,
          updatedAt: img?.updatedAt ?? new Date().toISOString(),
        },
      });
    }
  }
  return out;
}

async function buildLocalDoc(): Promise<SyncDoc> {
  const spots = await loadSpots();
  const tombs = await loadTombs();
  const marks: SyncDoc['marks'] = {};
  for (const s of spots) {
    const m = await loadMarks(s.id);
    if (Object.keys(m).length) marks[s.id] = m;
  }
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    // Spots carry no per-record timestamp of their own yet; createdAt is a
    // floor, and any edit made on this device is "now" from its perspective.
    spots: spots.map((s) => ({ ...s, updatedAt: (s as Spot & { updatedAt?: string }).updatedAt ?? s.createdAt })),
    marks,
    photos: (await localPhotos()).map((p) => p.entry),
    deleted: tombs,
  };
}

/** Write the merged result back into this device's storage. */
async function applyDoc(doc: SyncDoc): Promise<{ spots: number; photos: number }> {
  await saveSpots(doc.spots.map(({ updatedAt: _u, ...s }) => s as Spot));

  for (const [spotId, perSpot] of Object.entries(doc.marks)) {
    const existing = await loadMarks(spotId);
    const merged: Record<string, ImageMark> = { ...existing };
    for (const [itemId, mark] of Object.entries(perSpot)) {
      const { updatedAt: _u, ...clean } = mark;
      merged[itemId] = clean;
    }
    await saveAllMarks(spotId, merged);
  }

  // Photo entries: make sure each spot's imagery record carries them.
  let photosAdded = 0;
  const bySpot = new Map<string, SyncPhoto[]>();
  for (const p of doc.photos) {
    const arr = bySpot.get(p.spotId) ?? [];
    arr.push(p);
    bySpot.set(p.spotId, arr);
  }
  for (const [spotId, photos] of bySpot) {
    const img: SpotImagery = (await loadImagery(spotId)) ?? {
      updatedAt: new Date().toISOString(), complete: false, lastSearchIso: IMAGERY_START, items: [],
    };
    let changed = false;
    for (const p of photos) {
      const existing = img.items.find((i) => i.id === p.itemId);
      if (existing) {
        // Surfline data is expensive to fetch — take it if we lack it.
        if (!existing.surfline && p.surfline) {
          existing.surfline = p.surfline as SatItem['surfline'];
          changed = true;
        }
        continue;
      }
      const item: SatItem = {
        id: p.itemId,
        datetime: p.datetime,
        cloudCover: 0,
        epsg: 0,
        visualHref: `user:${p.itemId}`,
        sclHref: '',
        thumbHref: '',
        screen: { cloudFrac: 0, nodataFrac: 0, verdict: 'keep' },
        source: 'user',
        label: p.label ?? 'Your photo',
        surfline: p.surfline as SatItem['surfline'],
      };
      img.items = [item, ...img.items].sort((a, b) => b.datetime.localeCompare(a.datetime));
      img.complete = false; // its conditions get fetched on the next open
      changed = true;
      photosAdded++;
    }
    if (changed) await saveImagery(spotId, img);
  }

  await saveTombs(doc.deleted);
  return { spots: doc.spots.length, photos: photosAdded };
}

/** Which photo images this device already holds. */
async function haveImages(): Promise<Set<string>> {
  const all = await keys();
  const have = new Set<string>();
  for (const k of all) {
    if (typeof k !== 'string') continue;
    const m = /^sv\.photo\.v1\.([^:]+):(.+)$/.exec(k);
    if (m) have.add(`${m[1]}:${m[2]}`);
  }
  return have;
}

export interface SyncResult {
  summary: string;
  uploaded: number;
  downloaded: number;
}

/**
 * One full sync. Safe to call on open and after changes; it is a merge, not
 * a copy, so running it on either device converges to the same state.
 */
export async function syncNow(onProgress?: (msg: string) => void): Promise<SyncResult> {
  const say = (m: string) => onProgress?.(m);

  say('Reading this device…');
  const local = await buildLocalDoc();

  say('Reading GitHub…');
  const remote = await gh.readDoc();
  const merged = mergeDocs(local, remote.doc ?? emptyDoc());

  say('Saving locally…');
  const applied = await applyDoc(merged);

  // --- photo images both ways ---
  const have = await haveImages();
  let uploaded = 0;
  let downloaded = 0;

  const mine = await localPhotos();
  for (const { spotId, entry } of mine) {
    const blob = await loadCropBlob(spotId, entry.itemId);
    if (!blob) continue;
    say(`Uploading photos… (${uploaded + 1})`);
    try {
      await gh.uploadPhoto(spotId, entry.itemId, blob);
      uploaded++;
    } catch {
      /* one photo failing must not stop the sync */
    }
  }

  for (const p of merged.photos) {
    if (have.has(`${p.spotId}:${p.itemId}`)) continue;
    say(`Downloading photos… (${downloaded + 1})`);
    try {
      const blob = await gh.downloadPhoto(p.spotId, p.itemId);
      if (blob) {
        await saveCropBlob(p.spotId, p.itemId, blob);
        downloaded++;
      }
    } catch {
      /* ditto */
    }
  }

  say('Saving to GitHub…');
  try {
    await gh.writeDoc(merged, remote.sha);
  } catch (e) {
    // Someone else wrote while we worked: merge again on top of theirs.
    if (e instanceof gh.SyncError && e.kind === 'conflict') {
      const again = await gh.readDoc();
      await gh.writeDoc(mergeDocs(merged, again.doc ?? emptyDoc()), again.sha);
    } else {
      throw e;
    }
  }

  const summary =
    `${applied.spots} spots` +
    (applied.photos ? `, ${applied.photos} new photo entries` : '') +
    (downloaded ? `, ${downloaded} images in` : '') +
    (uploaded ? `, ${uploaded} images out` : '');
  setLastSync(summary);
  return { summary, uploaded, downloaded };
}

export { K as storageKeys };
