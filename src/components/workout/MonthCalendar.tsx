import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { Modal } from "../Modal";
import { EXERCISE_GROUPS } from "../../data/exercises";
import {
  MONTHS,
  WEEKDAYS,
  formatDateLong,
  formatDuration,
  formatWeight,
  fromKg,
  keyToDate,
  monthGrid,
  sessionMinutes,
  todayKey,
} from "../../lib/format";
import { exerciseOf } from "../../lib/library";
import { READINESS_KEYS, READINESS_MAX } from "../../lib/types";
import type { DayLog, Exercise, Unit } from "../../lib/types";
import type { DayMap } from "../../hooks/useDays";
import { useFood } from "../../hooks/useFood";
import { ateSomething, dayTotals, num, summarizeDay } from "../../lib/food";
import type { FoodDay } from "../../lib/food";
import { setVolume, timedIn } from "../../lib/stats";
import { Droplet, Scale } from "lucide-react";

interface Props {
  days: DayMap;
  /** Every definition, removed ones included. */
  catalog: Exercise[];
  unit: Unit;
  onOpenDay: (date: string) => void;
}

type View = "training" | "combined";

const GROUP_COLOR: Record<string, string> = {
  "Deadlift / Pull": "#e7402e",
  "Squat / Legs": "#f0b330",
  "Bench / Press": "#6aa0ff",
  "Abs / Core": "#46c78d",
  Other: "#8b9099",
};

function readinessAverage(day: DayLog): number | null {
  if (!day.readinessOn) return null;
  const scores = READINESS_KEYS.map((k) => day.readiness[k]).filter((v) => v > 0);
  if (scores.length === 0) return null;
  return scores.reduce((a, b) => a + b, 0) / scores.length;
}

function readinessColor(avg: number): string {
  const pct = avg / READINESS_MAX;
  if (pct >= 0.7) return "#46c78d";
  if (pct >= 0.4) return "#f0b330";
  return "#ff5f6e";
}

