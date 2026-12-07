import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSpots } from '../lib/spotStore';
import { loadImagery, loadCropBlob, loadMarks, loadTideFit } from '../lib/storage';
import { tideContext, describeTide } from '../lib/tideContext';
import { formatWindMs } from '../lib/geo';
import { nearestToDay, monthGrid, shiftMonth, buildDayCounts } from '../lib/sameday';
import { applyFilters, isTideBand, NO_FILTERS, TIDE_BAND_OPTIONS, type TideBand } from '../lib/filtering';
import { condEnergy } from '../lib/sorting';
import { degToCompass, windQuality } from '../lib/geo';
import { periodColor } from '../lib/colors';
import { readEnhancePref, writeEnhancePref } from '../lib/enhance';
import { EnhancedImage } from '../components/EnhancedImage';
import type { SatItem, Spot } from '../lib/types';

interface Match {
  spot: Spot;
  item: SatItem;
  offsetDays: number;
  thumbUrl: string | null;
  starred: boolean;
  note?: string;
  /** "2.1 h after low, rising" from the spot's harmonic fit. */
  tideText?: string;
}

const fmtDay = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${iso}T12:00:00Z`),
  );

const fmtMonth = (monthIso: string) =>
  new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${monthIso}-15T12:00:00Z`),
  );

const UNGROUPED = 'Other';
const STATE_KEY = 'sv.day.state';

interface SavedState {
  date: string;
  month: string;
  minSwell: number | null;
  tideBands: TideBand[];
}

function loadSaved(): SavedState | null {
  try {
    const raw = sessionStorage.getItem(STATE_KEY);
    return raw ? (JSON.parse(raw) as SavedState) : null;
  } catch {
    return null;
  }
}

