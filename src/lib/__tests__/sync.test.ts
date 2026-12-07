import { describe, expect, it } from 'vitest';
import { emptyDoc, mergeDocs, missingPhotoIds, TOMBSTONE_TTL_MS, type SyncDoc } from '../sync';
import type { Spot } from '../types';

const spot = (id: string, name: string, updatedAt: string): Spot & { updatedAt: string } => ({
  id, name, type: 'surf', lat: 10, lon: 126, secret: true, createdAt: '2026-01-01T00:00:00Z', updatedAt,
});

const doc = (p: Partial<SyncDoc>): SyncDoc => ({ ...emptyDoc(), ...p });

describe('mergeDocs', () => {
  it('keeps spots from both sides', () => {
    const a = doc({ spots: [spot('1', 'Cloud 9', '2026-01-01T00:00:00Z')] });
    const b = doc({ spots: [spot('2', 'Pacifico', '2026-01-01T00:00:00Z')] });
    expect(mergeDocs(a, b).spots.map((s) => s.id).sort()).toEqual(['1', '2']);
  });

  it('newer edit wins on the same spot', () => {
    const a = doc({ spots: [spot('1', 'old name', '2026-01-01T00:00:00Z')] });
    const b = doc({ spots: [spot('1', 'new name', '2026-06-01T00:00:00Z')] });
    expect(mergeDocs(a, b).spots[0].name).toBe('new name');
    expect(mergeDocs(b, a).spots[0].name).toBe('new name'); // order must not matter
  });

  it('a delete removes the spot the other device still has', () => {
    const a = doc({ spots: [spot('1', 'Cloud 9', '2026-01-01T00:00:00Z')] });
    const b = doc({ deleted: { spots: [{ id: '1', deletedAt: '2026-02-01T00:00:00Z' }], photos: [], marks: [] } });
    expect(mergeDocs(a, b).spots).toHaveLength(0);
  });

  it('re-creating a spot after deleting it wins over the tombstone', () => {
    const a = doc({ spots: [spot('1', 'back again', '2026-03-01T00:00:00Z')] });
    const b = doc({ deleted: { spots: [{ id: '1', deletedAt: '2026-02-01T00:00:00Z' }], photos: [], marks: [] } });
    expect(mergeDocs(a, b).spots.map((s) => s.name)).toEqual(['back again']);
  });

  it('forgets tombstones older than the TTL, so the file cannot grow forever', () => {
    const old = new Date(Date.now() - TOMBSTONE_TTL_MS - 86400e3).toISOString();
    const merged = mergeDocs(doc({ deleted: { spots: [{ id: 'x', deletedAt: old }], photos: [], marks: [] } }), emptyDoc());
    expect(merged.deleted.spots).toHaveLength(0);
  });

  it('keeps an expired tombstone while a device still offers the deleted record', () => {
    // Pruning here would let the stale spot come back on the next merge.
    const old = new Date(Date.now() - TOMBSTONE_TTL_MS - 86400e3).toISOString();
    const a = doc({ spots: [spot('1', 'stale copy', old)] });
    const b = doc({ deleted: { spots: [{ id: '1', deletedAt: old }], photos: [], marks: [] } });
    const m = mergeDocs(a, b);
    expect(m.spots).toHaveLength(0);
    expect(m.deleted.spots.map((t) => t.id)).toEqual(['1']);
  });

  it('merges stars and notes per image, newest winning', () => {
    const a = doc({ marks: { s1: { i1: { star: true, updatedAt: '2026-01-01T00:00:00Z' } } } });
    const b = doc({ marks: { s1: { i1: { note: 'firing', updatedAt: '2026-05-01T00:00:00Z' }, i2: { star: true } } } });
    const m = mergeDocs(a, b);
    expect(m.marks.s1.i1.note).toBe('firing');
    expect(m.marks.s1.i2.star).toBe(true);
  });

  it('drops photos whose spot is gone', () => {
    const a = doc({
      spots: [spot('1', 'Cloud 9', '2026-01-01T00:00:00Z')],
      photos: [{ spotId: '1', itemId: 'user-a', datetime: '2020-01-01T02:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }],
    });
    const b = doc({ deleted: { spots: [{ id: '1', deletedAt: '2026-02-01T00:00:00Z' }], photos: [], marks: [] } });
    expect(mergeDocs(a, b).photos).toHaveLength(0);
  });
});

describe('missingPhotoIds', () => {
  it('lists photo entries whose image this device has not got', () => {
    const d = doc({
      photos: [
        { spotId: '1', itemId: 'user-a', datetime: '2020-01-01T02:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
        { spotId: '1', itemId: 'user-b', datetime: '2021-01-01T02:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
      ],
    });
    expect(missingPhotoIds(d, new Set(['1:user-a'])).map((p) => p.itemId)).toEqual(['user-b']);
  });
});
