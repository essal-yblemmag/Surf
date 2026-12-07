import { useEffect, useState } from 'react';
import type { ImageConditions, Spot, TideFit } from '../lib/types';
import { extractConditions, fetchRangeData, type GeoPoint } from '../lib/marineClient';
import { loadOffshorePoint, loadTideFit } from '../lib/storage';
import { windQuality } from '../lib/geo';
import { ConditionCards } from './ConditionCards';
import { CompassOverlay } from './CompassOverlay';

/**
 * "What were the waves like on <any date>?" — the same swell/wind/tide
 * readout as a satellite image, for a day with no Sentinel pass (Google
 * Earth imagery, a trip memory). ERA5 reaches back to 1940, so any date
 * works; sampled at the spot's swell reference point like everything else.
 */
export function DateLookup({ spot }: { spot: Spot }) {
  const [date, setDate] = useState('2008-01-23');
  const [hour, setHour] = useState(2);
  const [point, setPoint] = useState<GeoPoint | null>(null);
  const [pointLabel, setPointLabel] = useState('');
  const [tideFit, setTideFit] = useState<TideFit | null>(null);
  const [cond, setCond] = useState<ImageConditions | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [p, fit] = await Promise.all([loadOffshorePoint(spot.id), loadTideFit(spot.id)]);
      if (cancelled) return;
      if (p) {
        setPoint({ lat: p.lat, lon: p.lon });
        setPointLabel(`${p.method === 'manual' ? 'picked on map' : 'automatic'} · ${p.lat.toFixed(3)}°, ${p.lon.toFixed(3)}°`);
      } else if (spot.marineRef) {
        setPoint(spot.marineRef);
        setPointLabel(`picked on map · ${spot.marineRef.lat.toFixed(3)}°, ${spot.marineRef.lon.toFixed(3)}°`);
      } else {
        setPoint({ lat: spot.lat, lon: spot.lon });
        setPointLabel('the spot itself — open the History tab once so the offshore point gets chosen');
      }
      setTideFit(fit ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, [spot]);

  // Rough local clock from longitude — enough to relate a UTC hour to "morning".
  const tzOffset = Math.round(spot.lon / 15);
  const localHour = (((hour + tzOffset) % 24) + 24) % 24;

  const lookup = async () => {
    if (!point || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    setBusy(true);
    setError(null);
    setCond(null);
    try {
      const yd = await fetchRangeData(spot, date, date, point);
      if (yd.marineFailed) throw new Error(yd.marineError);
      const c = extractConditions(yd, `${date}T${String(hour).padStart(2, '0')}:00:00Z`, tideFit);
      if (!c.primary && !c.totalHeight) throw new Error('No wave data for that date at this point.');
      setCond(c);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const windQ =
    cond?.wind && spot.goodWindDir !== undefined
      ? windQuality(cond.wind.direction, spot.goodWindDir, spot.goodWindWidth)
      : null;

  return (
    <div className="lookup">
      <p className="lookup__intro">
        Swell, wind and tide for any date — for a Google Earth image or a session you remember. Waves are read at the
        spot's swell reference point ({pointLabel}).
      </p>
      <div className="lookup__form">
        <label>
          <span>Date</span>
          <input type="date" value={date} min="1940-01-01" onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          <span>
            Hour (UTC) · ≈ {String(localHour).padStart(2, '0')}:00 local
          </span>
          <input type="range" min={0} max={23} value={hour} onChange={(e) => setHour(Number(e.target.value))} />
        </label>
        <button className="btn btn--primary" disabled={busy || !point} onClick={() => void lookup()}>
          {busy ? 'Fetching…' : 'Look up'}
        </button>
      </div>
      {error && <div className="lookup__error">⚠ {error}</div>}
      {cond && (
        <>
          <div className="lookup__when">
            {date} · {String(hour).padStart(2, '0')}:00 UTC
          </div>
          <ConditionCards cond={cond} windQ={windQ} />
          <div className="lookup__stage">
            <CompassOverlay cond={cond} />
          </div>
          <p className="lookup__note">
            Pre-2022 dates come from ERA5 only: one combined swell train (peak period) and ERA5 wind; tide is the
            harmonic estimate. Google Earth imagery over the Philippines is usually captured mid-morning local time —
            02:00–03:00 UTC.
          </p>
        </>
      )}
    </div>
  );
}
