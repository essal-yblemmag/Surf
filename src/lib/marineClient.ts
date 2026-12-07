import { fetchJson } from './fetchJson';
import { predictTide } from './tideHarmonics';
import type { ImageConditions, SwellTrain, TideFit } from './types';

export interface GeoPoint {
  lat: number;
  lon: number;
}

const MARINE = 'https://marine-api.open-meteo.com/v1/marine';
const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
/**
 * Archived high-resolution forecast models (best_match ≈ 2 km models such as
 * UKMO/Harmonie where available), ~2022 onward — far better coastal wind
 * than 30 km ERA5. Verified 2026-09-20 back to 2022-03 at Belmullet.
 */
const HIRES = 'https://historical-forecast-api.open-meteo.com/v1/forecast';
const HIRES_FIRST_YEAR = 2022;
/** ERA5 / archive datasets trail realtime by a few days. */
const ARCHIVE_LAG_DAYS = 6;

type Series = (number | null)[];

interface Hourly {
  time: string[];
  [k: string]: unknown;
}

interface OmResponse {
  hourly?: Hourly;
}

function isOmResponse(v: unknown): v is OmResponse {
  if (!v || typeof v !== 'object') return false;
  const h = (v as OmResponse).hourly;
  return h === undefined || (typeof h === 'object' && Array.isArray(h.time));
}

function series(h: Hourly | undefined, name: string): Series {
  const arr = h?.[name];
  return Array.isArray(arr) ? (arr as Series) : [];
}

export interface YearData {
  year: number;
  t0Ms: number; // first hourly timestamp
  era5: { height: Series; direction: Series; period: Series; peakPeriod: Series };
  part: {
    h1: Series; p1: Series; d1: Series;
    h2: Series; p2: Series; d2: Series;
    h3: Series; p3: Series; d3: Series;
    /** Total significant wave height (swell + wind sea). */
    total: Series;
    /** Wind sea — excluded from the swell partitions. */
    wsH: Series; wsP: Series; wsD: Series;
    seaLevel: Series;
  };
  wind: { speed: Series; direction: Series };
  /** ~2 km model wind (empty before 2022 or on failure). */
  windHires: { speed: Series; direction: Series };
  /**
   * A marine request (ERA5 or partitions) FAILED — rate limit, network —
   * rather than returning no data. Conditions built from this year must not
   * be persisted as final: they'd be swell-less forever.
   */
  marineFailed?: boolean;
  marineError?: string;
}

/** No marine data at all (every wave field null) — treated as "not computed yet". */
export function condIsEmpty(c: ImageConditions): boolean {
  return c.primary === null && c.totalHeight === null && c.windSea === null;
}

function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * One batched fetch trio per calendar year — not one request per image.
 * Marine (wave/tide) queries go to marinePoint — the offshore reference,
 * where the wave model isn't sheltered by its own land mask. Wind stays at
 * the spot itself.
 */
export async function fetchYearData(spot: GeoPoint, year: number, marinePoint: GeoPoint = spot): Promise<YearData> {
  return fetchRangeData(spot, `${year}-01-01`, fmtDate(new Date(Date.UTC(year, 11, 31))), marinePoint);
}

/**
 * Same data for an arbitrary date range (YYYY-MM-DD, inclusive) — a single
 * day for the "any date" lookup (Google Earth imagery, trip memories…).
 * ERA5 covers every date since 1940; the partition/high-res sources simply
 * come back empty before their archives begin.
 */
