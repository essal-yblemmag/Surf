import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { MapContainer, TileLayer, Marker, Polyline, Rectangle, Tooltip, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import { useSpots, SPOT_LIMIT } from '../lib/spotStore';
import { loadLandPolygons, isOnLand, landPolygonsReady } from '../lib/landWater';
import { ensurePipeline, refetchConditionsAll } from '../lib/spotPipeline';
import { loadImagery, loadOffshorePoint } from '../lib/storage';
import type { OffshorePoint } from '../lib/offshore';
import { formatCoord } from '../lib/geo';
import type { Spot } from '../lib/types';
import { CreateSpotController, type Probe } from '../components/CreateSpotController';
import { NameSpotSheet, type NewSpotInput } from '../components/NameSpotSheet';

/** User-saved start view for the map (centre + zoom). */
const MAP_HOME_KEY = 'sv.maphome';

interface MapHome {
  lat: number;
  lon: number;
  zoom: number;
}

/**
 * Where the map was last left in THIS session (centre + zoom). Opening a
 * spot from a pin and pressing back lands here, not on the saved start view.
 */
const MAP_LAST_KEY = 'sv.maplast';

function readView(storage: Storage, key: string): MapHome | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const h = JSON.parse(raw) as MapHome;
    return Number.isFinite(h.lat) && Number.isFinite(h.lon) && Number.isFinite(h.zoom) ? h : null;
  } catch {
    return null;
  }
}

const loadMapHome = () => readView(localStorage, MAP_HOME_KEY);
const loadMapLast = () => readView(sessionStorage, MAP_LAST_KEY);

function MapViewMemory() {
  useMapEvents({
    moveend: (e) => {
      const m = e.target as L.Map;
      const c = m.getCenter();
      try {
        sessionStorage.setItem(MAP_LAST_KEY, JSON.stringify({ lat: c.lat, lon: c.lng, zoom: m.getZoom() }));
      } catch {
        /* best-effort */
      }
    },
  });
  return null;
}

const spotIcon = L.divIcon({
  className: 'spot-marker',
  html: `<div class="spot-marker__inner"><svg viewBox="0 0 24 24" width="17" height="17" fill="#e07a1f"><path d="M3 17c4-2.5 6.5-6 11-7.5l5.5-1.7c.5-.2 1 .4.6.9L16 12.5C13 16 8.5 18 3 17z"/><circle cx="17.5" cy="5.5" r="1.9"/><path d="M3 20.5c2 .8 4 .8 6 0s4-.8 6 0 4 .8 6 0" stroke="#e07a1f" stroke-width="1.6" fill="none" stroke-linecap="round"/></svg></div>`,
  iconSize: [34, 34],
  iconAnchor: [17, 17],
});

