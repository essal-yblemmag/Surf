import { describe, expect, it } from 'vitest';
import { computeWindow, degToCompass, lonLatToUtm, utmProjFromEpsg } from '../geo';

describe('utmProjFromEpsg', () => {
  it('builds northern-hemisphere zones', () => {
    expect(utmProjFromEpsg(32629)).toBe('+proj=utm +zone=29 +datum=WGS84 +units=m +no_defs');
  });
  it('adds +south for 327xx', () => {
    expect(utmProjFromEpsg(32760)).toContain('+zone=60 +south');
  });
});

describe('lonLatToUtm', () => {
  it('matches a known UTM 29N reference point', () => {
    // Belmullet-area spot from the reference screenshots (zone 29N).
    const [x, y] = lonLatToUtm(32629, -9.9583, 54.1311);
    // Reference values computed with proj: ~437 km E, ~5 999 km N.
    expect(x).toBeGreaterThan(400_000);
    expect(x).toBeLessThan(480_000);
    expect(y).toBeGreaterThan(5_950_000);
    expect(y).toBeLessThan(6_050_000);
  });
  it('round-trips through the equator sanity point', () => {
    const [x] = lonLatToUtm(32631, 3, 0); // zone 31 central meridian
    expect(Math.abs(x - 500_000)).toBeLessThan(1); // central meridian = 500 000 E
  });
});

describe('computeWindow', () => {
  // 10 m/px north-up granule: origin (400000, 6000000), res (10, -10), 10980² px.
  const args = [400_000, 6_000_000, 10, -10] as const;

  it('centres the window on the target pixel with zero padding', () => {
    // UTM point 5 km east, 5 km south of origin → pixel (500, 500).
    const w = computeWindow(...args, 405_000, 5_995_000, 100, 10_980, 10_980)!;
    expect(w.window).toEqual([450, 450, 550, 550]);
    expect(w.width).toBe(100);
    expect(w.height).toBe(100);
    expect(w.padX).toBe(0);
    expect(w.padY).toBe(0);
    expect(w.size).toBe(100);
  });

  it('keeps the negative y-resolution semantics (south of origin = larger row)', () => {
    const north = computeWindow(...args, 405_000, 5_999_000, 100, 10_980, 10_980)!; // 1 km south of top
    const south = computeWindow(...args, 405_000, 5_991_000, 100, 10_980, 10_980)!; // 9 km south of top
    expect(south.window[1]).toBeGreaterThan(north.window[1]);
  });

  it('clamps at granule edges and reports the compose padding that keeps the spot centred', () => {
    // Spot at pixel (10, 10), 200px window → ideal box starts at (-90, -90).
    const w = computeWindow(...args, 400_100, 5_999_900, 200, 10_980, 10_980)!;
    expect(w.window).toEqual([0, 0, 110, 110]);
    expect(w.padX).toBe(90);
    expect(w.padY).toBe(90);
    // padX + spot-relative position: 90 + 10 = 100 = size/2 → spot dead-centre.
    expect(w.padX + 10).toBe(w.size / 2);
  });

  it('returns null when the spot misses the granule', () => {
    expect(computeWindow(...args, 300_000, 7_000_000, 100, 10_980, 10_980)).toBeNull();
  });
});

describe('degToCompass', () => {
  it.each([
    [0, 'N'],
    [36, 'NE'],
    [90, 'E'],
    [112, 'ESE'],
    [249, 'WSW'],
    [277, 'W'],
    [359, 'N'],
  ])('%d° → %s', (deg, expected) => {
    expect(degToCompass(deg)).toBe(expected);
  });
});