export function MonthCalendar({ days, catalog, unit, onOpenDay }: Props) {
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [openDate, setOpenDate] = useState<string | null>(null);
  const [view, setView] = useState<View>("training");

  const { days: foodDays, goals } = useFood();
  const foodGoalKcal = goals.kcal ?? 0;

  const byId = useMemo(() => new Map(catalog.map((e) => [e.id, e])), [catalog]);
  const cells = useMemo(() => monthGrid(cursor.year, cursor.month), [cursor]);

  const isTimed = useMemo(() => timedIn(catalog), [catalog]);

  const monthStats = useMemo(() => {
    let sessions = 0;
    let sets = 0;
    let volumeKg = 0;
    let minutes = 0;

    cells.forEach((key) => {
      if (key === null) return;
      const day = days[key];
      if (!day || day.sets.length === 0) return;
      sessions++;
      sets += day.sets.length;
      volumeKg += setVolume(day.sets, isTimed);
      minutes += sessionMinutes(day) ?? 0;
    });

    return { sessions, sets, volumeKg, minutes };
  }, [cells, days, isTimed]);


  return (
    <>
      <div className="ov-day-head" style={{ marginBottom: 14 }}>
        <button
          className="round"
          aria-label="Previous month"
          onClick={() =>
            setCursor((c) =>
              c.month === 0 ? { year: c.year - 1, month: 11 } : { ...c, month: c.month - 1 },
            )
          }
        >
          <ChevronLeft aria-hidden="true" />
        </button>
        <div className="mc-cal-month">
          {MONTHS[cursor.month]} {cursor.year}
        </div>
        <button
          className="round"
          aria-label="Next month"
          onClick={() =>
            setCursor((c) =>
              c.month === 11 ? { year: c.year + 1, month: 0 } : { ...c, month: c.month + 1 },
            )
          }
        >
          <ChevronRight aria-hidden="true" />
        </button>
      </div>

      <div className="month-stats">
        <div className="stat">
          <span className="v">{monthStats.sessions}</span>
          <span className="k">Sessions</span>
        </div>
        <div className="stat">
          <span className="v">{monthStats.sets}</span>
          <span className="k">Sets</span>
        </div>
        <div className="stat">
          <span className="v">
            {Math.round(fromKg(monthStats.volumeKg, unit)).toLocaleString()}
            <span className="u">{unit}</span>
          </span>
          <span className="k">Volume</span>
        </div>
        <div className="stat">
          <span className="v">{monthStats.minutes > 0 ? formatDuration(monthStats.minutes) : "—"}</span>
          <span className="k">Time</span>
        </div>
      </div>

      <div className="ov-legend">
        {EXERCISE_GROUPS.map((g) => (
          <div className="ov-leg" key={g}>
            <span className="ov-leg-dot" style={{ background: GROUP_COLOR[g] }} />
            {g}
          </div>
        ))}
        <div className="seg subtle" style={{ marginLeft: "auto" }}>
          {(
            [
              ["training", "Training"],
              ["combined", "+ Food"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              className={view === key ? "seg-opt on" : "seg-opt"}
              onClick={() => setView(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="month-scroll">
        <div className={view === "combined" ? "month-grid uni-grid" : "month-grid"}>
          {WEEKDAYS.map((w) => (
            <div className="ov-weekday" key={w}>
              {w}
            </div>
          ))}

          {cells.map((key, i) => {
            if (key === null) return <div className="ov-cell empty" key={`blank-${i}`} />;

            const day = days[key];
            const hasWork = !!day && day.sets.length > 0;
            const avg = day ? readinessAverage(day) : null;
            const minutes = day ? sessionMinutes(day) : null;

            // One row per exercise, in the order first logged.
            const perExercise: { id: string; count: number }[] = [];
            day?.sets.forEach((s) => {
              const found = perExercise.find((p) => p.id === s.exerciseId);
              if (found) found.count++;
              else perExercise.push({ id: s.exerciseId, count: 1 });
            });

            const shown = perExercise.slice(0, 3);
            const extra = perExercise.length - shown.length;

            const food = view === "combined" ? foodDays[key] : undefined;
            const foodTotals = ateSomething(food) ? dayTotals(food) : null;
            const contents = [
              hasWork ? `${day.sets.length} ${day.sets.length === 1 ? "set" : "sets"}` : "",
              summarizeDay(food, unit),
            ].filter((part) => part !== "");
            const ate = foodTotals !== null;

            const classes = [
              "ov-cell",
              view === "combined" ? "uni-cell" : "",
              hasWork || ate ? "has" : "",
              key === todayKey() ? "today" : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <button
                className={classes}
                key={key}
                aria-disabled={contents.length === 0}
                onClick={() => contents.length > 0 && setOpenDate(key)}
                aria-label={`${formatDateLong(key)}, ${contents.join(", ") || "nothing logged"}`}
              >
                <div className="ov-day-head">
                  <span className="ov-date">{Number(key.slice(8))}</span>
                  {avg !== null && (
                    <span className="ov-rdot" style={{ background: readinessColor(avg) }} />
                  )}
                  {minutes !== null && <span className="ov-dur">{formatDuration(minutes)}</span>}
                </div>

                <div className="ov-body">
                  {shown.map(({ id, count }) => {
                    const color = GROUP_COLOR[byId.get(id)?.group ?? "Other"] ?? GROUP_COLOR.Other;
                    return (
                      <div
                        className="ov-ex"
                        key={id}
                        style={{
                          borderColor: `${color}55`,
                          background: `${color}1a`,
                          color,
                        }}
                      >
                        <span className="ov-ex-name">{byId.get(id)?.name ?? "Unknown"}</span>
                        <span className="ov-ex-sets">{count}</span>
                      </div>
                    );
                  })}
                  {extra > 0 && <div className="ov-ex ov-more">+{extra} more</div>}
                </div>

                {view === "combined" && (
                  <div className="uni-nutri">
                    {foodTotals ? (
                      <>
                        <span className="uni-divider" />
                        <span
                          className={
                            "uni-kcal" +
                            (foodGoalKcal > 0
                              ? foodTotals.kcal > foodGoalKcal
                                ? " over"
                                : " under"
                              : "")
                          }
                        >
                          {Math.round(foodTotals.kcal)} kcal
                        </span>
                        <span className="ov-nutri">
                          {num(foodTotals.protein)}P · {num(foodTotals.carbs)}C ·{" "}
                          {num(foodTotals.fat)}F
                        </span>
                      </>
                    ) : (
                      <span className="ov-nutri">—</span>
                    )}

                    {food && (food.water > 0 || food.bw !== null) && (
                      <div className="uni-extras">
                        {food.water > 0 && (
                          <span className="w">
                            <Droplet aria-hidden="true" />
                            {Math.round(food.water / 100) / 10}L
                          </span>
                        )}
                        {food.bw !== null && (
                          <span className="m">
                            <Scale aria-hidden="true" />
                            {num(fromKg(food.bw, unit))}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {openDate !== null && (
        <DayModal
          date={openDate}
          day={days[openDate]}
          food={view === "combined" ? foodDays[openDate] : undefined}
          catalog={catalog}
          unit={unit}
          onClose={() => setOpenDate(null)}
          onOpenDay={() => {
            onOpenDay(openDate);
            setOpenDate(null);
          }}
        />
      )}
    </>
  );
}

interface ModalProps {
  date: string;
  day: DayLog | undefined;
  /** Given when the calendar is showing food as well. */
  food: FoodDay | undefined;
  catalog: Exercise[];
  unit: Unit;
  onClose: () => void;
  onOpenDay: () => void;
}

function DayModal({ date, day, food, catalog, unit, onClose, onOpenDay }: ModalProps) {
  const avg = day ? readinessAverage(day) : null;
  const minutes = day ? sessionMinutes(day) : null;
  const rating = day?.rating ?? 0;
  const sets = day?.sets ?? [];
  const isTimed = timedIn(catalog);
  const eaten = summarizeDay(food, unit);
  const d = keyToDate(date);

  return (
    <Modal label={formatDateLong(date)} onClose={onClose}>
      <div className="day-modal">
        <div className="day-modal-head">
          <div className="day-modal-title">
            {WEEKDAYS[(d.getDay() + 6) % 7]}, {MONTHS[d.getMonth()].slice(0, 3)} {d.getDate()}
          </div>
          {minutes !== null && <span className="modal-head-btn">{formatDuration(minutes)}</span>}
          <button className="day-modal-x" onClick={onClose} aria-label="Close">
            <X aria-hidden="true" />
          </button>
        </div>

        <div className="day-modal-body">
          {avg !== null && (
            <div className="meter-solo">
              <div className="meter-head">
                <span className="meter-label">Readiness</span>
                <span className="meter-val">{avg.toFixed(1)}</span>
              </div>
              <div className="meter-cells">
                {Array.from({ length: READINESS_MAX }, (_, i) => i + 1).map((n) => (
                  <span key={n} className={n <= Math.round(avg) ? "cell on" : "cell"} />
                ))}
              </div>
            </div>
          )}

          {rating > 0 && (
            <div className="meter-solo">
              <div className="meter-head">
                <span className="meter-label">Session</span>
                <span className="meter-val">{rating}</span>
              </div>
              <div className="meter-cells">
                {Array.from({ length: READINESS_MAX }, (_, i) => i + 1).map((n) => (
                  <span key={n} className={n <= rating ? "cell on" : "cell"} />
                ))}
              </div>
            </div>
          )}

          {sets.length > 0 && (
          <table className="log preview">
            <thead>
              <tr>
                <th>Exercise</th>
                <th className="ralign">Weight</th>
                <th className="ralign">Reps</th>
              </tr>
            </thead>
            <tbody>
              {sets.map((s) => (
                <tr key={s.id}>
                  <td>
                    <div className="ex-cell">{exerciseOf(s.exerciseId, catalog).name}</div>
                  </td>
                  <td className="ralign">
                    <span className="wt">
                      {formatWeight(fromKg(s.weight, unit), unit)}
                      <span className="u">{unit}</span>
                    </span>
                  </td>
                  <td className="ralign">
                    <span className="reps">
                      {s.reps}
                      {isTimed(s) && <span className="u">s</span>}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          )}

          {day?.notesOn && day.notes.trim() !== "" && <p className="modal-note">{day.notes}</p>}

          {food && eaten !== "" && (
            <div className="day-food">
              <div className="meter-label">Food</div>
              <p className="modal-note">{eaten}</p>
              {food.entries.length > 0 && (
                <ul>
                  {food.entries.map((e) => (
                    <li key={e.id}>
                      <span>{e.name}</span>
                      <span>{Math.round((e.kcal * e.qty) / 100)} kcal</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="day-modal-foot">
          <button className="btn btn-primary" onClick={onOpenDay}>
            Open this workout day
          </button>
        </div>
      </div>
    </Modal>
  );
}
