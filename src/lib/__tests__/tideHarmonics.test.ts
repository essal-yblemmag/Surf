import { describe, expect, it } from 'vitest';
import {
  computeDatumOffsets, computeMllwOffset, CONSTITUENT_SPEEDS, fitTide, nodalFU, predictTide,
  RAYLEIGH_MIN_DAYS,
} from '../tideHarmonics';

const DEG = Math.PI / 180;

interface Part {
  name: string;
  amp: number;
  phase: number;
}

/** Nodal-aware synthetic tide — same physics the fit assumes. */
function synthValue(parts: Part[], mean: number, tMs: number, epochMs: number): number {
  const t = (tMs - epochMs) / 3_600_000;
  let v = mean;
  for (const p of parts) {
    const w = CONSTITUENT_SPEEDS[p.name] * DEG;
    const { f, u } = nodalFU(p.name, tMs);
    v += f * p.amp * Math.cos(w * t + u - p.phase);
  }
  return v;
}

function synth(mean: number, parts: Part[], days: number, t0 = Date.UTC(2026, 1, 1)) {
  const timesMs: number[] = [];
  const heights: number[] = [];
  for (let h = 0; h < days * 24; h++) {
    const t = t0 + h * 3_600_000;
    timesMs.push(t);
    heights.push(synthValue(parts, mean, t, t0));
  }
  return { timesMs, heights, t0 };
}

describe('nodalFU', () => {
  it('solar constituents carry no nodal modulation', () => {
    expect(nodalFU('S2', Date.UTC(2024, 5, 1))).toEqual({ f: 1, u: 0 });
    expect(nodalFU('P1', Date.UTC(2024, 5, 1))).toEqual({ f: 1, u: 0 });
  });
  it('lunar factors stay in their physical ranges over the 18.61-year cycle', () => {
    for (let y = 2015; y <= 2034; y++) {
      const m2 = nodalFU('M2', Date.UTC(y, 0, 1)).f;
      const o1 = nodalFU('O1', Date.UTC(y, 0, 1)).f;
      expect(m2).toBeGreaterThan(0.95);
      expect(m2).toBeLessThan(1.05);
      expect(o1).toBeGreaterThan(0.79);
      expect(o1).toBeLessThan(1.21);
    }
  });
});

