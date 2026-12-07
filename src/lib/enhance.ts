/**
 * "Clarity" enhancement — makes swell lines and whitewater readable WITHOUT
 * inventing detail (deliberately not AI super-resolution, which hallucinates
 * texture): CLAHE (contrast-limited adaptive histogram equalisation) locally
 * stretches the narrow brightness band waves occupy on dark water, then a
 * mild unsharp mask crisps the crest edges. Every pixel stays real data,
 * applied at display time only — cached originals are untouched.
 */

export interface EnhanceOpts {
  /** CLAHE tile grid per side. */
  tiles?: number;
  /** Histogram clip limit as a multiple of the mean bin (higher = punchier). */
  clipLimit?: number;
  /** Unsharp amount (0 = off). */
  sharpenAmount?: number;
  /** Unsharp radius, px. */
  sharpenRadius?: number;
}

const DEFAULTS: Required<EnhanceOpts> = { tiles: 8, clipLimit: 2.4, sharpenAmount: 0.6, sharpenRadius: 2 };

/** Per-tile clipped-CDF lookup tables for CLAHE. */
function buildTileLuts(lum: Float32Array, w: number, h: number, tiles: number, clipLimit: number): Float32Array[][] {
  const luts: Float32Array[][] = [];
  for (let ty = 0; ty < tiles; ty++) {
    luts.push([]);
    const y0 = Math.floor((ty * h) / tiles);
    const y1 = Math.floor(((ty + 1) * h) / tiles);
    for (let tx = 0; tx < tiles; tx++) {
      const x0 = Math.floor((tx * w) / tiles);
      const x1 = Math.floor(((tx + 1) * w) / tiles);
      const hist = new Float32Array(256);
      let n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          hist[Math.max(0, Math.min(255, Math.round(lum[y * w + x])))]++;
          n++;
        }
      }
      // Clip and redistribute the excess so flat areas don't explode into noise.
      const clip = (clipLimit * n) / 256;
      let excess = 0;
      for (let i = 0; i < 256; i++) {
        if (hist[i] > clip) {
          excess += hist[i] - clip;
          hist[i] = clip;
        }
      }
      const add = excess / 256;
      let cum = 0;
      const lut = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        cum += hist[i] + add;
        lut[i] = (255 * cum) / n;
      }
      luts[ty].push(lut);
    }
  }
  return luts;
}

/** Separable box blur (3 passes ≈ gaussian), used by the unsharp mask. */
function boxBlur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  let a = src.slice();
  let b = new Float32Array(src.length);
  const r = Math.max(1, Math.round(radius));
  const norm = 1 / (2 * r + 1);
  for (let pass = 0; pass < 3; pass++) {
    // horizontal
    for (let y = 0; y < h; y++) {
      let acc = 0;
      const row = y * w;
      for (let x = -r; x <= r; x++) acc += a[row + Math.max(0, Math.min(w - 1, x))];
      for (let x = 0; x < w; x++) {
        b[row + x] = acc * norm;
        acc += a[row + Math.min(w - 1, x + r + 1)] - a[row + Math.max(0, x - r)];
      }
    }
    // vertical
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += b[Math.max(0, Math.min(h - 1, y)) * w + x];
      for (let y = 0; y < h; y++) {
        a[y * w + x] = acc * norm;
        acc += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x];
      }
    }
  }
  return a;
}

/** Pure core: enhanced luminance from raw luminance (node-testable). */
export function enhanceLuma(lum: Float32Array, w: number, h: number, opts: EnhanceOpts = {}): Float32Array {
  const o = { ...DEFAULTS, ...opts };
  const luts = buildTileLuts(lum, w, h, o.tiles, o.clipLimit);
  const out = new Float32Array(lum.length);

  // CLAHE with bilinear interpolation between the 4 surrounding tile LUTs.
  const tW = w / o.tiles;
  const tH = h / o.tiles;
  for (let y = 0; y < h; y++) {
    const gy = Math.min(Math.max(y / tH - 0.5, 0), o.tiles - 1);
    const ty0 = Math.floor(gy);
    const ty1 = Math.min(ty0 + 1, o.tiles - 1);
    const fy = gy - ty0;
    for (let x = 0; x < w; x++) {
      const gx = Math.min(Math.max(x / tW - 0.5, 0), o.tiles - 1);
      const tx0 = Math.floor(gx);
      const tx1 = Math.min(tx0 + 1, o.tiles - 1);
      const fx = gx - tx0;
      const v = Math.max(0, Math.min(255, Math.round(lum[y * w + x])));
      const top = luts[ty0][tx0][v] * (1 - fx) + luts[ty0][tx1][v] * fx;
      const bot = luts[ty1][tx0][v] * (1 - fx) + luts[ty1][tx1][v] * fx;
      out[y * w + x] = top * (1 - fy) + bot * fy;
    }
  }

  if (o.sharpenAmount > 0) {
    const blurred = boxBlur(out, w, h, o.sharpenRadius);
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.max(0, Math.min(255, out[i] + o.sharpenAmount * (out[i] - blurred[i])));
    }
  }
  return out;
}

/** Apply the luminance enhancement to RGBA pixels, preserving colour ratios. */
export function enhanceImageData(img: ImageData, opts: EnhanceOpts = {}): ImageData {
  const { width: w, height: h, data } = img;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    lum[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }
  const out = enhanceLuma(lum, w, h, opts);
  const result = new ImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const ratio = out[i] / Math.max(lum[i], 1e-3);
    result.data[i * 4] = Math.max(0, Math.min(255, data[i * 4] * ratio));
    result.data[i * 4 + 1] = Math.max(0, Math.min(255, data[i * 4 + 1] * ratio));
    result.data[i * 4 + 2] = Math.max(0, Math.min(255, data[i * 4 + 2] * ratio));
    result.data[i * 4 + 3] = data[i * 4 + 3];
  }
  return result;
}

/** Browser helper: enhanced copy of any drawable. */
export function enhanceDrawable(src: CanvasImageSource & { width: number; height: number }): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = src.width;
  canvas.height = src.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(src, 0, 0);
  ctx.putImageData(enhanceImageData(ctx.getImageData(0, 0, canvas.width, canvas.height)), 0, 0);
  return canvas;
}

export function readEnhancePref(): boolean {
  try {
    return localStorage.getItem('sv.enhance') !== '0';
  } catch {
    return true;
  }
}

export function writeEnhancePref(on: boolean): void {
  try {
    localStorage.setItem('sv.enhance', on ? '1' : '0');
  } catch {
    /* convenience only */
  }
}
