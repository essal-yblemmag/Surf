import { describe, expect, it } from 'vitest';
import { computeOffshorePoint, destPoint, offshoreCandidates, pickByExposure } from '../offshore';

describe('offshoreCandidates + pickByExposure (model climatology decides, not geometry)', () => {
  const coastLand = (lon: number) => lon > -9.9; // straight N–S coast, land to the east

  it('lists only fully-open candidates, nearest first, one per model cell', () => {
    const cands = offshoreCandidates(54.1311, -9.93, coastLand);
    expect(cands.length).toBeGreaterThan(0);
    expect(cands.every((c) => c.lon < -9.9)).toBe(true); // all at sea
    for (let i = 1; i < cands.length; i++) expect(cands[i].km).toBeGreaterThanOrEqual(cands[i - 1].km);
    const cells = new Set(cands.map((c) => `${Math.round(c.lat * 12)}:${Math.round(c.lon * 12)}`));
    expect(cells.size).toBe(cands.length);
  });

  it('includes the spot itself (km 0) when it is already open water', () => {
    const cands = offshoreCandidates(54, -11, coastLand);
    expect(cands[0].km).toBe(0);
  });

  it('picks the most exposed cell, preferring a nearer one within 10%', () => {
    const cands = [
      { lat: 0, lon: 0, km: 8, bearing: 0 },
      { lat: 0, lon: 0, km: 16, bearing: 0 },
      { lat: 0, lon: 0, km: 24, bearing: 0 },
      { lat: 0, lon: 0, km: 40, bearing: 0 },
    ];
    // Sheltered near cell (the Siargao trap), open cells further out.
    expect(pickByExposure(cands, [0.4, 1.3, 1.38, 1.4])).toBe(1); // 1.3 ≥ 0.9·1.4 and nearest
    expect(pickByExposure(cands, [0.4, 1.0, 1.38, 1.4])).toBe(2); // 1.0 is <90% of best
    expect(pickByExposure(cands, [null, null, 1.2, null])).toBe(2);
    expect(pickByExposure(cands, [null, null, null, null])).toBeNull();
  });
});

describe('destPoint', () => {
  it('moves north by ~1° for 111.32 km at bearing 0', () => {
    const p = destPoint(54, -9, 0, 111.32);
    expect(p.lat).toBeCloseTo(55, 3);
    expect(p.lon).toBeCloseTo(-9, 6);
  });
  it('compensates longitude for latitude', () => {
    const p = destPoint(60, 0, 90, 111.32); // due east at 60°N: cos(60)=0.5 → 2°
    expect(p.lon).toBeCloseTo(2, 2);
    expect(p.lat).toBeCloseTo(60, 3);
  });
});

describe('computeOffshorePoint', () => {
  // Synthetic straight north–south coast: land east of lon -9.9.
  const coastLand = (lon: number) => lon > -9.9;

  it('keeps a spot that is already open ocean', () => {
    const p = computeOffshorePoint(54, -11, (lon) => coastLand(lon));
    expect(p.moved).toBe(false);
    expect(p.lon).toBe(-11);
  });

  it('moves a nearshore spot west, away from the coast, into open water', () => {
    const p = computeOffshorePoint(54.1311, -9.93, (lon) => coastLand(lon)); // ~2 km off the beach
    expect(p.moved).toBe(true);
    expect(p.lon).toBeLessThan(-10); // clearly offshore
    expect(isFinite(p.lat)).toBe(true);
    // Its surroundings must be water for the synthetic coast.
    expect(coastLand(p.lon + 0.06)).toBe(false);
  });

  it('falls back to the spot itself when everything nearby is land', () => {
    const p = computeOffshorePoint(48, 10, () => true);
    expect(p.moved).toBe(false);
    expect(p.lat).toBe(48);
    expect(p.lon).toBe(10);
  });
});
