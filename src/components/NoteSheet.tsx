import { useEffect, useState } from 'react';
import { BottomSheet } from './BottomSheet';

interface Props {
  open: boolean;
  dateLabel: string;
  initial: string;
  onSave: (note: string) => void;
  onClose: () => void;
}

/** Free-text note editor for one image — the guidebook entry. */
export function NoteSheet({ open, dateLabel, initial, onSave, onClose }: Props) {
  const [text, setText] = useState(initial);
  useEffect(() => {
    if (open) setText(initial);
  }, [open, initial]);

  return (
    <BottomSheet open={open} onClose={onClose}>
      <h2 className="sheet__title">Note</h2>
      <div className="sheet__coords">{dateLabel}</div>
      <textarea
        className="sheet__input notesheet__area"
        placeholder="What do you know about this day? (how it broke, crowd, where it worked…)"
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={2000}
        autoFocus
        rows={5}
      />
      <button
        className="btn btn--primary btn--block"
        onClick={() => {
          onSave(text);
          onClose();
        }}
      >
        Save note
      </button>
      <button className="btn btn--ghost btn--block" onClick={onClose}>
        Cancel
      </button>
    </BottomSheet>
  );
}