describe('fitTide / predictTide', () => {
  const parts: Part[] = [
    { name: 'M2', amp: 1.2, phase: 1.0 },
    { name: 'S2', amp: 0.4, phase: 2.2 },
    { name: 'N2', amp: 0.25, phase: 0.7 },
    { name: 'K1', amp: 0.12, phase: 0.4 },
    { name: 'O1', amp: 0.08, phase: 2.9 },
  ];

  it('recovers a synthetic tide over a multi-year window and reports quality', () => {
    const { timesMs, heights } = synth(0.12, parts, 400);
    const fit = fitTide(timesMs, heights);
    expect(fit.mean).toBeCloseTo(0.12, 2);
    expect(fit.windowDays).toBeGreaterThanOrEqual(399);
    expect(fit.rmse!).toBeLessThan(0.01);
    expect(fit.holdoutRmse!).toBeLessThan(0.02);
    let maxErr = 0;
    for (let i = 0; i < timesMs.length; i += 13) {
      maxErr = Math.max(maxErr, Math.abs(predictTide(fit, timesMs[i]) - heights[i]));
    }
    expect(maxErr).toBeLessThan(0.02);
  });

  it('extrapolates 5 years back with nodal corrections — the 2021 image case', () => {
    const { timesMs, heights, t0 } = synth(0.0, parts, 400);
    const fit = fitTide(timesMs, heights);
    for (const yearsBack of [2, 5]) {
      const when = t0 - yearsBack * 365.25 * 86_400_000;
      const expected = synthValue(parts, 0.0, when, t0);
      expect(predictTide(fit, when)).toBeCloseTo(expected, 2);
    }
  });

  it('separates the K1–P1 pair given a Rayleigh-sufficient window', () => {
    // Needs ≥183 days; the multi-year window resolves each partner cleanly.
    const pair: Part[] = [
      { name: 'M2', amp: 1.0, phase: 0.5 },
      { name: 'K1', amp: 0.3, phase: 1.1 },
      { name: 'P1', amp: 0.1, phase: 2.0 },
    ];
    const { timesMs, heights } = synth(0, pair, 400);
    const fit = fitTide(timesMs, heights);
    const amp = (name: string) => {
      const c = fit.comps.find((x) => x.name === name)!;
      return Math.hypot(c.a, c.b);
    };
    expect(amp('K1')).toBeCloseTo(0.3, 2);
    expect(amp('P1')).toBeCloseTo(0.1, 2);
  });

  it('drops the inseparable P1/K2 on a short window instead of fitting them unstably', () => {
    const { timesMs, heights } = synth(0, parts, 92); // the old, too-short window
    const fit = fitTide(timesMs, heights);
    expect((fit.windowDays ?? 0) < RAYLEIGH_MIN_DAYS).toBe(true);
    const names = fit.comps.map((c) => c.name);
    expect(names).not.toContain('P1');
    expect(names).not.toContain('K2');
    expect(names).toContain('K1');
    expect(fit.rmse!).toBeLessThan(0.02);
  });

  it('derives an MLLW offset near −(sum of semidiurnal amplitudes) for a semidiurnal tide', () => {
    // With M2+S2 the daily lower low averages out near −(M2 + a bit of S2);
    // it must at least sit between the extreme and the M2 amplitude alone.
    const { timesMs, heights } = synth(0, parts, 400);
    const fit = fitTide(timesMs, heights);
    expect(fit.mllwOffset).toBeDefined();
    expect(fit.mllwOffset!).toBeLessThan(-1.2); // deeper than M2 alone
    expect(fit.mllwOffset!).toBeGreaterThan(-2.1); // shallower than sum of all amps
    // Deterministic from the constituents:
    expect(computeMllwOffset(fit)).toBeCloseTo(fit.mllwOffset!, 6);
  });

  it('LAT sits below MLLW (extreme low vs mean of lows) and lows never go below LAT by more than sampling error', () => {
    const { timesMs, heights } = synth(0, parts, 400);
    const fit = fitTide(timesMs, heights);
    expect(fit.latOffset).toBeDefined();
    expect(fit.latOffset!).toBeLessThan(fit.mllwOffset!); // LAT is the deeper datum
    const { lat } = computeDatumOffsets(fit);
    expect(lat).toBeCloseTo(fit.latOffset!, 6);
    // On the LAT datum, predicted levels are ≥ ~0 (hourly sampling misses
    // the exact minimum by at most a few cm).
    let min = Infinity;
    for (let h = 0; h < 24 * 365; h += 5) {
      const v = predictTide(fit, fit.epochMs + h * 3_600_000) - fit.latOffset!;
      if (v < min) min = v;
    }
    expect(min).toBeGreaterThan(-0.05);
  });

  it('daily lower lows average ~0 on the MLLW datum (springs may dip below — that is correct)', () => {
    const { timesMs, heights, t0 } = synth(0.1, parts, 400);
    const fit = fitTide(timesMs, heights);
    // MLLW definition check: the MEAN of daily minima, converted to the
    // MLLW datum, must sit near zero (individual spring lows go negative).
    const days = 120;
    let sum = 0;
    for (let d = 0; d < days; d++) {
      let dayMin = Infinity;
      for (let h = 0; h < 24; h++) {
        const v = predictTide(fit, t0 + (d * 24 + h) * 3_600_000) - fit.mllwOffset!;
        if (v < dayMin) dayMin = v;
      }
      sum += dayMin;
    }
    expect(sum / days).toBeCloseTo(0, 1);
  });

  it('ignores null gaps in the input', () => {
    const { timesMs, heights } = synth(0.3, parts, 400);
    const holey = heights.map((v, i) => (i % 11 === 0 ? (null as unknown as number) : v));
    const fit = fitTide(timesMs, holey);
    expect(fit.mean).toBeCloseTo(0.3, 2);
  });

  it('refuses to fit on too little data', () => {
    const { timesMs, heights } = synth(0, parts, 2);
    expect(() => fitTide(timesMs, heights)).toThrow();
  });
});