/** Great-circle distance, km. */
function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const r = Math.PI / 180;
  const dLat = (bLat - aLat) * r;
  const dLon = (bLon - aLon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/**
 * The wave-model cell a point snaps to. ERA5 (the only source before 2022)
 * is a 0.5° grid — a pick that LOOKS offshore can still share its cell with
 * the island and read sheltered; the partition models are 1/12°.
 */
function gridCell(lat: number, lon: number, step: number): { bounds: [[number, number], [number, number]]; touchesLand: boolean } {
  const cLat = Math.round(lat / step) * step;
  const cLon = Math.round(lon / step) * step;
  const h = step / 2;
  let touchesLand = false;
  if (landPolygonsReady()) {
    for (let i = 0; i <= 4 && !touchesLand; i++) {
      for (let j = 0; j <= 4; j++) {
        if (isOnLand(cLon - h + (j * step) / 4, cLat - h + (i * step) / 4)) {
          touchesLand = true;
          break;
        }
      }
    }
  }
  return { bounds: [[cLat - h, cLon - h], [cLat + h, cLon + h]], touchesLand };
}

const ERA5_STEP = 0.5;
const PARTITION_STEP = 1 / 12;

const spotIconSelected = L.divIcon({
  className: 'spot-marker',
  html: `<div class="spot-marker__inner spot-marker__inner--selected"><svg viewBox="0 0 24 24" width="17" height="17" fill="#ffffff"><path d="M3 17c4-2.5 6.5-6 11-7.5l5.5-1.7c.5-.2 1 .4.6.9L16 12.5C13 16 8.5 18 3 17z"/><circle cx="17.5" cy="5.5" r="1.9"/><path d="M3 20.5c2 .8 4 .8 6 0s4-.8 6 0 4 .8 6 0" stroke="#ffffff" stroke-width="1.6" fill="none" stroke-linecap="round"/></svg></div>`,
  iconSize: [34, 34],
  iconAnchor: [17, 17],
});

const refIcon = L.divIcon({
  className: 'ref-marker',
  html: '<div class="ref-marker__inner">〰</div>',
  iconSize: [30, 30],
  iconAnchor: [15, 15],
});

export default function SearchPage() {
  const { spots, addSpot, updateSpot } = useSpots();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const createMode = params.get('create') === '1';
  // `?ref=<id,id,…>`: pick the MARINE REFERENCE POINT (where swell is read)
  // for those spots instead of creating one — same crosshair, different outcome.
  const refSpots = useMemo(() => {
    const ids = new Set((params.get('ref') ?? '').split(',').filter(Boolean));
    return spots.filter((s) => ids.has(s.id));
  }, [spots, params]);
  const refSpot = refSpots[0] ?? null;
  const crosshairMode = createMode || !!refSpot;
  const [currentRef, setCurrentRef] = useState<OffshorePoint | null>(null);
  // Tap-to-select several pins, then pick one swell point for all of them.
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const mapRef = useRef<L.Map | null>(null);
  const [probe, setProbe] = useState<Probe | null>(null);
  const [coastError, setCoastError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<{ lat: number; lon: number } | null>(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingSpots, setPendingSpots] = useState<Spot[]>([]);
  const [batch, setBatch] = useState<{ done: number; total: number; current: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Spots that have never been analyzed (no imagery record) → batch candidates.
  const spotIds = useMemo(() => spots.map((s) => s.id).join(','), [spots]);
  useEffect(() => {
    (async () => {
      const pending: Spot[] = [];
      for (const s of spots) {
        if (!(await loadImagery(s.id))) pending.push(s);
      }
      if (mounted.current) setPendingSpots(pending);
    })();
  }, [spotIds, batch?.done]); // eslint-disable-line react-hooks/exhaustive-deps

  const enterCreate = useCallback(() => {
    if (spots.length >= SPOT_LIMIT) {
      setNotice(`You've reached ${SPOT_LIMIT} secret spots`);
      return;
    }
    setParams({ create: '1' });
  }, [setParams, spots.length]);

  const exitCreate = useCallback(() => {
    setConfirmed(null);
    setParams({});
  }, [setParams]);

  // Fetch coastline polygons as soon as the crosshair opens.
  useEffect(() => {
    if (!crosshairMode) return;
    setCoastError(null);
    loadLandPolygons().catch((e) => setCoastError(e instanceof Error ? e.message : 'coastline data failed'));
  }, [crosshairMode]);

  // Reference-point mode: start on the point currently in use (automatic or
  // manual) so the user sees what they're replacing; the spot pin stays visible.
  useEffect(() => {
    if (!refSpot) {
      setCurrentRef(null);
      return;
    }
    let cancelled = false;
    (async () => {
      const p = await loadOffshorePoint(refSpot.id);
      if (cancelled) return;
      setCurrentRef(p ?? null);
      const target: [number, number] = p ? [p.lat, p.lon] : [refSpot.lat, refSpot.lon];
      mapRef.current?.setView(target, 9);
    })();
    return () => {
      cancelled = true;
    };
  }, [refSpot]);

  const confirmRef = async () => {
    if (refSpots.length === 0 || !probe) return;
    const marineRef = { lat: probe.lat, lon: probe.lon };
    for (const s of refSpots) await updateSpot(s.id, { marineRef });
    // Strip + start the recompute BEFORE navigating: the spot page's own
    // pipeline call must find the stripped data (or a run already in flight),
    // not race ahead and re-persist the old conditions.
    await refetchConditionsAll(refSpots.map((s) => ({ ...s, marineRef })));
    if (refSpots.length === 1) {
      navigate(`/spot/${refSpots[0].id}`);
    } else {
      setParams({});
      setNotice(`Swell point set for ${refSpots.length} spots — recomputing in the background`);
    }
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const exitSelect = () => {
    setSelectMode(false);
    setSelected(new Set());
  };

  const selectionToCrosshair = () => {
    if (selected.size === 0) return;
    setParams({ ref: [...selected].join(',') });
    exitSelect();
  };

  const onPinClick = (s: Spot) => {
    if (selectMode) toggleSelect(s.id);
    else if (!crosshairMode) navigate(`/spot/${s.id}`, { state: { from: 'search' } });
  };

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3500);
    return () => clearTimeout(t);
  }, [notice]);

  const onCreate = async (input: NewSpotInput, analyzeNow: boolean) => {
    if (!confirmed) return;
    setCreating(true);
    try {
      const spot = await addSpot({ ...input, lat: confirmed.lat, lon: confirmed.lon });
      if (analyzeNow) {
        void ensurePipeline(spot); // the compute starts the moment the spot exists
        navigate(`/spot/${spot.id}`, { state: { from: 'search' } });
        return;
      }
      // Batch mode: stay in the crosshair flow for the next pin.
      setConfirmed(null);
      setCreating(false);
      setPendingSpots((p) => [...p, spot]);
      setNotice(`"${input.name}" saved — position the next spot`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Could not create spot');
      setCreating(false);
      setConfirmed(null);
    }
  };

  const analyzeAll = async () => {
    const queue = pendingSpots;
    if (queue.length === 0 || batch) return;
    exitCreate();
    for (let i = 0; i < queue.length; i++) {
      if (mounted.current) setBatch({ done: i, total: queue.length, current: queue[i].name });
      await ensurePipeline(queue[i]); // sequential: each spot finishes fully before the next
    }
    if (mounted.current) {
      setBatch(null);
      setPendingSpots([]);
      setNotice(`Analyzed ${queue.length} spot${queue.length === 1 ? '' : 's'}`);
    }
  };

  const locate = () => {
    navigator.geolocation?.getCurrentPosition(
      (pos) => mapRef.current?.flyTo([pos.coords.latitude, pos.coords.longitude], 11),
      () => setNotice('Could not get your location'),
    );
  };

  const saveMapHome = () => {
    const m = mapRef.current;
    if (!m) return;
    const c = m.getCenter();
    try {
      localStorage.setItem(MAP_HOME_KEY, JSON.stringify({ lat: c.lat, lon: c.lng, zoom: m.getZoom() }));
      setNotice('Start view saved — the map opens here from now on');
    } catch {
      setNotice('Could not save the start view');
    }
  };

  const start = useRef(loadMapLast() ?? loadMapHome()).current;
  const first = spots[0];
  const center: [number, number] = start ? [start.lat, start.lon] : first ? [first.lat, first.lon] : [53.8, -9.5];
  const initialZoom = start?.zoom ?? 8;
  // The coastline check is ADVISORY: Natural Earth polygons are coarse and
  // misplace reefs/islets, and the user knows their spot — allow "place anyway".
  const probeReady = crosshairMode && !!probe && probe.status !== 'loading' && !coastError;
  const onLand = probe?.status === 'land';
  const refDistance = refSpot && probe ? distanceKm(refSpot.lat, refSpot.lon, probe.lat, probe.lon) : null;
  const era5Cell = refSpot && probe ? gridCell(probe.lat, probe.lon, ERA5_STEP) : null;
  const fineCell = refSpot && probe ? gridCell(probe.lat, probe.lon, PARTITION_STEP) : null;

  return (
    <div className="search-page">
      <MapContainer
        center={center}
        zoom={initialZoom}
        className="search-map"
        ref={mapRef}
        zoomControl={false}
        attributionControl={true}
      >
        <TileLayer
          url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
          attribution="Esri, Maxar, Earthstar Geographics"
          maxZoom={18}
        />
        {spots.map((s) => (
          <Marker
            key={s.id}
            position={[s.lat, s.lon]}
            icon={selected.has(s.id) || refSpots.includes(s) ? spotIconSelected : spotIcon}
            eventHandlers={{ click: () => onPinClick(s) }}
          >
            <Tooltip permanent direction="top" offset={[0, -16]} className="spot-label" interactive={false}>
              {s.name}
            </Tooltip>
          </Marker>
        ))}
        {refSpots.length === 1 && currentRef && currentRef.moved && (
          <Marker position={[currentRef.lat, currentRef.lon]} icon={refIcon} interactive={false} />
        )}
        {era5Cell && (
          <Rectangle
            bounds={era5Cell.bounds}
            pathOptions={{ color: era5Cell.touchesLand ? '#ff8a3d' : '#7fd3ff', weight: 2, dashArray: '8 6', fill: false }}
            interactive={false}
          />
        )}
        {fineCell && (
          <Rectangle
            bounds={fineCell.bounds}
            pathOptions={{ color: fineCell.touchesLand ? '#ff8a3d' : '#7fd3ff', weight: 1.5, fillOpacity: 0.08 }}
            interactive={false}
          />
        )}
        {probe &&
          refSpots.map((s) => (
            <Polyline
              key={s.id}
              positions={[[s.lat, s.lon], [probe.lat, probe.lon]]}
              pathOptions={{ color: '#ffffff', weight: 2, dashArray: '6 6', opacity: 0.8 }}
              interactive={false}
            />
          ))}
        <MapViewMemory />
        {crosshairMode && <CreateSpotController onProbe={setProbe} />}
      </MapContainer>

      {selectMode && (
        <>
          <div className="create-instruction">
            Tap spots to select · {selected.size} selected
          </div>
          <div className="create-actions">
            <button className="btn btn--dark" onClick={exitSelect}>
              ✕ Cancel
            </button>
            <button className="btn btn--primary" disabled={selected.size === 0} onClick={selectionToCrosshair}>
              〰 Pick swell point for {selected.size || '…'}
            </button>
          </div>
        </>
      )}

      {!crosshairMode && !selectMode && (
        <>
          <button
            className="locate-btn locate-btn--ref"
            aria-label="Set one swell reference point for several spots"
            title="Set one swell reference point for several spots"
            onClick={() => setSelectMode(true)}
          >
            〰
          </button>
          <button
            className="locate-btn locate-btn--home"
            aria-label="Save this view as the map's start position"
            title="Save this view as the map's start position"
            onClick={saveMapHome}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 10.5 12 3l9 7.5" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M5.5 9.5V21h13V9.5" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M10 21v-6h4v6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button className="locate-btn" aria-label="My location" onClick={locate}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="3.5" />
              <path d="M12 2v4M12 18v4M2 12h4M18 12h4" strokeLinecap="round" />
            </svg>
          </button>
          {(batch || pendingSpots.length > 0) && (
            <button className="batch-card" onClick={() => void analyzeAll()} disabled={!!batch}>
              {batch ? (
                <>
                  <span className="batch-card__spin" />
                  Analyzing {batch.done + 1}/{batch.total} · {batch.current}
                </>
              ) : (
                <>
                  ▶ Analyze {pendingSpots.length} new spot{pendingSpots.length === 1 ? '' : 's'}
                </>
              )}
            </button>
          )}
          <div className="cta-card" onClick={enterCreate} role="button" tabIndex={0}>
            <div className="cta-card__plus">＋</div>
            <div>
              <div className="cta-card__title">Create a New Spot</div>
              <div className="cta-card__body">
                Can't find your spot? Tap to drop a pin on your secret location. You can save up to {SPOT_LIMIT} secret
                spots. They will always stay private.
              </div>
            </div>
          </div>
        </>
      )}

      {crosshairMode && (
        <>
          <div className="create-instruction">
            {refSpot ? (
              <>
                Swell reference for <b>{refSpots.length > 1 ? `${refSpots.length} spots` : refSpot.name}</b>: pan to
                open ocean
                {refDistance !== null && refSpots.length === 1 && ` · ${Math.round(refDistance)} km from spot`}
              </>
            ) : (
              <>
                Pan the map to position the crosshair
                {pendingSpots.length > 0 && ` · ${pendingSpots.length} saved`}
              </>
            )}
          </div>
          <div className={`crosshair crosshair--${coastError ? 'land' : (probe?.status ?? 'loading')}`}>
            <svg viewBox="0 0 80 80" width="110" height="110">
              <circle cx="40" cy="40" r="26" fill="none" strokeWidth="2.5" />
              <circle cx="40" cy="40" r="4" />
              <path d="M40 4v14M40 62v14M4 40h14M62 40h14" strokeWidth="2.5" strokeLinecap="round" fill="none" />
            </svg>
            <div className="crosshair__tip">
              {coastError ? (
                <>⚠ Coastline data failed — <button className="link" onClick={() => { setCoastError(null); loadLandPolygons().catch((e) => setCoastError(String(e))); }}>retry</button></>
              ) : probe?.status === 'land' ? (
                <>
                  ⚠ Coastline data says land
                  <small>coarse map — reefs &amp; islets are often wrong; place anyway if you're sure</small>
                </>
              ) : probe?.status === 'water' && refSpot ? (
                <>
                  {formatCoord(probe.lat, probe.lon)}
                  {era5Cell?.touchesLand || fineCell?.touchesLand ? (
                    <small>
                      ⚠ {era5Cell?.touchesLand ? 'big dashed box (ERA5, 0.5° — used for dates before 2022)' : 'small box (2022+ model)'}{' '}
                      touches land → sheltered readings. Move until both boxes are all water.
                    </small>
                  ) : (
                    <small>✓ both model cells are open water</small>
                  )}
                </>
              ) : probe?.status === 'water' ? (
                formatCoord(probe.lat, probe.lon)
              ) : (
                'Checking coastline…'
              )}
            </div>
          </div>
          <div className="create-actions">
            <button
              className="btn btn--dark"
              onClick={() => (refSpots.length === 1 ? navigate(`/spot/${refSpot!.id}`) : refSpot ? setParams({}) : exitCreate())}
            >
              ✕ Cancel
            </button>
            {refSpot ? (
              <button className="btn btn--primary" disabled={!probeReady || onLand} onClick={() => void confirmRef()}>
                {onLand ? 'Must be water' : '✓ Read swell here'}
              </button>
            ) : (
              <button
                className={`btn ${onLand ? 'btn--warn' : 'btn--primary'}`}
                disabled={!probeReady}
                onClick={() => probe && setConfirmed({ lat: probe.lat, lon: probe.lon })}
              >
                {onLand ? '⚠ Place anyway' : '✓ Confirm Location'}
              </button>
            )}
          </div>
        </>
      )}

      {notice && <div className="toast">{notice}</div>}

      <NameSpotSheet
        open={confirmed !== null}
        lat={confirmed?.lat ?? 0}
        lon={confirmed?.lon ?? 0}
        busy={creating}
        regionSuggestions={[...new Set(spots.map((s) => s.region).filter((r): r is string => !!r))]}
        onCancel={() => setConfirmed(null)}
        onCreate={onCreate}
      />
    </div>
  );
}
