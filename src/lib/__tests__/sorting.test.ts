import { describe, expect, it } from 'vitest';
import { bestByEnergy, effectivePeriod, endLabels, sortItems } from '../sorting';
import type { ImageConditions, SatItem, SwellTrain } from '../types';

function train(height: number, period: number, direction = 270): SwellTrain {
  return { height, period, direction };
}

function item(id: string, datetime: string, cond?: Partial<ImageConditions>): SatItem {
  return {
    id,
    datetime,
    cloudCover: 10,
    epsg: 32629,
    visualHref: '',
    thumbHref: '',
    sclHref: '',
    cond: cond
      ? {
          primary: null, secondary: null, tertiary: null, windSea: null, totalHeight: null, peakPeriod: null,
          wind: null, tide: null, sortSwell: null, sortPeriod: null, sortTide: null,
          ...cond,
        }
      : undefined,
  };
}

describe('effectivePeriod (ERA5 peak beats partition mean)', () => {
  it('prefers the peak period, falls back to the primary mean, else null', () => {
    expect(effectivePeriod(item('x', '2024-01-01T00:00:00Z', { primary: train(1, 9), peakPeriod: 13 }).cond)).toBe(13);
    expect(effectivePeriod(item('y', '2024-01-01T00:00:00Z', { primary: train(1, 9) }).cond)).toBe(9);
    expect(effectivePeriod(item('z', '2024-01-01T00:00:00Z').cond)).toBeNull();
  });
  it('period sort ranks by the effective period', () => {
    const list = [
      item('meanOnly', '2024-01-01T00:00:00Z', { primary: train(1, 9) }),
      item('peaky', '2024-01-02T00:00:00Z', { primary: train(1, 8), peakPeriod: 14 }),
    ];
    expect(sortItems(list, 'period').map((i) => i.id)).toEqual(['peaky', 'meanOnly']);
  });
});

const tide = (level: number): ImageConditions['tide'] => ({ level, trend: 'rising', estimated: false, datum: 'LAT' });

const items: SatItem[] = [
  item('a', '2024-06-01T11:00:00Z', {
    primary: train(1.0, 8), tide: tide(0.5), wind: { speed: 12, direction: 270 },
  }),
  item('b', '2026-01-15T11:00:00Z', {
    primary: train(3.2, 14), tide: tide(-1.2), wind: { speed: 38.7, direction: 200 },
  }),
  item('c', '2021-03-10T11:00:00Z'), // no conditions at all
  item('d', '2025-09-20T11:00:00Z', {
    primary: train(0.4, 5), tide: tide(1.8), wind: { speed: 4, direction: 20 },
  }),
];

describe('sortItems', () => {
  it('date: newest → oldest (user default)', () => {
    expect(sortItems(items, 'date').map((i) => i.id)).toEqual(['b', 'd', 'a', 'c']);
  });
  it('swell: ranks by the PRIMARY card height (what the user sees), missing last', () => {
    expect(sortItems(items, 'swell').map((i) => i.id)).toEqual(['b', 'a', 'd', 'c']);
  });
  it('period: longest first', () => {
    expect(sortItems(items, 'period').map((i) => i.id)).toEqual(['b', 'a', 'd', 'c']);
  });
  it('tide: highest first', () => {
    expect(sortItems(items, 'tide').map((i) => i.id)).toEqual(['d', 'a', 'b', 'c']);
  });
  it('wind speed: strongest first, missing last', () => {
    expect(sortItems(items, 'windspeed').map((i) => i.id)).toEqual(['b', 'a', 'd', 'c']);
  });
  it('wind direction: ascending compass order (N→E→S→W), missing last', () => {
    expect(sortItems(items, 'winddir').map((i) => i.id)).toEqual(['d', 'b', 'a', 'c']);
  });
  it('does not mutate the input', () => {
    const before = items.map((i) => i.id).join();
    sortItems(items, 'swell');
    expect(items.map((i) => i.id).join()).toBe(before);
  });
});

describe('energy sort (H²·T power — groundswell beats slop)', () => {
  const energyItems: SatItem[] = [
    // 2.5 m @ 6 s wind slop: 0.49·6.25·6 ≈ 18.4 kW/m
    item('slop', '2024-01-01T11:00:00Z', { primary: train(2.5, 6) }),
    // 2.0 m @ 18 s groundswell: 0.49·4·18 ≈ 35.3 kW/m — smaller Hs, MORE power
    item('ground', '2024-02-01T11:00:00Z', { primary: train(2.0, 18) }),
    // multi-train day: 1.5@12 (13.2) + windsea 1.8@5 (7.9) ≈ 21.2 kW/m
    item('mixed', '2024-03-01T11:00:00Z', { primary: train(1.5, 12), windSea: train(1.8, 5, 210) }),
    item('none', '2024-04-01T11:00:00Z'),
  ];

  it('taller-but-short loses to smaller-but-long; all trains contribute', () => {
    expect(sortItems(energyItems, 'energy').map((i) => i.id)).toEqual(['ground', 'mixed', 'slop', 'none']);
  });
  it('swell sort would order these the other way around (by height)', () => {
    expect(sortItems(energyItems, 'swell').map((i) => i.id)).toEqual(['slop', 'ground', 'mixed', 'none']);
  });
  it('end labels show kW/m', () => {
    expect(endLabels(sortItems(energyItems, 'energy'), 'energy')).toEqual({ left: '35 kW/m', right: '–' });
  });
  it('bestByEnergy returns the top n, excluding items with no energy data', () => {
    expect(bestByEnergy(energyItems, 2).map((i) => i.id)).toEqual(['ground', 'mixed']);
    expect(bestByEnergy(energyItems, 12).map((i) => i.id)).toEqual(['ground', 'mixed', 'slop']); // 'none' dropped
  });
});

describe('endLabels', () => {
  it('date mode shows years', () => {
    expect(endLabels(sortItems(items, 'date'), 'date')).toEqual({ left: '2026', right: '2021' });
  });
  it('swell mode shows the value range with – for missing', () => {
    expect(endLabels(sortItems(items, 'swell'), 'swell')).toEqual({ left: '3.2m', right: '–' });
  });
  it('period mode uses seconds', () => {
    expect(endLabels(sortItems(items, 'period'), 'period').left).toBe('14s');
  });
  it('wind modes use m/s and degrees', () => {
    expect(endLabels(sortItems(items, 'windspeed'), 'windspeed').left).toBe('11 m/s'); // 38.7 km/h
    expect(endLabels(sortItems(items, 'winddir'), 'winddir').left).toBe('20°');
  });
});
