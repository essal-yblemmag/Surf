import type { ImageConditions, SatItem, ScreenResult, Spot, TideFit } from './types';

/**
 * `?mock=1` runs the whole app from deterministic bundled data — offline
 * dev/demo and the base for UI smoke tests. Only the pipeline/data layer
 * knows about it; components are unaware.
 */
export function isMock(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).has('mock');
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const rnd = (seed: number, i: number) => {
  const x = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

export function mockSatItems(spot: Spot): SatItem[] {
  const seed = hash(spot.id);
  const items: SatItem[] = [];
  const start = Date.UTC(2021, 2, 5, 11, 20);
  const end = Date.UTC(2026, 6, 20, 11, 40);
  const n = 14;
  for (let i = 0; i < n; i++) {
    const t = start + ((end - start) * i) / (n - 1) + rnd(seed, i) * 20 * 86400e3;
    items.push({
      id: `mock-${spot.id.slice(0, 6)}-${i}`,
      datetime: new Date(t).toISOString(),
      cloudCover: Math.round(rnd(seed, i + 100) * 45),
      epsg: 32629,
      visualHref: 'mock:visual',
      sclHref: 'mock:scl',
      thumbHref: '',
    });
  }
  return items.sort((a, b) => b.datetime.localeCompare(a.datetime));
}

export function mockScreen(item: SatItem): ScreenResult {
  const r = rnd(hash(item.id), 1);
  if (r > 0.85) return { cloudFrac: 0.8, nodataFrac: 0.02, verdict: 'cloudy' };
  return { cloudFrac: r * 0.4, nodataFrac: 0.01, verdict: 'keep' };
}

export function mockConditions(item: SatItem): ImageConditions {
  const s = hash(item.id);
  const h1 = 0.5 + rnd(s, 2) * 3.5;
  const p1 = 7 + rnd(s, 3) * 10;
  const d1 = 220 + rnd(s, 4) * 120;
  const hasSec = rnd(s, 5) > 0.3;
  const hasTer = rnd(s, 6) > 0.6;
  const tideLevel = Math.sin(s % 100) * 1.6;
  const primary = { height: h1, period: p1, direction: d1 % 360 };
  const secondary = hasSec ? { height: 0.3 + rnd(s, 7) * 1.2, period: 4 + rnd(s, 8) * 5, direction: rnd(s, 9) * 360 } : null;
  const tertiary = hasTer ? { height: 0.1 + rnd(s, 10) * 0.5, period: 13 + rnd(s, 11) * 5, direction: rnd(s, 12) * 360 } : null;
  const windSpeed = 4 + rnd(s, 13) * 30;
  const windDir = rnd(s, 14) * 360;
  const windSea = windSpeed > 18 ? { height: 0.4 + rnd(s, 16) * 2, period: 4 + rnd(s, 17) * 3, direction: windDir } : null;
  const totalHeight = Math.sqrt(
    [primary, secondary, tertiary, windSea].reduce((acc, t) => acc + (t ? t.height * t.height : 0), 0),
  );
  return {
    primary,
    secondary,
    tertiary,
    windSea,
    totalHeight,
    peakPeriod: Math.round(p1 * 1.2),
    wind: { speed: windSpeed, direction: windDir },
    tide: {
      level: tideLevel + 2.1, // LAT-referenced: positive, lows near 0
      trend: tideLevel > 0 ? 'falling' : 'rising',
      estimated: rnd(s, 15) > 0.5,
      datum: 'LAT',
    },
    sortSwell: totalHeight,
    sortPeriod: p1,
    sortTide: tideLevel + 2.1,
  };
}

export function mockTideFit(): TideFit {
  return {
    epochMs: Date.UTC(2026, 0, 1),
    mean: 0.05,
    comps: [
      { name: 'M2', a: 1.1, b: 0.4 },
      { name: 'S2', a: 0.35, b: -0.1 },
      { name: 'K1', a: 0.08, b: 0.05 },
    ],
  };
}

/** Procedural "sea from space" so mock mode needs no network or binaries. */
export function mockCropCanvas(item: SatItem): HTMLCanvasElement {
  const s = hash(item.id);
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, size, size);
  g.addColorStop(0, `rgb(${10 + rnd(s, 1) * 20}, ${40 + rnd(s, 2) * 30}, ${70 + rnd(s, 3) * 40})`);
  g.addColorStop(1, `rgb(${5 + rnd(s, 4) * 15}, ${25 + rnd(s, 5) * 25}, ${50 + rnd(s, 6) * 30})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  // swell lines
  const dir = rnd(s, 7) * Math.PI;
  const wl = 14 + rnd(s, 8) * 30;
  ctx.strokeStyle = 'rgba(255,255,255,0.10)';
  ctx.lineWidth = 2.5;
  for (let k = -size; k < size * 2; k += wl) {
    ctx.beginPath();
    ctx.moveTo(k * Math.cos(dir) - size * Math.sin(dir), k * Math.sin(dir) + size * Math.cos(dir));
    ctx.lineTo(k * Math.cos(dir) + size * Math.sin(dir), k * Math.sin(dir) - size * Math.cos(dir));
    ctx.stroke();
  }
  // headland in a corner
  ctx.fillStyle = `rgb(${60 + rnd(s, 9) * 40}, ${70 + rnd(s, 10) * 50}, ${40 + rnd(s, 11) * 30})`;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(size * (0.25 + rnd(s, 12) * 0.3), 0);
  ctx.quadraticCurveTo(size * 0.2, size * 0.25, 0, size * (0.3 + rnd(s, 13) * 0.2));
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(232,238,244,0.6)';
  ctx.font = '16px system-ui';
  ctx.fillText('MOCK', 12, size - 14);
  return canvas;
}
