import type { ImageConditions, SatItem } from './types';
import { angularDistance } from './geo';
import { condEnergy, effectivePeriod } from './sorting';

/**
 * "Looks like…" matching: distance between two condition states, built on
 * the primary swell (height per 1 m, period per 3 s, direction per 45°)
 * plus a half-weighted total-energy term. Lower = more alike; null when
 * either side lacks a primary train.
 */
export function analogDistance(a: ImageConditions, b: ImageConditions): number | null {
  const pa = a.primary;
  const pb = b.primary;
  if (!pa || !pb) return null;
  const dH = Math.abs(pa.height - pb.height) / 1.0;
  const dT = Math.abs((effectivePeriod(a) ?? pa.period) - (effectivePeriod(b) ?? pb.period)) / 3.0;
  const dD = angularDistance(pa.direction, pb.direction) / 45;
  const eA = condEnergy(a) ?? 0;
  const eB = condEnergy(b) ?? 0;
  const dE = Math.abs(eA - eB) / 20;
  return dH + dT + dD + 0.5 * dE;
}

export interface Analog {
  item: SatItem;
  distance: number;
  /** 0–100 heuristic for display. */
  similarity: number;
}

export function findAnalogs(target: ImageConditions, items: SatItem[], n = 1): Analog[] {
  const scored: Analog[] = [];
  for (const item of items) {
    if (!item.cond) continue;
    const d = analogDistance(target, item.cond);
    if (d === null) continue;
    scored.push({ item, distance: d, similarity: Math.max(0, Math.round(100 * (1 - d / 4))) });
  }
  scored.sort((a, b) => a.distance - b.distance);
  return scored.slice(0, n);
}
