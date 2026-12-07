import { describe, expect, it } from 'vitest';
import { SPOT_LIMIT, validateNewSpot } from '../spotStore';
import type { Spot } from '../types';

function spot(i: number): Spot {
  return {
    id: `s${i}`,
    name: `Spot ${i}`,
    type: 'surf',
    lat: 54,
    lon: -9,
    createdAt: '2026-09-01T00:00:00Z',
    secret: true,
  };
}

describe('validateNewSpot', () => {
  it('accepts a named spot under the cap', () => {
    expect(validateNewSpot([spot(1)], 'Frosties')).toBeNull();
  });
  it('enforces the 50-spot cap', () => {
    const full = Array.from({ length: SPOT_LIMIT }, (_, i) => spot(i));
    expect(validateNewSpot(full, 'One more')).toContain('50');
  });
  it('requires a non-blank name', () => {
    expect(validateNewSpot([], '   ')).toBe('Name is required');
  });
});
