import { describe, expect, it } from 'vitest';
import { windQuality } from '../geo';
import { applyFilters, inWindSector, NO_FILTERS, tideBand } from '../filtering';
import { analogDistance, findAnalogs } from '../analog';
import type { ImageConditions, SatItem, SwellTrain } from '../types';

const train = (height: number, period: number, direction = 270): SwellTrain => ({ height, period, direction });

const cond = (c: Partial<ImageConditions>): ImageConditions => ({
  primary: null, secondary: null, tertiary: null, windSea: null, totalHeight: null, peakPeriod: null,
  wind: null, tide: null, sortSwell: null, sortPeriod: null, sortTide: null,
  ...c,
});

const tide = (level: number): ImageConditions['tide'] => ({ level, trend: 'rising', estimated: false, datum: 'LAT' });

function item(id: string, c?: Partial<ImageConditions>): SatItem {
  return {
    id, datetime: '2024-06-01T11:00:00Z', cloudCover: 5, epsg: 32629,
    visualHref: '', sclHref: '', thumbHref: '',
    screen: { cloudFrac: 0, nodataFrac: 0, verdict: 'keep' },
    cond: c ? cond(c) : undefined,
  };
}

describe('windQuality (manual sector: good = E 90° ± 45°)', () => {
  it.each([
    [90, 'offshore'],
    [50, 'offshore'], // 40° off centre, inside ±45
    [136, 'cross'], // just outside
    [0, 'cross'],
    [270, 'onshore'], // dead opposite
    [230, 'onshore'], // within mirrored sector
    [224, 'cross'], // just outside the mirrored sector
  ] as const)('wind from %d° → %s', (dir, expected) => {
    expect(windQuality(dir, 90, 90)).toBe(expected);
  });
  it('handles the north wrap', () => {
    expect(windQuality(350, 10, 90)).toBe('offshore');
  });
});

describe('inWindSector (clockwise from→to, wrap-aware)', () => {
  it.each([
    [95, 45, 135, true],
    [200, 45, 135, false],
    [350, 315, 45, true], // wraps through N
    [20, 315, 45, true],
    [180, 315, 45, false],
    [45, 45, 135, true], // inclusive edges
    [7, 90, 90, true], // degenerate sector = everything
  ] as const)('dir %d in [%d→%d] = %s', (dir, from, to, expected) => {
    expect(inWindSector(dir, from, to)).toBe(expected);
  });
});

