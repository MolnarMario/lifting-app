import { useEffect, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import type { Undo } from "../hooks/useUndo";

interface Props {
  undo: Undo | null;
  onDismiss: () => void;
}

const SHOWN_MS = 12_000;

/** "Removed · Undo", at the bottom of the screen. Stays put while it has the pointer or focus. */
export function UndoBar({ undo, onDismiss }: Props) {
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (undo === null || held) return;
    const timer = setTimeout(onDismiss, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [undo, held, onDismiss]);

  return (
    // Always in the page: a live region only announces what changes inside it.
    <div className="undo-slot" role="status">
      {undo !== null && (
        <div
          className="undo-bar"
          onPointerEnter={() => setHeld(true)}
          onPointerLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
        >
          <span>{undo.label}</span>
          <button
            className="btn btn-ghost"
            onClick={() => {
              undo.run();
              setHeld(false);
              onDismiss();
            }}
          >
            <RotateCcw aria-hidden="true" />
            Undo
          </button>
          <button
            className="day-modal-x"
            aria-label="Dismiss"
            onClick={() => {
              setHeld(false);
              onDismiss();
            }}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
