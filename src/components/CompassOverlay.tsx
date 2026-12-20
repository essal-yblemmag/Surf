import type { ImageConditions } from '../lib/types';
import type { SurflineSwells } from '../lib/surfline';
import { periodColorOnImage as periodColor, WIND_COLOR, WINDSEA_COLOR } from '../lib/colors';
import { kmhToMs, angularDistance } from '../lib/geo';

const RING_R = 40;
/**
 * Labels sit right at the arrow TIP (arrows reach ~4.6 units inward from the
 * ring), like the original app. Nearby arrows simply overlay — no pushing.
 */
const LABEL_R = 31;

type ArrowKey = 'primary' | 'secondary' | 'tertiary' | 'windsea' | 'wind';

interface Entry {
  key: ArrowKey;
  direction: number;
  line1: string;
  line2: string;
  line2Color: string;
}

function polar(deg: number, r: number): { x: number; y: number } {
  const rad = (deg * Math.PI) / 180;
  return { x: 50 + r * Math.sin(rad), y: 50 - r * Math.cos(rad) };
}

function SwellArrowGlyph({ big, fill }: { big: boolean; fill: string }) {
  return (
    <path
      d={big ? 'M0 -4.6 L3.4 3.8 L0 1.8 L-3.4 3.8 Z' : 'M0 -3.4 L2.5 2.9 L0 1.4 L-2.5 2.9 Z'}
      fill={fill}
      stroke="rgba(0,0,0,0.55)"
      strokeWidth="0.5"
    />
  );
}

/** Feathered weather-style arrow so wind reads differently from swell. */
function WindArrowGlyph() {
  return (
    <g stroke={WIND_COLOR} strokeWidth="0.85" strokeLinecap="round" fill="none">
      <path d="M0 -4.4 L0 4.2" />
      <path d="M0 -4.4 L2 -1.7 M0 -4.4 L-2 -1.7" />
      <path d="M0 4.2 L2.1 3 M0 2.4 L2.1 1.2" />
    </g>
  );
}

export function CompassOverlay({ cond, surfline }: { cond: ImageConditions | null; surfline?: SurflineSwells | null }) {
  const ticks = [];
  for (let d = 0; d < 360; d += 15) {
    const outer = polar(d, RING_R);
    const inner = polar(d, d % 45 === 0 ? RING_R - 2.6 : RING_R - 1.4);
    ticks.push(<line key={d} x1={inner.x} y1={inner.y} x2={outer.x} y2={outer.y} />);
  }

  // Surfline's partitions replace the model's swell arrows when we have them
  // (user photos); wind and wind sea stay from the model.
  const sl = surfline?.trains;
  const primary = sl ? (sl[0] ?? null) : cond?.primary;
  const secondary = sl ? (sl[1] ?? null) : cond?.secondary;
  const tertiary = sl ? (sl[2] ?? null) : cond?.tertiary;
  const primaryPeriod = primary ? (sl ? primary.period : (cond?.peakPeriod ?? primary.period)) : 0;

  // Priority order = draw order importance (primary drawn on top).
  const raw: (Entry | null)[] = [
    primary
      ? {
          key: 'primary',
          direction: primary.direction,
          line1: `${primary.height.toFixed(1)}m`,
          line2: `${Math.round(primaryPeriod)}s`,
          line2Color: periodColor(primaryPeriod),
        }
      : null,
    secondary
      ? {
          key: 'secondary',
          direction: secondary.direction,
          line1: `${secondary.height.toFixed(1)}m`,
          line2: `${Math.round(secondary.period)}s`,
          line2Color: periodColor(secondary.period),
        }
      : null,
    tertiary
      ? {
          key: 'tertiary',
          direction: tertiary.direction,
          line1: `${tertiary.height.toFixed(1)}m`,
          line2: `${Math.round(tertiary.period)}s`,
          line2Color: periodColor(tertiary.period),
        }
      : null,
    cond?.windSea && cond.windSea.height >= 0.3
      ? {
          key: 'windsea',
          direction: cond.windSea.direction,
          line1: `${cond.windSea.height.toFixed(1)}m`,
          line2: `${Math.round(cond.windSea.period)}s`,
          line2Color: periodColor(cond.windSea.period),
        }
      : null,
    cond?.wind
      ? {
          key: 'wind',
          direction: cond.wind.direction,
          line1: `${Math.round(kmhToMs(cond.wind.speed))}`,
          line2: 'm/s',
          line2Color: WIND_COLOR,
        }
      : null,
  ];

  const placed = raw.filter((e): e is Entry => e !== null);

  return (
    <svg className="compass" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet">
      <g className="compass__ring">
        <circle cx="50" cy="50" r={RING_R} fill="none" />
        {ticks}
      </g>
      <text x="50" y={50 - RING_R - 3.4} className="compass__north" textAnchor="middle">
        N
      </text>
      {placed
        .slice()
        .reverse() // draw priority-first entries last = on top
        .map((e, i, arr) => {
          const pos = polar(e.direction, RING_R);
          /*
           * Labels sit at the arrow tip (the user's preference). When two
           * arrows point almost the same way they would print on top of each
           * other, so step the later one inward — the only case where a
           * label leaves the fixed radius.
           */
          let r = LABEL_R;
          for (let j = 0; j < i; j++) {
            if (angularDistance(e.direction, arr[j].direction) < 22) r -= 9;
          }
          const label = polar(e.direction, Math.max(10, r));
          return (
            <g key={e.key} opacity={e.key === 'windsea' ? 0.85 : 1}>
              <g transform={`translate(${pos.x} ${pos.y}) rotate(${(e.direction + 180) % 360})`}>
                {e.key === 'wind' ? (
                  <WindArrowGlyph />
                ) : (
                  <SwellArrowGlyph big={e.key === 'primary'} fill={e.key === 'windsea' ? WINDSEA_COLOR : '#fff'} />
                )}
              </g>
              <text
                x={label.x}
                y={label.y - 0.6}
                className="compass__label"
                textAnchor="middle"
                style={e.key === 'wind' ? { fill: WIND_COLOR } : undefined}
              >
                {e.line1}
              </text>
              <text
                x={label.x}
                y={label.y + 3.4}
                className="compass__label"
                textAnchor="middle"
                style={{ fill: e.line2Color }}
              >
                {e.line2}
              </text>
            </g>
          );
        })}
    </svg>
  );
}
