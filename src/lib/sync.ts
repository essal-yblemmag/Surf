import type { ImageMark, Spot } from './types';

/**
 * Two-device merge for the small "yours" set (spots, stars, notes, photo
 * entries). Satellite imagery and crops are NOT synced: they rebuild from
 * free sources per device.
 *
 * The rules, in order of what they protect:
 *
 * 1. Every record carries `updatedAt`; the newer edit wins field-by-record.
 * 2. A delete is a TOMBSTONE, not an absence — otherwise the other device,
 *    which still has the record, would resurrect it on the next merge.
 * 3. Tombstones expire after 90 days, by which time both devices have seen them.
 */

export const TOMBSTONE_TTL_MS = 90 * 86400e3;

export interface Tombstone {
  id: string;
  deletedAt: string;
}

/** A photo entry, without the image itself (that is a separate file). */
export interface SyncPhoto {
  spotId: string;
  itemId: string;
  datetime: string;
  label?: string;
  /** Surfline partitions, if fetched — expensive to redo, cheap to carry. */
  surfline?: unknown;
  updatedAt: string;
}

export interface SyncDoc {
  version: 1;
  /** Set by whichever device wrote it last — for display only. */
  updatedAt: string;
  spots: (Spot & { updatedAt?: string })[];
  /** spotId → itemId → mark, each with its own timestamp. */
  marks: Record<string, Record<string, ImageMark & { updatedAt?: string }>>;
  photos: SyncPhoto[];
  deleted: {
    spots: Tombstone[];
    photos: Tombstone[];
    marks: Tombstone[]; // id = `${spotId}:${itemId}`
  };
}

export function emptyDoc(): SyncDoc {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    spots: [],
    marks: {},
    photos: [],
    deleted: { spots: [], photos: [], marks: [] },
  };
}

const ts = (v: string | undefined) => (v ? Date.parse(v) : 0);

/** Is this id deleted, and more recently than the record was edited? */
function deletedAfter(tombs: Tombstone[], id: string, editedAt: string | undefined): boolean {
  const t = tombs.find((x) => x.id === id);
  return !!t && Date.parse(t.deletedAt) >= ts(editedAt);
}

function mergeTombstones(a: Tombstone[], b: Tombstone[]): Tombstone[] {
  const by = new Map<string, Tombstone>();
  for (const t of [...a, ...b]) {
    const prev = by.get(t.id);
    if (!prev || Date.parse(t.deletedAt) > Date.parse(prev.deletedAt)) by.set(t.id, t);
  }
  return [...by.values()];
}

/**
 * Drop tombstones that have done their job: old enough that every device has
 * synced since, AND not still suppressing a record one side offered in THIS
 * merge. Pruning one of those would let the record return next time.
 */
function pruneTombstones(tombs: Tombstone[], stillOffered: Set<string>, now: number): Tombstone[] {
  const cutoff = now - TOMBSTONE_TTL_MS;
  return tombs.filter((t) => Date.parse(t.deletedAt) > cutoff || stillOffered.has(t.id));
}

/**
 * Merge two documents. Symmetric: merge(a,b) and merge(b,a) agree, so both
 * devices reach the same state without a server to arbitrate.
 */
export function mergeDocs(local: SyncDoc, remote: SyncDoc, now = Date.now()): SyncDoc {
  const deleted = {
    spots: mergeTombstones(local.deleted.spots, remote.deleted.spots),
    photos: mergeTombstones(local.deleted.photos, remote.deleted.photos),
    marks: mergeTombstones(local.deleted.marks, remote.deleted.marks),
  };

  // --- spots: newest edit wins, unless deleted more recently ---
  const spotById = new Map<string, Spot & { updatedAt?: string }>();
  for (const s of [...local.spots, ...remote.spots]) {
    const prev = spotById.get(s.id);
    if (!prev || ts(s.updatedAt) > ts(prev.updatedAt)) spotById.set(s.id, s);
  }
  const spots = [...spotById.values()].filter((s) => !deletedAfter(deleted.spots, s.id, s.updatedAt));

  // --- marks (stars + notes): per image, newest wins ---
  const marks: SyncDoc['marks'] = {};
  for (const src of [local.marks, remote.marks]) {
    for (const [spotId, perSpot] of Object.entries(src ?? {})) {
      for (const [itemId, mark] of Object.entries(perSpot ?? {})) {
        if (deletedAfter(deleted.marks, `${spotId}:${itemId}`, mark.updatedAt)) continue;
        const prev = marks[spotId]?.[itemId];
        if (!prev || ts(mark.updatedAt) > ts(prev.updatedAt)) {
          (marks[spotId] ??= {})[itemId] = mark;
        }
      }
    }
  }

  // --- photo entries: keyed by item id ---
  const photoById = new Map<string, SyncPhoto>();
  for (const p of [...local.photos, ...remote.photos]) {
    const prev = photoById.get(p.itemId);
    if (!prev || ts(p.updatedAt) > ts(prev.updatedAt)) photoById.set(p.itemId, p);
  }
  // A photo goes when its own tombstone says so, or when its spot is gone.
  const survivingSpotIds = new Set(spots.map((s) => s.id));
  const photos = [...photoById.values()].filter(
    (p) => !deletedAfter(deleted.photos, p.itemId, p.updatedAt) && survivingSpotIds.has(p.spotId),
  );

  // Tombstones may only be forgotten once neither side still carries the
  // record — so test against what was OFFERED, not what survived.
  const offeredSpotIds = new Set(spotById.keys());
  const offeredPhotoIds = new Set(photoById.keys());
  const offeredMarkIds = new Set(
    [local.marks, remote.marks].flatMap((src) =>
      Object.entries(src ?? {}).flatMap(([spotId, per]) => Object.keys(per ?? {}).map((i) => `${spotId}:${i}`)),
    ),
  );

  return {
    version: 1,
    updatedAt: new Date(now).toISOString(),
    spots,
    marks,
    photos,
    deleted: {
      spots: pruneTombstones(deleted.spots, offeredSpotIds, now),
      photos: pruneTombstones(deleted.photos, offeredPhotoIds, now),
      marks: pruneTombstones(deleted.marks, offeredMarkIds, now),
    },
  };
}

/** Photos present in the document but whose image this device lacks. */
export function missingPhotoIds(doc: SyncDoc, have: Set<string>): SyncPhoto[] {
  return doc.photos.filter((p) => !have.has(`${p.spotId}:${p.itemId}`));
}

export const photoFileName = (spotId: string, itemId: string) => `photo-${spotId}-${itemId}.jpg`;
