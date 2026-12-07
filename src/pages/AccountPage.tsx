import { useEffect, useRef, useState } from 'react';
import { useSpots } from '../lib/spotStore';
import {
  storageStats, clearCropCache, loadImagery, saveImagery, loadOffshorePoint, loadTideFit, loadMarks, saveAllMarks,
  schemaVersions, isStoragePersistent, requestPersistentStorage, loadCropBlob, saveCropBlob,
} from '../lib/storage';
import { IMAGERY_START } from '../lib/stacClient';
import type { SatItem } from '../lib/types';

interface PhotoExport {
  spotId: string;
  item: SatItem;
  /** JPEG as a data: URL. */
  data: string;
}

const blobToDataUrl = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
import type { ImageMark } from '../lib/types';
import { getPipelineSnapshot, rerunPipeline } from '../lib/spotPipeline';
import { getSkyfiKey, setSkyfiKey, getSkyfiProxy, setSkyfiProxy } from '../lib/skyfi';
import { getSurflineToken, setSurflineToken, searchSurflineSpots, fetchSurflineSwells } from '../lib/surfline';
import * as gh from '../lib/githubSync';
import { syncNow, lastSync } from '../lib/syncRunner';

function SurflineTokenField() {
  const [token, setToken] = useState(getSurflineToken());
  const [msg, setMsg] = useState<string | null>(null);
  const test = async () => {
    setMsg('Testing…');
    try {
      const hits = await searchSurflineSpots('pacifico');
      if (!hits.length) {
        setMsg('Reached Surfline but the search returned nothing — odd, try again');
        return;
      }
      const saved = getSurflineToken();
      if (!saved) {
        setMsg(`⚠ Surfline is reachable (found "${hits[0].name}"), but no token is saved — paste it and press Save, then test again.`);
        return;
      }
      if (saved !== token.trim()) {
        setMsg('⚠ The token in the box differs from the saved one — press Save first.');
        return;
      }
      // The archive needs Premium: pull one known day to prove the token works.
      const sw = await fetchSurflineSwells(hits[0].id, '2024-01-06T02:00:00Z');
      const p = sw.trains[0];
      setMsg(
        `✅ Connected and token accepted — ${hits[0].name} on 6 Jan 2024 10:00 local: ${
          p ? `${p.height.toFixed(1)} m @ ${p.period} s from ${Math.round(p.direction)}°` : 'no swell'
        } (Surfline shows 1.9 m @ 10 s)`,
      );
    } catch (e) {
      setMsg(`❌ ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return (
    <>
      <div className="panel__row">
        <input
          className="sheet__input skyfi-key"
          type="password"
          placeholder="access_token cookie from www.surfline.com"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <button
          className="btn btn--primary"
          onClick={() => {
            setSurflineToken(token);
            setMsg('Surfline token saved');
          }}
        >
          Save
        </button>
      </div>
      <div className="panel__row">
        <button className="btn btn--dark" onClick={() => void test()}>
          Test connection
        </button>
      </div>
      {msg && <p className="panel__msg">{msg}</p>}
    </>
  );
}
import type { Spot } from '../lib/types';

function SkyfiKeyField({ onSaved }: { onSaved: () => void }) {
  const [key, setKey] = useState(getSkyfiKey());
  return (
    <div className="panel__row">
      <input
        className="sheet__input skyfi-key"
        type="password"
        placeholder="email:token from skyfi.com account settings"
        value={key}
        onChange={(e) => setKey(e.target.value)}
      />
      <button
        className="btn btn--primary"
        onClick={() => {
          setSkyfiKey(key);
          onSaved();
        }}
      >
        Save
      </button>
    </div>
  );
}

function SkyfiProxyField({ onSaved }: { onSaved: () => void }) {
  const [url, setUrl] = useState(getSkyfiProxy());
  const hosted = !import.meta.env.DEV;
  return (
    <>
      <div className="panel__row">
        <input
          className="sheet__input skyfi-key"
          placeholder={hosted ? 'https://…workers.dev  (leave empty to disable SkyFi here)' : 'proxy URL — not needed on this computer'}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button
          className="btn btn--dark"
          onClick={() => {
            setSkyfiProxy(url);
            onSaved();
          }}
        >
          Save proxy
        </button>
      </div>
      <p className="panel__hint">
        {hosted
          ? 'SkyFi blocks direct browser calls, so the hosted app needs a small proxy of your own (serverless/skyfi-proxy/worker.js). Leave this empty and the SkyFi check simply stays hidden here.'
          : 'This computer proxies SkyFi through the dev server — nothing to set.'}
      </p>
    </>
  );
}

/** Sync across devices through a private GitHub repository. */
function SyncPanel() {
  const [token, setTokenInput] = useState(gh.getToken());
  const [repo, setRepoInput] = useState(gh.getRepo());
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const last = lastSync();

  const save = () => {
    gh.setToken(token);
    gh.setRepo(repo);
    setMsg('Saved. Press "Check access" to confirm.');
  };

  const check = async () => {
    setMsg('Checking…');
    try {
      setMsg(`✅ ${await gh.checkAccess()}`);
    } catch (e) {
      setMsg(`❌ ${e instanceof Error ? e.message : e}`);
    }
  };

  const run = async () => {
    setBusy(true);
    try {
      const r = await syncNow(setMsg);
      setMsg(`✅ Synced — ${r.summary}`);
    } catch (e) {
      setMsg(`❌ ${e instanceof Error ? e.message : e}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p className="panel__hint">
        Keeps your spots, stars, notes and attached photos the same on every device, through a private repository you
        own. Satellite imagery is not synced — each device rebuilds it, which is why opening a spot the first time takes
        a minute. The token stays on this device.
      </p>
      <div className="panel__row">
        <input
          className="sheet__input skyfi-key"
          placeholder="owner/repo  (e.g. essal-yblemmag/surf-data)"
          value={repo}
          onChange={(e) => setRepoInput(e.target.value)}
        />
      </div>
      <div className="panel__row">
        <input
          className="sheet__input skyfi-key"
          type="password"
          placeholder="github_pat_… (fine-grained token, Contents: read & write)"
          value={token}
          onChange={(e) => setTokenInput(e.target.value)}
        />
        <button className="btn btn--primary" onClick={save}>
          Save
        </button>
      </div>
      <div className="panel__row">
        <button className="btn btn--dark" onClick={() => void check()} disabled={busy}>
          Check access
        </button>
        <button className="btn btn--primary" onClick={() => void run()} disabled={busy || !gh.syncConfigured()}>
          {busy ? 'Syncing…' : 'Sync now'}
        </button>
      </div>
      {last && !msg && (
        <p className="panel__hint">
          Last sync {new Date(last.at).toLocaleString()} — {last.summary}
        </p>
      )}
      {msg && <p className="panel__msg">{msg}</p>}
    </>
  );
}

function isSpotArray(v: unknown): v is Spot[] {
  return (
    Array.isArray(v) &&
    v.every(
      (s) =>
        s && typeof s === 'object' &&
        typeof (s as Spot).id === 'string' &&
        typeof (s as Spot).name === 'string' &&
        typeof (s as Spot).lat === 'number' &&
        typeof (s as Spot).lon === 'number',
    )
  );
}

export default function AccountPage() {
  const { spots, importSpots } = useSpots();
  const [stats, setStats] = useState<{ usageMB: number; quotaMB: number; keys: number } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [debug, setDebug] = useState(false);
  const [debugRows, setDebugRows] = useState<{ spot: Spot; text: string }[]>([]);
  const [schema, setSchema] = useState<{ stored: number; current: number } | null>(null);
  const [persistent, setPersistent] = useState<boolean | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void storageStats().then(setStats);
    void isStoragePersistent().then(setPersistent);
  }, [spots, msg]);

  useEffect(() => {
    if (!debug) return;
    (async () => {
      setSchema(await schemaVersions());
      const rows: { spot: Spot; text: string }[] = [];
      for (const spot of spots) {
        const live = getPipelineSnapshot(spot.id);
        const stored = await loadImagery(spot.id);
        const items = live.items.length ? live.items : (stored?.items ?? []);
        const kept = items.filter((i) => i.screen?.verdict === 'keep').length;
        const cloudy = items.filter((i) => i.screen?.verdict === 'cloudy').length;
        const nodata = items.filter((i) => i.screen?.verdict === 'nodata' || i.screen?.verdict === 'error').length;
        const cond = items.filter((i) => i.cond).length;
        const withPeak = items.filter((i) => i.cond?.peakPeriod != null).length;
        const offshore = await loadOffshorePoint(spot.id);
        const offshoreTxt = offshore
          ? ` · marine @ ${offshore.moved ? 'offshore ' : 'spot '}${offshore.lat.toFixed(3)},${offshore.lon.toFixed(3)}` +
            (offshore.method === 'manual'
              ? ' (picked on map)'
              : offshore.method === 'exposure'
                ? ` (exposure${offshore.meanHs != null ? `, mean Hs ${offshore.meanHs.toFixed(2)} m` : ''})`
                : ' (geometric — will retry)')
          : '';
        const tideFit = await loadTideFit(spot.id);
        const tideTxt = tideFit
          ? ` · tide fit ${tideFit.windowDays ?? '?'}d rmse ${tideFit.rmse?.toFixed(2) ?? '?'}m` +
            (tideFit.holdoutRmse !== undefined ? ` (holdout ${tideFit.holdoutRmse.toFixed(2)}m)` : '') +
            (tideFit.latOffset !== undefined ? ` · LAT ${tideFit.latOffset.toFixed(2)}m vs MSL` : '')
          : '';
        rows.push({
          spot,
          text: `${live.state.status}${stored?.complete ? ' (complete)' : ''} · ${items.length} scenes · ${kept} kept / ${cloudy} cloudy / ${nodata} nodata · ${cond} with conditions (${withPeak} with peak period) · spot ${spot.lat.toFixed(4)},${spot.lon.toFixed(4)}${offshoreTxt}${tideTxt}`,
        });
      }
      setDebugRows(rows);
    })();
  }, [debug, spots]);

  const exportSpots = async () => {
    // Stars, notes and the user's own photos are their knowledge — they
    // belong in the backup (satellite crops don't: they re-download).
    const notes: Record<string, Record<string, ImageMark>> = {};
    const photos: PhotoExport[] = [];
    for (const s of spots) {
      const marks = await loadMarks(s.id);
      if (Object.keys(marks).length > 0) notes[s.id] = marks;
      const img = await loadImagery(s.id);
      for (const item of img?.items ?? []) {
        if (item.source !== 'user') continue;
        const b = await loadCropBlob(s.id, item.id);
        if (b) photos.push({ spotId: s.id, item: { ...item, cond: undefined }, data: await blobToDataUrl(b) });
      }
    }
    const blob = new Blob(
      [JSON.stringify({ version: 3, exportedAt: new Date().toISOString(), spots, notes, photos }, null, 2)],
      { type: 'application/json' },
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `surfspots-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const onImportFile = async (file: File) => {
    // 10 MB of base64 photos takes a moment on a phone — say so, and report
    // every failure (a silent no-op is indistinguishable from a broken button).
    setMsg(`Reading ${file.name || 'file'} (${(file.size / 1e6).toFixed(1)} MB)…`);
    try {
      const text = await file.text();
      if (!text.trim()) throw new Error('the file is empty');
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(
          `not JSON — the picker returned ${file.size} bytes starting "${text.slice(0, 30).replace(/\s+/g, ' ')}"`,
        );
      }
      const list = (parsed as { spots?: unknown })?.spots ?? parsed;
      if (!isSpotArray(list)) throw new Error('not a SurfSpots backup file');
      setMsg(`Importing ${list.length} spots…`);
      const n = await importSpots(list);
      const notes = (parsed as { notes?: Record<string, Record<string, ImageMark>> })?.notes;
      let noteSpots = 0;
      if (notes && typeof notes === 'object') {
        for (const [spotId, marks] of Object.entries(notes)) {
          if (marks && typeof marks === 'object') {
            const existing = await loadMarks(spotId);
            await saveAllMarks(spotId, { ...marks, ...existing }); // local edits win
            noteSpots++;
          }
        }
      }
      const photos = (parsed as { photos?: PhotoExport[] })?.photos;
      let photoCount = 0;
      if (Array.isArray(photos)) {
        setMsg(`Importing ${photos.length} photos…`);
        for (const p of photos) {
          if (!p?.spotId || !p.item?.id || typeof p.data !== 'string') continue;
          const b = await (await fetch(p.data)).blob();
          await saveCropBlob(p.spotId, p.item.id, b);
          const img = (await loadImagery(p.spotId)) ?? {
            updatedAt: new Date().toISOString(), complete: false, lastSearchIso: IMAGERY_START, items: [],
          };
          if (!img.items.some((i) => i.id === p.item.id)) {
            const restored: SatItem = { ...p.item, source: 'user' };
            img.items = [restored, ...img.items].sort((a, b2) => b2.datetime.localeCompare(a.datetime));
            img.complete = false; // conditions for the photo get fetched on next open
            await saveImagery(p.spotId, img);
          }
          photoCount++;
        }
      }
      setMsg(
        `Imported ${n} spot${n === 1 ? '' : 's'}${noteSpots ? ` + notes for ${noteSpots}` : ''}${
          photoCount ? ` + ${photoCount} photo${photoCount === 1 ? '' : 's'}` : ''
        }`,
      );
    } catch (e) {
      setMsg(`Import failed: ${e instanceof Error ? e.message : e}`);
    }
  };

  /** Paste-the-contents fallback: Android pickers often hand back an unreadable file. */
  const importFromText = async (text: string) => {
    await onImportFile(new File([text], 'pasted.json', { type: 'application/json' }));
  };

  return (
    <div className="page">
      <h1 className="page-title">Account</h1>

      <section className="panel">
        <h2>Your data</h2>
        <p className="panel__hint">
          Everything lives only in this browser — {spots.length}/50 spots
          {stats && <> · {stats.usageMB.toFixed(1)} MB used of {Math.round(stats.quotaMB)} MB</>}
        </p>
        <p className="panel__hint">
          {persistent === true ? (
            <>✅ Storage is persistent — the browser won't evict it. </>
          ) : persistent === false ? (
            <>
              ⚠ Storage is not yet marked persistent — the browser may clear it under disk pressure.{' '}
              <button className="link" onClick={() => void requestPersistentStorage().then(() => isStoragePersistent().then(setPersistent))}>
                keep forever
              </button>
              . Chrome/Edge grant this once the app is installed (⋮ → Install) or bookmarked and used.{' '}
            </>
          ) : null}
          Data is tied to this exact address (<code>{window.location.origin}</code>) in this browser profile — a
          different port, host, browser or private window starts empty. Export regularly as a backup.
        </p>
        <div className="panel__row">
          <button className="btn btn--primary" onClick={() => void exportSpots()} disabled={spots.length === 0}>
            Export spots + photos
          </button>
          <button className="btn btn--dark" onClick={() => fileRef.current?.click()}>
            Import spots
          </button>
          <input
            ref={fileRef}
            type="file"
            /*
             * No `accept`: Android's OneDrive/Files pickers report .json as
             * octet-stream or no type at all, which greys the file out.
             */
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onImportFile(f);
              e.target.value = '';
            }}
          />
        </div>
        <div className="panel__row">
          <button className="btn btn--ghost" onClick={() => setPasteOpen((v) => !v)}>
            {pasteOpen ? '▾' : '▸'} Import by pasting instead
          </button>
        </div>
        {pasteOpen && (
          <div className="panel__paste">
            <p className="panel__hint">
              If the file picker won't open the backup (common on phones), open the .json in a text app, select all,
              copy, and paste it here.
            </p>
            <textarea
              className="sheet__input"
              rows={4}
              placeholder='{"version":3,"spots":[…'
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
            />
            <button
              className="btn btn--primary"
              disabled={!pasteText.trim()}
              onClick={() => {
                void importFromText(pasteText);
                setPasteText('');
              }}
            >
              Import pasted backup
            </button>
          </div>
        )}
        <div className="panel__row">
          <button
            className="btn btn--dark"
            onClick={async () => {
              await clearCropCache();
              setMsg('Image cache cleared');
            }}
          >
            Clear image cache
          </button>
        </div>
        {msg && <p className="panel__msg">{msg}</p>}
      </section>

      <section className="panel">
        <h2>Sync across devices</h2>
        <SyncPanel />
      </section>

      <section className="panel">
        <h2>SkyFi archive check</h2>
        <p className="panel__hint">
          Paste your SkyFi API key to check, from the Best-days board, whether a commercial satellite photographed a
          day before you buy anything. The key stays on this device; searching is free — only ordering costs.
        </p>
        <SkyfiKeyField onSaved={() => setMsg('SkyFi key saved')} />
        <SkyfiProxyField onSaved={() => setMsg('SkyFi proxy saved')} />
        {(msg === 'SkyFi key saved' || msg === 'SkyFi proxy saved') && <p className="panel__msg">{msg}</p>}
      </section>

      <section className="panel">
        <h2>Surfline (your Premium account)</h2>
        <p className="panel__hint">
          Pulls Surfline's own swell partitions for the hour of each photo you attach — one request per photo, nothing
          else. Token: on www.surfline.com while logged in, open DevTools → Application → Cookies → copy the value of{' '}
          <code>access_token</code>. It stays on this device. Then pick the matching Surfline spot in each spot's ✎ edit
          sheet.
        </p>
        <SurflineTokenField />
      </section>

      <section className="panel">
        <h2>
          <button className="link" onClick={() => setDebug((d) => !d)}>
            {debug ? '▾' : '▸'} Debug
          </button>
        </h2>
        {debug && (
          <div className="debug">
            {schema && (
              <div className="debug__row">
                <b>Data schema</b>
                <span>
                  stored v{schema.stored} / app v{schema.current}
                  {schema.stored < schema.current ? ' — reload the page (F5) to run migrations' : ' — up to date'}
                </span>
              </div>
            )}
            {debugRows.map(({ spot, text }) => (
              <div key={spot.id} className="debug__row">
                <b>{spot.name}</b>
                <span>{text}</span>
                <button
                  className="btn btn--small"
                  onClick={() => {
                    if (window.confirm(`Re-run the full analysis for "${spot.name}"?`)) void rerunPipeline(spot);
                  }}
                >
                  Re-run
                </button>
              </div>
            ))}
            <p className="panel__hint">Tip: add ?mock=1 to the URL for offline demo data.</p>
          </div>
        )}
      </section>

      <p className="account-footer">
        Imagery: Copernicus Sentinel-2 via Element 84 Earth Search · Waves: ERA5 &amp; wave models via Open-Meteo ·
        Basemap: Esri
      </p>
    </div>
  );
}
