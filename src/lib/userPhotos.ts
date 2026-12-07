import type { SatItem } from './types';

/** Side of the stored square — matches the 512 px satellite frame at 2× headroom. */
export const USER_PHOTO_PX = 1024;

/**
 * How the user framed the photo inside the square: zoom relative to the
 * "whole image fits" scale (1 = letterboxed, nothing cut off; 2 = twice as
 * close) and the image-centre offset as a fraction of the square's side.
 */
export interface Framing {
  zoom: number;
  dx: number;
  dy: number;
}

export const DEFAULT_FRAMING: Framing = { zoom: 1, dx: 0, dy: 0 };

/** Draw rectangle of an image inside a square of side `size` under a framing. */
export function framedRect(imgW: number, imgH: number, size: number, f: Framing): { x: number; y: number; w: number; h: number } {
  const s = Math.min(size / imgW, size / imgH) * f.zoom;
  const w = imgW * s;
  const h = imgH * s;
  return { x: (size - w) / 2 + f.dx * size, y: (size - h) / 2 + f.dy * size, w, h };
}

/** Keep the image covering the square where it can (no gaps once zoomed past the fit). */
export function clampFraming(imgW: number, imgH: number, f: Framing): Framing {
  const zoom = Math.min(6, Math.max(1, f.zoom));
  const size = 1; // work in square units
  const s = Math.min(size / imgW, size / imgH) * zoom;
  const w = imgW * s;
  const h = imgH * s;
  const maxDx = Math.max(0, (w - size) / 2);
  const maxDy = Math.max(0, (h - size) / 2);
  return { zoom, dx: Math.min(maxDx, Math.max(-maxDx, f.dx)), dy: Math.min(maxDy, Math.max(-maxDy, f.dy)) };
}

/**
 * Render an arbitrary image (pasted screenshot, phone photo) into the square
 * the viewer expects, under the user's framing: at zoom 1 the whole image is
 * kept (letterboxed on dark, like a satellite crop at a granule edge); zoomed
 * in, the chosen window fills the square. Stored like a cached Sentinel crop.
 */
export async function squareBlob(src: Blob, framing: Framing = DEFAULT_FRAMING, size = USER_PHOTO_PX): Promise<Blob> {
  const bmp = await createImageBitmap(src);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#0a1018';
    ctx.fillRect(0, 0, size, size);
    const r = framedRect(bmp.width, bmp.height, size, clampFraming(bmp.width, bmp.height, framing));
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, r.x, r.y, r.w, r.h);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('could not encode photo'))), 'image/jpeg', 0.9),
    );
  } finally {
    bmp.close();
  }
}

export function newUserItem(datetimeIso: string, label: string): SatItem {
  const id = `user-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    id,
    datetime: datetimeIso,
    cloudCover: 0,
    epsg: 0,
    visualHref: `user:${id}`,
    sclHref: '',
    thumbHref: '',
    screen: { cloudFrac: 0, nodataFrac: 0, verdict: 'keep' },
    source: 'user',
    label: label.trim() || 'Your photo',
  };
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

/**
 * Best-effort date from a file name (the user writes dates into Google Earth
 * grabs): 2008-01-23, 2008_01_23, 20080123, 23-01-2008, 23.1.2008,
 * "23 Jan 2008", "Jan 23 2008". Returns YYYY-MM-DD or null.
 */
export function dateFromFilename(name: string): string | null {
  const s = name.replace(/\.[a-z0-9]+$/i, '');
  const ok = (y: number, m: number, d: number) =>
    y >= 1940 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31
      ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
      : null;
  let m: RegExpMatchArray | null;
  if ((m = s.match(/(?<!\d)(19[4-9]\d|20\d\d)[-_. ]?(\d{2})[-_. ]?(\d{2})(?!\d)/))) {
    const r = ok(+m[1], +m[2], +m[3]);
    if (r) return r;
  }
  if ((m = s.match(/(?<!\d)(\d{1,2})[-_. /](\d{1,2})[-_. /](19[4-9]\d|20\d\d)(?!\d)/))) {
    const r = ok(+m[3], +m[2], +m[1]) ?? ok(+m[3], +m[1], +m[2]);
    if (r) return r;
  }
  if ((m = s.match(/(?<!\d)(\d{1,2})[-_. ]*([a-z]{3,4})[a-z]*[-_. ,]*(19[4-9]\d|20\d\d)/i))) {
    const mo = MONTHS[m[2].toLowerCase()];
    if (mo) {
      const r = ok(+m[3], mo, +m[1]);
      if (r) return r;
    }
  }
  if ((m = s.match(/([a-z]{3,4})[a-z]*[-_. ]*(\d{1,2})[-_. ,]*(19[4-9]\d|20\d\d)/i))) {
    const mo = MONTHS[m[1].toLowerCase()];
    if (mo) {
      const r = ok(+m[3], mo, +m[2]);
      if (r) return r;
    }
  }
  return null;
}

/** Every image in a drop/paste/file-pick, in the order given. */
export function imagesFromDataTransfer(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const out: File[] = [];
  if (dt.files?.length) {
    for (const f of Array.from(dt.files)) if (f.type.startsWith('image/')) out.push(f);
  } else {
    for (const it of Array.from(dt.items ?? [])) {
      if (it.kind === 'file' && it.type.startsWith('image/')) {
        const f = it.getAsFile();
        if (f) out.push(f);
      }
    }
  }
  return out;
}

/** Pull the first image out of a paste/drop event's items, if any. */
export function imageFromDataTransfer(dt: DataTransfer | null): File | null {
  if (!dt) return null;
  for (const it of Array.from(dt.items ?? [])) {
    if (it.kind === 'file' && it.type.startsWith('image/')) return it.getAsFile();
  }
  for (const f of Array.from(dt.files ?? [])) {
    if (f.type.startsWith('image/')) return f;
  }
  return null;
}
