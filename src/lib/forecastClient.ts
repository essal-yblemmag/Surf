import { fetchJson } from './fetchJson';
import { extractConditions, type GeoPoint, type YearData } from './marineClient';
import { trainPower } from './sorting';
import type { ImageConditions, Spot, TideFit } from './types';
import { isMock, mockConditions, mockSatItems } from './mock';

const MARINE = 'https://marine-api.open-meteo.com/v1/marine';
const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const DAYS = 7;

export interface ForecastDay {
  /** YYYY-MM-DD (UTC). */
  date: string;
  /** ISO hour the conditions describe — the most energetic hour of the day. */
  bestHourIso: string;
  cond: ImageConditions;
}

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

function series(h: Hourly | undefined, name: string): (number | null)[] {
  const arr = h?.[name];
  return Array.isArray(arr) ? (arr as (number | null)[]) : [];
}

/**
 * 7-day forecast as one ImageConditions per day (at its most energetic
 * hour), through the exact same merge as historical images — same cards,
 * same compass, same analog space.
 */
export async function fetchForecast(spot: Spot, marinePoint: GeoPoint, tideFit: TideFit | null): Promise<ForecastDay[]> {
  if (isMock()) {
    const fake = mockSatItems(spot).slice(0, DAYS);
    return fake.map((f, i) => {
      const day = new Date(Date.now() + i * 86400e3).toISOString();
      return { date: day.slice(0, 10), bestHourIso: `${day.slice(0, 10)}T12:00:00Z`, cond: mockConditions(f) };
    });
  }

  const baseMarine = `latitude=${marinePoint.lat}&longitude=${marinePoint.lon}&timezone=UTC&forecast_days=${DAYS}`;
  const baseWind = `latitude=${spot.lat}&longitude=${spot.lon}&timezone=UTC&forecast_days=${DAYS}`;
  const [marineRes, windRes] = await Promise.all([
    fetchJson<OmResponse>(
      `${MARINE}?${baseMarine}&hourly=swell_wave_height,swell_wave_period,swell_wave_direction,secondary_swell_wave_height,secondary_swell_wave_period,secondary_swell_wave_direction,tertiary_swell_wave_height,tertiary_swell_wave_period,tertiary_swell_wave_direction,wave_height,wave_peak_period,wind_wave_height,wind_wave_period,wind_wave_direction,sea_level_height_msl`,
      undefined,
      isOmResponse,
    ),
    fetchJson<OmResponse>(
      `${FORECAST}?${baseWind}&hourly=wind_speed_10m,wind_direction_10m&wind_speed_unit=kmh`,
      undefined,
      isOmResponse,
    ).catch(() => ({}) as OmResponse),
  ]);

  const time = marineRes.hourly?.time ?? [];
  if (time.length === 0) return [];
  const t0Ms = Date.parse(`${time[0]}:00Z`);

  const yd: YearData = {
    year: new Date().getUTCFullYear(),
    t0Ms,
    // Only the peak-period slot is fed (from the forecast model, when it provides one).
    era5: { height: [], direction: [], period: [], peakPeriod: series(marineRes.hourly, 'wave_peak_period') },
    part: {
      h1: series(marineRes.hourly, 'swell_wave_height'),
      p1: series(marineRes.hourly, 'swell_wave_period'),
      d1: series(marineRes.hourly, 'swell_wave_direction'),
      h2: series(marineRes.hourly, 'secondary_swell_wave_height'),
      p2: series(marineRes.hourly, 'secondary_swell_wave_period'),
      d2: series(marineRes.hourly, 'secondary_swell_wave_direction'),
      h3: series(marineRes.hourly, 'tertiary_swell_wave_height'),
      p3: series(marineRes.hourly, 'tertiary_swell_wave_period'),
      d3: series(marineRes.hourly, 'tertiary_swell_wave_direction'),
      total: series(marineRes.hourly, 'wave_height'),
      wsH: series(marineRes.hourly, 'wind_wave_height'),
      wsP: series(marineRes.hourly, 'wind_wave_period'),
      wsD: series(marineRes.hourly, 'wind_wave_direction'),
      seaLevel: series(marineRes.hourly, 'sea_level_height_msl'),
    },
    // The live forecast wind IS the high-res best-match model → tag it 'hires'.
    wind: { speed: [], direction: [] },
    windHires: {
      speed: series(windRes.hourly, 'wind_speed_10m'),
      direction: series(windRes.hourly, 'wind_direction_10m'),
    },
  };

  // Group hour indices by UTC day, pick each day's max-power hour.
  const byDay = new Map<string, number[]>();
  for (let i = 0; i < time.length; i++) {
    const day = time[i].slice(0, 10);
    const arr = byDay.get(day) ?? [];
    arr.push(i);
    byDay.set(day, arr);
  }

  const hourPower = (i: number): number => {
    const p = (h: unknown, t: unknown) =>
      typeof h === 'number' && typeof t === 'number' ? trainPower({ height: h, period: t, direction: 0 }) : 0;
    return (
      p(yd.part.h1[i], yd.part.p1[i]) +
      p(yd.part.h2[i], yd.part.p2[i]) +
      p(yd.part.h3[i], yd.part.p3[i]) +
      p(yd.part.wsH[i], yd.part.wsP[i])
    );
  };

  const days: ForecastDay[] = [];
  for (const [date, idxs] of byDay) {
    let best = idxs[0];
    let bestP = -1;
    for (const i of idxs) {
      const p = hourPower(i);
      if (p > bestP) {
        bestP = p;
        best = i;
      }
    }
    const bestHourIso = `${time[best]}:00Z`;
    days.push({ date, bestHourIso, cond: extractConditions(yd, bestHourIso, tideFit) });
  }
  return days.slice(0, DAYS);
}
