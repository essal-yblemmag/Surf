import { describe, expect, it } from 'vitest';
import { classifyScl } from '../cloudScreen';

const fill = (n: number, v: number) => new Uint8Array(n).fill(v);

describe('classifyScl', () => {
  it('keeps clear water (class 6)', () => {
    const r = classifyScl(fill(4096, 6));
    expect(r.verdict).toBe('keep');
    expect(r.cloudFrac).toBe(0);
  });

  it('rejects full high-probability cloud (class 9)', () => {
    const r = classifyScl(fill(4096, 9));
    expect(r.verdict).toBe('cloudy');
    expect(r.cloudFrac).toBe(1);
  });

  it('counts shadow (3) and cirrus (10) as cloud', () => {
    const data = new Uint8Array(100);
    data.fill(6);
    for (let i = 0; i < 35; i++) data[i] = 3;
    for (let i = 35; i < 70; i++) data[i] = 10;
    const r = classifyScl(data);
    expect(r.cloudFrac).toBeCloseTo(0.7, 5);
    expect(r.verdict).toBe('cloudy');
  });

  it('tolerates partial cloud up to the 60% threshold (user: some cloud OK, whiteout not)', () => {
    const data = new Uint8Array(100);
    data.fill(6);
    for (let i = 0; i < 55; i++) data[i] = 8;
    expect(classifyScl(data).verdict).toBe('keep');
  });

  it('rejects granule edges as nodata even when the rest is clear', () => {
    const data = new Uint8Array(100);
    data.fill(6);
    for (let i = 0; i < 60; i++) data[i] = 0;
    const r = classifyScl(data);
    expect(r.verdict).toBe('nodata');
    expect(r.nodataFrac).toBeCloseTo(0.6, 5);
  });

  it('computes cloud fraction over valid pixels only', () => {
    const data = new Uint8Array(100);
    for (let i = 0; i < 40; i++) data[i] = 0; // nodata (below reject threshold)
    for (let i = 40; i < 70; i++) data[i] = 9; // cloud
    for (let i = 70; i < 100; i++) data[i] = 6; // water
    const r = classifyScl(data);
    expect(r.nodataFrac).toBeCloseTo(0.4, 5);
    expect(r.cloudFrac).toBeCloseTo(0.5, 5); // 30 cloud of 60 valid
    expect(r.verdict).toBe('cloudy'); // only 30% of the frame is clear — not worth keeping
  });

  it('rejects the granule-edge trap: partial coverage + cloudy readable part (user screenshot case)', () => {
    // 60% of the frame inside the granule, and 47% of that is cloud →
    // clear share of the DISPLAYED frame ≈ 32% < 35% → cloudy.
    const data = new Uint8Array(600);
    for (let i = 0; i < 282; i++) data[i] = 9;
    for (let i = 282; i < 600; i++) data[i] = 6;
    const r = classifyScl(data, 0.6);
    expect(r.cloudFrac).toBeCloseTo(0.47, 2);
    expect(r.verdict).toBe('cloudy');
  });

  it('keeps a partially covered frame whose readable part is clear', () => {
    const data = new Uint8Array(550).fill(6); // 55% coverage, all clear water
    const r = classifyScl(data, 0.55);
    expect(r.nodataFrac).toBeCloseTo(0.45, 5);
    expect(r.verdict).toBe('keep');
  });

  it('counts out-of-granule padding as nodata for the reject threshold', () => {
    const data = new Uint8Array(400).fill(6); // clear, but only 40% of the frame exists
    expect(classifyScl(data, 0.4).verdict).toBe('nodata');
  });

  it('handles empty input', () => {
    expect(classifyScl(new Uint8Array(0)).verdict).toBe('nodata');
  });
});
