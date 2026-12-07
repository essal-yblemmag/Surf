import { useState } from 'react';
import { BottomSheet } from './BottomSheet';
import { WindSectorFields } from './WindSectorFields';
import { formatCoord } from '../lib/geo';

export interface NewSpotInput {
  name: string;
  goodWindDir?: number;
  goodWindWidth?: number;
  region?: string;
}

interface Props {
  open: boolean;
  lat: number;
  lon: number;
  busy: boolean;
  /** Regions already in use — offered as suggestions for consistency. */
  regionSuggestions: string[];
  onCancel: () => void;
  /** analyzeNow=false → save the spot and stay in create mode for the next one (batch). */
  onCreate: (input: NewSpotInput, analyzeNow: boolean) => void;
}

export function NameSpotSheet({ open, lat, lon, busy, regionSuggestions, onCancel, onCreate }: Props) {
  const [name, setName] = useState('');
  const [region, setRegion] = useState('');
  const [windDir, setWindDir] = useState<number | undefined>(undefined);
  const [windWidth, setWindWidth] = useState(90);

  const submit = (analyzeNow: boolean) => {
    const n = name.trim();
    if (!n || busy) return;
    const input: NewSpotInput = { name: n };
    if (region.trim()) input.region = region.trim();
    if (windDir !== undefined) {
      input.goodWindDir = windDir;
      input.goodWindWidth = windWidth;
    }
    setName('');
    setRegion('');
    setWindDir(undefined);
    setWindWidth(90);
    onCreate(input, analyzeNow);
  };

  return (
    <BottomSheet open={open} onClose={onCancel}>
      <span className="type-badge">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
          <path d="M2 18c4-2.5 7-6.5 12-8l6-1.8c.5-.2.9.4.6.8L17 13c-3 3.5-8 5.5-15 5z" />
          <circle cx="18.5" cy="5.5" r="2" />
        </svg>
        Surf
      </span>
      <h2 className="sheet__title">Name your spot</h2>
      <div className="sheet__coords">{formatCoord(lat, lon)}</div>
      <input
        className="sheet__input"
        placeholder="Enter a name..."
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={40}
        autoFocus
        onKeyDown={(e) => e.key === 'Enter' && submit(true)}
      />
      <input
        className="sheet__input sheet__input--secondary"
        placeholder="Region (e.g. Ireland) — optional"
        value={region}
        onChange={(e) => setRegion(e.target.value)}
        maxLength={30}
        list="region-suggestions"
      />
      <datalist id="region-suggestions">
        {regionSuggestions.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>
      <WindSectorFields dir={windDir} width={windWidth} onDir={setWindDir} onWidth={setWindWidth} />
      <div className="sheet__note">
        <span>ⓘ</span> Set the offshore wind sector to get wind-quality badges and filters (you can add it later too)
      </div>
      <button className="btn btn--primary btn--block" disabled={!name.trim() || busy} onClick={() => submit(true)}>
        {busy ? 'Creating…' : '✓ Create & analyze now'}
      </button>
      <button className="btn btn--dark btn--block" disabled={!name.trim() || busy} onClick={() => submit(false)}>
        ＋ Save & add another spot
      </button>
      <button className="btn btn--ghost btn--block" onClick={onCancel} disabled={busy}>
        Cancel
      </button>
    </BottomSheet>
  );
}
