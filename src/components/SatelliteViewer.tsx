import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { SatItem, SortMode, Spot, TideFit } from '../lib/types';
import {
  ensurePipeline, getPipelineSnapshot, subscribePipeline, addUserPhoto, removeUserPhoto,
} from '../lib/spotPipeline';
import { AddPhotoSheet, type NewPhoto } from './AddPhotoSheet';
import { newUserItem, squareBlob, type Framing } from '../lib/userPhotos';
import {
  fetchSurflineSwells, getSurflineToken, SurflineError, surflineUnavailable, hasSurflineData,
  SURFLINE_ARCHIVE_START_MS,
} from '../lib/surfline';
import { setItemSurfline } from '../lib/spotPipeline';
import { readVisualCrop, cacheCrop } from '../lib/cogReader';
import { loadCropBlob, saveCropBlob, loadMarks, saveMark, loadTideFit } from '../lib/storage';
import type { ImageMark } from '../lib/types';
import { NoteSheet } from './NoteSheet';
import { TideCurve } from './TideCurve';
import { useSpots } from '../lib/spotStore';
import { setSeenCount } from '../lib/seen';
import { circularMean, formatCaptureUtc, windQuality } from '../lib/geo';
import { sortItems, endLabels } from '../lib/sorting';
import {
  applyFilters, filtersActive, NO_FILTERS, TIDE_BAND_OPTIONS, WIND_MAX_OPTIONS, CALM_OPTIONS, type Filters,
} from '../lib/filtering';
import { enhanceDrawable, readEnhancePref, writeEnhancePref } from '../lib/enhance';
import { WindCircle } from './WindCircle';
import { Filmstrip } from './Filmstrip';
import { ConditionCards, type SwellSource } from './ConditionCards';
import { CompassOverlay } from './CompassOverlay';
import { TimelineScrubber } from './TimelineScrubber';

// ---- crop image loading (memory LRU + IDB blob + network) -----------------

type Drawable = HTMLCanvasElement | ImageBitmap;
const memCache = new Map<string, Drawable>();
const MEM_MAX = 20;

function memSet(id: string, img: Drawable): void {
  memCache.delete(id);
  memCache.set(id, img);
  if (memCache.size > MEM_MAX) {
    const oldest = memCache.keys().next().value as string;
    memCache.delete(oldest);
  }
}


function useCogImage(item: SatItem | null, spot: Spot, reload = 0) {
  const [img, setImg] = useState<Drawable | null>(null);
  const [coarse, setCoarse] = useState<HTMLCanvasElement | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    const my = ++seqRef.current; // geotiff.js has no abort — stale results are dropped
    if (!item) {
      setImg(null);
      setCoarse(null);
      setLoading(false);
      setError(null);
      return;
    }
    const memKey = `${spot.id}:${item.id}`; // nearby spots share scene ids — never share crops
    const cached = memCache.get(memKey);
    if (cached) {
      setImg(cached);
      setCoarse(null);
      setLoading(false);
      setError(null);
      return;
    }
    setImg(null);
    setCoarse(null);
    setError(null);
    setLoading(true);
    (async () => {
      try {
        const blob = await loadCropBlob(spot.id, item.id);
        if (seqRef.current !== my) return;
        if (blob) {
          const bmp = await createImageBitmap(blob);
          if (seqRef.current !== my) return;
          memSet(memKey, bmp);
          setImg(bmp);
          setLoading(false);
          return;
        }
      } catch {
        /* cache miss path continues to network */
      }
      if (item.source === 'user') {
        if (seqRef.current !== my) return;
        setError('photo missing from storage');
        setLoading(false);
        return;
      }
      try {
        const canvas = await readVisualCrop(item, spot, 512, (c) => {
          if (seqRef.current === my) setCoarse(c);
        });
        if (seqRef.current !== my) return;
        memSet(memKey, canvas);
        setImg(canvas);
        setLoading(false);
        canvas.toBlob((b) => b && void saveCropBlob(spot.id, item.id, b), 'image/webp', 0.85);
      } catch (e) {
        if (seqRef.current !== my) return;
        setError(e instanceof Error ? e.message : 'image failed');
        setLoading(false);
      }
    })();
  }, [item?.id, spot.id, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  return { img, coarse, loading, error };
}

function DisplayCanvas({ source, enhance }: { source: Drawable; enhance: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.width = source.width;
    canvas.height = source.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(enhance ? enhanceDrawable(source) : source, 0, 0);
  }, [source, enhance]);
  return <canvas ref={ref} className="sat__canvas" />;
}

