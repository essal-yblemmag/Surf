import { useEffect, useRef, useState } from 'react';
import { BottomSheet } from './BottomSheet';
import {
  imageFromDataTransfer, imagesFromDataTransfer, clampFraming, framedRect, dateFromFilename, DEFAULT_FRAMING,
  type Framing,
} from '../lib/userPhotos';

export interface NewPhoto {
  file: Blob;
  framing: Framing;
  /** ISO UTC datetime the photo was taken. */
  datetimeIso: string;
  label: string;
  note: string;
  /** false while more photos from the same multi-select are still queued. */
  last: boolean;
}

interface Props {
  open: boolean;
  /** Spot longitude — for the local-time hint next to the UTC hour. */
  lon: number;
  busy: boolean;
  /**
   * The previously added photo (as stored, already square) — shown as a
   * ghost inside the framing square so the next one can be lined up on the
   * same centre and scale.
   */
  referenceUrl?: string | null;
  /** Framing used for the previous photo — the starting point for this one. */
  initialFraming?: Framing;
  /** Re-attaching a picture to an existing entry: its ISO datetime, not editable. */
  fixedDate?: string;
  /** Resolves once the photo is stored — the sheet then moves to the next queued one. */
  onSave: (p: NewPhoto) => Promise<void>;
  onClose: () => void;
}

const FRAME_PX = 300; // on-screen framing square (the stored square is 1024)

/**
 * Attach your own image of the spot (Google Earth screenshot, drone shot…)
 * to the timeline with a typed date: paste it, drop it, or pick a file, then
 * drag/zoom it inside the square so the spot sits where the compass centre
 * will be.
 */
