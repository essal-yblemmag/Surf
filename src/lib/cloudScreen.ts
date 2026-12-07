import type { ScreenResult, SatItem, Spot } from './types';
import { readSclWindow } from './cogReader';
import { isMock, mockScreen } from './mock';

/**
 * Sentinel-2 L2A Scene Classification (SCL) classes treated as cloud at the
 * spot: 3 cloud shadow, 8 cloud medium prob., 9 cloud high prob., 10 thin
 * cirrus. Class 0 is nodata (granule edge). Ported from the user's SDB Tool
 * two-stage approach: the whole-tile cloud % lies about the spot.
 */
const CLOUDY = new Set([3, 8, 9, 10]);
const NODATA = 0;

export const CLOUD_KEEP_MAX = 0.6; // some cloud is fine; whiteout is not
export const NODATA_REJECT_MIN = 0.5;
/**
 * At least this share of the screening window must be clear, valid
 * ground/sea. Catches the granule-edge trap: window half padding, the
 * readable half mostly cloud — per-valid-pixel cloudFrac looked fine, the
 * picture was useless.
 */
export const CLEAR_KEEP_MIN = 0.35;
/**
 * Screening window: 2 km around the spot (user-tuned). Deliberately
 * spot-centric — THE SPOT is the subject, so an image with a clearly
 * visible break under a cloudy sky elsewhere in the frame is kept.
 */
export const SCREEN_WINDOW_PX = 100; // 100 px @ 20 m = 2 km

/**
 * coverage = share of the intended window the granule actually covered
 * (out-of-granule padding counts as nodata alongside SCL class 0).
 */
export function classifyScl(data: Uint8Array | number[], coverage = 1): ScreenResult {
  const inGranule = data.length;
  if (inGranule === 0 || coverage <= 0) return { cloudFrac: 1, nodataFrac: 1, verdict: 'nodata' };
  const fullArea = inGranule / Math.min(1, coverage);
  let nodata = 0;
  let cloudy = 0;
  for (let i = 0; i < inGranule; i++) {
    const c = data[i];
    if (c === NODATA) nodata++;
    else if (CLOUDY.has(c)) cloudy++;
  }
  const valid = inGranule - nodata;
  const nodataFrac = (fullArea - valid) / fullArea;
  const cloudFrac = valid === 0 ? 1 : cloudy / valid;
  const clearFrac = (valid - cloudy) / fullArea;
  let verdict: ScreenResult['verdict'];
  if (nodataFrac > NODATA_REJECT_MIN) verdict = 'nodata';
  else if (cloudFrac > CLOUD_KEEP_MAX || clearFrac < CLEAR_KEEP_MIN) verdict = 'cloudy';
  else verdict = 'keep';
  return { cloudFrac, nodataFrac, verdict };
}

/** Screen one scene at the spot; network/decoding failures yield 'error'. */
export async function screenItem(item: SatItem, spot: Spot): Promise<ScreenResult> {
  if (isMock()) return mockScreen(item);
  try {
    const { data, coverage } = await readSclWindow(item, spot, SCREEN_WINDOW_PX);
    return classifyScl(data, coverage);
  } catch {
    return { cloudFrac: 1, nodataFrac: 1, verdict: 'error' };
  }
}
