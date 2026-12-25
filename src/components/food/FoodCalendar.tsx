import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Droplet, Scale, X } from "lucide-react";
import { Modal } from "../Modal";
import { ateSomething, dayTotals, num, summarizeDay } from "../../lib/food";
import type { FoodDay, FoodGoals } from "../../lib/food";
import { MONTHS, WEEKDAYS, formatDateLong, fromKg, keyToDate, monthGrid, todayKey } from "../../lib/format";
import type { Unit } from "../../lib/types";

interface Props {
  days: Record<string, FoodDay>;
  goals: FoodGoals;
  unit: Unit;
  initialDate: string;
  onPick: (date: string) => void;
  onClose: () => void;
}

export function FoodCalendar({ days, goals, unit, initialDate, onPick, onClose }: Props) {
  const start = keyToDate(initialDate);
  const [cursor, setCursor] = useState({ year: start.getFullYear(), month: start.getMonth() });

  const cells = useMemo(() => monthGrid(cursor.year, cursor.month), [cursor]);

  const kcalGoal = goals.kcal ?? 0;

  return (
    <Modal label="Food calendar" className="day-modal-backdrop ov-backdrop" onClose={onClose}>
      <div className="ov-modal">
        <div className="ov-modal-body">
          <div className="mc-cal-head">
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
            <button className="day-modal-x" onClick={onClose} aria-label="Close">
              <X aria-hidden="true" />
            </button>
          </div>

          <div className="month-scroll">
            <div className="cal-inner">
            <div className="mc-cal-dows">
              {WEEKDAYS.map((w) => (
                <span key={w}>{w}</span>
              ))}
            </div>

            <div className="mc-cal-grid">
              {cells.map((key, i) => {
                if (key === null) return <div className="mc-cal-cell" key={`blank-${i}`} style={{ opacity: 0 }} />;

                const day = days[key];
                const logged = ateSomething(day);
                const totals = logged ? dayTotals(day) : null;
                const over = kcalGoal > 0 && totals !== null && totals.kcal > kcalGoal;
                const under = kcalGoal > 0 && totals !== null && totals.kcal <= kcalGoal;

                const macroSum = totals ? totals.protein + totals.carbs + totals.fat : 0;
                const pct = (v: number) => (macroSum > 0 ? (v / macroSum) * 100 : 0);

                const classes = [
                  "mc-cal-cell",
                  logged ? "has" : "",
                  key === todayKey() ? "today" : "",
                ]
                  .filter(Boolean)
                  .join(" ");

                return (
                  <button
                    className={classes}
                    key={key}
                    onClick={() => onPick(key)}
                    aria-label={`${formatDateLong(key)}, ${summarizeDay(day, unit) || "nothing logged"}`}
                  >
                    <div className="mc-cal-day">{Number(key.slice(8))}</div>

                    {totals ? (
                      <>
                        <div
                          className={
                            "mc-cal-kcal" + (over ? " over" : under ? " under" : "")
                          }
                        >
                          {Math.round(totals.kcal)}
                        </div>

                        <div className="mc-cal-bar">
                          <span className="p" style={{ width: `${pct(totals.protein)}%` }} />
                          <span className="c" style={{ width: `${pct(totals.carbs)}%` }} />
                          <span className="f" style={{ width: `${pct(totals.fat)}%` }} />
                        </div>

                        <div className="mc-cal-macros">
                          <span className="p">
                            {num(totals.protein)}
                            <em>P</em>
                          </span>
                          <span className="c">
                            {num(totals.carbs)}
                            <em>C</em>
                          </span>
                          <span className="f">
                            {num(totals.fat)}
                            <em>F</em>
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="mc-cal-kcal" style={{ color: "var(--muted-2)" }}>
                        —
                      </div>
                    )}

                    <div className="mc-cal-extra">
                      {day && day.water > 0 && (
                        <span className="w">
                          <Droplet aria-hidden="true" />
                          {Math.round(day.water / 100) / 10}L
                        </span>
                      )}
                      {day && day.bw !== null && (
                        <span className="m">
                          <Scale aria-hidden="true" />
                          {num(fromKg(day.bw, unit))}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
            </div>
          </div>

          <div className="mc-cal-legend">
            <span>
              <span className="mc-dot prot" /> Protein
            </span>
            <span>
              <span className="mc-dot carb" /> Carbs
            </span>
            <span>
              <span className="mc-dot fat" /> Fat
            </span>
            <span>
              <Droplet aria-hidden="true" /> Water
            </span>
            <span>
              <Scale aria-hidden="true" /> Bodyweight
            </span>
          </div>
        </div>
      </div>
    </Modal>
  );
}
