import { useEffect, useState } from 'react';
import type { SatItem, Spot } from '../lib/types';
import { getPipelineSnapshot } from '../lib/spotPipeline';
import { loadImagery, loadCropBlob, loadMarks } from '../lib/storage';
import { bestByEnergy, condEnergy } from '../lib/sorting';
import { periodColor } from '../lib/colors';
import { windQuality } from '../lib/geo';
import { getSkyfiKey, skyfiAvailable, searchSkyfiDay, type SkyfiHit } from '../lib/skyfi';
import { buildRecipe, RECIPE_MIN_STARS, type Recipe } from '../lib/recipe';
import { degToCompass, formatWindMs } from '../lib/geo';

function RecipeCard({ recipe, nStars }: { recipe: Recipe | null; nStars: number }) {
  if (!recipe) {
    return (
      <div className="recipe recipe--empty">
        ★ Star {Math.max(0, RECIPE_MIN_STARS - nStars)} more firing day{RECIPE_MIN_STARS - nStars === 1 ? '' : 's'} and
        the app will work out what this spot wants.
      </div>
    );
  }
  return (
    <div className="recipe">
      <div className="recipe__title">
        What this spot wants <span>· from your {recipe.n} starred days</span>
      </div>
      <div className="recipe__grid">
        <div>
          <span>Swell</span>
          <b>
            {recipe.height.median.toFixed(1)}m
            <small>
              {' '}
              ({recipe.height.min.toFixed(1)}–{recipe.height.max.toFixed(1)})
            </small>
          </b>
        </div>
        <div>
          <span>Period</span>
          <b>
            {Math.round(recipe.period.median)}s
            <small>
              {' '}
              ({Math.round(recipe.period.min)}–{Math.round(recipe.period.max)})
            </small>
          </b>
        </div>
        <div>
          <span>Direction</span>
          <b>
            {degToCompass(recipe.direction.mean)} {Math.round(recipe.direction.mean)}°
            <small> {recipe.direction.spread < 0.15 ? 'tight' : recipe.direction.spread < 0.4 ? 'some spread' : 'varied'}</small>
          </b>
        </div>
        <div>
          <span>Tide</span>
          <b>
            {recipe.tide ? (
              <>
                {recipe.tide.median.toFixed(1)}m
                <small>
                  {' '}
                  ({recipe.tide.min.toFixed(1)}–{recipe.tide.max.toFixed(1)})
                </small>
              </>
            ) : (
              '–'
            )}
          </b>
        </div>
        <div>
          <span>Wind</span>
          <b>
            {recipe.windSpeed && recipe.windDir ? (
              <>
                {degToCompass(recipe.windDir.mean)} {formatWindMs(recipe.windSpeed.median, 0)}
                <small> (up to {formatWindMs(recipe.windSpeed.max, 0)})</small>
              </>
            ) : (
              '–'
            )}
          </b>
        </div>
      </div>
    </div>
  );
}

interface Row {
  item: SatItem;
  thumbUrl: string | null;
}

function fmtDate(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' }).format(
    new Date(iso),
  );
}