describe('applyFilters', () => {
  const items = [
    item('big-clean', { primary: train(2.5, 13), wind: { speed: 10, direction: 95 }, tide: tide(0.7) }),
    item('big-onshore', { primary: train(2.6, 12), wind: { speed: 30, direction: 270 }, tide: tide(1.5) }),
    item('small', { primary: train(0.8, 7), wind: { speed: 5, direction: 90 }, tide: tide(3.0) }),
    item('north-wind', { primary: train(1.5, 10), wind: { speed: 15, direction: 355 }, tide: tide(1.2) }),
    item('nodata'),
  ];

  it('no active filters → untouched', () => {
    expect(applyFilters(items, NO_FILTERS)).toHaveLength(5);
  });
  it('min swell + period', () => {
    const out = applyFilters(items, { ...NO_FILTERS, minSwell: 2, minPeriod: 12 });
    expect(out.map((i) => i.id)).toEqual(['big-clean', 'big-onshore']);
  });
  it('wind sector selects only winds inside it', () => {
    const out = applyFilters(items, { ...NO_FILTERS, windFrom: 45, windTo: 135 });
    expect(out.map((i) => i.id)).toEqual(['big-clean', 'small']);
  });
  it('wind sector wraps through North (calm images pass regardless of direction by default)', () => {
    // 'small' blows from 90° at only 5 km/h — below the default 7 km/h calm
    // threshold, so direction is ignored and it passes the northerly sector.
    const out = applyFilters(items, { ...NO_FILTERS, windFrom: 315, windTo: 45 });
    expect(out.map((i) => i.id)).toEqual(['small', 'north-wind']);
    // With the calm rule off, direction always matters.
    const strict = applyFilters(items, { ...NO_FILTERS, windFrom: 315, windTo: 45, calmBelow: null });
    expect(strict.map((i) => i.id)).toEqual(['north-wind']);
  });
  it('calm threshold is adjustable — raise it and stronger off-sector winds pass too', () => {
    // north-wind: 15 km/h from 355° — outside the easterly sector, but under a 20 km/h calm line.
    const out = applyFilters(items, { ...NO_FILTERS, windFrom: 45, windTo: 135, calmBelow: 20 });
    expect(out.map((i) => i.id)).toEqual(['big-clean', 'small', 'north-wind']);
  });
  it('swell-direction sector selects by primary swell direction (wrap-aware, missing data out)', () => {
    const dirItems = [
      item('nw', { primary: train(2, 12, 300) }),
      item('n', { primary: train(2, 12, 5) }),
      item('sw', { primary: train(2, 12, 225) }),
      item('none'),
    ];
    expect(applyFilters(dirItems, { ...NO_FILTERS, swellFrom: 270, swellTo: 330 }).map((i) => i.id)).toEqual(['nw']);
    expect(applyFilters(dirItems, { ...NO_FILTERS, swellFrom: 290, swellTo: 30 }).map((i) => i.id)).toEqual(['nw', 'n']);
  });
  it('photos-only keeps just the user-attached images', () => {
    const mixed = [item('scene', { primary: train(2, 12) }), { ...item('mine', { primary: train(2, 12) }), source: 'user' as const }];
    expect(applyFilters(mixed, { ...NO_FILTERS, photosOnly: true }).map((i) => i.id)).toEqual(['mine']);
    expect(applyFilters(mixed, NO_FILTERS)).toHaveLength(2);
  });
  it('max wind speed excludes windier images (and missing wind data)', () => {
    const out = applyFilters(items, { ...NO_FILTERS, maxWind: 11 });
    expect(out.map((i) => i.id)).toEqual(['big-clean', 'small']); // 10 and 5 km/h; 30 & 15 out, nodata out
  });
  it('tide bands are multi-select — any combination passes', () => {
    // tides: big-clean 0.7 · big-onshore 1.5 · small 3.0 · north-wind 1.2
    expect(applyFilters(items, { ...NO_FILTERS, tide: ['lt1'] }).map((i) => i.id)).toEqual(['big-clean']);
    expect(applyFilters(items, { ...NO_FILTERS, tide: ['1-1.5'] }).map((i) => i.id)).toEqual(['north-wind']);
    expect(applyFilters(items, { ...NO_FILTERS, tide: ['1.5-2'] }).map((i) => i.id)).toEqual(['big-onshore']);
    expect(applyFilters(items, { ...NO_FILTERS, tide: ['2-2.5'] })).toHaveLength(0);
    expect(applyFilters(items, { ...NO_FILTERS, tide: ['gt2.5'] }).map((i) => i.id)).toEqual(['small']);
    expect(applyFilters(items, { ...NO_FILTERS, tide: ['1-1.5', 'gt2.5'] }).map((i) => i.id)).toEqual([
      'small',
      'north-wind',
    ]);
  });
  it('tideBand boundaries (continuous, no gap between 2 and 2.5)', () => {
    expect(tideBand(0.99)).toBe('lt1');
    expect(tideBand(1)).toBe('1-1.5');
    expect(tideBand(1.49)).toBe('1-1.5');
    expect(tideBand(1.5)).toBe('1.5-2');
    expect(tideBand(1.99)).toBe('1.5-2');
    expect(tideBand(2)).toBe('2-2.5');
    expect(tideBand(2.5)).toBe('2-2.5');
    expect(tideBand(2.51)).toBe('gt2.5');
  });
  it('items without data are excluded by active filters', () => {
    const out = applyFilters(items, { ...NO_FILTERS, minSwell: 0.5 });
    expect(out.map((i) => i.id)).not.toContain('nodata');
  });
  it('starredOnly keeps only the user-starred images', () => {
    const starred = new Set(['big-onshore', 'small']);
    const out = applyFilters(items, { ...NO_FILTERS, starredOnly: true }, starred);
    expect(out.map((i) => i.id)).toEqual(['big-onshore', 'small']);
    expect(applyFilters(items, { ...NO_FILTERS, starredOnly: true })).toHaveLength(0); // no set → nothing
  });
});

describe('stripRange (filmstrip window)', async () => {
  const { stripRange } = await import('../../components/Filmstrip');
  it('centres on the index in the middle of the list', () => {
    expect(stripRange(50, 100)).toEqual({ start: 47, count: 7 });
  });
  it('clamps at the start and end so the strip stays full', () => {
    expect(stripRange(0, 100)).toEqual({ start: 0, count: 7 });
    expect(stripRange(1, 100)).toEqual({ start: 0, count: 7 });
    expect(stripRange(99, 100)).toEqual({ start: 93, count: 7 });
  });
  it('shrinks for short lists', () => {
    expect(stripRange(1, 4)).toEqual({ start: 0, count: 4 });
    expect(stripRange(0, 1)).toEqual({ start: 0, count: 1 });
  });
});

