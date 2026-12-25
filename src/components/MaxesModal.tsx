import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { useMaxes } from "../hooks/useMaxes";
import { Modal } from "./Modal";
import { NumberField } from "./NumberField";
import { fromKg, toKg, roundKg } from "../lib/format";
import type { Maxes, Unit } from "../lib/types";

interface Props {
  unit: Unit;
  onClose: () => void;
}

const LIFTS: { key: keyof Maxes; label: string }[] = [
  { key: "squat", label: "Squat" },
  { key: "bench", label: "Bench" },
  { key: "deadlift", label: "Deadlift" },
];

type Draft = Record<keyof Maxes, string>;

const toText = (kg: number | null, unit: Unit) =>
  kg === null ? "" : String(Math.round(fromKg(kg, unit) * 10) / 10);

const toMax = (text: string, unit: Unit): number | null => {
  const n = Number(text);
  return text.trim() === "" || !Number.isFinite(n) || n <= 0 ? null : roundKg(toKg(n, unit));
};

function toDraft(maxes: Maxes, unit: Unit): Draft {
  return { squat: toText(maxes.squat, unit), bench: toText(maxes.bench, unit), deadlift: toText(maxes.deadlift, unit) };
}

export function MaxesModal({ unit, onClose }: Props) {
  const [maxes, setMaxes] = useMaxes();
  const [draft, setDraft] = useState<Draft>(() => toDraft(maxes, unit));

  // Another tab can change a max, or the unit, while this is open. Only fields
  // that no longer mean what is stored are rewritten, so a half-typed "102."
  // is left alone.
  useEffect(() => {
    setDraft((prev) => {
      const next = { ...prev };
      for (const { key } of LIFTS) {
        if (toMax(prev[key], unit) !== maxes[key] && prev[key] !== toText(maxes[key], unit)) {
          next[key] = toText(maxes[key], unit);
        }
      }
      return next;
    });
  }, [maxes, unit]);

  function edit(key: keyof Maxes, raw: string) {
    setDraft((prev) => ({ ...prev, [key]: raw }));
    setMaxes({ [key]: toMax(raw, unit) });
  }

  function clearAll() {
    setDraft({ squat: "", bench: "", deadlift: "" });
    setMaxes({ squat: null, bench: null, deadlift: null });
  }

  return (
    <Modal label="One-rep maxes" onClose={onClose}>
      <div className="day-modal">
        <div className="day-modal-head">
          <div className="day-modal-title">One-Rep Maxes</div>
          <button className="day-modal-x" onClick={onClose} aria-label="Close">
            <X aria-hidden="true" />
          </button>
        </div>

        <div className="day-modal-body">
          <p className="modal-note">
            Used to show percentage-of-max intensity when logging sets. Entered in {unit}, stored
            in kg.
          </p>

          <div className="maxes-fields">
            {LIFTS.map(({ key, label }) => (
              <div className="field field-inline" key={key}>
                <span className="field-label">{label}</span>
                <NumberField
                  label={`${label} one-rep max`}
                  value={draft[key]}
                  onChange={(next) => edit(key, next)}
                  step={unit === "kg" ? 2.5 : 5}
                  suffix={unit}
                  placeholder="—"
                />
              </div>
            ))}
          </div>
        </div>

        <div className="day-modal-foot">
          <button className="btn btn-danger" onClick={clearAll}>
            Clear
          </button>
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
