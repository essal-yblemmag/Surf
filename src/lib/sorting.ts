import type { ImageConditions, SatItem, SortMode, SwellTrain } from './types';

/** Deep-water wave power of one train, kW per metre of crest: P ≈ 0.49·H²·T. */
export function trainPower(t: SwellTrain | null | undefined): number {
  return t ? 0.49 * t.height * t.height * t.period : 0;
}

/**
 * The period to show and rank by: ERA5 peak period (what Surfline shows)
 * when available, else the primary partition's mean period.
 */
export function effectivePeriod(c: ImageConditions | null | undefined): number | null {
  if (!c) return null;
  return c.peakPeriod ?? c.primary?.period ?? null;
}

/** Total wave power across every train, kW/m; null when no train data. */
export function condEnergy(c: ImageConditions | null | undefined): number | null {
  if (!c || (!c.primary && !c.secondary && !c.tertiary && !c.windSea)) return null;
  return trainPower(c.primary) + trainPower(c.secondary) + trainPower(c.tertiary) + trainPower(c.windSea);
}

/**
 * Sort keys are derived from the displayed condition fields so what you see
 * is what gets ranked: 'swell' = the PRIMARY card's height (not total Hs —
 * total mixes in wind chop and made the order look scrambled next to the
 * cards); 'energy' = H²·T power summed over every train, the ranking that
 * favours long-period groundswell over short-period slop.
 */
export function sortKey(item: SatItem, mode: SortMode): number | null {
  const c = item.cond;
  switch (mode) {
    case 'date':
      return Date.parse(item.datetime);
    case 'swell':
      return c?.primary?.height ?? null;
    case 'energy':
      return condEnergy(c);
    case 'period':
      return effectivePeriod(c);
    case 'tide':
      return c?.tide?.level ?? null;
    case 'windspeed':
      return c?.wind?.speed ?? null;
    case 'winddir':
      return c?.wind?.direction ?? null;
  }
}

/** Wind direction sorts ascending in compass order (N→E→S→W); the rest descend. */
const ASCENDING = new Set<SortMode>(['winddir']);

/** Newest / biggest / longest / highest / strongest first; missing keys last. */
export function sortItems(items: SatItem[], mode: SortMode): SatItem[] {
  const sign = ASCENDING.has(mode) ? -1 : 1;
  return [...items].sort((a, b) => {
    const ka = sortKey(a, mode);
    const kb = sortKey(b, mode);
    if (ka === null && kb === null) return b.datetime.localeCompare(a.datetime);
    if (ka === null) return 1;
    if (kb === null) return -1;
    if (kb !== ka) return sign * (kb - ka);
    return b.datetime.localeCompare(a.datetime);
  });
}

/** The spot's greatest hits: top n images by total wave power. */
export function bestByEnergy(items: SatItem[], n = 12): SatItem[] {
  return sortItems(
    items.filter((i) => condEnergy(i.cond) !== null),
    'energy',
  ).slice(0, n);
}

export function endLabels(sorted: SatItem[], mode: SortMode): { left: string; right: string } {
  if (sorted.length === 0) return { left: '', right: '' };
  const fmt = (i: SatItem) => {
    if (mode === 'date') return i.datetime.slice(0, 4);
    const k = sortKey(i, mode);
    if (k === null) return '–';
    switch (mode) {
      case 'period':
        return `${Math.round(k)}s`;
      case 'energy':
        return `${Math.round(k)} kW/m`;
      case 'windspeed':
        return `${Math.round(k / 3.6)} m/s`;
      case 'winddir':
        return `${Math.round(k)}°`;
      default:
        return `${k.toFixed(1)}m`;
    }
  };
  return { left: fmt(sorted[0]), right: fmt(sorted[sorted.length - 1]) };
}
