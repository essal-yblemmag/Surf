import { describe, expect, it } from 'vitest';
import { buildRecipe, recipeAsConditions, RECIPE_MIN_STARS } from '../recipe';
import { circularMean, kmhToMs } from '../geo';
import { tideContext, describeTide, tideCurve } from '../tideContext';
import { extractConditions, type YearData } from '../marineClient';
import type { ImageConditions, SatItem, TideFit } from '../types';

const cond = (c: Partial<ImageConditions>): ImageConditions => ({
  primary: null, secondary: null, tertiary: null, windSea: null, totalHeight: null, peakPeriod: null,
  wind: null, tide: null, sortSwell: null, sortPeriod: null, sortTide: null,
  ...c,
});

const star = (id: string, h: number, p: number, d: number, tide: number, ws: number, wd: number): SatItem => ({
  id, datetime: '2024-01-01T11:00:00Z', cloudCover: 0, epsg: 32629, visualHref: '', sclHref: '', thumbHref: '',
  cond: cond({
    primary: { height: h, period: p, direction: d },
    tide: { level: tide, trend: 'rising', estimated: false, datum: 'LAT' },
    wind: { speed: ws, direction: wd },
  }),
});

describe('units & circular mean', () => {
  it('km/h → m/s', () => {
    expect(kmhToMs(36)).toBeCloseTo(10, 6);
  });
  it('circular mean handles the north wrap and reports spread', () => {
    const m = circularMean([350, 10])!;
    expect(m.mean).toBeCloseTo(0, 5);
    expect(m.spread).toBeLessThan(0.05);
    expect(circularMean([0, 180])!.spread).toBeCloseTo(1, 5); // opposite → fully scattered
    expect(circularMean([])).toBeNull();
  });
});

describe('buildRecipe (what the spot wants, from starred days)', () => {
  it('needs a minimum number of stars', () => {
    const few = Array.from({ length: RECIPE_MIN_STARS - 1 }, (_, i) => star(`s${i}`, 2, 12, 280, 1.2, 10, 90));
    expect(buildRecipe(few)).toBeNull();
  });
  it('summarises medians, ranges and circular direction', () => {
    const stars = [
      star('a', 1.8, 11, 275, 0.8, 8, 95),
      star('b', 2.2, 13, 285, 1.2, 12, 100),
      star('c', 2.6, 14, 350, 1.6, 20, 80), // an outlier direction pulls the mean north-ish
      star('d', 2.0, 12, 280, 1.0, 10, 90),
    ];
    const r = buildRecipe(stars)!;
    expect(r.n).toBe(4);
    expect(r.height.median).toBeCloseTo(2.1, 6);
    expect(r.height.min).toBe(1.8);
    expect(r.height.max).toBe(2.6);
    expect(r.period.median).toBeCloseTo(12.5, 6);
    expect(r.direction.mean).toBeGreaterThan(285);
    expect(r.direction.mean).toBeLessThan(310);
    expect(r.tide!.median).toBeCloseTo(1.1, 6);
    expect(r.windSpeed!.median).toBeCloseTo(11, 6);
    expect(r.windSpeed!.max).toBe(20);
    expect(r.windDir!.mean).toBeGreaterThan(85);
    expect(r.windDir!.mean).toBeLessThan(95);
  });
  it('converts to a condition state the analog matcher can score against', () => {
    const r = buildRecipe([star('a', 2, 12, 280, 1, 10, 90), star('b', 2, 12, 280, 1, 10, 90), star('c', 2, 12, 280, 1, 10, 90)])!;
    const c = recipeAsConditions(r);
    expect(c.primary).toMatchObject({ height: 2, period: 12, direction: 280 });
    expect(c.tide?.level).toBe(1);
    expect(c.wind?.speed).toBe(10);
  });
});

describe('tideContext (surfer phrasing from the harmonic fit)', () => {
  // Pure M2 tide: high at epoch (cos 0 = 1), low 6.21 h later, amplitude 1.5 m, LAT 1.5 below MSL.
  const fit: TideFit = { epochMs: Date.UTC(2024, 0, 1), mean: 0, comps: [{ name: 'M2', a: 1.5, b: 0 }], latOffset: -1.5 };

  it('finds the last/next extremum and rising/falling', () => {
    const when = fit.epochMs + 2 * 3_600_000; // 2 h after the high → falling
    const ctx = tideContext(fit, when);
    expect(ctx.rising).toBe(false);
    expect(ctx.last?.type).toBe('high');
    expect(ctx.hoursSinceLast).toBeCloseTo(2, 0);
    expect(ctx.next?.type).toBe('low');
    expect(ctx.hoursToNext).toBeCloseTo(4.2, 0);
    expect(describeTide(ctx)).toMatch(/after high, falling/);
  });
  it('levels are on the LAT datum (lows near zero)', () => {
    const pts = tideCurve(fit, fit.epochMs, 12, 15);
    const min = Math.min(...pts.map((p) => p.level));
    expect(min).toBeGreaterThan(-0.05);
    expect(min).toBeLessThan(0.1);
  });
});

describe('wind source preference (2 km model over ERA5)', () => {
  const T0 = Date.UTC(2024, 0, 1);
  const n = 48;
  const s = (v: number | null) => Array.from({ length: n }, () => v);
  const base: YearData = {
    year: 2024,
    t0Ms: T0,
    era5: { height: s(1), direction: s(270), period: s(8), peakPeriod: s(11) },
    part: { h1: s(1.5), p1: s(10), d1: s(280), h2: s(null), p2: s(null), d2: s(null), h3: s(null), p3: s(null), d3: s(null), total: s(1.8), wsH: s(null), wsP: s(null), wsD: s(null), seaLevel: s(null) },
    wind: { speed: s(20), direction: s(200) },
    windHires: { speed: s(9), direction: s(95) },
  };
  it('uses the high-res model when present and tags the source', () => {
    const c = extractConditions(base, '2024-01-01T12:00:00Z', null);
    expect(c.wind).toMatchObject({ speed: 9, direction: 95, source: 'hires' });
  });
  it('falls back to ERA5 (tagged) when the high-res series is empty', () => {
    const c = extractConditions({ ...base, windHires: { speed: [], direction: [] } }, '2024-01-01T12:00:00Z', null);
    expect(c.wind).toMatchObject({ speed: 20, direction: 200, source: 'era5' });
  });
});
