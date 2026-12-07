import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useSpots } from '../lib/spotStore';
import { loadImagery, loadCropBlob } from '../lib/storage';
import { bestByEnergy } from '../lib/sorting';
import { getSeenCount } from '../lib/seen';
import { Avatar } from '../components/Avatar';
import type { Spot } from '../lib/types';

interface CardInfo {
  kept: number;
  total: number;
  /** Kept images added since the spot was last opened. */
  fresh: number;
  coverUrl: string | null;
}

/** Folders ARE the manual region tag; this is the "no folder" bucket's key. */
const UNFILED = '';
const COLLAPSED_KEY = 'sv.folders.collapsed';

interface Folder {
  name: string;
  spots: Spot[];
}

/** Group in order of first appearance; unfiled spots last. */
function groupByFolder(spots: Spot[]): Folder[] {
  const map = new Map<string, Spot[]>();
  for (const s of spots) {
    const k = s.region?.trim() || UNFILED;
    const arr = map.get(k) ?? [];
    arr.push(s);
    map.set(k, arr);
  }
  const folders = [...map.entries()].filter(([k]) => k !== UNFILED).map(([name, spots]) => ({ name, spots }));
  const unfiled = map.get(UNFILED);
  if (unfiled) folders.push({ name: UNFILED, spots: unfiled });
  return folders;
}

type DropTarget = { kind: 'card'; id: string; before: boolean } | { kind: 'folder'; name: string } | { kind: 'new' } | null;

