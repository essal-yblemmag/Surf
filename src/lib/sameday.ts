import type { SatItem } from './types';

/** Month grid data, Monday-first: day ISO strings + leading blank cells. */
export function monthGrid(monthIso: string): { days: string[]; leadingBlanks: number } {
  const [y, m] = monthIso.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const days = Array.from({ length: daysInMonth }, (_, i) => `${monthIso}-${String(i + 1).padStart(2, '0')}`);
  const leadingBlanks = (first.getUTCDay() + 6) % 7; // Sun=0 → Mon-first offset
  return { days, leadingBlanks };
}

export function shiftMonth(monthIso: string, delta: number): string {
  const [y, m] = monthIso.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * For a calendar month: how many spots have at least one filter-passing
 * clear image on each exact day. itemLists = one kept-item list per spot.
 */
export function buildDayCounts(
  itemLists: SatItem[][],
  monthIso: string,
  passes: (item: SatItem) => boolean,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const items of itemLists) {
    const daysHit = new Set<string>();
    for (const item of items) {
      const day = item.datetime.slice(0, 10);
      if (day.startsWith(monthIso) && !daysHit.has(day) && passes(item)) daysHit.add(day);
    }
    for (const day of daysHit) counts[day] = (counts[day] ?? 0) + 1;
  }
  return counts;
}

/**
 * The image closest to a chosen UTC day, within ±maxDays — satellites don't
 * pass every spot every day, so "that famous swell" is matched with a small
 * labeled tolerance rather than strict same-day.
 */
export function nearestToDay(
  items: SatItem[],
  dayIso: string,
  maxDays = 2,
): { item: SatItem; offsetDays: number } | null {
  const targetMs = Date.parse(`${dayIso}T00:00:00Z`);
  if (!Number.isFinite(targetMs)) return null;
  let best: { item: SatItem; offsetDays: number } | null = null;
  for (const item of items) {
    const dayMs = Date.parse(`${item.datetime.slice(0, 10)}T00:00:00Z`);
    const offsetDays = Math.round((dayMs - targetMs) / 86400e3);
    if (Math.abs(offsetDays) > maxDays) continue;
    if (
      !best ||
      Math.abs(offsetDays) < Math.abs(best.offsetDays) ||
      (Math.abs(offsetDays) === Math.abs(best.offsetDays) && offsetDays > best.offsetDays) // prefer same/later day on tie
    ) {
      best = { item, offsetDays };
    }
  }
  return best;
}
