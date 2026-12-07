import { describe, expect, it } from 'vitest';
import { enhanceLuma } from '../enhance';

function stats(a: Float32Array): { mean: number; std: number } {
  let sum = 0;
  for (const v of a) sum += v;
  const mean = sum / a.length;
  let sq = 0;
  for (const v of a) sq += (v - mean) * (v - mean);
  return { mean, std: Math.sqrt(sq / a.length) };
}

describe('enhanceLuma (CLAHE + unsharp — the clarity toggle)', () => {
  const W = 64;
  const H = 64;

  it('stretches a low-contrast wave-like pattern (the whole point)', () => {
    // Dark sea with faint swell stripes: values 90..110 — hard to read raw.
    const lum = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        lum[y * W + x] = 100 + 10 * Math.sin((x + y) / 4);
      }
    }
    const out = enhanceLuma(lum, W, H);
    expect(stats(out).std).toBeGreaterThan(stats(lum).std * 2);
  });

  it('stays within 0..255 and produces no NaNs', () => {
    const lum = new Float32Array(W * H);
    for (let i = 0; i < lum.length; i++) lum[i] = (i * 7919) % 256;
    const out = enhanceLuma(lum, W, H);
    for (const v of out) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(255);
    }
  });

  it('does not explode a flat image into noise (clip limit does its job)', () => {
    const lum = new Float32Array(W * H).fill(80);
    const out = enhanceLuma(lum, W, H);
    expect(stats(out).std).toBeLessThan(2);
  });

  it('preserves dimensions', () => {
    const lum = new Float32Array(32 * 16).fill(50);
    expect(enhanceLuma(lum, 32, 16)).toHaveLength(32 * 16);
  });
});