// ---- viewer ----------------------------------------------------------------

const AUTOPLAY_DWELL_MS = 1300;

interface ViewerProps {
  spot: Spot;
  /** Set by the Forecast tab's "Looks like" jump — select this image. */
  focusItemId?: string | null;
  onFocusHandled?: () => void;
}

export function SatelliteViewer({ spot, focusItemId, onFocusHandled }: ViewerProps) {
  const { state, items } = useSyncExternalStore(
    useCallback((cb: () => void) => subscribePipeline(spot.id, cb), [spot.id]),
    useCallback(() => getPipelineSnapshot(spot.id), [spot.id]),
  );

  useEffect(() => {
    void ensurePipeline(spot);
  }, [spot.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const kept = useMemo(() => items.filter((i) => i.screen?.verdict === 'keep'), [items]);
  // Energy by default: the biggest, cleanest days first is what you open a
  // spot to see. (Date still wins when jumping to a specific image.)
  const [sortMode, setSortMode] = useState<SortMode>('energy');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [showFilters, setShowFilters] = useState(false);

  // Stars & notes — the user's guidebook for this spot (needed by the filter).
  const [marks, setMarks] = useState<Record<string, ImageMark>>({});
  const [noteOpen, setNoteOpen] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);

  // ---- Surfline partitions for the user's photos (one request per photo-day) ----
  const [slBusy, setSlBusy] = useState<{ done: number; total: number } | null>(null);
  // Which source drives the big swell numbers and the compass arrows on photos that have both.
  const [swellSource, setSwellSource] = useState<SwellSource>(() => {
    try {
      return localStorage.getItem('sv.swellsrc') === 'model' ? 'model' : 'surfline';
    } catch {
      return 'surfline';
    }
  });
  const pickSwellSource = (s: SwellSource) => {
    setSwellSource(s);
    try {
      localStorage.setItem('sv.swellsrc', s);
    } catch {
      /* per-viewer convenience */
    }
  };
  const [slMsg, setSlMsg] = useState<string | null>(null);
  const surflineReady = !!getSurflineToken() && !!spot.surflineSpotId;
  const fetchSurflineFor = async (targets: SatItem[]) => {
    if (!spot.surflineSpotId || targets.length === 0) return;
    setSlBusy({ done: 0, total: targets.length });
    setSlMsg(null);
    const byDay = new Map<string, Promise<import('../lib/surfline').SurflineSwells>>();
    let done = 0;
    let added = 0;
    let skipped = 0;
    try {
      for (const it of targets) {
        if (Date.parse(it.datetime) < SURFLINE_ARCHIVE_START_MS) {
          // No request: the archive simply doesn't go back that far.
          await setItemSurfline(spot, it.id, surflineUnavailable('before Surfline archive (2010)'));
          skipped++;
          done++;
          setSlBusy({ done, total: targets.length });
          continue;
        }
        const day = it.datetime.slice(0, 13); // same spot-hour → one request
        let p = byDay.get(day);
        let requested = false;
        if (!p) {
          p = fetchSurflineSwells(spot.surflineSpotId, it.datetime);
          byDay.set(day, p);
          requested = true;
        }
        try {
          await setItemSurfline(spot, it.id, await p);
          added++;
        } catch (e) {
          if (e instanceof SurflineError && (e.kind === 'blocked' || e.kind === 'auth')) throw e;
          // Surfline has nothing for that hour: remember so it isn't asked again.
          await setItemSurfline(spot, it.id, surflineUnavailable(e instanceof Error ? e.message : 'no data'));
          skipped++;
        }
        done++;
        setSlBusy({ done, total: targets.length });
        if (requested && done < targets.length) await new Promise((r) => setTimeout(r, 1500)); // stay far under Surfline's burst limit
      }
      setSlMsg(
        `Surfline swell added to ${added} photo${added === 1 ? '' : 's'}` +
          (skipped ? ` · ${skipped} not covered (before 2010 or no record)` : ''),
      );
    } catch (e) {
      setSlMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setSlBusy(null);
    }
  };
  // Re-attaching the picture to an existing photo entry whose image was lost.
  const [replaceFor, setReplaceFor] = useState<SatItem | null>(null);
  const [imgReload, setImgReload] = useState(0);
  // The most recently added photo, shown as a ghost while framing the next
  // one so a series of Google Earth grabs shares one centre and scale.
  const [photoRef, setPhotoRef] = useState<string | null>(null);
  const framingKey = `sv.framing.${spot.id}`;
  const lastFraming = useMemo((): Framing | undefined => {
    try {
      const raw = localStorage.getItem(framingKey);
      return raw ? (JSON.parse(raw) as Framing) : undefined;
    } catch {
      return undefined;
    }
  }, [framingKey, photoOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!photoOpen) return;
    const newest = items
      .filter((i) => i.source === 'user')
      .sort((a, b) => b.id.localeCompare(a.id))[0]; // ids embed a base-36 creation time
    if (!newest) {
      setPhotoRef(null);
      return;
    }
    let url: string | null = null;
    let cancelled = false;
    void loadCropBlob(spot.id, newest.id).then((b) => {
      if (cancelled || !b) return;
      url = URL.createObjectURL(b);
      setPhotoRef(url);
    });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
      setPhotoRef(null);
    };
  }, [photoOpen, items, spot.id]);

  const savePhoto = async (p: NewPhoto) => {
    setPhotoBusy(true);
    try {
      const blob = await squareBlob(p.file, p.framing);
      if (replaceFor) {
        await saveCropBlob(spot.id, replaceFor.id, blob);
        memCache.delete(`${spot.id}:${replaceFor.id}`);
        setImgReload((n) => n + 1);
        setReplaceFor(null);
        setPhotoOpen(false);
        return;
      }
      const item = newUserItem(p.datetimeIso, p.label);
      await addUserPhoto(spot, item, blob);
      try {
        localStorage.setItem(framingKey, JSON.stringify(p.framing));
      } catch {
        /* per-viewer convenience only */
      }
      if (p.note.trim()) setMarks(await saveMark(spot.id, item.id, { note: p.note }));
      if (surflineReady) void fetchSurflineFor([item]);
      // Jump to it: date order, no filters.
      focusTarget.current = item.id;
      setFilters(NO_FILTERS);
      setSortMode('date');
      if (p.last) setPhotoOpen(false);
    } finally {
      setPhotoBusy(false);
    }
  };
  useEffect(() => {
    void loadMarks(spot.id).then(setMarks);
  }, [spot.id]);
  const starredIds = useMemo(() => new Set(Object.keys(marks).filter((id) => marks[id].star)), [marks]);

  // Tide curve needs the spot's harmonic fit (exists once conditions ran).
  const [tideFit, setTideFit] = useState<TideFit | null>(null);
  useEffect(() => {
    void loadTideFit(spot.id).then((f) => setTideFit(f ?? null));
  }, [spot.id, state.status]);

  // Cover image override + "new since last visit" bookkeeping.
  const { updateSpot } = useSpots();
  useEffect(() => {
    if (state.status === 'done') setSeenCount(spot.id, kept.length);
  }, [state.status, kept.length, spot.id]);

  const filtered = useMemo(() => applyFilters(kept, filters, starredIds), [kept, filters, starredIds]);
  const sorted = useMemo(() => sortItems(filtered, sortMode), [filtered, sortMode]);

  // Sentinel-2 is natively 10 m/px; "zooming" shows a smaller area of the
  // same 512px read (2× = 2.56 km across, ~5 m/px display scale, upscaled).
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

  // Clarity enhancement (CLAHE + sharpen) — display-time only, no AI.
  const [enhance, setEnhance] = useState(readEnhancePref);
  const toggleEnhance = () => {
    setEnhance((e) => {
      writeEnhancePref(!e);
      return !e;
    });
  };


  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const currentIdRef = useRef<string | null>(null);

  // Keep the selected image selected across re-sorts and streamed-in items.
  useEffect(() => {
    const id = currentIdRef.current;
    if (!id) return;
    const at = sorted.findIndex((i) => i.id === id);
    if (at >= 0 && at !== index) setIndex(at);
    else if (index >= sorted.length) setIndex(Math.max(0, sorted.length - 1));
  }, [sorted]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Looks like" jump from the forecast: clear filters, date order, select.
  const focusTarget = useRef<string | null>(null);
  useEffect(() => {
    if (!focusItemId) return;
    focusTarget.current = focusItemId;
    setFilters(NO_FILTERS);
    setSortMode('date');
    setPlaying(false);
    onFocusHandled?.();
  }, [focusItemId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const target = focusTarget.current;
    if (!target) return;
    const at = sorted.findIndex((i) => i.id === target);
    if (at >= 0) {
      focusTarget.current = null;
      currentIdRef.current = target;
      setIndex(at);
    }
  }, [sorted]);

  const current: SatItem | null = sorted[Math.min(index, sorted.length - 1)] ?? null;
  const hasNote = !!(current && marks[current.id]?.note);
  const markActions = current ? (
    <div className="markacts">
      <button
        className={`markacts__btn${starredIds.has(current.id) ? ' is-on' : ''}`}
        onClick={() => {
          const id = current.id;
          void saveMark(spot.id, id, { star: !starredIds.has(id) }).then(setMarks);
        }}
        title="Mark this as a firing day"
        aria-label="Star this image"
      >
        ★
      </button>
      <button
        className={`markacts__btn${spot.coverItemId === current.id ? ' is-on' : ''}`}
        onClick={() => void updateSpot(spot.id, { coverItemId: spot.coverItemId === current.id ? undefined : current.id })}
        title={spot.coverItemId === current.id ? 'Cover image on Home — tap to unset' : 'Use as the cover image on Home'}
        aria-label="Use as cover image"
      >
        📌
      </button>
      <button
        className={`markacts__btn${hasNote ? ' has-note' : ''}`}
        onClick={() => setNoteOpen(true)}
        title={hasNote ? marks[current.id].note : 'Add a note'}
        aria-label="Add a note"
      >
        ✎
      </button>
      {current.source === 'user' && (
        <button
          className="markacts__btn"
          title="Remove this photo"
          aria-label="Remove this photo"
          onClick={() => {
            if (window.confirm('Remove this photo from the timeline?')) void removeUserPhoto(spot, current.id);
          }}
        >
          🗑
        </button>
      )}
    </div>
  ) : null;

  const currentSurfline = hasSurflineData(current?.surfline) ? current!.surfline! : null;
  const shownSurfline = swellSource === 'surfline' ? currentSurfline : null;
  currentIdRef.current = current?.id ?? null;

  const { img, coarse, loading, error } = useCogImage(current, spot, imgReload);

  const goTo = useCallback(
    (i: number, stopPlay = true) => {
      setIndex(Math.max(0, Math.min(i, sorted.length - 1)));
      if (stopPlay) setPlaying(false);
    },
    [sorted.length],
  );

  // Load-gated autoplay: advance only once the current image has resolved.
  useEffect(() => {
    if (!playing || !img || !current) return;
    if (index >= sorted.length - 1) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setIndex((i) => Math.min(i + 1, sorted.length - 1)), AUTOPLAY_DWELL_MS);
    return () => clearTimeout(t);
  }, [playing, img, current?.id, index, sorted.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Look-ahead prefetch: warm the next few (and previous) crops into IDB in
  // the current sort order, so stepping never waits even before the
  // pipeline's full caching stage has finished.
  useEffect(() => {
    if (!img || !current) return;
    for (const off of [1, 2, 3, -1]) {
      const it = sorted[index + off];
      if (it && !memCache.has(`${spot.id}:${it.id}`)) void cacheCrop(it, spot).catch(() => {});
    }
  }, [img, index, sorted, spot, current]);

  // Desktop keys: ← → scrub, space toggles play.
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement) return;
      if (ev.key === 'ArrowLeft') goTo(index - 1);
      else if (ev.key === 'ArrowRight') goTo(index + 1);
      else if (ev.key === ' ') {
        ev.preventDefault();
        setPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goTo, index]);

  const touchX = useRef<number | null>(null);

  const onPickDate = useCallback(
    (isoDate: string) => {
      const t = Date.parse(`${isoDate}T12:00:00Z`);
      let best = 0;
      let bestDiff = Infinity;
      sorted.forEach((it, i) => {
        const d = Math.abs(Date.parse(it.datetime) - t);
        if (d < bestDiff) {
          bestDiff = d;
          best = i;
        }
      });
      goTo(best);
    },
    [sorted, goTo],
  );

  const busy = state.status !== 'done' && state.status !== 'error';
  const progressPct =
    state.status === 'caching'
      ? Math.round((state.cacheDone / Math.max(1, state.cacheTotal)) * 100)
      : state.total === 0
        ? 5
        : Math.round(((state.screened + state.condDone) / (state.total + Math.max(1, state.condTotal))) * 100);

  return (
    <div className="sat">
      {busy && (
        <div className="sat__progress">
          <div className="sat__progress-text">
            {state.status === 'loading' && 'Loading spot data…'}
            {state.status === 'searching' && 'Searching satellite archive…'}
            {(state.status === 'screening' || state.status === 'idle') &&
              `Analyzing ${state.screened}/${state.total} images · ${state.kept} clear at spot`}
            {state.status === 'conditions' && `Computing swell & tide · ${state.condDone}/${state.condTotal}`}
            {state.status === 'caching' &&
              `Caching images for instant scrubbing · ${state.cacheDone}/${state.cacheTotal}`}
          </div>
          <div className="sat__progress-bar">
            <div style={{ width: `${Math.min(100, progressPct)}%` }} />
          </div>
        </div>
      )}
      {state.status === 'error' && (
        <div className="sat__error">
          <span>⚠ {state.error}</span>
          <button className="btn btn--small" onClick={() => void ensurePipeline(spot)}>
            Retry
          </button>
        </div>
      )}

      {current && (
        <div className="cond__pill">
          Swells for <b>{formatCaptureUtc(current.datetime).split(' · ')[0]}</b>
        </div>
      )}
      <ConditionCards
        cond={current?.cond ?? null}
        surfline={currentSurfline}
        source={swellSource}
        onSource={pickSwellSource}
        windQ={
          current?.cond?.wind && spot.goodWindDir !== undefined
            ? windQuality(current.cond.wind.direction, spot.goodWindDir, spot.goodWindWidth)
            : null
        }
      />

      <div
        className="sat__stage"
        onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
        onTouchEnd={(e) => {
          if (touchX.current === null) return;
          const dx = e.changedTouches[0].clientX - touchX.current;
          touchX.current = null;
          if (dx > 44) goTo(index - 1);
          else if (dx < -44) goTo(index + 1);
        }}
      >
        <div className="sat__media" style={{ transform: `scale(${zoom})` }}>
          {img ? (
            <DisplayCanvas source={img} enhance={enhance} />
          ) : coarse ? (
            <DisplayCanvas source={coarse} enhance={false} />
          ) : current?.thumbHref ? (
            <img className="sat__thumb" src={current.thumbHref} alt="" crossOrigin="anonymous" />
          ) : (
            <div className="sat__placeholder" />
          )}
        </div>
        {loading && <div className="sat__spinner" />}
        {error && !loading && current?.source === 'user' ? (
          <div className="sat__imgerror sat__imgerror--photo">
            <span>This photo's picture is missing from storage</span>
            <button
              className="btn btn--small btn--primary"
              onClick={() => {
                setReplaceFor(current);
                setPhotoOpen(true);
              }}
            >
              📷 Attach it again
            </button>
          </div>
        ) : (
          error && !loading && <div className="sat__imgerror">Couldn't load this image — scrub on</div>
        )}
        <CompassOverlay cond={current?.cond ?? null} surfline={shownSurfline} />
        {current && (
          <>
            <div className="sat__chip sat__chip--date">{formatCaptureUtc(current.datetime)}</div>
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
            <div className="sat__chip sat__chip--attr">
              {current.source === 'user' ? (
                <>📷 {current.label ?? 'Your photo'}</>
              ) : (
                <>
                  <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor">
                    <path d="m7 9 4-4 4 4-4 4zM3 13l4-4 4 4-4 4zM11 13l4-4 4 4-4 4zM7 17l4-4 4 4-4 4z" opacity="0.9" />
                  </svg>
                  Sentinel-2
                </>
              )}
            </div>
            {current.screen && current.source !== 'user' && (
              <div className="sat__chip sat__chip--cloud">☁ {Math.round(current.screen.cloudFrac * 100)}%</div>
            )}
          </>
        )}
      </div>

      {/* Star, pin and note ride on the tide line — three icons, no extra row. */}
      {current && tideFit && <TideCurve fit={tideFit} captureIso={current.datetime} actions={markActions} />}
      {current && !tideFit && <div className="markbar">{markActions}</div>}

      <div className="filterbar">
        <button className="filterbar__toggle" onClick={() => setShowFilters((s) => !s)}>
          {showFilters ? '▾' : '▸'} Filters
          {filtersActive(filters) && <em className="filterbar__badge">{sorted.length}/{kept.length}</em>}
        </button>
        {filtersActive(filters) && state.condDone < state.condTotal && (
          <span className="filterbar__computing">
            conditions {state.condDone}/{state.condTotal} computed…
          </span>
        )}
        <button
          className={`tide-chip filterbar__star${filters.starredOnly ? ' is-active' : ''}`}
          onClick={() => setFilters({ ...filters, starredOnly: !filters.starredOnly })}
        >
          ★ starred
        </button>
        {kept.some((i) => i.source === 'user') && (
          <button
            className={`tide-chip filterbar__star${filters.photosOnly ? ' is-active' : ''}`}
            onClick={() => setFilters({ ...filters, photosOnly: !filters.photosOnly })}
            title="Show only your own photos"
          >
            📷 photos
          </button>
        )}
        <button className="tide-chip filterbar__star" onClick={() => setPhotoOpen(true)} title="Attach your own photo with a date">
          ＋📷
        </button>
        {surflineReady && kept.some((i) => i.source === 'user' && !i.surfline) && !slBusy && (
          <button
            className="tide-chip filterbar__star"
            title="Fetch Surfline's swell partitions for your photos that don't have them yet (one request per photo)"
            onClick={() => void fetchSurflineFor(kept.filter((i) => i.source === 'user' && !i.surfline))}
          >
            Surfline ↓ {kept.filter((i) => i.source === 'user' && !i.surfline).length}
          </button>
        )}
        {!surflineReady && kept.some((i) => i.source === 'user') && !slBusy && (
          <span
            className="filterbar__computing"
            title={
              !getSurflineToken()
                ? 'Account page → Surfline → paste the token and press Save'
                : 'Open the ✎ edit sheet (top right) and pick the Surfline spot'
            }
          >
            {!getSurflineToken() ? 'Surfline: save token in Account' : 'Surfline: link spot in ✎'}
          </span>
        )}
        {slBusy && (
          <span className="filterbar__computing">
            Surfline {slBusy.done}/{slBusy.total}…
          </span>
        )}
        {slMsg && !slBusy && (
          <span className="filterbar__computing" title={slMsg}>
            {slMsg.length > 60 ? `${slMsg.slice(0, 60)}…` : slMsg}
          </span>
        )}
        {filtersActive(filters) && (
          <button className="link" onClick={() => setFilters(NO_FILTERS)}>
            reset
          </button>
        )}
      </div>
      {showFilters && (
        <div className="filters">
          <label>
            <span>Swell ≥</span>
            <select
              value={filters.minSwell ?? ''}
              onChange={(e) => setFilters({ ...filters, minSwell: e.target.value === '' ? null : Number(e.target.value) })}
            >
              <option value="">any</option>
              <option value="1">1 m</option>
              <option value="1.5">1.5 m</option>
              <option value="2">2 m</option>
              <option value="3">3 m</option>
            </select>
          </label>
          <label>
            <span>Period ≥</span>
            <select
              value={filters.minPeriod ?? ''}
              onChange={(e) => setFilters({ ...filters, minPeriod: e.target.value === '' ? null : Number(e.target.value) })}
            >
              <option value="">any</option>
              <option value="8">8 s</option>
              <option value="10">10 s</option>
              <option value="12">12 s</option>
              <option value="14">14 s</option>
            </select>
          </label>
          <label>
            <span>Wind ≤</span>
            <select
              value={filters.maxWind ?? ''}
              onChange={(e) => setFilters({ ...filters, maxWind: e.target.value === '' ? null : Number(e.target.value) })}
            >
              <option value="">any</option>
              {WIND_MAX_OPTIONS.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <div className="filters__tide">
            <span>Tide (pick any)</span>
            <div className="filters__tide-chips">
              {TIDE_BAND_OPTIONS.map(([band, label]) => (
                <button
                  key={band}
                  className={`tide-chip${filters.tide.includes(band) ? ' is-active' : ''}`}
                  onClick={() =>
                    setFilters({
                      ...filters,
                      tide: filters.tide.includes(band)
                        ? filters.tide.filter((b) => b !== band)
                        : [...filters.tide, band],
                    })
                  }
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="filters__wind">
            <div className="filters__wind-head">
              <span>Swell direction</span>
              {filters.swellFrom !== null ? (
                <button className="link" onClick={() => setFilters({ ...filters, swellFrom: null, swellTo: null })}>
                  clear
                </button>
              ) : (
                <button
                  className="link"
                  onClick={() => {
                    // Start centred on this spot's typical swell so the sector needs little dragging.
                    const dirs = kept.map((i) => i.cond?.primary?.direction).filter((d): d is number => d !== undefined);
                    const center = Math.round((circularMean(dirs)?.mean ?? 270) / 5) * 5;
                    setFilters({ ...filters, swellFrom: (((center - 45) % 360) + 360) % 360, swellTo: (center + 45) % 360 });
                  }}
                >
                  ＋ add sector
                </button>
              )}
            </div>
            {filters.swellFrom !== null && filters.swellTo !== null && (
              <WindCircle
                from={filters.swellFrom}
                to={filters.swellTo}
                onChange={(swellFrom, swellTo) => setFilters({ ...filters, swellFrom, swellTo })}
                tone="swell"
              />
            )}
          </div>
          <div className="filters__wind">
            <div className="filters__wind-head">
              <span>Wind direction</span>
              {filters.windFrom !== null ? (
                <span className="filters__wind-actions">
                  {spot.goodWindDir !== undefined && (
                    <button
                      className="link"
                      onClick={() => {
                        const w = (spot.goodWindWidth ?? 90) / 2;
                        setFilters({
                          ...filters,
                          windFrom: (((spot.goodWindDir! - w) % 360) + 360) % 360,
                          windTo: (((spot.goodWindDir! + w) % 360) + 360) % 360,
                        });
                      }}
                    >
                      use good window
                    </button>
                  )}
                  <button className="link" onClick={() => setFilters({ ...filters, windFrom: null, windTo: null })}>
                    clear
                  </button>
                </span>
              ) : (
                <button
                  className="link"
                  onClick={() => {
                    const w = (spot.goodWindWidth ?? 90) / 2;
                    const center = spot.goodWindDir ?? 90;
                    setFilters({
                      ...filters,
                      windFrom: (((center - w) % 360) + 360) % 360,
                      windTo: (((center + w) % 360) + 360) % 360,
                    });
                  }}
                >
                  ＋ add sector
                </button>
              )}
            </div>
            {filters.windFrom !== null && filters.windTo !== null && (
              <>
                <WindCircle
                  from={filters.windFrom}
                  to={filters.windTo}
                  onChange={(windFrom, windTo) => setFilters({ ...filters, windFrom, windTo })}
                  goodDir={spot.goodWindDir}
                  goodWidth={spot.goodWindWidth}
                />
                <label className="filters__calm">
                  <span>Direction only matters above</span>
                  <select
                    value={filters.calmBelow ?? ''}
                    onChange={(e) =>
                      setFilters({ ...filters, calmBelow: e.target.value === '' ? null : Number(e.target.value) })
                    }
                  >
                    <option value="">always matters</option>
                    {CALM_OPTIONS.map(([v, label]) => (
                      <option key={v} value={v}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </div>
        </div>
      )}

      {sorted.length === 0 && !busy ? (
        <div className="sat__empty">
          {state.status === 'error'
            ? 'Could not analyze this spot yet.'
            : filtersActive(filters) && kept.length > 0
              ? 'No images match the filters — loosen or reset them.'
              : 'No usable satellite images found for this spot.'}
        </div>
      ) : (
        <TimelineScrubber
          items={sorted}
          index={Math.min(index, sorted.length - 1)}
          onIndex={(i) => goTo(i)}
          playing={playing}
          onTogglePlay={() => setPlaying((p) => !p)}
          sortMode={sortMode}
          onSortMode={setSortMode}
          endLabels={endLabels(sorted, sortMode)}
          onPickDate={onPickDate}
          filmstrip={
            <Filmstrip
              spot={spot}
              items={sorted}
              index={Math.min(index, sorted.length - 1)}
              onSelect={(i) => goTo(i)}
              starredIds={starredIds}
            />
          }
        />
      )}

      {current && (
        <NoteSheet
          open={noteOpen}
          dateLabel={formatCaptureUtc(current.datetime)}
          initial={marks[current.id]?.note ?? ''}
          onSave={(note) => void saveMark(spot.id, current.id, { note }).then(setMarks)}
          onClose={() => setNoteOpen(false)}
        />
      )}
      <AddPhotoSheet
        open={photoOpen}
        lon={spot.lon}
        busy={photoBusy}
        referenceUrl={photoRef}
        initialFraming={lastFraming}
        fixedDate={replaceFor?.datetime}
        onSave={savePhoto}
        onClose={() => {
          setPhotoOpen(false);
          setReplaceFor(null);
        }}
      />
    </div>
  );
}
