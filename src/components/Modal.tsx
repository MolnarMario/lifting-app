import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";

interface Props {
  /** What a screen reader announces the dialog as. */
  label: string;
  onClose: () => void;
  /** The dialog covers the page, so its class styles the backdrop. */
  className?: string;
  children: ReactNode;
}

/**
 * Every dialog in the app. The native element keeps focus inside, makes the
 * page behind it inert and handles Escape; this adds closing on a backdrop
 * click and putting focus back where it was.
 *
 * Mark the field that should have focus first with `data-autofocus`.
 */
export function Modal({ label, onClose, className = "day-modal-backdrop", children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={`modal ${className}`}
      aria-label={label}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onCancel={(event) => {
        // Backing out of a file chooser inside the dialog sends this too.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onClose={() => {
        // Browsers let a second Escape through whatever the page says.
        if (ref.current && !ref.current.open) onClose();
      }}
    >
      {children}
    </dialog>
  );
}
