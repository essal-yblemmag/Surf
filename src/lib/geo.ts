import proj4 from 'proj4';

/** Sentinel-2 granules are always EPSG:326xx (north) / 327xx (south) UTM. */
export function utmProjFromEpsg(epsg: number): string {
  const zone = epsg % 100;
  const south = epsg >= 32700 && epsg < 32800;
  return `+proj=utm +zone=${zone}${south ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`;
}

export function lonLatToUtm(epsg: number, lon: number, lat: number): [number, number] {
  const [x, y] = proj4('EPSG:4326', utmProjFromEpsg(epsg), [lon, lat]);
  return [x, y];
}

export interface PixelWindow {
  /** Clamped window to actually read from the granule. */
  window: [number, number, number, number];
  width: number;
  height: number;
  /**
   * Where the clamped window sits inside the ideal sizePx×sizePx box whose
   * CENTRE is the spot. Composing the read pixels at (padX, padY) onto a
   * sizePx canvas keeps the spot dead-centre at a constant scale on every
   * image — granule-edge gaps become dark padding instead of a shifted crop.
   */
  padX: number;
  padY: number;
  size: number;
}

/**
 * Ideal sizePx window centred on a UTM coordinate + its granule-clamped
 * intersection. yRes is negative for north-up rasters — pass it as-is.
 */
export function computeWindow(
  originX: number,
  originY: number,
  xRes: number,
  yRes: number,
  utmX: number,
  utmY: number,
  sizePx: number,
  imgWidth: number,
  imgHeight: number,
): PixelWindow | null {
  const px = (utmX - originX) / xRes;
  const py = (utmY - originY) / yRes;
  const idealX0 = Math.round(px - sizePx / 2);
  const idealY0 = Math.round(py - sizePx / 2);
  const x0 = Math.max(0, idealX0);
  const y0 = Math.max(0, idealY0);
  const x1 = Math.min(imgWidth, idealX0 + sizePx);
  const y1 = Math.min(imgHeight, idealY0 + sizePx);
  if (x1 - x0 < 8 || y1 - y0 < 8) return null; // spot (almost) outside this granule
  return {
    window: [x0, y0, x1, y1],
    width: x1 - x0,
    height: y1 - y0,
    padX: x0 - idealX0,
    padY: y0 - idealY0,
    size: sizePx,
  };
}

/** Smallest angular distance between two compass bearings, degrees. */
export function angularDistance(a: number, b: number): number {
  const d = Math.abs(((a - b) % 360 + 360) % 360);
  return Math.min(d, 360 - d);
}

export type WindQuality = 'offshore' | 'cross' | 'onshore';

/**
 * Classify a wind against the spot's user-entered good-wind sector:
 * inside the sector → offshore; within the mirrored sector on the opposite
 * side → onshore; anything else → cross.
 */
export function windQuality(windFromDeg: number, goodDir: number, widthDeg = 90): WindQuality {
  const d = angularDistance(windFromDeg, goodDir);
  if (d <= widthDeg / 2) return 'offshore';
  if (d >= 180 - widthDeg / 2) return 'onshore';
  return 'cross';
}

const COMPASS = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
];

/** The 16 compass points with their degrees — for wind-sector pickers. */
export const COMPASS_16: { label: string; deg: number }[] = COMPASS.map((label, i) => ({
  label,
  deg: i * 22.5,
}));

export function degToCompass(deg: number): string {
  const d = ((deg % 360) + 360) % 360;
  return COMPASS[Math.round(d / 22.5) % 16];
}

/** Wind is stored in km/h (API unit); the user thinks in m/s. */
export function kmhToMs(kmh: number): number {
  return kmh / 3.6;
}

export function formatWindMs(kmh: number, decimals = 1): string {
  return `${kmhToMs(kmh).toFixed(decimals)} m/s`;
}

/** Mean of compass bearings (degrees) + spread (0 = all aligned, 1 = scattered). */
export function circularMean(degs: number[]): { mean: number; spread: number } | null {
  if (degs.length === 0) return null;
  let sx = 0;
  let sy = 0;
  for (const d of degs) {
    sx += Math.cos((d * Math.PI) / 180);
    sy += Math.sin((d * Math.PI) / 180);
  }
  sx /= degs.length;
  sy /= degs.length;
  const r = Math.hypot(sx, sy);
  const mean = ((Math.atan2(sy, sx) * 180) / Math.PI + 360) % 360;
  return { mean, spread: 1 - r };
}

export function formatCoord(lat: number, lon: number): string {
  return `${lat.toFixed(4)}°, ${lon.toFixed(4)}°`;
}

/** "Wed, May 27, 2026 · 11:54 UTC" */
export function formatCaptureUtc(iso: string): string {
  const d = new Date(iso);
  const date = new Intl.DateTimeFormat('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  }).format(d);
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC',
  }).format(d);
  return `${date} · ${time} UTC`;
}
