import { describe, expect, it } from 'vitest';
import { condIsEmpty, extractConditions, hourIndex, tideTrend, type YearData } from '../marineClient';

const T0 = Date.UTC(2024, 0, 1); // hourly series starting 2024-01-01T00:00Z
const HOURS = 400;

function seriesOf(fn: (i: number) => number | null): (number | null)[] {
  return Array.from({ length: HOURS }, (_, i) => fn(i));
}

function fullYearData(): YearData {
  return {
    year: 2024,
    t0Ms: T0,
    era5: {
      height: seriesOf((i) => 1 + i * 0.001),
      direction: seriesOf(() => 270),
      period: seriesOf(() => 8),
      peakPeriod: seriesOf(() => 12),
    },
    part: {
      h1: seriesOf(() => 2.2),
      p1: seriesOf(() => 11),
      d1: seriesOf(() => 285),
      h2: seriesOf(() => 0.8),
      p2: seriesOf(() => 5),
      d2: seriesOf(() => 36),
      h3: seriesOf(() => null),
      p3: seriesOf(() => null),
      d3: seriesOf(() => null),
      total: seriesOf(() => 3.6),
      wsH: seriesOf(() => 2.6),
      wsP: seriesOf(() => 6),
      wsD: seriesOf(() => 210),
      seaLevel: seriesOf((i) => Math.sin(i / 2)),
    },
    wind: { speed: seriesOf(() => 10.8), direction: seriesOf(() => 112) },
    windHires: { speed: [], direction: [] },
  };
}

function era5OnlyYearData(): YearData {
  const yd = fullYearData();
  for (const k of Object.keys(yd.part) as (keyof YearData['part'])[]) {
    yd.part[k] = seriesOf(() => null);
  }
  yd.wind = { speed: [], direction: [] };
  return yd;
}

describe('hourIndex', () => {
  it('rounds a capture time to the nearest hourly slot', () => {
    expect(hourIndex(T0, '2024-01-01T11:54:22Z', HOURS)).toBe(12);
    expect(hourIndex(T0, '2024-01-01T11:20:00Z', HOURS)).toBe(11);
  });
  it('rejects out-of-range times', () => {
    expect(hourIndex(T0, '2023-12-31T10:00:00Z', HOURS)).toBeNull();
    expect(hourIndex(T0, '2024-02-30T10:00:00Z', 24)).toBeNull();
  });
});

describe('tideTrend', () => {
  it.each([
    [0.5, 0.3, 'rising'],
    [0.1, 0.4, 'falling'],
    [0.2, 0.195, 'steady'],
    [0.2, null, 'steady'],
  ] as const)('level %s prev %s → %s', (level, prev, expected) => {
    expect(tideTrend(level, prev)).toBe(expected);
  });
});

