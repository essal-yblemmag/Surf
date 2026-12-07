import { describe, expect, it } from 'vitest';
import { dedupePerDay, normalizeFeature } from '../stacClient';
import fixture from './fixtures/stacPage.json';

type Feature = Parameters<typeof normalizeFeature>[0];
const features = (fixture as { features: Feature[] }).features;

describe('normalizeFeature (recorded Earth Search shape)', () => {
  it('parses a complete item', () => {
    const item = normalizeFeature(features[0])!;
    expect(item).toMatchObject({
      id: 'S2A_29UMV_20221214_0_L2A',
      datetime: '2022-12-14T11:56:33.120000Z',
      epsg: 32629,
    });
    expect(item.cloudCover).toBeCloseTo(8.317774);
    expect(item.visualHref).toContain('TCI.tif');
    expect(item.sclHref).toContain('SCL.tif');
    expect(item.thumbHref).toContain('thumbnail.jpg');
  });

  it('reads proj:epsg from the asset when the item lacks it', () => {
    const item = normalizeFeature(features[1])!;
    expect(item.epsg).toBe(32629);
  });

  it('drops items missing required assets instead of crashing', () => {
    expect(normalizeFeature(features[3])).toBeNull();
  });
});

describe('dedupePerDay', () => {
  it('keeps the lowest-tile-cloud item per day and sorts newest first', () => {
    const items = features
      .map(normalizeFeature)
      .filter((i): i is NonNullable<typeof i> => i !== null);
    const deduped = dedupePerDay(items);
    expect(deduped.map((i) => i.id)).toEqual(['S2A_29UMV_20221214_0_L2A', 'S2A_29UMV_20220601_0_L2A']);
  });

  it('prefers the granule that contains the spot with margin over a lower-cloud edge granule', () => {
    const spot = {
      id: 's', name: 'S', type: 'surf' as const, lat: 54.1311, lon: -9.9583,
      createdAt: '', secret: true as const,
    };
    const base = {
      datetime: '2024-05-01T11:56:00Z', epsg: 32629,
      visualHref: 'v', sclHref: 's', thumbHref: 't',
    };
    const edgeGranule = { ...base, id: 'edge', cloudCover: 5, bbox: [-9.97, 54.0, -9.95, 54.2] }; // spot ~0.008° from edge
    const insideGranule = { ...base, id: 'inside', cloudCover: 20, bbox: [-10.5, 53.5, -9.5, 54.5] };
    // With spot: full-coverage granule wins despite higher tile cloud.
    expect(dedupePerDay([edgeGranule, insideGranule], spot)[0].id).toBe('inside');
    // Without spot context: falls back to lowest cloud.
    expect(dedupePerDay([edgeGranule, insideGranule])[0].id).toBe('edge');
  });
});
