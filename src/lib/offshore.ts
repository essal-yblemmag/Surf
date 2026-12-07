/**
 * Wave-model grid cells right at the coast are often sheltered by the model's
 * own land mask and underreport the swell that actually reaches a break —
 * the original app's "best offshore buoy" idea. We sample marine conditions
 * at an OFFSHORE REFERENCE POINT: the nearest open-water point around the
 * spot whose surroundings are also water. Wind stays at the spot itself.
 */

export interface OffshorePoint {
  lat: number;
  lon: number;
  /** false = the spot itself was already open water (or no land data). */
  moved: boolean;
  /**
   * 'manual' = the user picked it on the map (Spot.marineRef);
   * 'exposure' = chosen by the wave model's own climatology (most energetic
   * nearby open-water cell); 'geometric' = land-polygon heuristic only
   * (fallback when the climatology fetch failed — retried on later runs).
   */
  method?: 'manual' | 'exposure' | 'geometric';
  /** Mean significant wave height at the chosen point over the sampled window, m. */
  meanHs?: number | null;
}

export interface Candidate {
  lat: number;
  lon: number;
  km: number;
  bearing: number;
}

type IsLand = (lon: number, lat: number) => boolean;

const KM_PER_DEG_LAT = 111.32;

export function destPoint(lat: number, lon: number, bearingDeg: number, km: number): { lat: number; lon: number } {
  const b = (bearingDeg * Math.PI) / 180;
  const dLat = (km * Math.cos(b)) / KM_PER_DEG_LAT;
  const dLon = (km * Math.sin(b)) / (KM_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180));
  return { lat: lat + dLat, lon: lon + dLon };
}

const BEARINGS = Array.from({ length: 16 }, (_, i) => i * 22.5);
const CANDIDATE_KM = [8, 16, 24];
const PROBE_KM = [6, 12];

/** 0..16: how many surrounding probes are water. 16 = open ocean. */
function openness(lat: number, lon: number, isLand: IsLand): number {
  let n = 0;
  for (const km of PROBE_KM) {
    for (let b = 0; b < 360; b += 45) {
      const p = destPoint(lat, lon, b, km);
      if (!isLand(p.lon, p.lat)) n++;
    }
  }
  return n;
}

const CANDIDATE_RINGS_KM = [8, 16, 24, 40];
/** Wave-model grid is ~1/12°; dedupe candidates that would hit the same cell. */
const CELL_DEG = 1 / 12;

/**
 * Every fully-open-water candidate around the spot (the spot itself first if
 * it is open), deduped per wave-model cell, nearest first. Geometry only —
 * the caller ranks them by the model's actual wave climatology. The cap must
 * leave room for the outer ring: on a west-coast spot the exposed ocean is
 * only reached at 40 km, and a nearest-first cut of 12 dropped it entirely.
 */
export function offshoreCandidates(lat: number, lon: number, isLand: IsLand, maxCount = 24): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const push = (c: Candidate) => {
    const key = `${Math.round(c.lat / CELL_DEG)}:${Math.round(c.lon / CELL_DEG)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(c);
  };
  if (!isLand(lon, lat) && openness(lat, lon, isLand) === 16) push({ lat, lon, km: 0, bearing: 0 });
  for (const km of CANDIDATE_RINGS_KM) {
    for (const bearing of BEARINGS) {
      const c = destPoint(lat, lon, bearing, km);
      if (isLand(c.lon, c.lat)) continue;
      if (openness(c.lat, c.lon, isLand) === 16) push({ ...c, km, bearing });
    }
  }
  return out.slice(0, maxCount);
}

/**
 * Pick the most EXPOSED candidate: highest mean Hs, but prefer a nearer one
 * when it is within 10% of the best — a sheltered reef coast (Siargao) can
 * sit next to cells the model thinks are calm even though they're "open".
 */
export function pickByExposure(cands: Candidate[], meanHs: (number | null)[]): number | null {
  let best = -1;
  let bestHs = -Infinity;
  cands.forEach((_, i) => {
    const h = meanHs[i];
    if (h !== null && h !== undefined && h > bestHs) {
      bestHs = h;
      best = i;
    }
  });
  if (best < 0) return null;
  let pick = best;
  cands.forEach((c, i) => {
    const h = meanHs[i];
    if (h !== null && h !== undefined && h >= 0.9 * bestHs && c.km < cands[pick].km) pick = i;
  });
  return pick;
}

export function computeOffshorePoint(lat: number, lon: number, isLand: IsLand): OffshorePoint {
  // Already open water at the spot? Keep it — closest is most representative.
  if (!isLand(lon, lat) && openness(lat, lon, isLand) === 16) {
    return { lat, lon, moved: false, method: 'geometric' };
  }

  let best: { lat: number; lon: number; score: number } | null = null;
  for (const km of CANDIDATE_KM) {
    for (const bearing of BEARINGS) {
      const c = destPoint(lat, lon, bearing, km);
      if (isLand(c.lon, c.lat)) continue;
      const score = openness(c.lat, c.lon, isLand);
      if (score === 16) return { lat: c.lat, lon: c.lon, moved: true, method: 'geometric' }; // nearest fully-open point wins
      if (!best || score > best.score) best = { lat: c.lat, lon: c.lon, score };
    }
  }
  if (best) return { lat: best.lat, lon: best.lon, moved: true, method: 'geometric' };
  return { lat, lon, moved: false, method: 'geometric' }; // landlocked fallback: sample at the spot
}