describe('extractConditions', () => {
  const capture = '2024-01-01T11:54:00Z'; // → hour index 12

  it('uses partition swell when available, reports wind sea + total, sorts by total size', () => {
    const c = extractConditions(fullYearData(), capture, null);
    expect(c.primary).toMatchObject({ height: 2.2, period: 11, direction: 285 });
    expect(c.primary?.combinedFromEra5).toBeUndefined();
    expect(c.secondary).toMatchObject({ height: 0.8, period: 5, direction: 36 });
    expect(c.tertiary).toBeNull();
    // The user's stormy-day case: wind sea is separate from the swell trains,
    // and total (swell + wind sea) is what "3–4 m" eyes actually see.
    expect(c.windSea).toMatchObject({ height: 2.6, period: 6, direction: 210 });
    expect(c.totalHeight).toBe(3.6);
    expect(c.wind).toMatchObject({ speed: 10.8, direction: 112 });
    expect(c.tide?.estimated).toBe(false);
    expect(c.peakPeriod).toBe(12); // ERA5 pp1d — the Surfline-comparable number
    expect(c.sortSwell).toBe(3.6); // total, not the 2.2 m partition
    expect(c.sortPeriod).toBe(11);
    expect(c.sortTide).toBe(c.tide?.level ?? NaN);
  });

  it('falls back to the ERA5 combined train when partitions are null (pre-2022 case)', () => {
    const c = extractConditions(era5OnlyYearData(), capture, null);
    expect(c.primary?.combinedFromEra5).toBe(true);
    expect(c.primary?.height).toBeCloseTo(1.012, 3);
    expect(c.primary?.period).toBe(12); // peak period preferred
    expect(c.secondary).toBeNull();
    expect(c.tertiary).toBeNull();
    expect(c.windSea).toBeNull();
    expect(c.totalHeight).toBeCloseTo(1.012, 3); // ERA5 wave_height already includes wind sea
    expect(c.wind).toBeNull();
    expect(c.sortSwell).toBeCloseTo(1.012, 3);
    expect(c.sortPeriod).toBe(12);
  });

  it('estimates tide from the harmonic fit when the model has no sea level', () => {
    const fit = {
      epochMs: T0,
      mean: 0.1,
      comps: [{ name: 'M2', a: 1.0, b: 0.0 }],
    };
    const c = extractConditions(era5OnlyYearData(), capture, fit);
    expect(c.tide).not.toBeNull();
    expect(c.tide?.estimated).toBe(true);
    expect(c.tide?.datum).toBe('MSL'); // fit without an MLLW offset stays MSL-referenced
    expect(c.sortTide).toBe(c.tide?.level ?? NaN);
  });

  it('prefers the LAT chart datum, falls back to MLLW, else stays MSL', () => {
    const noOffset = extractConditions(fullYearData(), capture, null);
    expect(noOffset.tide?.datum).toBe('MSL');

    const mllwOnly = extractConditions(fullYearData(), capture, {
      epochMs: T0, mean: 0, comps: [], mllwOffset: -1.9,
    });
    expect(mllwOnly.tide?.datum).toBe('MLLW');
    expect(mllwOnly.tide!.level).toBeCloseTo(noOffset.tide!.level + 1.9, 6);

    const withLat = extractConditions(fullYearData(), capture, {
      epochMs: T0, mean: 0, comps: [], mllwOffset: -1.9, latOffset: -2.4,
    });
    expect(withLat.tide?.datum).toBe('LAT');
    // Model sea level (MSL) minus a −2.4 m LAT offset → 2.4 m higher on LAT.
    expect(withLat.tide!.level).toBeCloseTo(noOffset.tide!.level + 2.4, 6);
    expect(withLat.tide!.trend).toBe(noOffset.tide!.trend); // datum shift can't change trend
    expect(withLat.sortTide).toBeCloseTo(withLat.tide!.level, 6);
  });

  it('returns all-null conditions without crashing when every source is empty', () => {
    const yd: YearData = {
      year: 2024,
      t0Ms: T0,
      era5: { height: [], direction: [], period: [], peakPeriod: [] },
      part: {
        h1: [], p1: [], d1: [], h2: [], p2: [], d2: [], h3: [], p3: [], d3: [],
        total: [], wsH: [], wsP: [], wsD: [], seaLevel: [],
      },
      wind: { speed: [], direction: [] },
      windHires: { speed: [], direction: [] },
    };
    const c = extractConditions(yd, capture, null);
    expect(c.primary).toBeNull();
    expect(c.windSea).toBeNull();
    expect(c.totalHeight).toBeNull();
    expect(c.wind).toBeNull();
    expect(c.tide).toBeNull();
    expect(c.sortSwell).toBeNull();
    expect(c.sortPeriod).toBeNull();
    expect(c.sortTide).toBeNull();
    // …and such a result is "not computed", so the pipeline retries it
    // (a rate-limited fetch must not leave a spot swell-less for good).
    expect(condIsEmpty(c)).toBe(true);
    expect(condIsEmpty(extractConditions(fullYearData(), capture, null))).toBe(false);
  });
});
