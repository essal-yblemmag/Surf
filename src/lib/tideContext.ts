import type { TideFit } from './types';
import { predictTide } from './tideHarmonics';

/**
 * Tide in surfer terms around a capture time: the curve for ±12 h and where
 * the capture sits relative to the last/next low or high ("2 h after low,
 * rising"). Astronomical (harmonic) prediction on the LAT datum.
 */

export interface TidePoint {
  ms: number;
  level: number;
}

export interface TideExtremum {
  type: 'low' | 'high';
  ms: number;
  level: number;
}

export interface TideContext {
  level: number;
  rising: boolean;
  last: TideExtremum | null;
  next: TideExtremum | null;
  /** Hours since the last extremum (null if none found). */
  hoursSinceLast: number | null;
  hoursToNext: number | null;
}

const STEP_MS = 6 * 60_000;

function levelAt(fit: TideFit, ms: number): number {
  return predictTide(fit, ms) - (fit.latOffset ?? fit.mllwOffset ?? 0);
}

export function tideCurve(fit: TideFit, centerMs: number, hoursEachSide = 12, stepMin = 15): TidePoint[] {
  const pts: TidePoint[] = [];
  const step = stepMin * 60_000;
  for (let ms = centerMs - hoursEachSide * 3_600_000; ms <= centerMs + hoursEachSide * 3_600_000; ms += step) {
    pts.push({ ms, level: levelAt(fit, ms) });
  }
  return pts;
}

/** Local extrema of the predicted curve within ±hours of the capture. */
function findExtrema(fit: TideFit, centerMs: number, hours = 14): TideExtremum[] {
  const out: TideExtremum[] = [];
  const start = centerMs - hours * 3_600_000;
  const end = centerMs + hours * 3_600_000;
  let prev = levelAt(fit, start - STEP_MS);
  let cur = levelAt(fit, start);
  for (let ms = start; ms <= end; ms += STEP_MS) {
    const next = levelAt(fit, ms + STEP_MS);
    if (cur > prev && cur >= next) out.push({ type: 'high', ms, level: cur });
    else if (cur < prev && cur <= next) out.push({ type: 'low', ms, level: cur });
    prev = cur;
    cur = next;
  }
  return out;
}

export function tideContext(fit: TideFit, whenMs: number): TideContext {
  const level = levelAt(fit, whenMs);
  const rising = levelAt(fit, whenMs + 30 * 60_000) > level;
  const extrema = findExtrema(fit, whenMs);
  let last: TideExtremum | null = null;
  let next: TideExtremum | null = null;
  for (const e of extrema) {
    if (e.ms <= whenMs) last = e;
    else if (!next) next = e;
  }
  return {
    level,
    rising,
    last,
    next,
    hoursSinceLast: last ? (whenMs - last.ms) / 3_600_000 : null,
    hoursToNext: next ? (next.ms - whenMs) / 3_600_000 : null,
  };
}

/** "2.1 h after low, rising" */
export function describeTide(ctx: TideContext): string {
  const dir = ctx.rising ? 'rising' : 'falling';
  if (ctx.last && ctx.hoursSinceLast !== null) {
    return `${ctx.hoursSinceLast.toFixed(1)} h after ${ctx.last.type}, ${dir}`;
  }
  return dir;
}
