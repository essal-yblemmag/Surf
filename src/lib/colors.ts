/**
 * Period text is coloured by HOW LONG the period is (user's scale):
 * 0–5 s blue · 5–8 green · 8–10 yellow · 10–13 orange · 13–15 red · 15+ pink.
 * The same hue appears on the card and on the arrow label, so they still
 * visually link, and longer (better) swell stands out at a glance.
 *
 * Two renditions of the same scale: `periodColor` is darkened for the
 * daylight theme's white cards; `periodColorOnImage` keeps the bright set
 * for labels drawn over satellite imagery (dark sea, dark outline stroke).
 */
export function periodColor(seconds: number): string {
  if (seconds < 5) return '#2b6fd6'; // blue
  if (seconds < 8) return '#1f9d55'; // green
  if (seconds < 10) return '#b8860b'; // yellow (dark gold on white)
  if (seconds < 13) return '#e07a1f'; // orange
  if (seconds < 15) return '#d64545'; // red
  return '#d63b8a'; // pink
}

export function periodColorOnImage(seconds: number): string {
  if (seconds < 5) return '#4da3ff';
  if (seconds < 8) return '#45d483';
  if (seconds < 10) return '#e3e044';
  if (seconds < 13) return '#ff9a3d';
  if (seconds < 15) return '#ff5b4d';
  return '#ff4d9d';
}

export const WIND_COLOR = '#4ecdc4';
export const WINDSEA_COLOR = '#9db2c7';

const AVATAR_COLORS = ['#2a6f6a', '#3d5a80', '#5e548e', '#7a5c3e', '#4a6741', '#71524f'];

export function avatarColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '??';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}
