import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Pencil, Plus } from "lucide-react";
import { NumberField } from "../NumberField";
import { ExercisePicker } from "./ExercisePicker";
import { KNEE_GEAR } from "../../data/exercises";
import { convert, decimalInput, fromKg, toKg, roundKg, uid, formatWeight } from "../../lib/format";
import { same } from "../../lib/merge";
import type { Exercise, IntensityType, Maxes, SetEntry, Stance, Unit } from "../../lib/types";

interface Props {
  unit: Unit;
  /** What the picker offers. */
  library: Exercise[];
  /** Every definition, for a set whose exercise has since been removed. */
  catalog: Exercise[];
  maxes: Maxes;
  /** The set being edited, as it was when editing began. */
  editing: SetEntry | null;
  /** The same set as it is saved now; null once it is gone. */
  latest: SetEntry | null;
  onAdd: (sets: SetEntry[]) => void;
  onUpdate: (set: SetEntry) => void;
  onCancelEdit: () => void;
  /** Start over from the saved version of the set. */
  onReload: (set: SetEntry) => void;
}

const RPE_VALUES = [6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10];

/** Which stored 1RM, if any, a given exercise is measured against. */
function maxForExercise(exerciseId: string, maxes: Maxes): number | null {
  if (exerciseId === "def-squat") return maxes.squat;
  if (exerciseId === "def-bench-press") return maxes.bench;
  if (exerciseId === "def-deadlift") return maxes.deadlift;
  return null;
}

/** Earlier versions deleted definitions outright. What the set recorded says enough to edit it. */
function standIn(set: SetEntry): Exercise {
  return {
    id: set.exerciseId,
    name: "Unknown exercise",
    group: "Other",
    hasStance: set.stance !== undefined,
    belt: set.beltless !== undefined,
    straps: set.straps !== undefined,
    kneeGear: typeof set.kneeGear === "string",
  };
}

function displayWeight(kg: number, unit: Unit): string {
  return String(Math.round(fromKg(kg, unit) * 100) / 100);
}