export default function HomePage() {
  const { spots, ready, updateSpot, updateMany, setSpotsOrder, deleteSpot } = useSpots();
  const navigate = useNavigate();
  const [info, setInfo] = useState<Record<string, CardInfo | null>>({});
  const [menuFor, setMenuFor] = useState<string | null>(null); // spot id or `folder:<name>`
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [moveFor, setMoveFor] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  const folders = useMemo(() => groupByFolder(spots), [spots]);
  const folderNames = folders.map((f) => f.name).filter((n) => n !== UNFILED);

  // ---- drag to reorder / refile (pointer events: works with mouse and touch) ----
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [target, setTarget] = useState<DropTarget>(null);
  const dragRef = useRef<{ id: string; target: DropTarget }>({ id: '', target: null });

  useEffect(() => {
    let alive = true;
    const urls: string[] = [];
    (async () => {
      const next: Record<string, CardInfo | null> = {};
      for (const s of spots) {
        const img = await loadImagery(s.id);
        if (!img) {
          next[s.id] = null; // never analyzed — waiting for a batch run
          continue;
        }
        const kept = img.items.filter((i) => i.screen?.verdict === 'keep');
        const seen = getSeenCount(s.id);
        // Cover: the user's pick, else the most energetic day.
        const coverId = s.coverItemId ?? bestByEnergy(kept.filter((i) => i.cond), 1)[0]?.id;
        let coverUrl: string | null = null;
        if (coverId) {
          try {
            const blob = await loadCropBlob(s.id, coverId);
            if (blob) {
              coverUrl = URL.createObjectURL(blob);
              urls.push(coverUrl);
            }
          } catch {
            /* thumbnail optional */
          }
        }
        next[s.id] = {
          kept: kept.length,
          total: img.items.length,
          fresh: seen === null ? 0 : Math.max(0, kept.length - seen),
          coverUrl,
        };
      }
      if (alive) setInfo(next);
    })();
    return () => {
      alive = false;
      for (const u of urls) URL.revokeObjectURL(u);
    };
  }, [spots]);

  // Close any open menu on outside click / Escape.
  useEffect(() => {
    if (!menuFor && !moveFor) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      setMenuFor(null);
      setMoveFor(null);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menuFor, moveFor]);

  const toggleCollapsed = (name: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      } catch {
        /* per-viewer convenience */
      }
      return next;
    });
  };

  const commitRename = () => {
    if (!renaming) return;
    const name = renaming.value.trim();
    if (name) void updateSpot(renaming.id, { name });
    setRenaming(null);
  };

  const removeSpot = (s: Spot) => {
    setMenuFor(null);
    if (window.confirm(`Delete "${s.name}" and all its cached imagery?`)) void deleteSpot(s.id);
  };

  const moveToFolder = (id: string, folder: string | null) => {
    const name = folder === null ? window.prompt('New folder name')?.trim() : folder;
    if (folder === null && !name) return;
    void updateSpot(id, { region: name || undefined });
    setMoveFor(null);
    setMenuFor(null);
  };

  const renameFolder = (from: string) => {
    const to = window.prompt('Rename folder', from)?.trim();
    setMenuFor(null);
    if (!to || to === from) return;
    void updateMany(folders.find((f) => f.name === from)?.spots.map((s) => s.id) ?? [], { region: to });
  };

  const ungroupFolder = (name: string) => {
    setMenuFor(null);
    void updateMany(folders.find((f) => f.name === name)?.spots.map((s) => s.id) ?? [], { region: undefined });
  };

  /** Apply a drop: refile and/or reorder, then persist the flattened folder order. */
  const applyDrop = (id: string, t: DropTarget) => {
    if (!t) return;
    const moving = spots.find((s) => s.id === id);
    if (!moving) return;
    let region: string | undefined = moving.region;
    const next = folders.map((f) => ({ name: f.name, spots: f.spots.filter((s) => s.id !== id) }));
    if (t.kind === 'new') {
      const name = window.prompt('New folder name')?.trim();
      if (!name) return;
      region = name;
      next.splice(next.length - (next[next.length - 1]?.name === UNFILED ? 1 : 0), 0, { name, spots: [moving] });
    } else if (t.kind === 'folder') {
      region = t.name || undefined;
      const f = next.find((x) => x.name === t.name);
      if (f) f.spots.unshift(moving);
      else next.push({ name: t.name, spots: [moving] });
    } else {
      if (t.id === id) return;
      const f = next.find((x) => x.spots.some((s) => s.id === t.id));
      if (!f) return;
      region = f.name || undefined;
      const at = f.spots.findIndex((s) => s.id === t.id) + (t.before ? 0 : 1);
      f.spots.splice(at, 0, moving);
    }
    if ((region ?? undefined) !== (moving.region ?? undefined)) void updateSpot(id, { region });
    void setSpotsOrder(next.flatMap((f) => f.spots.map((s) => s.id)));
  };

  const onHandleDown = (e: React.PointerEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    dragRef.current = { id, target: null };
    setDragId(id);
    setDragPos({ x: e.clientX, y: e.clientY });
    const move = (ev: PointerEvent) => {
      setDragPos({ x: ev.clientX, y: ev.clientY });
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      let t: DropTarget = null;
      const card = el?.closest<HTMLElement>('[data-spot-id]');
      const folder = el?.closest<HTMLElement>('[data-folder]');
      const fresh = el?.closest<HTMLElement>('[data-new-folder]');
      if (card) {
        const r = card.getBoundingClientRect();
        t = { kind: 'card', id: card.dataset.spotId!, before: ev.clientY < r.top + r.height / 2 };
      } else if (fresh) {
        t = { kind: 'new' };
      } else if (folder) {
        t = { kind: 'folder', name: folder.dataset.folder! };
      }
      dragRef.current.target = t;
      setTarget(t);
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      const { id: moved, target: t } = dragRef.current;
      setDragId(null);
      setDragPos(null);
      setTarget(null);
      applyDrop(moved, t);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
  };

  const dragging = dragId ? spots.find((s) => s.id === dragId) : null;

  const renderCard = (s: Spot) => {
    const i = info[s.id];
    const isTarget = target?.kind === 'card' && target.id === s.id;
    const cls =
      'spot-card' +
      (dragId === s.id ? ' is-dragging' : '') +
      (isTarget ? (target.before ? ' drop-before' : ' drop-after') : '');
    return (
      <div
        key={s.id}
        className={cls}
        data-spot-id={s.id}
        role="button"
        tabIndex={0}
        onClick={() => !renaming && navigate(`/spot/${s.id}`)}
        onKeyDown={(e) => e.key === 'Enter' && navigate(`/spot/${s.id}`)}
      >
        <button
          className="spot-card__handle"
          aria-label="Drag to reorder or move to a folder"
          title="Drag to reorder or move to a folder"
          onPointerDown={(e) => onHandleDown(e, s.id)}
          onClick={(e) => e.stopPropagation()}
        >
          ⠿
        </button>
        {i?.coverUrl ? <img className="spot-card__cover" src={i.coverUrl} alt="" /> : <Avatar name={s.name} />}
        <div className="spot-card__name">
          {renaming?.id === s.id ? (
            <input
              className="spot-card__rename"
              value={renaming.value}
              autoFocus
              maxLength={40}
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onChange={(e) => setRenaming({ id: s.id, value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') setRenaming(null);
              }}
              onBlur={commitRename}
            />
          ) : (
            <span>{s.name}</span>
          )}
          <span className="secret-badge">
            <svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor">
              <path d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z" />
            </svg>
            SECRET
          </span>
          {i && i.fresh > 0 && <span className="new-badge">+{i.fresh} new</span>}
        </div>
        {i === null ? (
          <span className="spot-card__count spot-card__count--pending">not analyzed</span>
        ) : (
          i && <span className="spot-card__count">{i.kept} img</span>
        )}
        <div className="spot-card__actions" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
          <button
            className="spot-card__more"
            aria-label="Spot actions"
            onClick={() => {
              setMoveFor(null);
              setMenuFor(menuFor === s.id ? null : s.id);
            }}
          >
            ⋯
          </button>
          {menuFor === s.id && (
            <div className="card-menu" role="menu">
              <button
                onClick={() => {
                  setMenuFor(null);
                  setRenaming({ id: s.id, value: s.name });
                }}
              >
                ✎ Rename
              </button>
              <button onClick={() => setMoveFor(moveFor === s.id ? null : s.id)}>📁 Move to folder…</button>
              {moveFor === s.id && (
                <div className="card-menu__sub">
                  {folderNames.map((n) => (
                    <button key={n} onClick={() => moveToFolder(s.id, n)} className={s.region === n ? 'is-current' : ''}>
                      {n}
                    </button>
                  ))}
                  <button onClick={() => moveToFolder(s.id, null)}>＋ New folder…</button>
                  {s.region && <button onClick={() => moveToFolder(s.id, '')}>No folder</button>}
                </div>
              )}
              <button className="is-danger" onClick={() => removeSpot(s)}>
                🗑 Delete
              </button>
            </div>
          )}
        </div>
        <svg className="spot-card__chevron" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="m9 5 7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    );
  };

  return (
    <div className={`page${dragId ? ' is-dragging-spot' : ''}`}>
      <header className="home-header">
        <div className="home-logo">
          <svg viewBox="0 0 40 24" width="34" height="21">
            <path d="M2 16 Q7 8 12 14 T22 14 T32 12 Q36 10 38 7 V19 Q20 24 2 20 Z" fill="#0f6fb6" />
          </svg>
          <span>surfspots</span>
          <em className="pro-badge">PRO</em>
        </div>
        <div className="home-actions">
          <Link to="/search" className="icon-btn" aria-label="Search">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.8-3.8" strokeLinecap="round" />
            </svg>
          </Link>
          <Link to="/account" className="icon-btn" aria-label="Account">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="8" r="3.5" />
              <path d="M4.5 20c1.5-3.5 4.2-5 7.5-5s6 1.5 7.5 5" strokeLinecap="round" />
            </svg>
          </Link>
        </div>
      </header>

      {ready && spots.length === 0 && (
        <div className="home-empty">No secret spots yet — add your first one from the map.</div>
      )}

      <div className="spot-list">
        {folders.map((f) => {
          const isUnfiled = f.name === UNFILED;
          const open = !collapsed.has(f.name) || !!dragId; // everything opens while dragging
          const isTarget = target?.kind === 'folder' && target.name === f.name;
          return (
            <section key={f.name || '__unfiled'} className={`folder${isTarget ? ' is-target' : ''}`}>
              {(folders.length > 1 || !isUnfiled) && (
                <div className="folder__head" data-folder={f.name}>
                  <button className="folder__toggle" onClick={() => toggleCollapsed(f.name)}>
                    <span className={`folder__chev${open ? ' is-open' : ''}`}>▸</span>
                    <span className="folder__name">{isUnfiled ? 'No folder' : f.name}</span>
                    <span className="folder__count">{f.spots.length}</span>
                  </button>
                  {!isUnfiled && (
                    <div className="spot-card__actions" onPointerDown={(e) => e.stopPropagation()}>
                      <button className="spot-card__more" aria-label="Folder actions" onClick={() => setMenuFor(menuFor === `folder:${f.name}` ? null : `folder:${f.name}`)}>
                        ⋯
                      </button>
                      {menuFor === `folder:${f.name}` && (
                        <div className="card-menu" role="menu">
                          <button onClick={() => renameFolder(f.name)}>✎ Rename folder</button>
                          <button onClick={() => ungroupFolder(f.name)}>📂 Ungroup (keep spots)</button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
              {open && <div className="folder__body">{f.spots.map(renderCard)}</div>}
            </section>
          );
        })}
        {dragId && (
          <div className={`folder__new${target?.kind === 'new' ? ' is-target' : ''}`} data-new-folder="1">
            ＋ Drop here to make a new folder
          </div>
        )}
      </div>

      {dragging && dragPos && (
        <div className="drag-ghost" style={{ left: dragPos.x, top: dragPos.y }}>
          ⠿ {dragging.name}
        </div>
      )}

      <button className="find-add" onClick={() => navigate('/search')}>
        <span>＋</span> Find &amp; add spots
      </button>

      {spots.length > 1 && (
        <button className="day-compare" onClick={() => navigate('/day')}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
            <path d="M3.5 9.5h17M8 3v4M16 3v4" strokeLinecap="round" />
          </svg>
          Same day across spots
        </button>
      )}
    </div>
  );
}
