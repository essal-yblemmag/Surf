// Diagnose the swell numbers for a spot: reproduce the app's offshore-point
// choice (same algorithm + Natural Earth polygons), then compare Open-Meteo
// marine partitions at the spot, at the chosen offshore point, and at far
// open-ocean points, for a given date/hour.
//   node scripts/probe-offshore.mjs <lat> <lon> <YYYY-MM-DD> [hourUTC]
import { readFileSync } from 'node:fs';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import { point } from '@turf/helpers';

const [lat, lon, date, hourArg] = process.argv.slice(2);
const LAT = Number(lat), LON = Number(lon), HOUR = Number(hourArg ?? 2);
if (!Number.isFinite(LAT) || !Number.isFinite(LON) || !date) {
  console.error('usage: node scripts/probe-offshore.mjs <lat> <lon> <YYYY-MM-DD> [hourUTC]');
  process.exit(1);
}

const land = JSON.parse(readFileSync('public/data/ne_land.json', 'utf8'));
const feats = land.features.map((f) => {
  let minX = 180, minY = 90, maxX = -180, maxY = -90;
  const scan = (c) => { if (typeof c[0] === 'number') { if (c[0] < minX) minX = c[0]; if (c[0] > maxX) maxX = c[0]; if (c[1] < minY) minY = c[1]; if (c[1] > maxY) maxY = c[1]; } else c.forEach(scan); };
  scan(f.geometry.coordinates);
  return { f, bbox: [minX, minY, maxX, maxY] };
});
const isLand = (lo, la) => feats.some(({ f, bbox }) => lo >= bbox[0] && lo <= bbox[2] && la >= bbox[1] && la <= bbox[3] && booleanPointInPolygon(point([lo, la]), f));

// --- same as src/lib/offshore.ts ---
const KM = 111.32;
const dest = (la, lo, b, km) => { const r = (b * Math.PI) / 180; return { lat: la + (km * Math.cos(r)) / KM, lon: lo + (km * Math.sin(r)) / (KM * Math.cos((la * Math.PI) / 180)) }; };
const openness = (la, lo) => { let n = 0; for (const km of [6, 12]) for (let b = 0; b < 360; b += 45) { const p = dest(la, lo, b, km); if (!isLand(p.lon, p.lat)) n++; } return n; };
function offshore(la, lo) {
  if (!isLand(lo, la) && openness(la, lo) === 16) return { lat: la, lon: lo, moved: false };
  let best = null;
  for (const km of [8, 16, 24]) for (let i = 0; i < 16; i++) {
    const c = dest(la, lo, i * 22.5, km);
    if (isLand(c.lon, c.lat)) continue;
    const s = openness(c.lat, c.lon);
    if (s === 16) return { ...c, moved: true, km, bearing: i * 22.5 };
    if (!best || s > best.score) best = { ...c, score: s, km, bearing: i * 22.5 };
  }
  return best ? { ...best, moved: true } : { lat: la, lon: lo, moved: false };
}

// --- exposure pick (same as offshoreCandidates + pickByExposure + fetchMeanWaveHeight) ---
const CELL = 1 / 12;
function candidates(la, lo, max = 12) {
  const out = []; const seen = new Set();
  const push = (c) => { const k = `${Math.round(c.lat / CELL)}:${Math.round(c.lon / CELL)}`; if (seen.has(k)) return; seen.add(k); out.push(c); };
  if (!isLand(lo, la) && openness(la, lo) === 16) push({ lat: la, lon: lo, km: 0, bearing: 0 });
  for (const km of [8, 16, 24, 40]) for (let i = 0; i < 16; i++) { const c = dest(la, lo, i * 22.5, km); if (isLand(c.lon, c.lat)) continue; if (openness(c.lat, c.lon) === 16) push({ ...c, km, bearing: i * 22.5 }); }
  return out.slice(0, max);
}
const fmt = (d) => d.toISOString().slice(0, 10);
async function meanHs(la, lo, days = 120) {
  const end = new Date(Date.now() - 6 * 86400e3); const start = new Date(end.getTime() - days * 86400e3);
  const j = await (await fetch(`https://marine-api.open-meteo.com/v1/marine?latitude=${la}&longitude=${lo}&timezone=UTC&hourly=wave_height&start_date=${fmt(start)}&end_date=${fmt(end)}`)).json();
  const s = (j.hourly?.wave_height ?? []).filter((v) => typeof v === 'number');
  return s.length > 24 ? s.reduce((a, b) => a + b, 0) / s.length : null;
}
function pickByExposure(cands, hs) {
  let best = -1, bestHs = -Infinity;
  cands.forEach((_, i) => { if (hs[i] != null && hs[i] > bestHs) { bestHs = hs[i]; best = i; } });
  if (best < 0) return null;
  let pick = best;
  cands.forEach((c, i) => { if (hs[i] != null && hs[i] >= 0.9 * bestHs && c.km < cands[pick].km) pick = i; });
  return pick;
}

