import type { TideFit } from './types';

/**
 * Per-spot empirical tidal constituents, derived by least-squares harmonic
 * analysis of the modelled sea-level series (Mercator/MeteoFrance via
 * Open-Meteo) — NOT read from a constituent atlas like EOT20/DTU10/FES2014
 * (those ship as GB-scale NetCDF grids with no open point-query API, so a
 * client-only app can't use them directly).
 *
 * Correctness guards:
 * - Rayleigh criterion: K1–P1 and S2–K2 differ by 0.0821°/h and need ≥183
 *   days to separate. The fit window is the full available archive (~2023→
 *   now); if the window is ever shorter than RAYLEIGH_MIN_DAYS the
 *   inseparable minor constituents (P1, K2) are dropped instead of letting
 *   the pair go ill-conditioned and blow up under extrapolation.
 * - Nodal modulation (18.61-year cycle): Schureman f/u factors are applied
 *   per-sample in the design matrix AND in prediction, so extrapolating
 *   years outside the window keeps lunar constituents on track.
 * - Fit quality (in-sample and holdout RMSE) is stored for inspection.
 */

/** Angular speeds of the fitted constituents, degrees per hour. */
export const CONSTITUENT_SPEEDS: Record<string, number> = {
  M2: 28.9841042,
  S2: 30.0,
  N2: 28.4397295,
  K2: 30.0821373,
  K1: 15.0410686,
  O1: 13.9430356,
  P1: 14.9589314,
  Q1: 13.3986609,
};

const ALL_NAMES = Object.keys(CONSTITUENT_SPEEDS);
/** Below this window length, drop P1 and K2 (inseparable from K1/S2). */
export const RAYLEIGH_MIN_DAYS = 220;
const SHORT_WINDOW_NAMES = ALL_NAMES.filter((n) => n !== 'P1' && n !== 'K2');

const DEG = Math.PI / 180;

/**
 * Schureman nodal factor f and phase correction u (radians) at time tMs.
 * N = longitude of the Moon's ascending node. Solar constituents: f=1, u=0.
 */
export function nodalFU(name: string, tMs: number): { f: number; u: number } {
  const d = (tMs - Date.UTC(2000, 0, 1, 12)) / 86400e3; // days since J2000
  const N = (125.04452 - 0.05295377 * d) * DEG;
  const cosN = Math.cos(N);
  const cos2N = Math.cos(2 * N);
  const cos3N = Math.cos(3 * N);
  const sinN = Math.sin(N);
  const sin2N = Math.sin(2 * N);
  const sin3N = Math.sin(3 * N);
  switch (name) {
    case 'M2':
    case 'N2':
      return { f: 1.0004 - 0.0373 * cosN + 0.0002 * cos2N, u: -2.14 * DEG * sinN };
    case 'K2':
      return {
        f: 1.0241 + 0.2863 * cosN + 0.0083 * cos2N,
        u: (-17.74 * sinN + 0.68 * sin2N) * DEG,
      };
    case 'K1':
      return {
        f: 1.006 + 0.115 * cosN - 0.0088 * cos2N + 0.0006 * cos3N,
        u: (-8.86 * sinN + 0.68 * sin2N - 0.07 * sin3N) * DEG,
      };
    case 'O1':
    case 'Q1':
      return {
        f: 1.0089 + 0.1871 * cosN - 0.0147 * cos2N + 0.0014 * cos3N,
        u: (10.8 * sinN - 1.34 * sin2N + 0.19 * sin3N) * DEG,
      };
    default: // S2, P1 — solar
      return { f: 1, u: 0 };
  }
}

/** Solve A·x = b via Gaussian elimination with partial pivoting. */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    [M[col], M[piv]] = [M[piv], M[col]];
    const p = M[col][col];
    if (Math.abs(p) < 1e-12) throw new Error('singular normal equations');
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col] / p;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row, i) => row[n] / M[i][i]);
}

type Sample = readonly [number, number];