export default function DayPage() {
  const { spots, ready } = useSpots();
  const navigate = useNavigate();
  const saved = useRef(loadSaved()).current;
  const [date, setDate] = useState<string>(() => saved?.date ?? new Date().toISOString().slice(0, 10));
  const [month, setMonth] = useState<string>(() => saved?.month ?? new Date().toISOString().slice(0, 7));
  const [minSwell, setMinSwell] = useState<number | null>(saved?.minSwell ?? null);
  // Drop band names from before the scale changed (sessionStorage may hold them).
  const [tideBands, setTideBands] = useState<TideBand[]>((saved?.tideBands ?? []).filter(isTideBand));
  const [keptBySpot, setKeptBySpot] = useState<Map<string, SatItem[]> | null>(null);
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [misses, setMisses] = useState<Spot[]>([]);
  const [viewIdx, setViewIdx] = useState(0);
  const defaulted = useRef(saved !== null); // a saved day beats the auto-default
  const touchX = useRef<number | null>(null);

  // Same zoom preference as the spot viewer (2× = 2.56 km view, 1× = 5.12 km).
  const [zoom, setZoom] = useState<1 | 2>(() => {
    try {
      return localStorage.getItem('sv.zoom') === '1' ? 1 : 2;
    } catch {
      return 2;
    }
  });
  const toggleZoom = () => {
    setZoom((z) => {
      const next = z === 2 ? 1 : 2;
      try {
        localStorage.setItem('sv.zoom', String(next));
      } catch {
        /* per-viewer convenience only */
      }
      return next;
    });
  };
  const [enhance, setEnhance] = useState(readEnhancePref);
  const toggleEnhance = () => {
    setEnhance((e) => {
      writeEnhancePref(!e);
      return !e;
    });
  };

  // The picked day and filters survive leaving the page ("back to the day I watched").
  useEffect(() => {
    try {
      sessionStorage.setItem(STATE_KEY, JSON.stringify({ date, month, minSwell, tideBands } satisfies SavedState));
    } catch {
      /* convenience only */
    }
  }, [date, month, minSwell, tideBands]);

  // Load every spot's kept items once; calendar/filter changes are then pure.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    (async () => {
      const map = new Map<string, SatItem[]>();
      let newest = '';
      for (const s of spots) {
        const img = await loadImagery(s.id);
        const kept = (img?.items ?? []).filter((i) => i.screen?.verdict === 'keep');
        map.set(s.id, kept);
        for (const it of kept) if (it.datetime > newest) newest = it.datetime;
      }
      if (!alive) return;
      setKeptBySpot(map);
      if (!defaulted.current) {
        defaulted.current = true;
        if (newest) {
          setDate(newest.slice(0, 10));
          setMonth(newest.slice(0, 7));
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [ready, spots]);

  const passes = useMemo(() => {
    const f = { ...NO_FILTERS, minSwell, tide: tideBands };
    return (item: SatItem) => applyFilters([item], f).length === 1;
  }, [minSwell, tideBands]);

  const dayCounts = useMemo(() => {
    if (!keptBySpot) return {};
    return buildDayCounts([...keptBySpot.values()], month, passes);
  }, [keptBySpot, month, passes]);

  const grid = useMemo(() => monthGrid(month), [month]);

  // Build the day's carousel: one full-size image per spot with a match,
  // ordered region → name so neighbouring spots sit next to each other.
  useEffect(() => {
    if (!keptBySpot) return;
    let alive = true;
    const urls: string[] = [];
    (async () => {
      const found: Match[] = [];
      const none: Spot[] = [];
      const ordered = [...spots].sort((a, b) => {
        const ra = a.region?.trim() || UNGROUPED;
        const rb = b.region?.trim() || UNGROUPED;
        if (ra !== rb) return ra === UNGROUPED ? 1 : rb === UNGROUPED ? -1 : ra.localeCompare(rb);
        return a.name.localeCompare(b.name);
      });
      for (const spot of ordered) {
        const passing = (keptBySpot.get(spot.id) ?? []).filter(passes);
        const match = nearestToDay(passing, date);
        if (!match) {
          none.push(spot);
          continue;
        }
        let thumbUrl: string | null = null;
        try {
          const blob = await loadCropBlob(spot.id, match.item.id);
          if (blob) {
            thumbUrl = URL.createObjectURL(blob);
            urls.push(thumbUrl);
          }
        } catch {
          /* image may not be cached yet */
        }
        const mark = (await loadMarks(spot.id))[match.item.id];
        const fit = await loadTideFit(spot.id);
        found.push({
          spot,
          item: match.item,
          offsetDays: match.offsetDays,
          thumbUrl,
          starred: !!mark?.star,
          note: mark?.note,
          tideText: fit ? describeTide(tideContext(fit, Date.parse(match.item.datetime))) : undefined,
        });
      }
      if (alive) {
        setMatches(found);
        setMisses(none);
        setViewIdx(0);
      }
    })();
    return () => {
      alive = false;
      for (const u of urls) URL.revokeObjectURL(u);
    };
  }, [keptBySpot, spots, date, passes]);

  const current = matches?.[Math.min(viewIdx, (matches?.length ?? 1) - 1)] ?? null;
  const go = (delta: number) => {
    if (!matches || matches.length === 0) return;
    setViewIdx((i) => (i + delta + matches.length) % matches.length);
  };

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement) return;
      if (ev.key === 'ArrowLeft') go(-1);
      else if (ev.key === 'ArrowRight') go(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matches]);

  const spotTotal = Math.max(1, spots.length);
  const c = current?.item.cond;
  const q =
    c?.wind && current && current.spot.goodWindDir !== undefined
      ? windQuality(c.wind.direction, current.spot.goodWindDir, current.spot.goodWindWidth)
      : null;
  const energy = condEnergy(c);

  return (
    <div className="page">
      <header className="spot-header">
        <button className="icon-btn" aria-label="Back" onClick={() => navigate('/')}>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M15 5l-7 7 7 7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <div className="spot-header__title">
          <span className="spot-header__name">Same day, every spot</span>
          <span className="spot-header__coords">where was the call?</span>
        </div>
      </header>

      <div className="day-filters">
        <label>
          <span>Swell ≥</span>
          <select
            value={minSwell ?? ''}
            onChange={(e) => setMinSwell(e.target.value === '' ? null : Number(e.target.value))}
          >
            <option value="">any</option>
            <option value="1">1 m</option>
            <option value="1.5">1.5 m</option>
            <option value="2">2 m</option>
            <option value="3">3 m</option>
          </select>
        </label>
        <div className="filters__tide-chips">
          {TIDE_BAND_OPTIONS.map(([band, label]) => (
            <button
              key={band}
              className={`tide-chip${tideBands.includes(band) ? ' is-active' : ''}`}
              onClick={() =>
                setTideBands(tideBands.includes(band) ? tideBands.filter((b) => b !== band) : [...tideBands, band])
              }
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="cal">
        <div className="cal__head">
          <button className="ctl" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}>
            ◀
          </button>
          <span className="cal__title">{fmtMonth(month)}</span>
          <button className="ctl" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}>
            ▶
          </button>
        </div>
        <div className="cal__grid">
          {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
            <span key={i} className="cal__dow">
              {d}
            </span>
          ))}
          {Array.from({ length: grid.leadingBlanks }, (_, i) => (
            <span key={`b${i}`} />
          ))}
          {grid.days.map((iso) => {
            const count = dayCounts[iso] ?? 0;
            return (
              <button
                key={iso}
                className={`cal__day${iso === date ? ' is-selected' : ''}${count > 0 ? ' has-images' : ''}`}
                style={count > 0 ? { background: `rgb(15 111 182 / ${0.12 + 0.45 * Math.min(1, count / spotTotal)})` } : undefined}
                onClick={() => setDate(iso)}
              >
                <span>{Number(iso.slice(8))}</span>
                {count > 0 && <em>{count}</em>}
              </button>
            );
          })}
        </div>
      </div>

      {!matches ? (
        <div className="fc__loading">Checking every spot…</div>
      ) : matches.length === 0 ? (
        <div className="sat__empty">
          No spot has a matching image near {fmtDay(date)} — the tinted calendar days are where the images are.
        </div>
      ) : (
        current && (
          <>
            <div className="day-selected">
              {fmtDay(date)} · {viewIdx + 1}/{matches.length}
            </div>

            <div
              className="dayview"
              onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
              onTouchEnd={(e) => {
                if (touchX.current === null) return;
                const dx = e.changedTouches[0].clientX - touchX.current;
                touchX.current = null;
                if (dx > 44) go(-1);
                else if (dx < -44) go(1);
              }}
            >
              <div className="dayview__media" style={{ transform: `scale(${zoom})` }}>
                {current.thumbUrl ? (
                  <EnhancedImage className="dayview__img" url={current.thumbUrl} enhance={enhance} />
                ) : (
                  <div className="dayview__img dayview__ph">image not cached yet — open the spot once</div>
                )}
              </div>
              <button
                className="sat__chip sat__chip--zoom"
                onClick={toggleZoom}
                title={zoom === 2 ? 'View 2.56 km across — tap for 5.12 km' : 'View 5.12 km across — tap for 2.56 km'}
              >
                {zoom}×
              </button>
              <button
                className={`sat__chip sat__chip--enhance${enhance ? ' is-on' : ''}`}
                onClick={toggleEnhance}
                title="Clarity: local contrast + sharpening. Real pixels only — no AI, no invented detail."
              >
                ✨
              </button>
              <div className="sat__chip sat__chip--date">
                {current.starred && <span className="dayview__star">★</span>}
                {current.spot.name}
                {current.spot.region && <span className="dayview__region"> · {current.spot.region}</span>}
              </div>
              {current.offsetDays !== 0 && (
                <div className="sat__chip dayview__offset">
                  {current.offsetDays > 0 ? '+' : ''}
                  {current.offsetDays}d
                </div>
              )}
              {matches.length > 1 && (
                <>
                  <button className="dayview__nav dayview__nav--prev" aria-label="Previous spot" onClick={() => go(-1)}>
                    ‹
                  </button>
                  <button className="dayview__nav dayview__nav--next" aria-label="Next spot" onClick={() => go(1)}>
                    ›
                  </button>
                </>
              )}
            </div>

            <div className="dayview__cond">
              {c?.primary ? (
                <span className="dayview__swell">
                  <b>{c.primary.height.toFixed(1)}m</b> ·{' '}
                  <b style={{ color: periodColor(c.peakPeriod ?? c.primary.period) }}>
                    {Math.round(c.peakPeriod ?? c.primary.period)}s
                  </b>{' '}
                  {degToCompass(c.primary.direction)} {Math.round(c.primary.direction)}°
                </span>
              ) : (
                <span className="dayview__swell">–</span>
              )}
              <span className="fc__meta">
                {c?.wind && (
                  <span>
                    {q && <span className={`qdot qdot--${q}`} />}
                    {degToCompass(c.wind.direction)} {formatWindMs(c.wind.speed, 0)}
                  </span>
                )}
                {energy !== null && <span>{Math.round(energy)} kW/m</span>}
                {c?.tide && (
                  <span>
                    tide {c.tide.estimated ? '~' : ''}
                    {c.tide.level.toFixed(1)}m{current.tideText ? ` · ${current.tideText}` : ''}
                  </span>
                )}
              </span>
              <button
                className="link"
                onClick={() => navigate(`/spot/${current.spot.id}`, { state: { focusItemId: current.item.id } })}
              >
                open full spot →
              </button>
              {current.note && <div className="dayview__note">✎ {current.note}</div>}
            </div>

            <div className="dayview__strip" style={{ gridTemplateColumns: `repeat(${matches.length}, minmax(64px, 1fr))` }}>
              {matches.map((m, i) => (
                <button
                  key={m.spot.id}
                  className={`strip__tile${i === viewIdx ? ' is-active' : ''}`}
                  onClick={() => setViewIdx(i)}
                >
                  {m.thumbUrl ? <img src={m.thumbUrl} alt="" /> : <div className="strip__ph" />}
                  <span className="strip__date">{m.spot.name}</span>
                </button>
              ))}
            </div>

            {misses.length > 0 && (
              <p className="fc__note">
                No matching image: {misses.map((s) => s.name).join(', ')}
              </p>
            )}
          </>
        )
      )}
    </div>
  );
}
