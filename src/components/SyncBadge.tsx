import { useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { autoSyncState, subscribeAutoSync } from '../lib/autoSync';

/**
 * A quiet corner indicator: spinning while syncing, a warning only when the
 * last attempt failed. Silent the rest of the time — sync working is the
 * normal case and deserves no attention.
 */
export function SyncBadge() {
  const state = useSyncExternalStore(subscribeAutoSync, autoSyncState, autoSyncState);
  if (state.running) {
    return (
      <span className="syncbadge" title="Syncing with GitHub…">
        <span className="syncbadge__spin" /> syncing
      </span>
    );
  }
  if (state.lastError) {
    return (
      <Link className="syncbadge syncbadge--error" to="/account" title={state.lastError}>
        ⚠ sync failed
      </Link>
    );
  }
  return null;
}
