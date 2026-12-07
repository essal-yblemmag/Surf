import { COMPASS_16 } from '../lib/geo';

interface Props {
  dir: number | undefined;
  width: number;
  onDir: (d: number | undefined) => void;
  onWidth: (w: number) => void;
}

/** Manual good-wind (offshore) sector input — the user knows their spot. */
export function WindSectorFields({ dir, width, onDir, onWidth }: Props) {
  return (
    <div className="windsector">
      <label className="windsector__field">
        <span>Good wind from</span>
        <select
          value={dir === undefined ? '' : String(dir)}
          onChange={(e) => onDir(e.target.value === '' ? undefined : Number(e.target.value))}
        >
          <option value="">— not set —</option>
          {COMPASS_16.map((c) => (
            <option key={c.label} value={c.deg}>
              {c.label} ({c.deg}°)
            </option>
          ))}
        </select>
      </label>
      <label className="windsector__field">
        <span>Sector width</span>
        <select value={width} onChange={(e) => onWidth(Number(e.target.value))} disabled={dir === undefined}>
          <option value={60}>±30°</option>
          <option value={90}>±45°</option>
          <option value={120}>±60°</option>
        </select>
      </label>
    </div>
  );
}