describe('calendar helpers (month view)', async () => {
  const { monthGrid, shiftMonth, buildDayCounts } = await import('../sameday');

  it('monthGrid: September 2026 has 30 days and starts on a Tuesday (1 leading blank)', () => {
    const g = monthGrid('2026-09');
    expect(g.days).toHaveLength(30);
    expect(g.days[0]).toBe('2026-09-01');
    expect(g.days[29]).toBe('2026-09-30');
    expect(g.leadingBlanks).toBe(1); // 2026-09-01 is a Tuesday, Monday-first grid
  });
  it('shiftMonth wraps across years', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
  });
  it('buildDayCounts counts SPOTS per day (not images), honouring the filter', () => {
    const mk = (id: string, day: string, height: number) => ({
      ...item(id, { primary: train(height, 10) }),
      datetime: `${day}T11:00:00Z`,
    });
    const spotA = [mk('a1', '2026-09-05', 2.5), mk('a2', '2026-09-05', 2.6), mk('a3', '2026-09-12', 0.5)];
    const spotB = [mk('b1', '2026-09-05', 3.0), mk('b2', '2026-08-30', 2.0)];
    const all = (i: { cond?: unknown }) => !!i;
    const counts = buildDayCounts([spotA, spotB], '2026-09', all);
    expect(counts['2026-09-05']).toBe(2); // both spots, A's duplicate not double-counted
    expect(counts['2026-09-12']).toBe(1);
    expect(counts['2026-08-30']).toBeUndefined(); // other month
    const big = buildDayCounts([spotA, spotB], '2026-09', (i) => ((i as SatItem).cond?.primary?.height ?? 0) >= 2);
    expect(big['2026-09-05']).toBe(2);
    expect(big['2026-09-12']).toBeUndefined(); // 0.5 m filtered out
  });
});

describe('nearestToDay (same-day compare)', async () => {
  const { nearestToDay } = await import('../sameday');
  const at = (id: string, day: string) => ({ ...item(id), datetime: `${day}T11:56:00Z` });
  const days = [at('a', '2024-03-10'), at('b', '2024-03-13'), at('c', '2024-03-16')];

  it('exact day wins', () => {
    expect(nearestToDay(days, '2024-03-13')!).toMatchObject({ offsetDays: 0 });
    expect(nearestToDay(days, '2024-03-13')!.item.id).toBe('b');
  });
  it('nearest within tolerance, offset labelled', () => {
    const m = nearestToDay(days, '2024-03-14')!;
    expect(m.item.id).toBe('b');
    expect(m.offsetDays).toBe(-1);
  });
  it('prefers the later day on a tie', () => {
    const m = nearestToDay(days, '2024-03-11')!; // a is -1, nothing at +1 → a; but 03-14.5 style tie:
    expect(m.item.id).toBe('a');
    const tie = nearestToDay([at('x', '2024-03-12'), at('y', '2024-03-14')], '2024-03-13')!;
    expect(tie.item.id).toBe('y'); // +1 beats −1
  });
  it('returns null beyond ±2 days', () => {
    expect(nearestToDay(days, '2024-03-25')).toBeNull();
    expect(nearestToDay([], '2024-03-13')).toBeNull();
  });
});

describe('analog matching ("Looks like…")', () => {
  const forecast = cond({ primary: train(2.0, 14, 280) });
  const archive = [
    item('twin', { primary: train(2.1, 14, 275) }), // nearly identical
    item('bigger', { primary: train(3.5, 14, 280) }),
    item('short', { primary: train(2.0, 7, 280) }),
    item('wrong-dir', { primary: train(2.0, 14, 100) }),
    item('no-cond'),
  ];

  it('identical conditions have distance 0', () => {
    expect(analogDistance(forecast, forecast)).toBe(0);
  });
  it('returns null without a primary train on either side', () => {
    expect(analogDistance(forecast, cond({}))).toBeNull();
  });
  it('picks the near-twin over bigger / shorter / wrong-direction days', () => {
    const [best] = findAnalogs(forecast, archive, 1);
    expect(best.item.id).toBe('twin');
    expect(best.similarity).toBeGreaterThan(80);
  });
  it('ranks direction mismatch as clearly worse', () => {
    const ranked = findAnalogs(forecast, archive, 4).map((a) => a.item.id);
    expect(ranked[0]).toBe('twin');
    expect(ranked.indexOf('wrong-dir')).toBeGreaterThan(ranked.indexOf('bigger'));
  });
});
