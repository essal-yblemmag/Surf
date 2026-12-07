import type { SatItem } from './types';
import { effectivePeriod } from './sorting';

/**
 * Timeline condition filters — "show me only the days this spot works":
 * stack with the sorts. An item missing the data an ACTIVE filter needs is
 * excluded (that's the point of filtering).
 */
export interface Filters {
  /** Minimum primary swell height, m (null = any). */
  minSwell: number | null;
  /** Minimum primary period, s (null = any). */
  minPeriod: number | null;
  /**
   * Wind-direction sector, degrees, CLOCKWISE from `windFrom` to `windTo`
   * (so 330→30 wraps through North). Both null = any wind.
   */
  windFrom: number | null;
  windTo: number | null;
  /**
   * Primary-swell direction sector (degrees the swell comes FROM), clockwise
   * from→to like the wind sector. Both null = any direction.
   */
  swellFrom: number | null;
  swellTo: number | null;
  /** Selected tide bands on the LAT datum — any combination; empty = all. */
  tide: TideBand[];
  /** Maximum wind speed, km/h (null = any). */
  maxWind: number | null;
  /**
   * Below this wind speed (km/h) the direction sector is ignored — a 2 m/s
   * puff is glassy whichever way it blows. null = direction always matters.
   */
  calmBelow: number | null;
  /** Only images the user starred. */
  starredOnly: boolean;
  /** Only the user's own attached photos (Google Earth, drone…). */
  photosOnly: boolean;
}

/** Thresholds are stored in km/h (the API unit); the UI speaks m/s. */
export const WIND_MAX_OPTIONS: [number, string][] = [
  [7.2, '≤ 2 m/s'],
  [10.8, '≤ 3 m/s'],
  [18, '≤ 5 m/s'],
  [28.8, '≤ 8 m/s'],
  [43.2, '≤ 12 m/s'],
];

export const CALM_OPTIONS: [number, string][] = [
  [3.6, '1 m/s'],
  [7.2, '2 m/s'],
  [10.8, '3 m/s'],
  [18, '5 m/s'],
];

/** Tide bands, metres above LAT (user-specified granularity). */
export type TideBand = 'lt1' | '1-1.5' | '1.5-2' | '2-2.5' | 'gt2.5';

/** Order + labels for the filter chips (shared by every filter UI). */
export const TIDE_BAND_OPTIONS: [TideBand, string][] = [
  ['lt1', '<1m'],
  ['1-1.5', '1–1.5'],
  ['1.5-2', '1.5–2'],
  ['2-2.5', '2–2.5'],
  ['gt2.5', '>2.5m'],
];

export function isTideBand(v: unknown): v is TideBand {
  return TIDE_BAND_OPTIONS.some(([b]) => b === v);
}

export function tideBand(level: number): TideBand {
  if (level < 1) return 'lt1';
  if (level < 1.5) return '1-1.5';
  if (level < 2) return '1.5-2';
  if (level <= 2.5) return '2-2.5';
  return 'gt2.5';
}

export const NO_FILTERS: Filters = {
  minSwell: null,
  minPeriod: null,
  windFrom: null,
  windTo: null,
  swellFrom: null,
  swellTo: null,
  tide: [],
  maxWind: null,
  calmBelow: 7.2, // 2 m/s — the user's own example
  starredOnly: false,
  photosOnly: false,
};

const norm = (d: number) => ((d % 360) + 360) % 360;

/** Is `dir` inside the clockwise sector from→to (inclusive)? from===to → everything. */
export function inWindSector(dir: number, from: number, to: number): boolean {
  const d = norm(dir);
  const f = norm(from);
  const t = norm(to);
  if (f === t) return true;
  return f < t ? d >= f && d <= t : d >= f || d <= t;
}

export function filtersActive(f: Filters): boolean {
  return (
    f.minSwell !== null ||
    f.minPeriod !== null ||
    (f.windFrom !== null && f.windTo !== null) ||
    (f.swellFrom !== null && f.swellTo !== null) ||
    f.tide.length > 0 ||
    f.maxWind !== null ||
    f.starredOnly ||
    f.photosOnly
  );
}

export function applyFilters(items: SatItem[], f: Filters, starred?: Set<string>): SatItem[] {
  if (!filtersActive(f)) return items;
  return items.filter((i) => {
    if (f.starredOnly && !starred?.has(i.id)) return false;
    if (f.photosOnly && i.source !== 'user') return false;
    const c = i.cond;
    if (f.minSwell !== null) {
      if (!c?.primary || c.primary.height < f.minSwell) return false;
    }
    if (f.minPeriod !== null) {
      const p = effectivePeriod(c);
      if (p === null || p < f.minPeriod) return false;
    }
    if (f.swellFrom !== null && f.swellTo !== null) {
      if (!c?.primary || !inWindSector(c.primary.direction, f.swellFrom, f.swellTo)) return false;
    }
    if (f.maxWind !== null) {
      if (!c?.wind || c.wind.speed > f.maxWind) return false;
    }
    if (f.windFrom !== null && f.windTo !== null) {
      if (!c?.wind) return false;
      const calm = f.calmBelow !== null && c.wind.speed < f.calmBelow;
      if (!calm && !inWindSector(c.wind.direction, f.windFrom, f.windTo)) return false;
    }
    if (f.tide.length > 0) {
      if (!c?.tide || !f.tide.includes(tideBand(c.tide.level))) return false;
    }
    return true;
  });
}
