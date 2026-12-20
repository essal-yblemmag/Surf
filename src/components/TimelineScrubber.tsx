import { useRef, type ReactNode } from 'react';
import type { SatItem, SortMode } from '../lib/types';

interface Props {
  items: SatItem[];
  index: number;
  onIndex: (i: number) => void;
  playing: boolean;
  onTogglePlay: () => void;
  sortMode: SortMode;
  onSortMode: (m: SortMode) => void;
  endLabels: { left: string; right: string };
  onPickDate: (isoDate: string) => void;
  /** Rendered between the slider and the transport controls (the filmstrip). */
  filmstrip?: ReactNode;
}

export function TimelineScrubber({
  items, index, onIndex, playing, onTogglePlay, sortMode, onSortMode, endLabels, onPickDate, filmstrip,
}: Props) {
  const dateInput = useRef<HTMLInputElement>(null);
  const max = Math.max(0, items.length - 1);
  return (
    <div className="scrubber">
      {/*
        One line: value at each end of the track, so the range being scrubbed
        reads without the labels costing a row of their own. The end cells are
        fixed-width so the track doesn't jump as the values change — sized for
        the widest label, which is energy ("1234 kW/m").
      */}
      <div className="scrubber__row">
        <span className="scrubber__end">{endLabels.left}</span>
        <input
          className="scrubber__slider"
          type="range"
          min={0}
          max={max}
          value={Math.min(index, max)}
          onChange={(e) => onIndex(Number(e.target.value))}
          disabled={items.length === 0}
        />
        <span className="scrubber__end scrubber__end--right">{endLabels.right}</span>
      </div>
      {filmstrip}
      <div className="scrubber__controls">
        <button className="ctl" aria-label="Previous image" onClick={() => onIndex(Math.max(0, index - 1))} disabled={index <= 0}>
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
            <path d="M6 5h2.5v14H6zM18.5 5v14L9 12z" />
          </svg>
        </button>
        <button className="ctl ctl--play" aria-label={playing ? 'Pause' : 'Play'} onClick={onTogglePlay} disabled={items.length < 2}>
          {playing ? (
            <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor">
              <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </button>
        <button
          className="ctl"
          aria-label="Next image"
          onClick={() => onIndex(Math.min(max, index + 1))}
          disabled={index >= max}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
            <path d="M15.5 5H18v14h-2.5zM5.5 5l9.5 7-9.5 7z" />
          </svg>
        </button>
        <button
          className="ctl ctl--cal"
          aria-label="Pick a date"
          onClick={() => {
            const el = dateInput.current;
            if (!el) return;
            try {
              el.showPicker();
            } catch {
              el.click();
            }
          }}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
            <path d="M3.5 9.5h17M8 3v4M16 3v4" strokeLinecap="round" />
          </svg>
        </button>
        <input
          ref={dateInput}
          type="date"
          className="scrubber__date-input"
          onChange={(e) => e.target.value && onPickDate(e.target.value)}
          tabIndex={-1}
          aria-hidden="true"
        />
        <label className="scrubber__sort">
          <span>Sort by:</span>
          <select value={sortMode} onChange={(e) => onSortMode(e.target.value as SortMode)}>
            <option value="date">Date</option>
            <option value="swell">Swell</option>
            <option value="energy">Energy</option>
            <option value="period">Period</option>
            <option value="tide">Tide</option>
            <option value="windspeed">Wind speed</option>
            <option value="winddir">Wind dir</option>
          </select>
        </label>
      </div>
    </div>
  );
}
