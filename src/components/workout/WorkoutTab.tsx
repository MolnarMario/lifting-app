import { useMemo, useState } from "react";
import { TabList, TabPanel } from "../TabList";
import { UndoBar } from "../UndoBar";
import { DateBar } from "./DateBar";
import { SetLogger } from "./SetLogger";
import { LogTable } from "./LogTable";
import { ReadinessCard } from "./ReadinessCard";
import { SessionCard } from "./SessionCard";
import { NotesCard } from "./NotesCard";
import { ExercisesPane } from "./ExercisesPane";
import { MonthCalendar } from "./MonthCalendar";
import { ProgressPane } from "./ProgressPane";
import type { VolumeScope } from "./ProgressPane";
import { useDays } from "../../hooks/useDays";
import { useLibrary } from "../../hooks/useLibrary";
import { useMaxes } from "../../hooks/useMaxes";
import { useToday } from "../../hooks/useToday";
import { putBack, useUndo } from "../../hooks/useUndo";
import { exerciseOf } from "../../lib/library";
import type { ReadinessKey, SetEntry, Unit } from "../../lib/types";

interface Props {
  unit: Unit;
  /** False while another tab is showing. */
  active: boolean;
  onLoadOnBar: (weight: number) => void;
}

type Pane = "today" | "calendar" | "progress" | "exercises";

const PANES: { key: Pane; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "calendar", label: "Calendar" },
  { key: "progress", label: "Progress" },
  { key: "exercises", label: "Exercises" },
];

/** A set open for editing, as it was when it was opened, and the day it belongs to. */
interface Editing {
  date: string;
  original: SetEntry;
}

export function WorkoutTab({ unit, active, onLoadOnBar }: Props) {
  const [pane, setPane] = useState<Pane>("today");
  const [volumeScope, setVolumeScope] = useState<VolumeScope>("all");
  // Null means "whatever today is". Any other date was picked on purpose and
  // stays put past midnight, as does the day of a set being edited.
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const today = useToday();
  const date = picked ?? editing?.date ?? today;

  const { days, getDay, updateDay } = useDays();
  const { active: library, catalog, removed, addExercise, setRemoved } = useLibrary();
  const [maxes] = useMaxes();
  const { undo, offerUndo, dismissUndo } = useUndo();

  const day = getDay(date);
  const latest = useMemo(
    () => (editing === null ? null : (day.sets.find((s) => s.id === editing.original.id) ?? null)),
    [day.sets, editing],
  );

  function goTo(next: string) {
    setPicked(next === today ? null : next);
    setEditing(null);
  }

  function openDay(next: string) {
    goTo(next);
    setPane("today");
  }

  function addSets(newSets: SetEntry[]) {
    updateDay(date, (d) => ({ ...d, sets: [...d.sets, ...newSets] }));
  }

  function updateSet(next: SetEntry) {
    updateDay(date, (d) => ({
      ...d,
      // Another tab may have deleted it meanwhile; saving puts it back.
      sets: d.sets.some((s) => s.id === next.id) ? d.sets.map((s) => (s.id === next.id ? next : s)) : [...d.sets, next],
    }));
    setEditing(null);
  }

  function deleteSet(id: string) {
    const index = day.sets.findIndex((s) => s.id === id);
    const set = day.sets[index];
    if (!set) return;
    updateDay(date, (d) => ({ ...d, sets: d.sets.filter((s) => s.id !== id) }));
    if (editing?.original.id === id) setEditing(null);
    offerUndo({
      label: `${exerciseOf(set.exerciseId, catalog).name} set removed`,
      run: () => updateDay(date, (d) => ({ ...d, sets: putBack(d.sets, set, index) })),
    });
  }

  function setReadiness(key: ReadinessKey, value: number) {
    updateDay(date, (d) => ({ ...d, readiness: { ...d.readiness, [key]: value } }));
  }

  return (
    <>
      <TabList id="workout" label="Workout sections" tabs={PANES} value={pane} onChange={setPane} className="mc-tabs" tabClass="mc-tab" />

      <TabPanel id="workout" tab={pane}>
      {pane === "calendar" && <MonthCalendar days={days} catalog={catalog} unit={unit} onOpenDay={openDay} />}

      {/* Long ranges make this the heaviest thing in the app, so it is not kept
          up behind another tab. Its settings outlive it. */}
      {pane === "progress" && active && (
        <ProgressPane
          days={days}
          library={library}
          catalog={catalog}
          maxes={maxes}
          unit={unit}
          today={today}
          volumeScope={volumeScope}
          onVolumeScopeChange={setVolumeScope}
          onOpenDay={openDay}
        />
      )}

      {pane === "exercises" && (
        <ExercisesPane
          library={library}
          removed={removed}
          onAdd={addExercise}
          onRemove={(id) => setRemoved(id, true)}
          onRestore={(id) => setRemoved(id, false)}
        />
      )}

      {pane !== "today" ? null : (
      <div className="stagger">
      <DateBar date={date} today={today} onDateChange={goTo} />

      {!editing && (
        <SetLogger
          unit={unit}
          library={library}
          catalog={catalog}
          maxes={maxes}
          editing={null}
          latest={null}
          onAdd={addSets}
          onUpdate={updateSet}
          onCancelEdit={() => setEditing(null)}
          onReload={() => undefined}
        />
      )}

      <div className="card">
        <div className="card-head">
          <div className="card-title">Log</div>
          {day.sets.length > 0 && (
            <span className="card-note">
              {day.sets.length} {day.sets.length === 1 ? "set" : "sets"}
            </span>
          )}
        </div>

        <LogTable
          sets={day.sets}
          catalog={catalog}
          unit={unit}
          editingId={editing?.original.id ?? null}
          onEdit={(s) => setEditing({ date, original: s })}
          onDelete={deleteSet}
          onLoadOnBar={onLoadOnBar}
        />

        {editing && (
          <SetLogger
            unit={unit}
            library={library}
            catalog={catalog}
            maxes={maxes}
            editing={editing.original}
            latest={latest}
            onAdd={addSets}
            onUpdate={updateSet}
            onCancelEdit={() => setEditing(null)}
            onReload={(set) => setEditing({ date, original: set })}
          />
        )}
      </div>

      <ReadinessCard
        on={day.readinessOn}
        readiness={day.readiness}
        onToggle={(next) => updateDay(date, (d) => ({ ...d, readinessOn: next }))}
        onChange={setReadiness}
      />

      <SessionCard
        start={day.sessionStart}
        end={day.sessionEnd}
        manualMin={day.manualDurationMin}
        rating={day.rating}
        onStartChange={(v) => updateDay(date, (d) => ({ ...d, sessionStart: v }))}
        onEndChange={(v) => updateDay(date, (d) => ({ ...d, sessionEnd: v }))}
        onManualChange={(v) => updateDay(date, (d) => ({ ...d, manualDurationMin: v }))}
        onRatingChange={(v) => updateDay(date, (d) => ({ ...d, rating: v }))}
      />

      <NotesCard
        on={day.notesOn}
        notes={day.notes}
        onToggle={(next) => updateDay(date, (d) => ({ ...d, notesOn: next }))}
        onChange={(v) => updateDay(date, (d) => ({ ...d, notes: v }))}
      />
      </div>
      )}
      </TabPanel>

      <UndoBar undo={undo} onDismiss={dismissUndo} />
    </>
  );
}