export function SetLogger({
  unit,
  library,
  catalog,
  maxes,
  editing,
  latest,
  onAdd,
  onUpdate,
  onCancelEdit,
  onReload,
}: Props) {
  const [exerciseId, setExerciseId] = useState<string | null>(null);
  const [weight, setWeight] = useState("");
  const [reps, setReps] = useState("");
  const [setCount, setSetCount] = useState("1");
  const [stance, setStance] = useState<Stance>("conventional");
  const [intensityType, setIntensityType] = useState<IntensityType>("none");
  const [intensityValue, setIntensityValue] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  /** The count was cleared because the new exercise measures something else. */
  const [recount, setRecount] = useState(false);
  const [beltless, setBeltless] = useState(false);
  const [straps, setStraps] = useState(false);
  const [kneeGear, setKneeGear] = useState<string>(KNEE_GEAR[0].value);

  const isEditing = editing !== null;

  // `editing` is a snapshot, so this runs once per set opened, not each time the
  // saved set changes underneath the draft.
  useEffect(() => {
    if (!editing) return;
    setRecount(false);
    setExerciseId(editing.exerciseId);
    setWeight(displayWeight(editing.weight, unit));
    setReps(String(editing.reps));
    setStance(editing.stance ?? "conventional");
    setIntensityType(editing.intensityType);
    setIntensityValue(editing.intensityValue === null ? "" : String(editing.intensityValue));
    setBeltless(editing.beltless ?? false);
    setStraps(editing.straps ?? false);
    setKneeGear(editing.kneeGear ?? KNEE_GEAR[0].value);
    // `unit` is intentionally excluded: re-running on a unit switch would
    // overwrite what the user has typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const ownExercise = editing !== null && editing.exerciseId === exerciseId;
  const exercise =
    (ownExercise ? catalog : library).find((e) => e.id === exerciseId) ?? (ownExercise ? standIn(editing) : null);
  // What the set recorded beats what the exercise says now.
  const isTimed = (e: Exercise | null) =>
    (editing?.measure && editing.exerciseId === e?.id ? editing.measure === "seconds" : e?.timed) ?? false;
  const timed = isTimed(exercise);

  const weightNum = Number(weight);
  const repsNum = Number(reps);
  const countNum = Number(setCount);
  const intensityNum = Number(intensityValue);

  // Zero is a real weight: a plank, a pull-up or a dip at bodyweight.
  const weightOk = weight.trim() !== "" && Number.isFinite(weightNum) && weightNum >= 0;
  const repsOk = reps.trim() !== "" && Number.isInteger(repsNum) && repsNum >= 1;
  const countOk = isEditing || (Number.isInteger(countNum) && countNum >= 1 && countNum <= 20);
  const intensityOk =
    intensityType === "none" ||
    (intensityValue.trim() !== "" &&
      !Number.isNaN(intensityNum) &&
      intensityNum > 0 &&
      (intensityType === "rpe" ? intensityNum <= 10 : intensityNum <= 200));

  const canSubmit = exercise !== null && weightOk && repsOk && countOk && intensityOk;

  const relevantMax = exercise ? maxForExercise(exercise.id, maxes) : null;
  const impliedWeight =
    intensityType === "pct" && relevantMax !== null && intensityOk
      ? fromKg(relevantMax, unit) * (intensityNum / 100)
      : null;

  /**
   * Asking for a percentage of a known max is asking for that weight, so fill
   * it in. Driven from the two actions that change the request (typing the
   * percentage, picking the lift) rather than from an effect: an effect also
   * fires when a saved set is opened for editing, and would overwrite the
   * weight actually lifted with today's percentage of today's max.
   *
   * A set being edited is never recalculated: its weight is a record of what
   * was lifted. The button under the percentage does it on request.
   */
  function fillFromPercent(liftId: string | null, pctText: string) {
    if (isEditing) return;
    const max = liftId === null ? null : maxForExercise(liftId, maxes);
    const pct = Number(pctText);
    if (intensityType !== "pct" || max === null || pctText.trim() === "" || !(pct > 0) || pct > 200) return;
    setWeight(String(Math.round(fromKg(max, unit) * (pct / 100) * 100) / 100));
  }

  // A new max for the lift already on screen is a change to the request too,
  // so the weight follows it. Only when the lift itself stayed the same: a lift
  // change comes from picking, which is handled there.
  const lastMax = useRef({ exerciseId, max: relevantMax });
  useEffect(() => {
    const prev = lastMax.current;
    lastMax.current = { exerciseId, max: relevantMax };
    if (prev.exerciseId === exerciseId && prev.max !== relevantMax) fillFromPercent(exerciseId, intensityValue);
    // Keyed on the lift and its max; the percentage is read as it stands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [relevantMax, exerciseId]);

  // The weight box holds a number in the displayed unit. When the unit flips,
  // convert what is typed, or saving would read 100 (kg) as 100 lb.
  const shownUnit = useRef(unit);
  useEffect(() => {
    if (shownUnit.current === unit) return;
    const from = shownUnit.current;
    shownUnit.current = unit;
    setWeight((w) => {
      const n = Number(w);
      return w.trim() === "" || !Number.isFinite(n) ? w : String(Math.round(convert(n, from, unit) * 100) / 100);
    });
  }, [unit]);

  function pick(next: Exercise) {
    // 60 seconds is not 60 reps.
    if (isTimed(next) !== timed && exercise !== null && reps.trim() !== "") {
      setReps("");
      setRecount(true);
    }
    setExerciseId(next.id);
    fillFromPercent(next.id, intensityValue);
    setPickerOpen(false);
  }

  function reset() {
    setRecount(false);
    setWeight("");
    setReps("");
    setSetCount("1");
    setIntensityValue("");
  }

  function buildBase() {
    return {
      exerciseId: exercise!.id,
      weight: roundKg(toKg(weightNum, unit)),
      reps: repsNum,
      measure: timed ? ("seconds" as const) : ("reps" as const),
      intensityType,
      intensityValue: intensityType === "none" ? null : intensityNum,
      ...(exercise!.hasStance ? { stance } : {}),
      ...(exercise!.belt ? { beltless } : {}),
      ...(exercise!.straps ? { straps } : {}),
      ...(exercise!.kneeGear ? { kneeGear } : {}),
    };
  }

  function submit() {
    if (!canSubmit) return;

    if (editing) {
      // Built from scratch around the ids: anything carried over from the old set
      // could belong to the exercise it used to be. If it still is that exercise,
      // gear the form does not offer for it is part of the record and stays.
      const { stance, beltless, straps, kneeGear } = editing;
      const recorded = ownExercise ? { stance, beltless, straps, kneeGear } : {};
      onUpdate({ id: editing.id, groupId: editing.groupId, ...recorded, ...buildBase() });
      return;
    }

    const groupId = uid();
    const base = buildBase();
    onAdd(Array.from({ length: countNum }, () => ({ id: uid(), groupId, ...base })));
    reset();
  }

  const body = (
    <>
      <div className="select">
        <button
          className={pickerOpen ? "select-btn open" : "select-btn"}
          onClick={() => setPickerOpen(true)}
          aria-haspopup="dialog"
        >
          {exercise ? exercise.name : <span className="ph">Choose an exercise</span>}
          <ChevronDown aria-hidden="true" />
        </button>
      </div>

      <div className="fields-row">
        <div className="field">
          <span className="field-label">Weight</span>
          <NumberField
            label="Weight"
            value={weight}
            onChange={setWeight}
            step={unit === "kg" ? 2.5 : 5}
            steps={unit === "kg" ? [5, 10] : [10, 25]}
            suffix={unit}
            placeholder="0"
          />
        </div>

        <div className="field">
          <span className="field-label">{timed ? "Seconds" : "Reps"}</span>
          <NumberField
            label={timed ? "Seconds held" : "Reps"}
            value={reps}
            onChange={(next) => {
              setReps(next);
              setRecount(false);
            }}
            step={timed ? 5 : 1}
            placeholder="0"
          />
        </div>

        {!isEditing && (
          <div className="field">
            <span className="field-label">Sets</span>
            <NumberField label="Number of sets" value={setCount} onChange={setSetCount} step={1} />
          </div>
        )}
      </div>

      {recount && (
        <p className="hint" role="status">
          {exercise?.name} is counted in {timed ? "seconds" : "reps"}. Enter how many.
        </p>
      )}

      {exercise?.hasStance && (
        <div className="intensity">
          <div className="intensity-label">Stance</div>
          <div className="seg subtle">
            {(["conventional", "sumo"] as const).map((s) => (
              <button
                key={s}
                className={stance === s ? "seg-opt on" : "seg-opt"}
                onClick={() => setStance(s)}
              >
                {s === "conventional" ? "Conv" : "Sumo"}
              </button>
            ))}
          </div>
        </div>
      )}

      {(exercise?.belt || exercise?.straps || exercise?.kneeGear) && (
        <div className="intensity">
          <div className="intensity-label">Gear</div>
          <div className="intensity-row">
            {exercise.belt && (
              <button
                type="button"
                className="check-row"
                aria-pressed={beltless}
                onClick={() => setBeltless((v) => !v)}
              >
                <span className={beltless ? "checkbox on" : "checkbox"}>
                  {beltless && <Check aria-hidden="true" />}
                </span>
                <span className="ct">Beltless</span>
              </button>
            )}

            {exercise.straps && (
              <button
                type="button"
                className="check-row"
                aria-pressed={straps}
                onClick={() => setStraps((v) => !v)}
              >
                <span className={straps ? "checkbox on" : "checkbox"}>
                  {straps && <Check aria-hidden="true" />}
                </span>
                <span className="ct">Straps</span>
              </button>
            )}
          </div>

          {exercise.kneeGear && (
            <div className="intensity-row" style={{ marginTop: 10 }}>
              <div className="seg subtle">
                {KNEE_GEAR.map((g) => (
                  <button
                    key={g.value}
                    className={kneeGear === g.value ? "seg-opt on" : "seg-opt"}
                    onClick={() => setKneeGear(g.value)}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="intensity">
        <div className="intensity-label">Intensity</div>
        <div className="intensity-row">
          <div className="seg subtle">
            {(
              [
                ["none", "—"],
                ["rpe", "RPE"],
                ["pct", "%"],
              ] as const
            ).map(([type, label]) => (
              <button
                key={type}
                className={intensityType === type ? "seg-opt on" : "seg-opt"}
                onClick={() => {
                  setIntensityType(type);
                  setIntensityValue("");
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {intensityType === "rpe" && (
            <div className="chips">
              {RPE_VALUES.map((v) => (
                <button
                  key={v}
                  className={intensityNum === v ? "chip on" : "chip"}
                  onClick={() => setIntensityValue(String(v))}
                >
                  {v}
                </button>
              ))}
            </div>
          )}

          {intensityType === "pct" && (
            <div className="inline-num">
              <input
                type="text"
                inputMode="decimal"
                value={intensityValue}
                aria-label="Percentage of one-rep max"
                onChange={(e) => {
                  const next = decimalInput(e.target.value);
                  if (next === null) return;
                  setIntensityValue(next);
                  fillFromPercent(exerciseId, next);
                }}
              />
              <span className="sfx">%</span>
            </div>
          )}
        </div>

        {impliedWeight !== null && (
          <p className="hint">
            {intensityNum}% of your {exercise?.name.toLowerCase()} max is{" "}
            {formatWeight(impliedWeight, unit)} {unit}.
            {isEditing && Math.abs(impliedWeight - weightNum) >= 0.01 && (
              <>
                {" "}
                <button
                  type="button"
                  className="mc-ub"
                  onClick={() => setWeight(String(Math.round(impliedWeight * 100) / 100))}
                >
                  Use that weight
                </button>
              </>
            )}
          </p>
        )}
      </div>
    </>
  );

  if (isEditing) {
    return (
      <div className="set-editor">
        <div className="set-editor-head">
          <div className="set-editor-title">
            <Pencil aria-hidden="true" />
            Edit set
          </div>
        </div>

        {editing !== null && !same(latest, editing) && (
          <div className="warn-banner info" role="status">
            <div className="warn-text">
              {latest === null
                ? "This set was deleted in another tab. Saving puts it back."
                : "This set was changed in another tab while you were editing. Saving replaces that change."}
              <div className="warn-actions">
                <button className="btn btn-ghost" onClick={() => (latest === null ? onCancelEdit() : onReload(latest))}>
                  {latest === null ? "Leave it deleted" : "Load the other version"}
                </button>
              </div>
            </div>
          </div>
        )}

        {body}

        <div className="add-bar">
          <button className="btn btn-primary" disabled={!canSubmit} onClick={submit}>
            Save
          </button>
          <button className="btn btn-ghost" onClick={onCancelEdit}>
            Cancel
          </button>
        </div>

        {pickerOpen && (
          <ExercisePicker
            library={library}
            selectedId={exerciseId}
            onPick={pick}
            onClose={() => setPickerOpen(false)}
          />
        )}
      </div>
    );
  }

  return (
    <div className="card">
      <div className="card-head">
        <div className="card-title">
          <span className="dot" />
          Log sets
        </div>
        {impliedWeight !== null && <span className="auto-note">Auto from 1RM</span>}
      </div>

      {body}

      <div className="add-bar">
        <button className="btn btn-primary" disabled={!canSubmit} onClick={submit}>
          <Plus aria-hidden="true" />
          {countNum > 1 ? `Add ${countNum} sets` : "Add set"}
        </button>
      </div>

      {pickerOpen && (
        <ExercisePicker
          library={library}
          selectedId={exerciseId}
          onPick={pick}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );
}
