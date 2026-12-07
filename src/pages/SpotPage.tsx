import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useSpots } from '../lib/spotStore';
import { formatCoord } from '../lib/geo';
import { loadOffshorePoint } from '../lib/storage';
import { refetchConditions } from '../lib/spotPipeline';
import type { OffshorePoint } from '../lib/offshore';
import { searchSurflineSpots, type SurflineSpotHit } from '../lib/surfline';
import { SatelliteViewer } from '../components/SatelliteViewer';
import { ForecastPanel } from '../components/ForecastPanel';
import { BestDaysBoard } from '../components/BestDaysBoard';
import { DateLookup } from '../components/DateLookup';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { BottomSheet } from '../components/BottomSheet';
import { WindSectorFields } from '../components/WindSectorFields';

export default function SpotPage() {
  const { id } = useParams<{ id: string }>();
  const { spots, ready, updateSpot, deleteSpot } = useSpots();
  const navigate = useNavigate();
  const spot = spots.find((s) => s.id === id);

  const location = useLocation();
  const [tab, setTab] = useState<'history' | 'forecast' | 'best' | 'lookup'>('history');
  // The Day-compare page hands over an image to focus via router state.
  const [focusItemId, setFocusItemId] = useState<string | null>(
    () => (location.state as { focusItemId?: string } | null)?.focusItemId ?? null,
  );
  // Back always returns to the map (user preference) — it remembers its last
  // view (see SearchPage), so a pin → spot → back trip lands where you left.
  const backTo = '/search';
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState('');
  const [editRegion, setEditRegion] = useState('');
  const [editDir, setEditDir] = useState<number | undefined>(undefined);
  const [editWidth, setEditWidth] = useState(90);
  const [marinePoint, setMarinePoint] = useState<OffshorePoint | null>(null);
  const [slQuery, setSlQuery] = useState('');
  const [slHits, setSlHits] = useState<SurflineSpotHit[] | null>(null);
  const [slErr, setSlErr] = useState<string | null>(null);
  const searchSurfline = async () => {
    setSlErr(null);
    setSlHits(null);
    try {
      setSlHits(await searchSurflineSpots(slQuery.trim() || editName));
    } catch (e) {
      setSlErr(e instanceof Error ? e.message : String(e));
    }
  };

  // The edit sheet shows where swell is currently read from (auto or manual).
  useEffect(() => {
    if (!editing || !id) return;
    let cancelled = false;
    void loadOffshorePoint(id).then((p) => {
      if (!cancelled) setMarinePoint(p ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [editing, id]);

  if (!ready) return <div className="page page--center">Loading…</div>;
  if (!spot) {
    return (
      <div className="page page--center">
        <p>Spot not found.</p>
        <button className="btn btn--primary" onClick={() => navigate('/')}>
          Back home
        </button>
      </div>
    );
  }

  const openEdit = () => {
    setEditName(spot.name);
    setEditRegion(spot.region ?? '');
    setEditDir(spot.goodWindDir);
    setEditWidth(spot.goodWindWidth ?? 90);
    setEditing(true);
  };

  const saveEdit = () => {
    const name = editName.trim();
    if (!name) return;
    void updateSpot(spot.id, {
      name,
      region: editRegion.trim() || undefined,
      goodWindDir: editDir,
      goodWindWidth: editDir === undefined ? undefined : editWidth,
    });
    setEditing(false);
  };

  const onDelete = () => {
    if (window.confirm(`Delete "${spot.name}" and all its cached imagery?`)) {
      void deleteSpot(spot.id);
      navigate('/');
    }
  };

  const jumpToItem = (itemId: string) => {
    setFocusItemId(itemId);
    setTab('history');
  };

  const pickMarineRef = () => {
    setEditing(false);
    navigate(`/search?ref=${spot.id}`);
  };

  const useAutoMarineRef = () => {
    void updateSpot(spot.id, { marineRef: undefined });
    void refetchConditions({ ...spot, marineRef: undefined });
    setEditing(false);
  };

  return (
    <div className="page page--spot">
      <header className="spot-header">
        <button className="icon-btn" aria-label="Back" onClick={() => navigate(backTo)}>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M15 5l-7 7 7 7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <div className="spot-header__title">
          <span className="spot-header__name">{spot.name}</span>
          <span className="spot-header__coords">{formatCoord(spot.lat, spot.lon)}</span>
        </div>
        <span className="secret-badge">SECRET</span>
        <button className="icon-btn" aria-label="Edit spot" onClick={openEdit}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17z" strokeLinejoin="round" />
          </svg>
        </button>
        <button className="icon-btn icon-btn--danger" aria-label="Delete" onClick={onDelete}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M4 7h16M9 7V4h6v3m-8.5 0 1 13h9l1-13" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </header>

      <div className="spot-tabs">
        <button className={`spot-tabs__tab${tab === 'history' ? ' is-active' : ''}`} onClick={() => setTab('history')}>
          History
        </button>
        <button
          className={`spot-tabs__tab${tab === 'forecast' ? ' is-active' : ''}`}
          onClick={() => setTab('forecast')}
        >
          Forecast
        </button>
        <button className={`spot-tabs__tab${tab === 'best' ? ' is-active' : ''}`} onClick={() => setTab('best')}>
          Best days
        </button>
        <button className={`spot-tabs__tab${tab === 'lookup' ? ' is-active' : ''}`} onClick={() => setTab('lookup')}>
          Any date
        </button>
      </div>

      {tab === 'history' && (
        <>
          <ErrorBoundary label="Satellite viewer">
            <SatelliteViewer spot={spot} focusItemId={focusItemId} onFocusHandled={() => setFocusItemId(null)} />
          </ErrorBoundary>
        </>
      )}
      {tab === 'forecast' && (
        <ErrorBoundary label="Forecast">
          <ForecastPanel spot={spot} onJump={jumpToItem} />
        </ErrorBoundary>
      )}
      {tab === 'best' && (
        <ErrorBoundary label="Best days">
          <BestDaysBoard spot={spot} onJump={jumpToItem} />
        </ErrorBoundary>
      )}
      {tab === 'lookup' && (
        <ErrorBoundary label="Any date">
          <DateLookup spot={spot} />
        </ErrorBoundary>
      )}

      <BottomSheet open={editing} onClose={() => setEditing(false)}>
        <h2 className="sheet__title">Edit spot</h2>
        <input
          className="sheet__input"
          value={editName}
          onChange={(e) => setEditName(e.target.value)}
          maxLength={40}
          placeholder="Spot name"
        />
        <input
          className="sheet__input sheet__input--secondary"
          value={editRegion}
          onChange={(e) => setEditRegion(e.target.value)}
          maxLength={30}
          placeholder="Region (e.g. Ireland) — optional"
          list="region-suggestions-edit"
        />
        <datalist id="region-suggestions-edit">
          {[...new Set(spots.map((s) => s.region).filter((r): r is string => !!r))].map((r) => (
            <option key={r} value={r} />
          ))}
        </datalist>
        <WindSectorFields dir={editDir} width={editWidth} onDir={setEditDir} onWidth={setEditWidth} />
        <div className="sheet__note">
          <span>ⓘ</span> The good-wind sector powers the offshore/cross/onshore badge and the wind filter
        </div>
        <div className="marine-ref">
          <div className="marine-ref__label">Swell reference point</div>
          <div className="marine-ref__value">
            {spot.marineRef
              ? `Picked on map · ${formatCoord(spot.marineRef.lat, spot.marineRef.lon)}`
              : marinePoint
                ? `Automatic · ${formatCoord(marinePoint.lat, marinePoint.lon)}${
                    marinePoint.meanHs != null ? ` · mean ${marinePoint.meanHs.toFixed(1)} m` : ''
                  }`
                : 'Automatic · most exposed open water nearby'}
          </div>
          <div className="marine-ref__actions">
            <button className="btn btn--small" onClick={pickMarineRef}>
              🗺 Pick on map
            </button>
            {spot.marineRef && (
              <button className="btn btn--small btn--ghost" onClick={useAutoMarineRef}>
                Use automatic
              </button>
            )}
          </div>
          <small>
            Swell and tide are read from the wave model at this open-ocean point — pick it yourself when the automatic
            choice sits on the wrong side of an island.
          </small>
        </div>
        <div className="marine-ref">
          <div className="marine-ref__label">Surfline spot</div>
          <div className={`marine-ref__value${spot.surflineSpotId ? ' is-linked' : ''}`}>
            {spot.surflineSpotId ? `✓ Linked to ${spot.surflineSpotName ?? spot.surflineSpotId}` : 'Not linked yet'}
          </div>
          <div className="panel__row">
            <input
              className="sheet__input"
              placeholder={`Search Surfline for "${editName || spot.name}"`}
              value={slQuery}
              onChange={(e) => setSlQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void searchSurfline()}
            />
            <button className="btn btn--small" onClick={() => void searchSurfline()}>
              Search
            </button>
          </div>
          {slErr && <small className="marine-ref__err">⚠ {slErr}</small>}
          {slHits && slHits.length === 0 && <small>No Surfline spot found — try another spelling.</small>}
          {slHits && slHits.length > 0 && (
            <div className="sl-hits">
              {slHits.map((h) => (
                <button
                  key={h.id}
                  className={`sl-hit${spot.surflineSpotId === h.id ? ' is-current' : ''}`}
                  onClick={() => {
                    void updateSpot(spot.id, { surflineSpotId: h.id, surflineSpotName: h.name });
                    setSlHits(null);
                    setSlQuery('');
                    setSlErr(null);
                  }}
                >
                  <b>{h.name}</b>
                  <small>{h.breadcrumbs}</small>
                </button>
              ))}
            </div>
          )}
          <div className="marine-ref__actions">
            {spot.surflineSpotId && (
              <button
                className="btn btn--small btn--ghost"
                onClick={() => void updateSpot(spot.id, { surflineSpotId: undefined, surflineSpotName: undefined })}
              >
                Unlink
              </button>
            )}
          </div>
          <small>Lets your attached photos show Surfline's swell partitions for their hour (needs the token on the Account page).</small>
        </div>
        <button className="btn btn--primary btn--block" disabled={!editName.trim()} onClick={saveEdit}>
          Save
        </button>
        <button className="btn btn--ghost btn--block" onClick={() => setEditing(false)}>
          Cancel
        </button>
      </BottomSheet>
    </div>
  );
}