export async function fetchRangeData(spot: GeoPoint, startDate: string, endDate: string, marinePoint: GeoPoint = spot): Promise<YearData> {
  const now = new Date();
  const start = startDate;
  const year = Number(startDate.slice(0, 4));
  const endOfRange = new Date(`${endDate}T00:00:00Z`);
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const lagged = new Date(today.getTime() - ARCHIVE_LAG_DAYS * 86400e3);
  const end = fmtDate(endOfRange < today ? endOfRange : today);
  const endLagged = fmtDate(endOfRange < lagged ? endOfRange : lagged);
  const base = `latitude=${marinePoint.lat}&longitude=${marinePoint.lon}&timezone=UTC`;
  const baseWind = `latitude=${spot.lat}&longitude=${spot.lon}&timezone=UTC`;

  const empty: OmResponse = {};
  let marineError: string | undefined;
  const marineFail = (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    // Open-Meteo answers quota exhaustion with HTTP 429.
    marineError = /429/.test(msg)
      ? 'Open-Meteo hourly request limit reached — swell data resumes automatically when you reopen this spot (limit resets within the hour)'
      : `Wave data request failed: ${msg}`;
    return empty;
  };
  const [era5Res, partRes, windRes, hiresRes] = await Promise.all([
    endLagged >= start
      ? fetchJson<OmResponse>(
          `${MARINE}?${base}&models=era5_ocean&hourly=wave_height,wave_direction,wave_period,wave_peak_period&start_date=${start}&end_date=${endLagged}`,
          undefined,
          isOmResponse,
        ).catch(marineFail)
      : Promise.resolve(empty),
    fetchJson<OmResponse>(
      `${MARINE}?${base}&hourly=swell_wave_height,swell_wave_period,swell_wave_direction,secondary_swell_wave_height,secondary_swell_wave_period,secondary_swell_wave_direction,tertiary_swell_wave_height,tertiary_swell_wave_period,tertiary_swell_wave_direction,wave_height,wind_wave_height,wind_wave_period,wind_wave_direction,sea_level_height_msl&start_date=${start}&end_date=${end}`,
      undefined,
      isOmResponse,
    ).catch(marineFail),
    endLagged >= start
      ? fetchJson<OmResponse>(
          `${ARCHIVE}?${baseWind}&hourly=wind_speed_10m,wind_direction_10m&wind_speed_unit=kmh&start_date=${start}&end_date=${endLagged}`,
          undefined,
          isOmResponse,
        ).catch(() => empty)
      : Promise.resolve(empty),
    year >= HIRES_FIRST_YEAR
      ? fetchJson<OmResponse>(
          `${HIRES}?${baseWind}&hourly=wind_speed_10m,wind_direction_10m&wind_speed_unit=kmh&start_date=${start}&end_date=${end}`,
          undefined,
          isOmResponse,
        ).catch(() => empty)
      : Promise.resolve(empty),
  ]);

  const h = era5Res.hourly ?? partRes.hourly ?? windRes.hourly;
  const t0Ms = h?.time?.length ? Date.parse(`${h.time[0]}:00Z`.replace(/:00Z$/, ':00Z')) : Date.UTC(year, 0, 1);

  return {
    year,
    t0Ms: Number.isFinite(t0Ms) ? t0Ms : Date.UTC(year, 0, 1),
    era5: {
      height: series(era5Res.hourly, 'wave_height'),
      direction: series(era5Res.hourly, 'wave_direction'),
      period: series(era5Res.hourly, 'wave_period'),
      peakPeriod: series(era5Res.hourly, 'wave_peak_period'),
    },
    part: {
      h1: series(partRes.hourly, 'swell_wave_height'),
      p1: series(partRes.hourly, 'swell_wave_period'),
      d1: series(partRes.hourly, 'swell_wave_direction'),
      h2: series(partRes.hourly, 'secondary_swell_wave_height'),
      p2: series(partRes.hourly, 'secondary_swell_wave_period'),
      d2: series(partRes.hourly, 'secondary_swell_wave_direction'),
      h3: series(partRes.hourly, 'tertiary_swell_wave_height'),
      p3: series(partRes.hourly, 'tertiary_swell_wave_period'),
      d3: series(partRes.hourly, 'tertiary_swell_wave_direction'),
      total: series(partRes.hourly, 'wave_height'),
      wsH: series(partRes.hourly, 'wind_wave_height'),
      wsP: series(partRes.hourly, 'wind_wave_period'),
      wsD: series(partRes.hourly, 'wind_wave_direction'),
      seaLevel: series(partRes.hourly, 'sea_level_height_msl'),
    },
    wind: {
      speed: series(windRes.hourly, 'wind_speed_10m'),
      direction: series(windRes.hourly, 'wind_direction_10m'),
    },
    windHires: {
      speed: series(hiresRes.hourly, 'wind_speed_10m'),
      direction: series(hiresRes.hourly, 'wind_direction_10m'),
    },
    marineFailed: marineError !== undefined,
    marineError,
  };
}

