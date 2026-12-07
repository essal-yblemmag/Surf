import { useEffect, useState } from 'react';
import type { SatItem, Spot } from '../lib/types';
import { fetchForecast, type ForecastDay } from '../lib/forecastClient';
import { findAnalogs, type Analog } from '../lib/analog';
import { loadImagery, loadOffshorePoint, loadTideFit, loadCropBlob, loadMarks } from '../lib/storage';
import { condEnergy } from '../lib/sorting';
import { degToCompass, formatWindMs, windQuality, type WindQuality } from '../lib/geo';
import { periodColor } from '../lib/colors';
import { buildRecipe, recipeAsConditions, type Recipe } from '../lib/recipe';
import { analogDistance } from '../lib/analog';

interface DayRow {
  day: ForecastDay;
  analog: Analog | null;
  thumbUrl: string | null;
  /** 0–100 fit to the spot's starred-day recipe (null without a recipe). */
  recipeFit: number | null;
}

function recipeFitPct(recipe: Recipe | null, cond: ForecastDay['cond']): number | null {
  if (!recipe) return null;
  const d = analogDistance(recipeAsConditions(recipe), cond);
  return d === null ? null : Math.max(0, Math.round(100 * (1 - d / 4)));
}

function QualityDot({ q }: { q: WindQuality }) {
  return <span className={`qdot qdot--${q}`} title={`${q} wind`} />;
}

function fmtDay(date: string): string {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(`${date}T12:00:00Z`),
  );
}

export function ForecastPanel({ spot, onJump }: { spot: Spot; onJump: (itemId: string) => void }) {
  const [rows, setRows] = useState<DayRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const urls: string[] = [];
    (async () => {
      try {
        const [offshore, tideFit, imagery] = await Promise.all([
          loadOffshorePoint(spot.id),
          loadTideFit(spot.id),
          loadImagery(spot.id),
        ]);
        const days = await fetchForecast(spot, offshore ?? { lat: spot.lat, lon: spot.lon }, tideFit ?? null);
        const keptItems: SatItem[] = (imagery?.items ?? []).filter((i) => i.screen?.verdict === 'keep' && i.cond);
        const marks = await loadMarks(spot.id);
        const recipe = buildRecipe(keptItems.filter((i) => marks[i.id]?.star));
        const built: DayRow[] = [];
        for (const day of days) {
          const analog = findAnalogs(day.cond, keptItems, 1)[0] ?? null;
          const recipeFit = recipeFitPct(recipe, day.cond);
          let thumbUrl: string | null = null;
          if (analog) {
            try {
              const blob = await loadCropBlob(spot.id, analog.item.id);
              if (blob) {
                thumbUrl = URL.createObjectURL(blob);
                urls.push(thumbUrl);
              }
            } catch {
              /* thumbnail optional */
            }
          }
          built.push({ day, analog, thumbUrl, recipeFit });
        }
        if (alive) setRows(built);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'forecast failed');
      }
    })();
    return () => {
      alive = false;
      for (const u of urls) URL.revokeObjectURL(u);
    };
  }, [spot.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) {
    return <div className="sat__error"><span>⚠ Forecast unavailable: {error}</span></div>;
  }
  if (!rows) {
    return <div className="fc__loading">Loading forecast…</div>;
  }

  return (
    <div className="fc">
      {rows.map(({ day, analog, thumbUrl, recipeFit }) => {
        const c = day.cond;
        const p = c.primary;
        const energy = condEnergy(c);
        const q =
          c.wind && spot.goodWindDir !== undefined
            ? windQuality(c.wind.direction, spot.goodWindDir, spot.goodWindWidth)
            : null;
        return (
          <div key={day.date} className="fc__day">
            <div className="fc__info">
              <div className="fc__date">
                {fmtDay(day.date)}
                <span className="fc__hour">{day.bestHourIso.slice(11, 16)} UTC</span>
              </div>
              {p ? (
                <div className="fc__swell">
                  <b>{p.height.toFixed(1)}</b>m ·{' '}
                  <b style={{ color: periodColor(c.peakPeriod ?? p.period) }}>{Math.round(c.peakPeriod ?? p.period)}s</b>{' '}
                  <span className="fc__dir">
                    {degToCompass(p.direction)} {Math.round(p.direction)}°
                  </span>
                </div>
              ) : (
                <div className="fc__swell">–</div>
              )}
              <div className="fc__meta">
                {c.wind && (
                  <span>
                    {q && <QualityDot q={q} />}
                    {degToCompass(c.wind.direction)} {formatWindMs(c.wind.speed, 0)}
                  </span>
                )}
                {energy !== null && <span>{Math.round(energy)} kW/m</span>}
                {recipeFit !== null && (
                  <span className={`recipe-fit${recipeFit >= 70 ? ' is-good' : ''}`} title="Fit to your starred-day recipe">
                    recipe {recipeFit}%
                  </span>
                )}
                {c.tide && (
                  <span>
                    tide {c.tide.estimated ? '~' : ''}
                    {c.tide.level.toFixed(1)}m
                  </span>
                )}
              </div>
            </div>
            {analog ? (
              <button className="fc__analog" onClick={() => onJump(analog.item.id)} title="Open this day in the timeline">
                {thumbUrl ? <img src={thumbUrl} alt="" /> : <div className="fc__analog-ph" />}
                <div className="fc__analog-label">
                  <span>Looks like</span>
                  <b>
                    {new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
                      new Date(analog.item.datetime),
                    )}
                  </b>
                  <em>{analog.similarity}% match</em>
                </div>
              </button>
            ) : (
              <div className="fc__analog fc__analog--none">no match yet</div>
            )}
          </div>
        );
      })}
      <p className="fc__note">
        Each day shows its most energetic hour. "Looks like" finds the archived image whose swell (height, period,
        direction, energy) most resembles the forecast — tap it to see how the spot actually broke.
      </p>
    </div>
  );
}
