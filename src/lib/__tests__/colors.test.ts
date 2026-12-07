import { describe, expect, it } from 'vitest';
import { periodColor, periodColorOnImage } from '../colors';

const BANDS: [number, string][] = [
  [3, 'blue'], [4.9, 'blue'],
  [5, 'green'], [7.9, 'green'],
  [8, 'yellow'], [9.9, 'yellow'],
  [10, 'orange'], [12.9, 'orange'],
  [13, 'red'], [14.9, 'red'],
  [15, 'pink'], [20, 'pink'],
];

const CARD: Record<string, string> = {
  blue: '#2b6fd6', green: '#1f9d55', yellow: '#b8860b', orange: '#e07a1f', red: '#d64545', pink: '#d63b8a',
};
const IMAGE: Record<string, string> = {
  blue: '#4da3ff', green: '#45d483', yellow: '#e3e044', orange: '#ff9a3d', red: '#ff5b4d', pink: '#ff4d9d',
};

describe('period colour scale (0-5 blue, 5-8 green, 8-10 yellow, 10-13 orange, 13-15 red, 15+ pink)', () => {
  it.each(BANDS)('%s s → %s on cards', (seconds, band) => {
    expect(periodColor(seconds)).toBe(CARD[band]);
  });
  it.each(BANDS)('%s s → %s on imagery', (seconds, band) => {
    expect(periodColorOnImage(seconds)).toBe(IMAGE[band]);
  });
  it('both renditions agree on the band boundaries', () => {
    for (const s of [4.99, 5, 7.99, 8, 9.99, 10, 12.99, 13, 14.99, 15]) {
      const cardBand = Object.keys(CARD).find((k) => CARD[k] === periodColor(s));
      const imgBand = Object.keys(IMAGE).find((k) => IMAGE[k] === periodColorOnImage(s));
      expect(cardBand).toBe(imgBand);
    }
  });
});
