import { useEffect, useRef } from 'react';
import { useMapEvents } from 'react-leaflet';
import { isOnLand, landPolygonsReady } from '../lib/landWater';

export type ProbeStatus = 'loading' | 'land' | 'water';

export interface Probe {
  lat: number;
  lon: number;
  status: ProbeStatus;
}

const THROTTLE_MS = 120;

/**
 * Lives inside MapContainer during create mode: watches the map centre and
 * reports land/water for the crosshair. The crosshair itself is plain DOM
 * outside the map.
 */
export function CreateSpotController({ onProbe }: { onProbe: (p: Probe) => void }) {
  const lastRun = useRef(0);

  const probe = (lat: number, lon: number) => {
    if (!landPolygonsReady()) {
      onProbe({ lat, lon, status: 'loading' });
      return;
    }
    onProbe({ lat, lon, status: isOnLand(lon, lat) ? 'land' : 'water' });
  };

  const map = useMapEvents({
    move() {
      const now = Date.now();
      if (now - lastRun.current < THROTTLE_MS) return;
      lastRun.current = now;
      const c = map.getCenter();
      probe(c.lat, c.lng);
    },
    moveend() {
      const c = map.getCenter();
      probe(c.lat, c.lng);
    },
  });

  useEffect(() => {
    const c = map.getCenter();
    probe(c.lat, c.lng);
    // Re-probe once polygons finish loading.
    const t = setInterval(() => {
      if (landPolygonsReady()) {
        const cc = map.getCenter();
        probe(cc.lat, cc.lng);
        clearInterval(t);
      }
    }, 250);
    return () => clearInterval(t);
  }, [map]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}
