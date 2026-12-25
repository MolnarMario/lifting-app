import { useState } from "react";

interface Props {
  label: string;
  /** Shown after the first press, naming what the second one does. */
  confirm: string;
  onConfirm: () => void;
}

/** For things that cannot be undone: the first press asks, the second acts. */
export function ConfirmButton({ label, confirm, onConfirm }: Props) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      className={armed ? "btn btn-danger armed" : "btn btn-danger"}
      onClick={() => {
        if (armed) onConfirm();
        setArmed(!armed);
      }}
      onBlur={() => setArmed(false)}
    >
      {armed ? confirm : label}
    </button>
  );
}