export function AddPhotoSheet({ open, lon, busy, referenceUrl, initialFraming, fixedDate, onSave, onClose }: Props) {
  const [file, setFile] = useState<Blob | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [dateFromName, setDateFromName] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [framing, setFraming] = useState<Framing>(DEFAULT_FRAMING);
  const [ghost, setGhost] = useState(0.5);
  const startFraming = initialFraming ?? DEFAULT_FRAMING;
  const [date, setDate] = useState('');
  const [hour, setHour] = useState(2);
  const [label, setLabel] = useState('Google Earth');
  const [note, setNote] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const drag = useRef<{ x: number; y: number; dx: number; dy: number } | null>(null);
  // Multi-select: the remaining files, handled one after another.
  const [queue, setQueue] = useState<File[]>([]);
  const [qi, setQi] = useState(0);
  const [batchMsg, setBatchMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFile(null);
    setFileName(null);
    setDateFromName(false);
    setPreview(null);
    setDims(null);
    setFraming(startFraming);
    setDate(fixedDate ? fixedDate.slice(0, 10) : '');
    if (fixedDate) setHour(new Date(fixedDate).getUTCHours());
    setNote('');
    setQueue([]);
    setQi(0);
    setBatchMsg(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!preview) return;
    return () => URL.revokeObjectURL(preview);
  }, [preview]);

  const take = (f: Blob | null) => {
    if (!f) return;
    setFile(f);
    setFraming(startFraming);
    setPreview(URL.createObjectURL(f));
    setNote('');
    // Pasted clipboard images arrive as "image.png" — not worth showing.
    const name = f instanceof File && f.name && !/^image\.(png|jpe?g|webp)$/i.test(f.name) ? f.name : null;
    setFileName(name);
    const parsed = name && !fixedDate ? dateFromFilename(name) : null;
    setDateFromName(!!parsed);
    if (parsed) setDate(parsed);
    else if (!fixedDate) setDate('');
  };

  /** One file → as before; several → queue them and start with the first. */
  const takeMany = (files: File[]) => {
    if (files.length === 0) return;
    if (files.length === 1 || fixedDate) {
      setQueue([]);
      setQi(0);
      take(files[0]);
      return;
    }
    const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name));
    setQueue(sorted);
    setQi(0);
    setBatchMsg(null);
    take(sorted[0]);
  };

  // Ctrl+V anywhere while the sheet is open.
  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const f = imageFromDataTransfer(e.clipboardData);
      if (f) {
        e.preventDefault();
        takeMany([f]);
      }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const inBatch = queue.length > 1;
  const remaining = inBatch ? queue.length - qi - 1 : 0;

  const saveCurrent = async () => {
    if (!file) return;
    await onSave({
      file,
      framing,
      datetimeIso: `${date}T${String(hour).padStart(2, '0')}:00:00Z`,
      label,
      note,
      last: remaining === 0,
    });
    if (remaining > 0) {
      setQi(qi + 1);
      take(queue[qi + 1]);
    }
  };

  /**
   * Fast path for a folder of dated Google Earth grabs: add the rest with
   * this framing and hour, stopping at the first file whose name has no date.
   */
  const saveAllRemaining = async () => {
    if (!file) return;
    let i = qi;
    let f: Blob = file;
    let d = date;
    for (;;) {
      const isLast = i >= queue.length - 1;
      await onSave({ file: f, framing, datetimeIso: `${d}T${String(hour).padStart(2, '0')}:00:00Z`, label, note: '', last: isLast });
      if (isLast) return;
      i++;
      const next = queue[i];
      const parsed = dateFromFilename(next.name);
      if (!parsed) {
        setQi(i);
        take(next);
        setBatchMsg(`No date in "${next.name}" — type it, then continue`);
        return;
      }
      f = next;
      d = parsed;
      setQi(i);
    }
  };

  const setClamped = (f: Framing) => setFraming(dims ? clampFraming(dims.w, dims.h, f) : f);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!dims) return;
    drag.current = { x: e.clientX, y: e.clientY, dx: framing.dx, dy: framing.dy };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    setClamped({
      ...framing,
      dx: drag.current.dx + (e.clientX - drag.current.x) / FRAME_PX,
      dy: drag.current.dy + (e.clientY - drag.current.y) / FRAME_PX,
    });
  };
  const endDrag = () => {
    drag.current = null;
  };
  const onWheel = (e: React.WheelEvent) => {
    if (!dims) return;
    e.preventDefault();
    setClamped({ ...framing, zoom: framing.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1) });
  };

  const tzOffset = Math.round(lon / 15);
  const localHour = (((hour + tzOffset) % 24) + 24) % 24;
  const valid = !!file && /^\d{4}-\d{2}-\d{2}$/.test(date);
  const rect = dims ? framedRect(dims.w, dims.h, FRAME_PX, framing) : null;

  return (
    <BottomSheet open={open} onClose={onClose}>
      <h2 className="sheet__title">
        {fixedDate
          ? `Attach the picture again · ${fixedDate.slice(0, 10)}`
          : inBatch
            ? `Photo ${qi + 1} of ${queue.length}`
            : 'Add a photo'}
      </h2>
      {batchMsg && <div className="addphoto__batchmsg">⚠ {batchMsg}</div>}
      {preview ? (
        <>
          {fileName && (
            <div className="addphoto__filename" title={fileName}>
              📄 {fileName}
              {dateFromName && <span className="addphoto__filename-tag">date read from name</span>}
            </div>
          )}
          <div
            className="addphoto__frame"
            style={{ width: FRAME_PX, height: FRAME_PX }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onWheel={onWheel}
          >
            <img
              src={preview}
              alt=""
              draggable={false}
              onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              style={rect ? { left: rect.x, top: rect.y, width: rect.w, height: rect.h } : { opacity: 0 }}
            />
            {referenceUrl && ghost > 0 && (
              <img className="addphoto__ghost" src={referenceUrl} alt="" draggable={false} style={{ opacity: ghost }} />
            )}
            <div className="addphoto__ring" />
          </div>
          {referenceUrl && (
            <div className="addphoto__framebar">
              <label>
                <span>Previous photo overlay {Math.round(ghost * 100)}%</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={ghost}
                  onChange={(e) => setGhost(Number(e.target.value))}
                />
              </label>
            </div>
          )}
          <div className="addphoto__framebar">
            <label>
              <span>Zoom {framing.zoom.toFixed(1)}×</span>
              <input
                type="range"
                min={1}
                max={6}
                step={0.1}
                value={framing.zoom}
                onChange={(e) => setClamped({ ...framing, zoom: Number(e.target.value) })}
              />
            </label>
            <button className="link" onClick={() => setFraming(DEFAULT_FRAMING)}>
              reset
            </button>
            <button className="link" onClick={() => fileRef.current?.click()}>
              other image
            </button>
          </div>
          <div className="addphoto__hint">
            Drag to move · scroll or slider to zoom · put the spot in the ring's centre
            {referenceUrl && ' · line the reef up with the previous photo showing through'}
          </div>
        </>
      ) : (
        <div
          className="addphoto__drop"
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            takeMany(imagesFromDataTransfer(e.dataTransfer));
          }}
        >
          <b>Paste (Ctrl+V), drop, or tap to choose</b>
          <small>
            Google Earth screenshots, drone or phone shots — pick several at once; dates in the file names are read
            automatically
          </small>
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple={!fixedDate}
        hidden
        onChange={(e) => {
          takeMany(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <div className="addphoto__fields" hidden={!!fixedDate}>
        <label>
          <span>Date</span>
          <input
            type="date"
            value={date}
            min="1940-01-01"
            onChange={(e) => {
              setDate(e.target.value);
              setDateFromName(false);
            }}
          />
        </label>
        <label>
          <span>Hour UTC · ≈ {String(localHour).padStart(2, '0')}:00 local</span>
          <input type="range" min={0} max={23} value={hour} onChange={(e) => setHour(Number(e.target.value))} />
        </label>
        <label>
          <span>Source</span>
          <input
            className="sheet__input"
            value={label}
            maxLength={30}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Google Earth, drone, phone…"
          />
        </label>
        <label>
          <span>Note (optional)</span>
          <input
            className="sheet__input"
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            placeholder="how it was that day"
          />
        </label>
      </div>
      <div className="sheet__note">
        <span>ⓘ</span> Swell, wind and tide for that date are fetched automatically (ERA5 reaches back to 1940).
      </div>
      <button className="btn btn--primary btn--block" disabled={!valid || busy} onClick={() => void saveCurrent()}>
        {busy ? 'Saving…' : fixedDate ? 'Attach picture' : remaining > 0 ? `Add & next (${remaining} left)` : 'Add to timeline'}
      </button>
      {remaining > 0 && (
        <button className="btn btn--dark btn--block" disabled={!valid || busy} onClick={() => void saveAllRemaining()}>
          Add all {remaining + 1} with this framing
        </button>
      )}
      <button className="btn btn--ghost btn--block" onClick={onClose}>
        Cancel
      </button>
    </BottomSheet>
  );
}
