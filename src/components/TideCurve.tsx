import { useMemo, useState, type ReactNode } from 'react';
import type { TideFit } from '../lib/types';
import { tideCurve, tideContext, describeTide } from '../lib/tideContext';

const PREF_KEY = 'sv.tidecurve';

function readOpen(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) !== '0';
  } catch {
    return true;
  }
}

/**
 * The day's tide curve (±12 h, LAT datum) with the capture moment marked and
 * the surfer's number: "2.1 h after low, rising". Collapsible to one line.
 */
export function TideCurve({
  fit, captureIso, actions,
}: {
  fit: TideFit;
  captureIso: string;
  /** Star / pin / note buttons, shown on the same line to save a row. */
  actions?: ReactNode;
}) {
  const [open, setOpen] = useState(readOpen);
  const captureMs = Date.parse(captureIso);
  const { points, ctx, path, marker, lo, hi } = useMemo(() => {
    const pts = tideCurve(fit, captureMs, 12, 15);
    const c = tideContext(fit, captureMs);
    const lvls = pts.map((p) => p.level);
    const lo = Math.min(...lvls);
    const hi = Math.max(...lvls);
    const W = 300;
    const H = 60;
    const x = (ms: number) => ((ms - pts[0].ms) / (pts[pts.length - 1].ms - pts[0].ms)) * W;
    const y = (l: number) => H - 6 - ((l - lo) / Math.max(0.1, hi - lo)) * (H - 14);
    const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.ms).toFixed(1)} ${y(p.level).toFixed(1)}`).join(' ');
    // Marker as percentages: it is drawn as an HTML dot OUTSIDE the stretched
    // SVG so it stays perfectly round whatever the aspect ratio.
    return {
      points: pts,
      ctx: c,
      path,
      marker: { xPct: (x(captureMs) / W) * 100, yPct: (y(c.level) / H) * 100 },
      lo,
      hi,
    };
  }, [fit, captureMs]);

  if (points.length === 0) return null;

  const toggle = () => {
    setOpen((o) => {
      try {
        localStorage.setItem(PREF_KEY, o ? '0' : '1');
      } catch {
        /* convenience only */
      }
      return !o;
    });
  };

  return (
    <div className={`tidecurve${open ? '' : ' is-collapsed'}`}>
      <div className="tidecurve__bar">
        <button className="tidecurve__head" onClick={toggle} aria-expanded={open}>
          <span className="tidecurve__key">Tide</span>
          <span className="tidecurve__desc">
            <b>{ctx.level.toFixed(1)} m</b> · {describeTide(ctx)}
            {ctx.next && ctx.hoursToNext !== null && (
              <em>
                {' '}
                · {ctx.next.type} in {ctx.hoursToNext.toFixed(1)} h
              </em>
            )}
          </span>
          <span className="tidecurve__chev">{open ? '▾' : '▸'}</span>
        </button>
        {actions}
      </div>
      {open && (
        <>
          <div className="tidecurve__plot">
            <svg viewBox="0 0 300 60" preserveAspectRatio="none" className="tidecurve__svg">
              <path d={`${path} L300 60 L0 60 Z`} className="tidecurve__fill" />
              <path d={path} className="tidecurve__line" />
              <line x1={(marker.xPct / 100) * 300} y1={0} x2={(marker.xPct / 100) * 300} y2={60} className="tidecurve__now" />
            </svg>
            <span className="tidecurve__dot" style={{ left: `${marker.xPct}%`, top: `${marker.yPct}%` }} />
          </div>
          <div className="tidecurve__labels">
            <span>−12 h</span>
            <span className="tidecurve__range">
              {lo.toFixed(1)}–{hi.toFixed(1)} m LAT
            </span>
            <span>+12 h</span>
          </div>
        </>
      )}
    </div>
  );
}
