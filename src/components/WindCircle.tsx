import { useRef } from 'react';
import { angularDistance, degToCompass } from '../lib/geo';

interface Props {
  from: number;
  to: number;
  onChange: (from: number, to: number) => void;
  /** Spot's configured good-wind window — green reference arc. */
  goodDir?: number;
  goodWidth?: number;
  /** Arc colour: wind (teal) or swell (period-orange). */
  tone?: 'wind' | 'swell';
}

const C = 90; // centre of the 180×180 viewBox
const R = 70; // ring radius

const norm = (d: number) => ((d % 360) + 360) % 360;

function pt(deg: number, r = R): { x: number; y: number } {
  const a = (deg * Math.PI) / 180;
  return { x: C + r * Math.sin(a), y: C - r * Math.cos(a) };
}

/** Clockwise arc from→to on the ring; compass-clockwise = SVG sweep 1. */
function arcPath(from: number, to: number): string {
  const span = norm(to - from);
  if (span === 0) return '';
  const p1 = pt(from);
  const p2 = pt(to);
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${R} ${R} 0 ${span > 180 ? 1 : 0} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
}

/**
 * Circular wind-sector picker: drag either handle around the compass ring;
 * the sector runs clockwise from→to, so wrapping through North is just…
 * dragging through North. Selected arc teal; good-wind window green.
 */
export function WindCircle({ from, to, onChange, goodDir, goodWidth = 90, tone = 'wind' }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const dragging = useRef<'from' | 'to' | null>(null);

  const degFromEvent = (e: React.PointerEvent): number => {
    const rect = svgRef.current!.getBoundingClientRect();
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    const deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
    return norm(Math.round(deg / 5) * 5);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    const d = degFromEvent(e);
    dragging.current = angularDistance(d, from) <= angularDistance(d, to) ? 'from' : 'to';
    svgRef.current?.setPointerCapture(e.pointerId);
    if (dragging.current === 'from') onChange(d, to);
    else onChange(from, d);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragging.current) return;
    const d = degFromEvent(e);
    if (dragging.current === 'from') onChange(d, to);
    else onChange(from, d);
  };

  const stop = () => {
    dragging.current = null;
  };

  const pFrom = pt(from);
  const pTo = pt(to);
  const ticks = ['N', 'E', 'S', 'W'].map((label, i) => {
    const p = pt(i * 90, R + 15);
    return (
      <text key={label} x={p.x} y={p.y + 3.5} textAnchor="middle" className="windcircle__label">
        {label}
      </text>
    );
  });

  return (
    <div className="windcircle-wrap">
      <svg
        ref={svgRef}
        className="windcircle"
        viewBox="0 0 180 180"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={stop}
        onPointerCancel={stop}
      >
        <circle cx={C} cy={C} r={R} className="windcircle__base" />
        {goodDir !== undefined && (
          <path d={arcPath(norm(goodDir - goodWidth / 2), norm(goodDir + goodWidth / 2))} className="windcircle__good" />
        )}
        <path d={arcPath(from, to)} className={`windcircle__sel windcircle__sel--${tone}`} />
        {ticks}
        <circle cx={pFrom.x} cy={pFrom.y} r={9} className="windcircle__handle" />
        <circle cx={pTo.x} cy={pTo.y} r={9} className="windcircle__handle" />
        <text x={C} y={C - 6} textAnchor="middle" className="windcircle__readout">
          {degToCompass(from)} {norm(from)}°
        </text>
        <text x={C} y={C + 10} textAnchor="middle" className="windcircle__readout windcircle__readout--muted">
          → {degToCompass(to)} {norm(to)}°
        </text>
      </svg>
    </div>
  );
}
