import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from 'react';
import type { Spot } from './types';
import {
  loadSpots, saveSpots, migrate, wasSeeded, markSeeded,
  purgeSpotData, requestPersistentStorage,
} from './storage';
import { noteDeleted } from './syncRunner';
import { scheduleSync } from './autoSync';

export const SPOT_LIMIT = 50;

export class SpotLimitError extends Error {
  constructor() {
    super(`You've reached ${SPOT_LIMIT} secret spots`);
    this.name = 'SpotLimitError';
  }
}

export function validateNewSpot(spots: Spot[], name: string): string | null {
  if (spots.length >= SPOT_LIMIT) return `You've reached ${SPOT_LIMIT} secret spots`;
  if (!name.trim()) return 'Name is required';
  return null;
}

const SEED_SPOTS: Omit<Spot, 'id' | 'createdAt'>[] = [
  { name: 'Frosties', type: 'surf', lat: 54.1311, lon: -9.9583, secret: true },
  { name: 'Nazare North', type: 'surf', lat: 39.605, lon: -9.095, secret: true },
  { name: 'Hossegor', type: 'surf', lat: 43.665, lon: -1.46, secret: true },
];

export type SpotPatch = Partial<
  Pick<Spot, 'name' | 'goodWindDir' | 'goodWindWidth' | 'region' | 'coverItemId' | 'marineRef' | 'surflineSpotId' | 'surflineSpotName'>
>;

interface SpotsCtx {
  spots: Spot[];
  ready: boolean;
  addSpot: (s: Omit<Spot, 'id' | 'createdAt' | 'type' | 'secret'>) => Promise<Spot>;
  updateSpot: (id: string, patch: SpotPatch) => Promise<void>;
  /** One patch for several spots (folder rename/ungroup) — one save. */
  updateMany: (ids: string[], patch: SpotPatch) => Promise<void>;
  /** New list order; ids not mentioned keep their relative order at the end. */
  setSpotsOrder: (ids: string[]) => Promise<void>;
  deleteSpot: (id: string) => Promise<void>;
  importSpots: (incoming: Spot[]) => Promise<number>;
}

const Ctx = createContext<SpotsCtx | null>(null);

function newId(): string {
  return crypto.randomUUID ? crypto.randomUUID() : `s-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function SpotsProvider({ children }: { children: ReactNode }) {
  const [spots, setSpots] = useState<Spot[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (async () => {
      await migrate();
      let loaded = await loadSpots();
      if (loaded.length === 0 && !(await wasSeeded())) {
        loaded = SEED_SPOTS.map((s) => ({ ...s, id: newId(), createdAt: new Date().toISOString() }));
        await saveSpots(loaded);
        await markSeeded();
      }
      setSpots(loaded);
      setReady(true);
    })().catch((e) => {
      console.error('spot store init failed', e);
      setReady(true);
    });
  }, []);

  const addSpot = useCallback(
    async (s: Omit<Spot, 'id' | 'createdAt' | 'type' | 'secret'>) => {
      let created: Spot | null = null;
      let err: Error | null = null;
      setSpots((prev) => {
        if (prev.length >= SPOT_LIMIT) {
          err = new SpotLimitError();
          return prev;
        }
        created = { ...s, type: 'surf', secret: true, id: newId(), createdAt: new Date().toISOString() };
        const next = [...prev, created];
        void saveSpots(next);
        scheduleSync();
        return next;
      });
      if (err) throw err;
      void requestPersistentStorage();
      return created!;
    },
    [],
  );

  // Stamping edits lets the merge pick the newer of two devices' versions.
  const stamp = () => new Date().toISOString();

  const updateSpot = useCallback(async (id: string, patch: SpotPatch) => {
    setSpots((prev) => {
      const next = prev.map((s) => (s.id === id ? { ...s, ...patch, updatedAt: stamp() } : s));
      void saveSpots(next);
      scheduleSync();
      return next;
    });
  }, []);

  const updateMany = useCallback(async (ids: string[], patch: SpotPatch) => {
    const set = new Set(ids);
    setSpots((prev) => {
      const next = prev.map((s) => (set.has(s.id) ? { ...s, ...patch, updatedAt: stamp() } : s));
      void saveSpots(next);
      scheduleSync();
      return next;
    });
  }, []);

  const setSpotsOrder = useCallback(async (ids: string[]) => {
    setSpots((prev) => {
      const byId = new Map(prev.map((s) => [s.id, s]));
      const ordered = ids.map((id) => byId.get(id)).filter((s): s is Spot => !!s);
      const seen = new Set(ordered.map((s) => s.id));
      const next = [...ordered, ...prev.filter((s) => !seen.has(s.id))];
      void saveSpots(next);
      scheduleSync();
      return next;
    });
  }, []);

  const deleteSpot = useCallback(async (id: string) => {
    setSpots((prev) => {
      const next = prev.filter((s) => s.id !== id);
      void saveSpots(next);
      scheduleSync();
      return next;
    });
    // Remember the deletion, or the next sync would restore the spot from
    // the other device's copy.
    void noteDeleted('spots', id);
    await purgeSpotData(id);
  }, []);

  const importSpots = useCallback(async (incoming: Spot[]) => {
    let added = 0;
    setSpots((prev) => {
      const have = new Set(prev.map((s) => s.id));
      const fresh = incoming.filter((s) => !have.has(s.id)).slice(0, SPOT_LIMIT - prev.length);
      added = fresh.length;
      if (fresh.length === 0) return prev;
      const next = [...prev, ...fresh];
      void saveSpots(next);
      scheduleSync();
      return next;
    });
    return added;
  }, []);

  return (
    <Ctx.Provider value={{ spots, ready, addSpot, updateSpot, updateMany, setSpotsOrder, deleteSpot, importSpots }}>
      {children}
    </Ctx.Provider>
  );
}

export function useSpots(): SpotsCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSpots outside SpotsProvider');
  return v;
}