console.log(`spot ${LAT},${LON}: isLand=${isLand(LON, LAT)} openness=${openness(LAT, LON)}/16`);
const geo = offshore(LAT, LON);
console.log('geometric offshore point (fallback):', JSON.stringify(geo));
const cands = candidates(LAT, LON);
const hsList = await Promise.all(cands.map((c) => meanHs(c.lat.toFixed(4), c.lon.toFixed(4)).catch(() => null)));
const pick = pickByExposure(cands, hsList);
console.log('\nexposure candidates (120-day mean Hs, best_match):');
cands.forEach((c, i) => console.log(`  ${i === pick ? '→' : ' '} ${String(c.km).padStart(2)} km @${String(c.bearing).padStart(5)}°  ${c.lat.toFixed(3)},${c.lon.toFixed(3)}  meanHs ${hsList[i] == null ? 'n/a' : hsList[i].toFixed(2)} m`));
const off = pick === null ? geo : { lat: cands[pick].lat, lon: cands[pick].lon, moved: cands[pick].km > 0, method: 'exposure' };
console.log('app offshore point:', JSON.stringify(off));

const VARS = 'swell_wave_height,swell_wave_period,swell_wave_direction,secondary_swell_wave_height,secondary_swell_wave_period,wave_height,wind_wave_height';
async function marine(la, lo, models) {
  const url = `https://marine-api.open-meteo.com/v1/marine?latitude=${la}&longitude=${lo}&hourly=${VARS}&start_date=${date}&end_date=${date}&timezone=UTC${models ? `&models=${models}` : ''}`;
  const j = await (await fetch(url)).json();
  const h = j.hourly ?? {};
  const g = (k) => { const a = h[k] ?? h[`${k}_${models}`]; return a ? a[HOUR] : null; };
  return { grid: `${j.latitude},${j.longitude}`, Hs: g('wave_height'), s1: `${g('swell_wave_height')}m@${g('swell_wave_period')}s/${g('swell_wave_direction')}°`, s2: `${g('secondary_swell_wave_height')}m@${g('secondary_swell_wave_period')}s`, ws: g('wind_wave_height') };
}

const pts = [
  ['spot', LAT, LON],
  ['app offshore', off.lat, off.lon],
  ...[0, 45, 90, 135].map((b) => { const p = dest(LAT, LON, b, 40); return [`40 km @${b}°`, p.lat, p.lon]; }),
  ...[45, 90].map((b) => { const p = dest(LAT, LON, b, 80); return [`80 km @${b}°`, p.lat, p.lon]; }),
];
console.log(`\n${date} ${String(HOUR).padStart(2, '0')}:00 UTC — best_match model`);
for (const [name, la, lo] of pts) {
  const r = await marine(la.toFixed(4), lo.toFixed(4));
  console.log(`  ${name.padEnd(14)} grid ${r.grid.padEnd(22)} Hs ${r.Hs}  primary ${r.s1}  secondary ${r.s2}  windsea ${r.ws}`);
}
console.log('\nper-model at the app offshore point:');
for (const m of ['meteofrance_wave', 'ncep_gfswave', 'ecmwf_wam025', 'era5_ocean']) {
  try { const r = await marine(off.lat.toFixed(4), off.lon.toFixed(4), m); console.log(`  ${m.padEnd(18)} Hs ${r.Hs}  primary ${r.s1}`); } catch (e) { console.log(`  ${m}: ${e.message}`); }
}