/** The spot's greatest hits — top 12 by wave energy, tap to open in the timeline. */
export function BestDaysBoard({ spot, onJump }: { spot: Spot; onJump: (itemId: string) => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [starred, setStarred] = useState<Set<string>>(new Set());
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [skyfi, setSkyfi] = useState<Record<string, SkyfiHit[] | 'checking' | 'error'>>({});
  const [skyfiOpen, setSkyfiOpen] = useState<string | null>(null);
  // Needs a key AND a reachable proxy — the hosted app has none unless the
  // user set one up (they don't want SkyFi on the phone), so it hides itself.
  const skyfiKey = skyfiAvailable() ? getSkyfiKey() : '';

  const checkArchive = async () => {
    if (!skyfiKey || !rows) return;
    for (const { item } of rows) {
      const day = item.datetime.slice(0, 10);
      setSkyfi((s) => ({ ...s, [item.id]: 'checking' }));
      try {
        const hits = await searchSkyfiDay(spot, day, skyfiKey);
        setSkyfi((s) => ({ ...s, [item.id]: hits }));
      } catch {
        setSkyfi((s) => ({ ...s, [item.id]: 'error' }));
      }
    }
  };

  useEffect(() => {
    let alive = true;
    const urls: string[] = [];
    (async () => {
      const marks = await loadMarks(spot.id);
      if (alive) setStarred(new Set(Object.keys(marks).filter((id) => marks[id].star)));
      const live = getPipelineSnapshot(spot.id);
      const items = live.items.length ? live.items : ((await loadImagery(spot.id))?.items ?? []);
      const kept = items.filter((i) => i.screen?.verdict === 'keep' && i.cond);
      if (alive) setRecipe(buildRecipe(kept.filter((i) => marks[i.id]?.star)));
      const best = bestByEnergy(kept, 12);
      const built: Row[] = [];
      for (const item of best) {
        let thumbUrl: string | null = null;
        try {
          const blob = await loadCropBlob(spot.id, item.id);
          if (blob) {
            thumbUrl = URL.createObjectURL(blob);
            urls.push(thumbUrl);
          }
        } catch {
          /* thumbnail optional */
        }
        built.push({ item, thumbUrl });
      }
      if (alive) setRows(built);
    })();
    return () => {
      alive = false;
      for (const u of urls) URL.revokeObjectURL(u);
    };
  }, [spot.id]);

  if (!rows) return <div className="fc__loading">Ranking the archive…</div>;
  if (rows.length === 0) {
    return <div className="sat__empty">No analyzed images yet — run the analysis first.</div>;
  }

  const skyfiFor = (itemId: string) => {
    const v = skyfi[itemId];
    return Array.isArray(v) ? v : null;
  };

  return (
    <div className="best">
      <RecipeCard recipe={recipe} nStars={starred.size} />
      {skyfiKey ? (
        <button
          className="btn btn--dark skyfi-check"
          onClick={() => void checkArchive()}
          disabled={Object.values(skyfi).some((v) => v === 'checking')}
        >
          🛰 Check commercial archive for these days
        </button>
      ) : getSkyfiKey() ? null : (
        <p className="fc__note">
          Tip: add your SkyFi API key on the Account page to check whether a commercial satellite photographed these
          days.
        </p>
      )}
      <div className="best__grid">
        {rows.map(({ item, thumbUrl }, rank) => {
          const c = item.cond!;
          const energy = condEnergy(c)!;
          const q =
            c.wind && spot.goodWindDir !== undefined
              ? windQuality(c.wind.direction, spot.goodWindDir, spot.goodWindWidth)
              : null;
          return (
            <button key={item.id} className="best__card" onClick={() => onJump(item.id)}>
              {thumbUrl ? <img src={thumbUrl} alt="" /> : <div className="best__ph" />}
              <span className="best__rank">#{rank + 1}</span>
              {starred.has(item.id) && <span className="best__star">★</span>}
              {q && <span className={`qdot qdot--${q} best__qdot`} />}
              <div className="best__meta">
                {c.primary && (
                  <span className="best__swell">
                    {c.primary.height.toFixed(1)}m ·{' '}
                    <b style={{ color: periodColor(c.peakPeriod ?? c.primary.period) }}>
                      {Math.round(c.peakPeriod ?? c.primary.period)}s
                    </b>
                  </span>
                )}
                <span className="best__sub">
                  {fmtDate(item.datetime)} · {Math.round(energy)} kW/m
                </span>
                {skyfi[item.id] === 'checking' && <span className="best__skyfi">🛰 checking…</span>}
                {skyfi[item.id] === 'error' && <span className="best__skyfi">🛰 check failed</span>}
                {skyfiFor(item.id) &&
                  (skyfiFor(item.id)!.length > 0 ? (
                    <span
                      className="best__skyfi best__skyfi--hit"
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSkyfiOpen(skyfiOpen === item.id ? null : item.id);
                      }}
                    >
                      🛰 {skyfiFor(item.id)![0].gsdCm}cm · {skyfiFor(item.id)![0].cloudPct}%☁
                    </span>
                  ) : (
                    <span className="best__skyfi">🛰 none</span>
                  ))}
              </div>
            </button>
          );
        })}
      </div>

      {skyfiOpen && skyfiFor(skyfiOpen) && (
        <div className="skyfi-panel">
          {skyfiFor(skyfiOpen)!.map((h) => (
            <div key={h.archiveId} className="skyfi-hit">
              {h.thumbUrl && <img src={h.thumbUrl} alt="" />}
              <div className="skyfi-hit__body">
                <b>
                  {h.gsdCm} cm · {h.cloudPct}% cloud
                </b>
                <span>
                  {h.provider} · {new Date(h.timestamp).toISOString().slice(0, 16).replace('T', ' ')} UTC
                </span>
                <span>
                  ${h.priceKm2}/km² · min {h.minKm2} km²
                </span>
              </div>
            </div>
          ))}
          <p className="fc__note">
            The strip thumbnail is coarse — judge the day with OUR Sentinel image (same day, tap the card), then buy on{' '}
            <a className="link" href="https://app.skyfi.com" target="_blank" rel="noreferrer">
              app.skyfi.com
            </a>
            .
          </p>
        </div>
      )}

      <p className="fc__note">Ranked by total wave power (H²·T over every swell train). Tap a day to open it in the timeline.</p>
    </div>
  );
}
