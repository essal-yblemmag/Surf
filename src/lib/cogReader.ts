import { fromUrl, Pool, type GeoTIFF, type GeoTIFFImage } from 'geotiff';
import { lonLatToUtm, computeWindow } from './geo';
import type { SatItem, Spot } from './types';
import { isMock, mockCropCanvas } from './mock';
import { loadCropBlob, saveCropBlob } from './storage';

let pool: Pool | null | undefined;
function getPool(): Pool | null {
  if (pool === undefined) {
    try {
      pool = new Pool();
    } catch {
      pool = null; // worker pool unavailable → decode on main thread
    }
  }
  return pool;
}

// Keep GeoTIFF handles (header/IFD state) around so scrubbing back is cheap.
const tiffCache = new Map<string, Promise<GeoTIFF>>();
const TIFF_CACHE_MAX = 40;

function getTiff(url: string): Promise<GeoTIFF> {
  let p = tiffCache.get(url);
  if (!p) {
    p = fromUrl(url);
    p.catch(() => tiffCache.delete(url)); // don't cache failures
    tiffCache.set(url, p);
    if (tiffCache.size > TIFF_CACHE_MAX) {
      const oldest = tiffCache.keys().next().value as string;
      tiffCache.delete(oldest);
    }
  }
  return p;
}

interface RawWindow {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

function spotWindow(image: GeoTIFFImage, epsg: number, lon: number, lat: number, sizePx: number) {
  const [utmX, utmY] = lonLatToUtm(epsg, lon, lat);
  const [ox, oy] = image.getOrigin();
  const [rx, ry] = image.getResolution();
  return computeWindow(ox, oy, rx, ry, utmX, utmY, sizePx, image.getWidth(), image.getHeight());
}

async function readRaw(
  image: GeoTIFFImage,
  window: [number, number, number, number],
  samples: number[],
): Promise<RawWindow> {
  const raster = await image.readRasters({
    window,
    samples,
    interleave: true,
    pool: getPool() ?? undefined,
  });
  // Keep the native typed array — uint8 for TCI/SCL, float32 for SAR gamma0.
  const data = raster as unknown as ArrayLike<number> & { width: number; height: number };
  return { data, width: data.width, height: data.height };
}

function rgbToCanvas(raw: RawWindow): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = raw.width;
  canvas.height = raw.height;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(raw.width, raw.height);
  const n = raw.width * raw.height;
  for (let i = 0; i < n; i++) {
    img.data[i * 4] = raw.data[i * 3];
    img.data[i * 4 + 1] = raw.data[i * 3 + 1];
    img.data[i * 4 + 2] = raw.data[i * 3 + 2];
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

const PAD_FILL = '#0a1018';

/**
 * Draw the (possibly granule-clamped) pixels onto a fixed sizePx frame at
 * the pad offset, so the SPOT IS ALWAYS THE EXACT CENTRE at a constant
 * 10 m/px scale — every date frames identically; edge gaps are dark padding.
 * rawScale maps raw pixels to full-res pixels (1 for full res, >1 overviews).
 */
function composeFrame(
  src: HTMLCanvasElement,
  pad: { padX: number; padY: number; width: number; height: number; size: number },
  rawScale: number,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = pad.size;
  canvas.height = pad.size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = PAD_FILL;
  ctx.fillRect(0, 0, pad.size, pad.size);
  ctx.imageSmoothingEnabled = rawScale !== 1;
  ctx.drawImage(src, 0, 0, src.width, src.height, pad.padX, pad.padY, pad.width, pad.height);
  return canvas;
}

async function pickOverview(tiff: GeoTIFF, targetRatio: number): Promise<GeoTIFFImage | null> {
  const count = await tiff.getImageCount();
  if (count < 2) return null;
  const full = await tiff.getImage(0);
  let best: GeoTIFFImage | null = null;
  let bestDiff = Infinity;
  for (let i = 1; i < count; i++) {
    const img = await tiff.getImage(i);
    const ratio = full.getWidth() / img.getWidth();
    const diff = Math.abs(ratio - targetRatio);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = img;
    }
  }
  return best;
}

/**
 * sizePx×sizePx crop of the true-colour COG, spot at the exact centre,
 * 10 m/px. If onCoarse is given, a fast overview-level pass (same framing)
 * is painted first.
 */
export async function readVisualCrop(
  item: SatItem,
  spot: Spot,
  sizePx = 512,
  onCoarse?: (c: HTMLCanvasElement) => void,
): Promise<HTMLCanvasElement> {
  if (isMock()) return mockCropCanvas(item);
  const tiff = await getTiff(item.visualHref);
  const full = await tiff.getImage(0);
  const win = spotWindow(full, item.epsg, spot.lon, spot.lat, sizePx);
  if (!win) throw new Error('spot outside granule');

  if (onCoarse) {
    try {
      const ov = await pickOverview(tiff, 4);
      if (ov) {
        // Overviews may lack geo tags — scale the full-res window by size ratio.
        const ratio = full.getWidth() / ov.getWidth();
        const ovWin: [number, number, number, number] = [
          Math.floor(win.window[0] / ratio),
          Math.floor(win.window[1] / ratio),
          Math.max(Math.floor(win.window[0] / ratio) + 2, Math.ceil(win.window[2] / ratio)),
          Math.max(Math.floor(win.window[1] / ratio) + 2, Math.ceil(win.window[3] / ratio)),
        ];
        const raw = await readRaw(ov, ovWin, [0, 1, 2]);
        onCoarse(composeFrame(rgbToCanvas(raw), win, ratio));
      }
    } catch {
      /* coarse pass is best-effort */
    }
  }

  const raw = await readRaw(full, win.window, [0, 1, 2]);
  return composeFrame(rgbToCanvas(raw), win, 1);
}

const inflightCache = new Set<string>();

/**
 * Ensure the item's rendered crop sits in the IndexedDB blob cache, so
 * showing it later costs zero network. Cached per spot+scene — nearby spots
 * share scene ids but need differently-centred crops. Used by the
 * pipeline's caching stage and the viewer's look-ahead prefetch.
 */
export async function cacheCrop(item: SatItem, spot: Spot): Promise<void> {
  const key = `${spot.id}:${item.id}`;
  if (isMock() || item.source === 'user' || inflightCache.has(key)) return;
  inflightCache.add(key);
  try {
    if (await loadCropBlob(spot.id, item.id)) return;
    const canvas = await readVisualCrop(item, spot);
    await new Promise<void>((resolve) => {
      canvas.toBlob(
        (b) => {
          if (b) void saveCropBlob(spot.id, item.id, b).finally(resolve);
          else resolve();
        },
        'image/webp',
        0.85,
      );
    });
  } finally {
    inflightCache.delete(key);
  }
}

/**
 * Window of the 20 m SCL band around the spot, as raw class values, plus
 * how much of the INTENDED window the granule actually covers — pixels
 * outside the granule are invisible to the read but very visible (as dark
 * padding) in the displayed frame, so screening must count them as nodata.
 */
export async function readSclWindow(
  item: SatItem,
  spot: Spot,
  sizePx = 100,
): Promise<{ data: Uint8Array; coverage: number }> {
  const tiff = await getTiff(item.sclHref);
  const full = await tiff.getImage(0);
  const win = spotWindow(full, item.epsg, spot.lon, spot.lat, sizePx);
  if (!win) throw new Error('spot outside granule');
  const raw = await readRaw(full, win.window, [0]);
  return {
    data: raw.data as Uint8Array, // SCL is always uint8
    coverage: (win.width * win.height) / (win.size * win.size),
  };
}
