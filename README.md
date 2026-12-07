# Surf

A private surf-spot companion: for each spot it collects every usable
Sentinel-2 satellite image since 2016 and shows the swell, wind and tide at
the moment each picture was taken — so you can see how a break actually looks
under conditions you can recognise.

Personal project. All data stays in the browser; nothing is uploaded.

## What it does

* **Spots on a satellite map** — drop a pin, name it, group spots into folders.
* **Imagery pipeline** — searches the Sentinel-2 catalogue, screens each scene
  for cloud over the spot itself (2 km window, not the whole tile), renders a
  fixed 5 km frame centred on the break, and caches it for instant scrubbing.
* **Conditions per image** — swell partitions, wind sea, total height, wind and
  tide for the exact capture hour, drawn on a compass ring around the image.
  * Waves: ERA5 (peak period) plus the higher-resolution partition models,
    sampled at an **offshore reference point** chosen by wave climatology, not
    at the sheltered coastal grid cell.
  * Tide: a per-spot harmonic fit (8 constituents, nodal corrections) reduced
    to the **LAT** chart datum, so the numbers match local tide tables.
* **Sorting and filtering** — by date, swell, period, energy, tide or wind;
  filter by minimum swell/period, tide band, wind sector and speed, swell
  direction, or starred days only.
* **Your own photos** — attach dated Google Earth screenshots or drone shots;
  they join the timeline with their own conditions fetched automatically.
* **Forecast and best days** — "looks like…" analogs against past images, and a
  recipe built from the days you starred.

## Running it locally

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # 177 unit tests
npm run build    # type-check + production build
```

## Data sources

| What | Source |
|---|---|
| Satellite imagery | Sentinel-2 L2A via Earth Search (AWS open data) |
| Waves | Open-Meteo Marine: ERA5 reanalysis + partition models |
| Wind | Open-Meteo archive (ERA5) and ~2 km archived forecasts (2022+) |
| Sea level / tide | Open-Meteo, with a harmonic fit for older dates |
| Coastline | Natural Earth 10 m land polygons |

Optional, with your own account: Surfline swell partitions for attached
photos, and a SkyFi commercial-archive availability check.

## Notes

* Everything is stored in the browser (IndexedDB). Account → Export writes a
  JSON backup containing spots, stars, notes and attached photos.
* Deployed to GitHub Pages by `.github/workflows/deploy.yml` on every push to
  `main`, after the type-check and tests pass.
