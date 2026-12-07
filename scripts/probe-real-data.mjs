// End-to-end probe against REAL data for the Frosties spot (54.1311, -9.9583):
// 1. STAC search (tile cloud < 50) — do we get plenty of candidate scenes?
// 2. Read a 64px SCL window from a real COG — is the spot mostly water class?
// 3. Read a 96px TCI window — are the RGB stats plausible (dark sea, not zeros)?
// Uses the same geotiff + proj4 packages and the same window math as the app.
import { fromUrl } from 'geotiff';
import proj4 from 'proj4';

const LAT = 54.1311, LON = -9.9583;

const res = await fetch('https://earth-search.aws.element84.com/v1/search', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    collections: ['sentinel-2-l2a'],
    intersects: { type: 'Point', coordinates: [LON, LAT] },
    datetime: '2021-01-01T00:00:00Z/2026-09-02T00:00:00Z',
    query: { 'eo:cloud_cover': { lt: 50 } },
    sortby: [{ field: 'properties.datetime', direction: 'desc' }],
    limit: 200,
  }),
});
const page = await res.json();
console.log('STAC ok:', res.status, '| features on page:', page.features.length, '| matched:', page.numberMatched ?? '?');

// Pick a summer scene with lowish tile cloud for the pixel probes.
const cand = page.features.find((f) => f.properties['eo:cloud_cover'] < 20) ?? page.features[0];
const epsg = cand.properties['proj:epsg'] ?? cand.assets.visual['proj:epsg'];
console.log('probe scene:', cand.id, '| tile cloud:', cand.properties['eo:cloud_cover'].toFixed(1) + '%', '| epsg:', epsg);

const proj = `+proj=utm +zone=${epsg % 100}${epsg >= 32700 ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`;
const [ux, uy] = proj4('EPSG:4326', proj, [LON, LAT]);

async function readWindow(url, sizePx, samples) {
  const tiff = await fromUrl(url);
  const img = await tiff.getImage(0);
  const [ox, oy] = img.getOrigin();
  const [rx, ry] = img.getResolution();
  const px = (ux - ox) / rx, py = (uy - oy) / ry;
  const x0 = Math.max(0, Math.round(px - sizePx / 2));
  const y0 = Math.max(0, Math.round(py - sizePx / 2));
  const window = [x0, y0, Math.min(img.getWidth(), x0 + sizePx), Math.min(img.getHeight(), y0 + sizePx)];
  console.log(`  ${url.split('/').pop()}: res ${rx}x${ry}, pixel (${px.toFixed(0)},${py.toFixed(0)}), window ${window}`);
  return img.readRasters({ window, samples, interleave: true });
}

const scl = await readWindow(cand.assets.scl.href, 64, [0]);
const counts = {};
for (const v of scl) counts[v] = (counts[v] ?? 0) + 1;
console.log('SCL class histogram at spot:', counts);
const cloudy = (counts[3] ?? 0) + (counts[8] ?? 0) + (counts[9] ?? 0) + (counts[10] ?? 0);
const water = counts[6] ?? 0;
console.log(`cloud frac: ${(cloudy / scl.length * 100).toFixed(1)}% | water frac: ${(water / scl.length * 100).toFixed(1)}%`);

const tci = await readWindow(cand.assets.visual.href, 96, [0, 1, 2]);
let sum = 0, zeros = 0;
for (let i = 0; i < tci.length; i++) { sum += tci[i]; if (tci[i] === 0) zeros++; }
console.log(`TCI: ${tci.length} values, mean ${(sum / tci.length).toFixed(1)}, zeros ${(zeros / tci.length * 100).toFixed(1)}%`);
console.log('PROBE OK');
