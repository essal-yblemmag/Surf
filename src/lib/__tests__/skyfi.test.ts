import { describe, expect, it } from 'vitest';
import { parseArchiveHits, spotAoiWkt } from '../skyfi';

// Shape recorded from a live platform-api probe (2026-09-09).
const response = {
  archives: [
    {
      archiveId: 's1',
      productType: 'SAR',
      provider: 'SENTINEL1_CREODIAS',
      captureTimestamp: '2026-09-07T17:30:42-01:00',
      gsd: 1000,
      cloudCoveragePercent: 0,
      priceForOneSquareKm: 0,
      minSqKm: 5,
      openData: true,
      thumbnailUrls: { '300x300': 'https://thumbnails.skyfi.com/a.png' },
    },
    {
      archiveId: 'vantor-cloudier',
      productType: 'DAY',
      provider: 'VANTOR',
      captureTimestamp: '2026-07-29T12:54:31+01:00',
      gsd: 46.93,
      cloudCoveragePercent: 79.36,
      priceForOneSquareKm: 15,
      minSqKm: 1,
      openData: false,
      thumbnailUrls: { '300x300': 'https://thumbnails.skyfi.com/b.png' },
    },
    {
      archiveId: 'vantor-clear',
      productType: 'DAY',
      provider: 'VANTOR',
      captureTimestamp: '2026-07-31T13:22:21+01:00',
      gsd: 42.33,
      cloudCoveragePercent: 56.28,
      priceForOneSquareKm: 15,
      minSqKm: 1,
      openData: false,
      thumbnailUrls: { '300x300': 'https://thumbnails.skyfi.com/c.png' },
    },
    {
      archiveId: 'open-s2',
      productType: 'MULTISPECTRAL',
      provider: 'SENTINEL2_CREODIAS',
      captureTimestamp: '2026-07-30T11:56:00+00:00',
      gsd: 10,
      cloudCoveragePercent: 5,
      openData: true,
    },
    { archiveId: 42, productType: 'DAY' }, // malformed → dropped
  ],
};

describe('parseArchiveHits', () => {
  it('keeps only commercial optical captures, lowest cloud first', () => {
    const hits = parseArchiveHits(response);
    expect(hits.map((h) => h.archiveId)).toEqual(['vantor-clear', 'vantor-cloudier']);
    expect(hits[0]).toMatchObject({ gsdCm: 42, cloudPct: 56, priceKm2: 15, minKm2: 1 });
    expect(hits[0].thumbUrl).toContain('thumbnails.skyfi.com');
  });
  it('tolerates an empty/missing archives list', () => {
    expect(parseArchiveHits({})).toEqual([]);
  });
});

describe('spotAoiWkt', () => {
  it('builds a closed ~1.5 km WKT box around the spot', () => {
    const wkt = spotAoiWkt({ lat: 54.1311, lon: -9.9583 });
    expect(wkt.startsWith('POLYGON((')).toBe(true);
    const nums = wkt.match(/-?\d+\.\d+/g)!.map(Number);
    expect(nums).toHaveLength(10); // 5 points (closed ring)
    expect(nums[0]).toBeCloseTo(nums[8], 10); // ring closes
    expect(nums[1]).toBeCloseTo(nums[9], 10);
    // ~1.5 km across in latitude ≈ 0.0135°
    expect(Math.abs(nums[7] - nums[1])).toBeGreaterThan(0.012);
    expect(Math.abs(nums[7] - nums[1])).toBeLessThan(0.015);
  });
});
