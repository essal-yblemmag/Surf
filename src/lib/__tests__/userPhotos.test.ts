import { describe, expect, it } from 'vitest';
import { clampFraming, framedRect, dateFromFilename, DEFAULT_FRAMING } from '../userPhotos';

describe('dateFromFilename (dates the user writes into file names)', () => {
  it.each([
    ['Pacifico 2008-01-23.png', '2008-01-23'],
    ['GE_2008_01_23_morning.jpg', '2008-01-23'],
    ['20080123.jpg', '2008-01-23'],
    ['siargao 23-01-2008.png', '2008-01-23'],
    ['23.1.2008 big day.jpeg', '2008-01-23'],
    ['01-23-2008 (US style).png', '2008-01-23'],
    ['23 Jan 2008.png', '2008-01-23'],
    ['Jan 23, 2008 pacifico.png', '2008-01-23'],
    ['Sept 5 2019.png', '2019-09-05'],
    ['IMG_4521.jpg', null], // no date
    ['Screenshot 2026-10-07 141233.png', '2026-10-07'],
    ['99999999.png', null], // not a plausible date
  ])('%s → %s', (name, expected) => {
    expect(dateFromFilename(name)).toBe(expected);
  });
});

describe('user photo framing (letterbox at 1×, pan/zoom beyond)', () => {
  it('1× keeps the whole image: a 2:1 screenshot is centred with bars above and below', () => {
    const r = framedRect(2000, 1000, 1024, DEFAULT_FRAMING);
    expect(r.w).toBe(1024);
    expect(r.h).toBe(512);
    expect(r.x).toBe(0);
    expect(r.y).toBe(256);
  });
  it('2× doubles the drawn size and an offset shifts the centre', () => {
    const r = framedRect(2000, 1000, 1024, { zoom: 2, dx: -0.25, dy: 0 });
    expect(r.w).toBe(2048);
    expect(r.x).toBe(-512 - 256);
  });
  it('clamps zoom to 1…6 and pans so the image still covers the square', () => {
    expect(clampFraming(2000, 1000, { zoom: 0.5, dx: 0, dy: 0 }).zoom).toBe(1);
    expect(clampFraming(2000, 1000, { zoom: 9, dx: 0, dy: 0 }).zoom).toBe(6);
    // at 1× a 2:1 image can't pan sideways (it already exactly spans the width) nor vertically (it is shorter)
    expect(clampFraming(2000, 1000, { zoom: 1, dx: 0.3, dy: 0.3 })).toEqual({ zoom: 1, dx: 0, dy: 0 });
    // at 2× it is 2 squares wide → may pan ±0.5, and exactly 1 square tall → no vertical pan
    expect(clampFraming(2000, 1000, { zoom: 2, dx: 0.8, dy: 0.2 })).toEqual({ zoom: 2, dx: 0.5, dy: 0 });
  });
});
