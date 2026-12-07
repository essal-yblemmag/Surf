import { syncConfigured } from './githubSync';
import { syncNow } from './syncRunner';

/**
 * Automatic background syncing: on app start, a short while after any
 * change, and when the app comes back to the foreground (the phone case —
 * you star a wave, pocket the phone, and it goes up when you next look).
 *
 * Deliberately quiet: failures are kept for the Account page rather than
 * interrupting, and two syncs never overlap.
 */

const SETTLE_MS = 8000; // let a burst of edits finish before syncing
const MIN_GAP_MS = 60_000; // never sync more often than this

let running = false;
let lastRun = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let lastError: string | null = null;
const listeners = new Set<() => void>();

export function subscribeAutoSync(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Stable object identity, or useSyncExternalStore loops forever. */
let snapshot: { running: boolean; lastError: string | null } = { running: false, lastError: null };

export function autoSyncState(): { running: boolean; lastError: string | null } {
  if (snapshot.running !== running || snapshot.lastError !== lastError) {
    snapshot = { running, lastError };
  }
  return snapshot;
}

function notify(): void {
  autoSyncState(); // refresh the snapshot before anyone reads it
  for (const cb of listeners) cb();
}

async function run(reason: string): Promise<void> {
  if (running || !syncConfigured() || !navigator.onLine) return;
  if (Date.now() - lastRun < MIN_GAP_MS) return;
  running = true;
  notify();
  try {
    await syncNow();
    lastError = null;
  } catch (e) {
    lastError = e instanceof Error ? e.message : String(e);
    console.warn(`auto-sync (${reason}) failed`, e);
  } finally {
    running = false;
    lastRun = Date.now();
    notify();
  }
}

/** Something changed — sync once the dust settles. */
export function scheduleSync(): void {
  if (!syncConfigured()) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void run('change'), SETTLE_MS);
}

/** Call once at startup. */
export function startAutoSync(): () => void {
  void run('startup');

  const onVisible = () => {
    if (document.visibilityState === 'visible') void run('foreground');
  };
  const onOnline = () => void run('back online');
  // A phone is usually closed, not refreshed — catch the last edits.
  const onHide = () => {
    if (document.visibilityState === 'hidden' && timer) {
      clearTimeout(timer);
      timer = null;
      void run('leaving');
    }
  };

  document.addEventListener('visibilitychange', onVisible);
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('online', onOnline);
  return () => {
    document.removeEventListener('visibilitychange', onVisible);
    document.removeEventListener('visibilitychange', onHide);
    window.removeEventListener('online', onOnline);
    if (timer) clearTimeout(timer);
  };
}