function fitCore(pairs: Sample[], names: string[], epochMs: number): TideFit {
  const nParams = 1 + names.length * 2;
  const AtA: number[][] = Array.from({ length: nParams }, () => new Array(nParams).fill(0));
  const Atb: number[] = new Array(nParams).fill(0);
  const row = new Array(nParams).fill(0);

  for (const [tMs, h] of pairs) {
    const t = (tMs - epochMs) / 3_600_000;
    row[0] = 1;
    names.forEach((name, k) => {
      const w = CONSTITUENT_SPEEDS[name] * DEG;
      const { f, u } = nodalFU(name, tMs);
      const theta = w * t + u;
      row[1 + k * 2] = f * Math.cos(theta);
      row[2 + k * 2] = f * Math.sin(theta);
    });
    for (let i = 0; i < nParams; i++) {
      Atb[i] += row[i] * h;
      for (let j = i; j < nParams; j++) AtA[i][j] += row[i] * row[j];
    }
  }
  for (let i = 0; i < nParams; i++) for (let j = 0; j < i; j++) AtA[i][j] = AtA[j][i];

  const x = solve(AtA, Atb);
  return {
    epochMs,
    mean: x[0],
    comps: names.map((name, k) => ({ name, a: x[1 + k * 2], b: x[2 + k * 2] })),
  };
}

function rmseOf(fit: TideFit, pairs: Sample[]): number {
  let se = 0;
  for (const [t, h] of pairs) {
    const e = predictTide(fit, t) - h;
    se += e * e;
  }
  return Math.sqrt(se / pairs.length);
}

/**
 * Tidal datums relative to the fit's MSL, from hourly predictions over a
 * full 18.6-year nodal cycle (~100 ms):
 * - MLLW: mean of each day's lower low water (US/NOAA convention).
 * - LAT: the single lowest astronomical tide (European/Admiralty chart
 *   datum — what Irish/UK tide tables like the user's Surfline reference
 *   use, so it's the display datum).
 */
export function computeDatumOffsets(fit: TideFit): { mllw: number; lat: number } {
  const startMs = fit.epochMs;
  const days = Math.round(18.61 * 365.25);
  let sum = 0;
  let lat = Infinity;
  for (let d = 0; d < days; d++) {
    let dayMin = Infinity;
    const dayStart = startMs + d * 86_400_000;
    for (let h = 0; h < 24; h++) {
      const v = predictTide(fit, dayStart + h * 3_600_000);
      if (v < dayMin) dayMin = v;
    }
    sum += dayMin;
    if (dayMin < lat) lat = dayMin;
  }
  return { mllw: sum / days, lat };
}

export function computeMllwOffset(fit: TideFit): number {
  return computeDatumOffsets(fit).mllw;
}

export function fitTide(timesMs: number[], heights: number[]): TideFit {
  const pairs: Sample[] = [];
  for (let i = 0; i < timesMs.length; i++) {
    const h = heights[i];
    if (h !== null && h !== undefined && Number.isFinite(h)) pairs.push([timesMs[i], h]);
  }
  if (pairs.length < 24 * 20) throw new Error(`not enough tide samples: ${pairs.length}`);

  const windowDays = (pairs[pairs.length - 1][0] - pairs[0][0]) / 86400e3;
  const names = windowDays >= RAYLEIGH_MIN_DAYS ? ALL_NAMES : SHORT_WINDOW_NAMES;
  const epochMs = pairs[0][0];

  const fit = fitCore(pairs, names, epochMs);
  fit.windowDays = Math.round(windowDays);
  fit.rmse = rmseOf(fit, pairs);

  // Out-of-sample check: fit on the earliest 80%, score on the newest 20%.
  const cut = Math.floor(pairs.length * 0.8);
  if (pairs.length - cut >= 24 * 7) {
    try {
      const holdFit = fitCore(pairs.slice(0, cut), names, epochMs);
      fit.holdoutRmse = rmseOf(holdFit, pairs.slice(cut));
    } catch {
      /* quality metric only */
    }
  }
  const datums = computeDatumOffsets(fit);
  fit.mllwOffset = datums.mllw;
  fit.latOffset = datums.lat;
  return fit;
}

export function predictTide(fit: TideFit, whenMs: number): number {
  const t = (whenMs - fit.epochMs) / 3_600_000;
  let h = fit.mean;
  for (const { name, a, b } of fit.comps) {
    const w = (CONSTITUENT_SPEEDS[name] ?? 0) * DEG;
    const { f, u } = nodalFU(name, whenMs);
    const theta = w * t + u;
    h += f * (a * Math.cos(theta) + b * Math.sin(theta));
  }
  return h;
}
