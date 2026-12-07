/** "New images since last visit" — kept-image count at the last spot-page visit. */

const key = (spotId: string) => `sv.seen.${spotId}`;

export function getSeenCount(spotId: string): number | null {
  try {
    const v = localStorage.getItem(key(spotId));
    return v === null ? null : Number(v);
  } catch {
    return null;
  }
}

export function setSeenCount(spotId: string, count: number): void {
  try {
    localStorage.setItem(key(spotId), String(count));
  } catch {
    /* convenience only */
  }
}
