export interface Spot {
  id: string;
  name: string;
  type: 'surf';
  lat: number;
  lon: number;
  createdAt: string;
  secret: true;
  /**
   * Centre of the GOOD (offshore) wind sector in degrees the wind comes
   * FROM — entered manually by the user, never derived. Unset = no wind
   * quality classification for this spot.
   */
  goodWindDir?: number;
  /** Full width of the good sector, degrees (default 90). */
  goodWindWidth?: number;
  /** Manual region tag ("Ireland", "Denmark"…) — groups spots in cross-spot views. */
  region?: string;
  /** User-chosen cover image (item id); unset = the top-energy image. */
  coverItemId?: string;
  /**
   * Manual MARINE REFERENCE POINT: where swell/tide are sampled, picked on
   * the map by the user ("the open ocean east of Siargao"). Unset = the
   * automatic exposure-based pick.
   */
  marineRef?: { lat: number; lon: number };
  /** Surfline spot id (24-hex) this spot corresponds to — set by the user via search. */
  surflineSpotId?: string;
  surflineSpotName?: string;
  /** Last edit on any device, ISO — the merge keeps the newer of two copies. */
  updatedAt?: string;
}

export interface ScreenResult {
  /** Fraction of *valid* pixels classified cloud/shadow/cirrus (SCL 3, 8, 9, 10). */
  cloudFrac: number;
  /** Fraction of *all* pixels that are nodata (SCL 0). */
  nodataFrac: number;
  verdict: 'keep' | 'cloudy' | 'nodata' | 'error';
}

export interface SwellTrain {
  height: number;
  period: number;
  direction: number;
  /** True when this train is the ERA5 combined sea state standing in for a missing partition. */
  combinedFromEra5?: boolean;
}

export interface ImageConditions {
  primary: SwellTrain | null;
  secondary: SwellTrain | null;
  tertiary: SwellTrain | null;
  /** Locally wind-generated sea (wind_wave_*) — NOT included in the swell partitions. */
  windSea: SwellTrain | null;
  /** Total significant wave height (swell + wind sea combined) — "how big it looks". */
  totalHeight: number | null;
  /**
   * ERA5 peak period (pp1d) at the offshore point, seconds — the number
   * Surfline/MSW show. The partition models only archive MEAN period, which
   * runs several seconds shorter on mixed days; null when ERA5 has no data.
   */
  peakPeriod: number | null;
  /**
   * Wind at the spot, km/h. source: 'hires' = ~2 km historical-forecast model
   * (2022+), 'era5' = ~30 km reanalysis fallback.
   */
  wind: { speed: number; direction: number; source?: 'hires' | 'era5' } | null;
  tide: {
    level: number;
    trend: 'rising' | 'falling' | 'steady';
    estimated: boolean;
    /** Which datum `level` is referenced to (LAT chart datum when available). */
    datum: 'LAT' | 'MLLW' | 'MSL';
  } | null;
  sortSwell: number | null;
  sortPeriod: number | null;
  sortTide: number | null;
}

export interface SatItem {
  id: string;
  /** ISO capture datetime (UTC). */
  datetime: string;
  /** Whole-tile eo:cloud_cover percentage — coarse pre-filter only. */
  cloudCover: number;
  /** Granule footprint [w, s, e, n] — used to prefer granules containing the spot with margin. */
  bbox?: number[];
  epsg: number;
  visualHref: string;
  thumbHref: string;
  sclHref: string;
  screen?: ScreenResult;
  cond?: ImageConditions;
  /** Consecutive failures rendering the visual asset — 2 strikes demotes the scene. */
  cacheFails?: number;
  /**
   * 'user' = a photo the user attached (Google Earth screenshot, own
   * drone/phone shot) with a typed date. Lives in the crop cache under its
   * id, never fetched, conditions computed like any scene.
   */
  source?: 'user';
  /** Where a user photo came from, shown in place of "Sentinel-2". */
  label?: string;
  /**
   * Surfline's swell partitions for this hour (user photos only, fetched
   * with the user's own Premium token). Lives on the item, not in `cond`,
   * so condition refetches never wipe it.
   */
  surfline?: import('./surfline').SurflineSwells;
}

export interface SpotImagery {
  updatedAt: string;
  /** Initial backfill (search + screening + conditions) finished. */
  complete: boolean;
  /** ISO datetime of the newest scene covered by the last STAC search. */
  lastSearchIso: string;
  items: SatItem[];
}

export interface TideFit {
  /** ms epoch the fit's time axis is referenced to. */
  epochMs: number;
  mean: number;
  /** Per constituent: cosine and sine coefficients (nodal f/u applied at use time). */
  comps: { name: string; a: number; b: number }[];
  /** Fit window length, days. */
  windowDays?: number;
  /** In-sample residual RMSE, metres. */
  rmse?: number;
  /** RMSE on the newest 20% when fitted on the earliest 80%, metres. */
  holdoutRmse?: number;
  /**
   * Mean Lower Low Water relative to MSL (negative, metres): the mean of
   * each day's lower low water, predicted over a full 18.6-year nodal cycle
   * from this fit.
   */
  mllwOffset?: number;
  /**
   * Lowest Astronomical Tide relative to MSL (negative, metres) — chart
   * datum in Ireland/Europe; the app's display datum. Level above LAT =
   * MSL level − latOffset.
   */
  latOffset?: number;
}

/** The user's own knowledge about one image: firing-day star + free note. */
export interface ImageMark {
  star?: boolean;
  note?: string;
  /** Last edit, ISO — lets the sync keep the newer of two devices' versions. */
  updatedAt?: string;
}

export type SortMode = 'date' | 'swell' | 'energy' | 'period' | 'tide' | 'windspeed' | 'winddir';

export interface PipelineState {
  status: 'idle' | 'loading' | 'searching' | 'screening' | 'conditions' | 'caching' | 'done' | 'error';
  total: number;
  screened: number;
  kept: number;
  condDone: number;
  condTotal: number;
  cacheDone: number;
  cacheTotal: number;
  error?: string;
}
