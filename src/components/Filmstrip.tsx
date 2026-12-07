import { useEffect, useState } from 'react';
import type { SatItem, Spot } from '../lib/types';
import { loadCropBlob } from '../lib/storage';

/** Thumbs each side of the current image. */
const SPAN = 3;

/** Visible window into the sorted list, clamped so the strip stays full at the ends. */
export function stripRange(index: number, length: number, span = SPAN): { start: number; count: number } {
  const count = Math.min(length, span * 2 + 1);
  const start = Math.max(0, Math.min(index - span, length - count));
  return { start, count };
}

// Object-URL cache so scrubbing doesn't churn createObjectURL; bounded LRU.
const urlCache = new Map<string, string>();
const urlOrder: string[] = [];
const URL_CACHE_MAX = 48;

async function thumbUrl(spot: Spot, item: SatItem): Promise<string | null> {
  const key = `${spot.id}:${item.id}`;
  const hit = urlCache.get(key);
  if (hit) return hit;
  try {
    const blob = await loadCropBlob(spot.id, item.id);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    urlCache.set(key, url);
    urlOrder.push(key);
    while (urlOrder.length > URL_CACHE_MAX) {
      const evict = urlOrder.shift()!;
      const u = urlCache.get(evict);
      if (u) URL.revokeObjectURL(u);
      urlCache.delete(evict);
    }
    return url;
  } catch {
    return null;
  }
}

interface Props {
  spot: Spot;
  items: SatItem[];
  index: number;
  onSelect: (i: number) => void;
  starredIds?: Set<string>;
}

/** Visual scrubbing: the nearby images as tappable thumbs under the slider. */
export function Filmstrip({ spot, items, index, onSelect, starredIds }: Props) {
  const [urls, setUrls] = useState<Record<string, string | null>>({});
  const { start, count } = stripRange(index, items.length);
  const slice = items.slice(start, start + count);

  useEffect(() => {
    let alive = true;
    (async () => {
      const next: Record<string, string | null> = {};
      for (const it of slice) next[it.id] = await thumbUrl(spot, it);
      if (alive) setUrls(next);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spot.id, items, index]);

  if (items.length < 2) return null;

  return (
    <div className="strip" style={{ gridTemplateColumns: `repeat(${count}, 1fr)` }}>
      {slice.map((it, k) => {
        const abs = start + k;
        const url = urls[it.id];
        return (
          <button
            key={it.id}
            className={`strip__tile${abs === index ? ' is-active' : ''}`}
            onClick={() => onSelect(abs)}
            title={it.datetime.slice(0, 10)}
          >
            {url ? <img src={url} alt="" loading="lazy" /> : <div className="strip__ph" />}
            {starredIds?.has(it.id) && <span className="strip__star">★</span>}
            {it.source === 'user' && <span className="strip__photo">📷</span>}
            <span className="strip__date">
              {new Intl.DateTimeFormat('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(
                new Date(it.datetime),
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
