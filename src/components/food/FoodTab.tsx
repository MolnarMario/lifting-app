import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { TodayPane } from "./TodayPane";
import { PantryPane } from "./PantryPane";
import { GoalsPane } from "./GoalsPane";
import { FoodCalendar } from "./FoodCalendar";
import { TrendsPane } from "./TrendsPane";
import { ScanModal } from "./ScanModal";
import { TabList, TabPanel } from "../TabList";
import { UndoBar } from "../UndoBar";
import { useFood } from "../../hooks/useFood";
import { useToday } from "../../hooks/useToday";
import { putBack, useUndo } from "../../hooks/useUndo";
import { DEFAULT_FOODS } from "../../data/foods";
import { entryFor } from "../../lib/food";
import type { Food, FoodEntry } from "../../lib/food";
import { latestBodyweight } from "../../lib/stats";
import type { Unit } from "../../lib/types";

interface Props {
  unit: Unit;
  /** False while another tab is showing. */
  active: boolean;
}

type Pane = "today" | "trends" | "pantry" | "goals";

export function FoodTab({ unit, active }: Props) {
  const [pane, setPane] = useState<Pane>("today");
  // Null means "whatever today is"; any other date was picked and stays put.
  const [picked, setPicked] = useState<string | null>(null);
  const today = useToday();
  const date = picked ?? today;
  const [calendarOpen, setCalendarOpen] = useState(false);
  /** The day being scanned for, fixed when the scanner opens. Null while it is closed. */
  const [scanDate, setScanDate] = useState<string | null>(null);
  const { days, goals, pantry, hidden, getDay, updateDay, setGoals, addFood, removeFood, restoreFood, returnFood } = useFood();
  const { undo, offerUndo, dismissUndo } = useUndo();

  // Per-kg targets need a weight; the most recent one on or before today is the
  // best guess, since bodyweight is not logged every day.
  const bodyweight = useMemo(() => latestBodyweight(days, today), [days, today]);

  const goTo = (next: string) => setPicked(next === today ? null : next);

  function removeEntry(entry: FoodEntry) {
    const index = getDay(date).entries.findIndex((e) => e.id === entry.id);
    updateDay(date, (d) => ({ ...d, entries: d.entries.filter((e) => e.id !== entry.id) }));
    offerUndo({
      label: `${entry.name} removed`,
      run: () => updateDay(date, (d) => ({ ...d, entries: putBack(d.entries, entry, index) })),
    });
  }

  function removeFromPantry(food: Food) {
    const builtIn = DEFAULT_FOODS.some((f) => f.id === food.id);
    removeFood(food.id);
    offerUndo({
      label: `${food.name} removed from the pantry`,
      run: () => (builtIn ? restoreFood(food.id) : returnFood(food)),
    });
  }

  const tabs: { key: Pane; label: ReactNode }[] = [
    { key: "today", label: "Today" },
    { key: "trends", label: "Trends" },
    {
      key: "pantry",
      label: (
        <>
          Pantry
          {pantry.length > 0 && <span className="mc-badge">{pantry.length}</span>}
        </>
      ),
    },
    { key: "goals", label: "Goals" },
  ];

  return (
    <div className="mc">
      <TabList id="food" label="Food sections" tabs={tabs} value={pane} onChange={setPane} className="mc-tabs" tabClass="mc-tab" />

      <TabPanel id="food" tab={pane}>
        {pane === "today" && (
          <TodayPane
            date={date}
            onDateChange={goTo}
            day={getDay(date)}
            pantry={pantry}
            goals={goals}
            unit={unit}
            onUpdateDay={(patch) => updateDay(date, patch)}
            onRemoveEntry={removeEntry}
            onOpenGoals={() => setPane("goals")}
            onOpenCalendar={() => setCalendarOpen(true)}
            onOpenScan={() => setScanDate(date)}
          />
        )}

        {/* Its charts are too heavy to keep up behind another tab. */}
        {pane === "trends" && active && (
          <TrendsPane
            days={days}
            goals={goals}
            unit={unit}
            today={today}
            onOpenDay={(next) => {
              goTo(next);
              setPane("today");
            }}
            onOpenGoals={() => setPane("goals")}
          />
        )}

        {pane === "pantry" && (
          <PantryPane
            pantry={pantry}
            hidden={hidden}
            onAdd={addFood}
            onRemove={removeFromPantry}
            onRestore={restoreFood}
            onOpenScan={() => setScanDate(date)}
          />
        )}

        {pane === "goals" && <GoalsPane goals={goals} onChange={setGoals} unit={unit} bodyweight={bodyweight} />}
      </TabPanel>

      {scanDate !== null && (
        <ScanModal
          pantry={pantry}
          date={scanDate}
          onClose={() => setScanDate(null)}
          onSave={(food, log) => {
            // Both in one turn, so they are saved in one transaction: never a
            // meal without its food, or the other way round.
            addFood(food);
            if (log !== null) {
              const entry = entryFor(food, log.qty, log.unit);
              updateDay(scanDate, (day) => ({ ...day, entries: [...day.entries, entry] }));
            }
            setScanDate(null);
          }}
        />
      )}

      {calendarOpen && (
        <FoodCalendar
          days={days}
          goals={goals}
          unit={unit}
          initialDate={date}
          onPick={(next) => {
            goTo(next);
            setCalendarOpen(false);
          }}
          onClose={() => setCalendarOpen(false)}
        />
      )}

      <UndoBar undo={undo} onDismiss={dismissUndo} />
    </div>
  );
}