/** Nearest hourly index for a capture time, given the series' first timestamp. */
export function hourIndex(t0Ms: number, captureIso: string, length: number): number | null {
  const t = Date.parse(captureIso);
  if (!Number.isFinite(t) || length === 0) return null;
  const idx = Math.round((t - t0Ms) / 3_600_000);
  if (idx < 0 || idx >= length) return null;
  return idx;
}

function num(s: Series, i: number | null): number | null {
  if (i === null) return null;
  const v = s[i];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function train(h: number | null, p: number | null, d: number | null): SwellTrain | null {
  return h !== null && p !== null && d !== null ? { height: h, period: p, direction: d } : null;
}

const TREND_EPS = 0.015;

export function tideTrend(level: number, prev: number | null): 'rising' | 'falling' | 'steady' {
  if (prev === null) return 'steady';
  const d = level - prev;
  if (d > TREND_EPS) return 'rising';
  if (d < -TREND_EPS) return 'falling';
  return 'steady';
}

/**
 * Merge one image's conditions. Partition swell wins where present; the ERA5
 * combined sea state stands in as PRIMARY otherwise. Wind sea (wind_wave_*)
 * is reported separately — the swell partitions EXCLUDE it, so on a stormy
 * day the swell cards understate what the surfer sees; totalHeight is the
 * combined significant height and drives the "Swell" (size) sort. Tide:
 * modelled sea level where the archive has it (~2023+), else the harmonic
 * fit (marked estimated).
 */
export function extractConditions(yd: YearData, captureIso: string, tideFit: TideFit | null): ImageConditions {
  const iEra = hourIndex(yd.t0Ms, captureIso, yd.era5.height.length);
  const iPart = hourIndex(yd.t0Ms, captureIso, yd.part.h1.length || yd.part.seaLevel.length);
  const iWind = hourIndex(yd.t0Ms, captureIso, yd.wind.speed.length);

  const p1 = train(num(yd.part.h1, iPart), num(yd.part.p1, iPart), num(yd.part.d1, iPart));
  const p2 = train(num(yd.part.h2, iPart), num(yd.part.p2, iPart), num(yd.part.d2, iPart));
  const p3 = train(num(yd.part.h3, iPart), num(yd.part.p3, iPart), num(yd.part.d3, iPart));
  const windSea = train(num(yd.part.wsH, iPart), num(yd.part.wsP, iPart), num(yd.part.wsD, iPart));

  const eraH = num(yd.era5.height, iEra);
  const eraD = num(yd.era5.direction, iEra);
  const eraP = num(yd.era5.peakPeriod, iEra) ?? num(yd.era5.period, iEra);
  // Peak period series may exist on its own (forecast feeds it without ERA5 heights).
  const iPeak = hourIndex(yd.t0Ms, captureIso, yd.era5.peakPeriod.length);
  const peakPeriod = num(yd.era5.peakPeriod, iPeak);

  const primary: SwellTrain | null =
    p1 ?? (eraH !== null && eraD !== null && eraP !== null
      ? { height: eraH, period: eraP, direction: eraD, combinedFromEra5: true }
      : null);

  // Total significant height: partition model's combined value, else ERA5's
  // (both include wind sea), else RMS-combine whatever trains we have.
  const trains = [primary, p2, p3, windSea].filter((x): x is SwellTrain => x !== null);
  const rms = trains.length ? Math.sqrt(trains.reduce((s, t) => s + t.height * t.height, 0)) : null;
  const totalHeight = num(yd.part.total, iPart) ?? eraH ?? rms;

  // Wind: the ~2 km model where it exists, else the 30 km reanalysis.
  const iHires = hourIndex(yd.t0Ms, captureIso, yd.windHires.speed.length);
  const hiS = num(yd.windHires.speed, iHires);
  const hiD = num(yd.windHires.direction, iHires);
  const windS = hiS ?? num(yd.wind.speed, iWind);
  const windD = hiS !== null && hiD !== null ? hiD : num(yd.wind.direction, iWind);
  const windSource: 'hires' | 'era5' = hiS !== null && hiD !== null ? 'hires' : 'era5';

  // Model sea level and the harmonic fit are both MSL-referenced; shift to
  // the chart datum: LAT (Irish/European convention, matches local tide
  // tables), falling back to MLLW for fits that only carry that offset.
  const offset = tideFit?.latOffset ?? tideFit?.mllwOffset;
  const toDatum = (msl: number) => (offset !== undefined ? msl - offset : msl);
  const datum: 'LAT' | 'MLLW' | 'MSL' =
    tideFit?.latOffset !== undefined ? 'LAT' : tideFit?.mllwOffset !== undefined ? 'MLLW' : 'MSL';

  const seaNow = num(yd.part.seaLevel, iPart);
  const seaPrev = iPart !== null && iPart > 0 ? num(yd.part.seaLevel, iPart - 1) : null;
  let tide: ImageConditions['tide'] = null;
  if (seaNow !== null) {
    tide = { level: toDatum(seaNow), trend: tideTrend(seaNow, seaPrev), estimated: false, datum };
  } else if (tideFit) {
    const t = Date.parse(captureIso);
    const msl = predictTide(tideFit, t);
    tide = {
      level: toDatum(msl),
      trend: tideTrend(msl, predictTide(tideFit, t - 3_600_000)),
      estimated: true,
      datum,
    };
  }

  const maxTrain = trains.length ? Math.max(...trains.map((t) => t.height)) : null;
  return {
    primary,
    secondary: p2,
    tertiary: p3,
    windSea,
    totalHeight,
    peakPeriod,
    wind: windS !== null && windD !== null ? { speed: windS, direction: windD, source: windSource } : null,
    tide,
    sortSwell: totalHeight ?? maxTrain,
    sortPeriod: primary?.period ?? null,
    sortTide: tide?.level ?? null,
  };
}

/**
 * Mean significant wave height (best_match wave model) over the last `days`
 * — the "exposure" of a candidate offshore point. The model's OWN view is
 * what matters: a cell its land mask shelters reads calm even when geometry
 * says open water. Null when the cell has no data.
 */
export async function fetchMeanWaveHeight(point: GeoPoint, days = 120): Promise<number | null> {
  const end = new Date(Date.now() - ARCHIVE_LAG_DAYS * 86400e3);
  const start = new Date(end.getTime() - days * 86400e3);
  const res = await fetchJson<OmResponse>(
    `${MARINE}?latitude=${point.lat}&longitude=${point.lon}&timezone=UTC&hourly=wave_height&start_date=${fmtDate(start)}&end_date=${fmtDate(end)}`,
    undefined,
    isOmResponse,
  );
  const s = series(res.hourly, 'wave_height');
  let sum = 0;
  let n = 0;
  for (const v of s) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      sum += v;
      n++;
    }
  }
  return n > 24 ? sum / n : null;
}

/**
 * The full available hourly sea-level archive (~Feb 2023 → today) for the
 * harmonic fit — multi-year length comfortably satisfies the Rayleigh
 * criterion for separating K1–P1 and S2–K2 (needs ≥183 days).
 */
const SEA_LEVEL_ARCHIVE_START = '2023-02-01';

export async function fetchRecentSeaLevel(point: GeoPoint): Promise<{ timesMs: number[]; heights: number[] }> {
  const res = await fetchJson<OmResponse>(
    `${MARINE}?latitude=${point.lat}&longitude=${point.lon}&timezone=UTC&hourly=sea_level_height_msl&start_date=${SEA_LEVEL_ARCHIVE_START}&end_date=${fmtDate(new Date())}`,
    undefined,
    isOmResponse,
  );
  const time = res.hourly?.time ?? [];
  const level = series(res.hourly, 'sea_level_height_msl');
  const timesMs: number[] = [];
  const heights: number[] = [];
  for (let i = 0; i < time.length; i++) {
    const v = level[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      timesMs.push(Date.parse(`${time[i]}Z`));
      heights.push(v);
    }
  }
  return { timesMs, heights };
}
