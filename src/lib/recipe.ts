import type { ImageConditions, SatItem } from './types';
import { circularMean } from './geo';
import { effectivePeriod } from './sorting';

/**
 * "What this spot wants" — derived purely from the days the USER starred:
 * typical primary swell, tide and wind of their firing days. Needs a few
 * stars before it says anything; used as a card and to score forecast days.
 */
export interface Recipe {
  n: number;
  height: { median: number; min: number; max: number };
  period: { median: number; min: number; max: number };
  direction: { mean: number; spread: number };
  tide: { median: number; min: number; max: number } | null;
  windSpeed: { median: number; max: number } | null;
  windDir: { mean: number; spread: number } | null;
}

export const RECIPE_MIN_STARS = 3;

function stats(vals: number[]): { median: number; min: number; max: number } {
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const median = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  return { median, min: s[0], max: s[s.length - 1] };
}

export function buildRecipe(starredItems: SatItem[]): Recipe | null {
  const conds = starredItems.map((i) => i.cond).filter((c): c is ImageConditions => !!c?.primary);
  if (conds.length < RECIPE_MIN_STARS) return null;
  const heights = conds.map((c) => c.primary!.height);
  const periods = conds.map((c) => effectivePeriod(c) ?? c.primary!.period);
  const dirs = conds.map((c) => c.primary!.direction);
  const tides = conds.map((c) => c.tide?.level).filter((v): v is number => typeof v === 'number');
  const winds = conds.map((c) => c.wind).filter((w): w is NonNullable<ImageConditions['wind']> => !!w);
  const dirMean = circularMean(dirs)!;
  const windDirMean = winds.length ? circularMean(winds.map((w) => w.direction)) : null;
  return {
    n: conds.length,
    height: stats(heights),
    period: stats(periods),
    direction: dirMean,
    tide: tides.length ? stats(tides) : null,
    windSpeed: winds.length ? { median: stats(winds.map((w) => w.speed)).median, max: Math.max(...winds.map((w) => w.speed)) } : null,
    windDir: windDirMean,
  };
}

/** The recipe as a synthetic condition state, so analogDistance can score against it. */
export function recipeAsConditions(r: Recipe): ImageConditions {
  return {
    primary: { height: r.height.median, period: r.period.median, direction: r.direction.mean },
    secondary: null,
    tertiary: null,
    windSea: null,
    totalHeight: r.height.median,
    peakPeriod: r.period.median,
    wind: r.windSpeed && r.windDir ? { speed: r.windSpeed.median, direction: r.windDir.mean } : null,
    tide: r.tide ? { level: r.tide.median, trend: 'steady', estimated: true, datum: 'LAT' } : null,
    sortSwell: r.height.median,
    sortPeriod: r.period.median,
    sortTide: r.tide?.median ?? null,
  };
}
