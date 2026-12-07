import type { ImageConditions, SwellTrain } from '../lib/types';
import type { SurflineSwells } from '../lib/surfline';
import { periodColor } from '../lib/colors';
import { degToCompass, formatWindMs, type WindQuality } from '../lib/geo';

function DirArrow({ deg, size = 14, color = 'var(--muted)' }: { deg: number; size?: number; color?: string }) {
  // Arrow points the direction the swell/wind TRAVELS (meteorological deg = coming from).
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} style={{ transform: `rotate(${(deg + 180) % 360}deg)` }}>
      <path d="M12 3 L17 13 L12 10.5 L7 13 Z" fill={color} />
    </svg>
  );
}

function TrainCard({
  label, train, peakPeriod, surfline, other, otherLabel, otherPeriod,
}: {
  label: string;
  train: SwellTrain | null;
  peakPeriod?: number | null;
  /** This card shows a Surfline partition. */
  surfline?: boolean;
  /** The same partition from the other source (model ↔ Surfline), shown as a second line. */
  other?: SwellTrain | null;
  otherLabel?: string;
  otherPeriod?: number | null;
}) {
  // Primary card shows the ERA5 PEAK period (what Surfline shows) when we
  // have it; the model's mean period stays visible underneath.
  const shown = train ? (peakPeriod ?? train.period) : null;
  const color = shown !== null ? periodColor(shown) : undefined;
  const otherShown = other ? (otherPeriod ?? other.period) : null;
  return (
    <div className={`train-card${surfline ? ' train-card--surfline' : ''}`}>
      <div className="train-card__label">
        {label}
        {surfline ? (
          <span className="train-card__tag train-card__tag--surfline">SURFLINE</span>
        ) : (
          train?.combinedFromEra5 && <span className="train-card__tag">ERA5</span>
        )}
      </div>
      {train ? (
        <>
          <div className="train-card__value">
            <b>{train.height.toFixed(1)}</b>
            <small>m</small>
            <span className="train-card__dot">·</span>
            <b style={{ color }}>{Math.round(shown!)}</b>
            <small style={{ color }}>s</small>
          </div>
          {peakPeriod != null && !train.combinedFromEra5 && (
            <div className="train-card__meanp" title="Peak period from ERA5 (as Surfline shows); the wave model's mean period is shorter">
              peak · mean {Math.round(train.period)}s
            </div>
          )}
          <div className="train-card__dir">
            <DirArrow deg={train.direction} />
            <span>
              {degToCompass(train.direction)} {Math.round(train.direction)}°
            </span>
          </div>
        </>
      ) : (
        <div className="train-card__empty">–</div>
      )}
      {otherLabel && (
        <div className="train-card__other" title={`The same hour from ${otherLabel}`}>
          <span className={`train-card__tag${otherLabel === 'Surfline' ? ' train-card__tag--surfline' : ''}`}>
            {otherLabel.toUpperCase()}
          </span>
          {other ? (
            <span>
              <b>{other.height.toFixed(1)}</b>m ·{' '}
              <b style={{ color: periodColor(otherShown!) }}>{Math.round(otherShown!)}</b>s · {degToCompass(other.direction)}{' '}
              {Math.round(other.direction)}°
            </span>
          ) : (
            <span>–</span>
          )}
        </div>
      )}
    </div>
  );
}

export type SwellSource = 'surfline' | 'model';

export function ConditionCards({
  cond, windQ, surfline, source = 'surfline', onSource,
}: {
  cond: ImageConditions | null;
  windQ?: WindQuality | null;
  /** Surfline's partitions for this hour (user photos) — enables the source switch. */
  surfline?: SurflineSwells | null;
  /** Which source the big numbers (and the compass arrows) come from. */
  source?: SwellSource;
  onSource?: (s: SwellSource) => void;
}) {
  const sl = surfline?.trains ?? null;
  const showSl = !!sl && source === 'surfline';
  const model: (SwellTrain | null)[] = [cond?.primary ?? null, cond?.secondary ?? null, cond?.tertiary ?? null];
  const labels = ['Primary', 'Secondary', 'Tertiary'];
  return (
    <div className="cond">
      {sl && (
        <div className="cond__source">
          <span className="cond__key">Swell from:</span>
          <button className={`cond__src-btn${showSl ? ' is-on' : ''}`} onClick={() => onSource?.('surfline')}>
            Surfline
          </button>
          <button className={`cond__src-btn${!showSl ? ' is-on' : ''}`} onClick={() => onSource?.('model')}>
            ERA5 / model
          </button>
        </div>
      )}
      <div className="cond__grid">
        {labels.map((label, i) =>
          showSl ? (
            <TrainCard key={label} label={label} train={sl![i] ?? null} surfline other={model[i]} otherLabel="Model" otherPeriod={i === 0 ? cond?.peakPeriod : undefined} />
          ) : (
            <TrainCard
              key={label}
              label={label}
              train={model[i]}
              peakPeriod={i === 0 ? (cond?.peakPeriod ?? null) : undefined}
              other={sl ? (sl[i] ?? null) : undefined}
              otherLabel={sl ? 'Surfline' : undefined}
            />
          ),
        )}
      </div>
      <div className="cond__row">
        <div className="cond__stat">
          <span className="cond__key">Wind:</span>
          {cond?.wind ? (
            <>
              <b>
                {degToCompass(cond.wind.direction)} {formatWindMs(cond.wind.speed)}
              </b>
              <DirArrow deg={cond.wind.direction} color="var(--text)" />
              {windQ && <span className={`qbadge qbadge--${windQ}`}>{windQ}</span>}
              <span
                className="src-tag"
                title={
                  cond.wind.source === 'hires'
                    ? 'Wind from the Met Office 2 km archived forecast model (best available for this coast)'
                    : 'Wind from ERA5 reanalysis (~30 km grid) — before 2022 or where no fine model exists'
                }
              >
                {cond.wind.source === 'hires' ? 'MetO' : 'ERA5'}
              </span>
            </>
          ) : (
            <b>–</b>
          )}
        </div>
        <div className="cond__stat" title="Locally wind-generated waves — not part of the swell trains above">
          <span className="cond__key">Wind sea:</span>
          {cond?.windSea ? (
            <b>
              {cond.windSea.height.toFixed(1)} m ·{' '}
              <span style={{ color: periodColor(cond.windSea.period) }}>{Math.round(cond.windSea.period)}s</span>
            </b>
          ) : (
            <b>–</b>
          )}
        </div>
      </div>
      <div className="cond__row">
        <div className="cond__stat" title="Total significant wave height: swell + wind sea combined">
          <span className="cond__key">Total:</span>
          {cond?.totalHeight != null ? <b className="cond__total">{cond.totalHeight.toFixed(1)} m</b> : <b>–</b>}
        </div>
        <div className="cond__stat" title="Height above Lowest Astronomical Tide (chart datum, derived per spot) — like local tide tables">
          <span className="cond__key">Tide:</span>
          {cond?.tide ? (
            <>
              <b>
                {cond.tide.estimated ? '~' : ''}
                {cond.tide.level.toFixed(1)} m
              </b>
              <span className="cond__datum">{cond.tide.datum}</span>
              {cond.tide.trend === 'rising' && <span className="tide-up">▲</span>}
              {cond.tide.trend === 'falling' && <span className="tide-down">▼</span>}
            </>
          ) : (
            <b>–</b>
          )}
        </div>
      </div>
    </div>
  );
}
