import { useMemo, useState } from "react";
import { ExercisePicker } from "./ExercisePicker";
import { ChartFrame } from "../charts/ChartFrame";
import { LineChart } from "../charts/LineChart";
import { BarChart } from "../charts/BarChart";
import { Heatmap } from "../charts/Heatmap";
import { StatTile } from "../charts/StatTile";
import { RangeSeg, isRangeKey, resolveRange } from "../charts/RangeSeg";
import type { RangeKey } from "../charts/RangeSeg";
import { GROUP_COLOR, GROUP_STACK, VIZ } from "../charts/palette";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useFood } from "../../hooks/useFood";
import type { DayMap } from "../../hooks/useDays";
import {
  bodyweightSeries,
  dataBounds,
  e1rmSeries,
  mostLoggedLift,
  personalRecords,
  sessionHeatmap,
  timedIn,
  trainingKpis,
  weeklySetsByGroup,
  weeklyVolume,
} from "../../lib/stats";
import { alphaForHalfLife, dayPositions, daysBetween, ema, weekSpans, weekStart } from "../../lib/chart";
import {
  addDays,
  dateLabeler,
  formatDateLong,
  formatDateShort,
  formatDuration,
  formatWeight,
  fromKg,
} from "../../lib/format";
import type { Exercise, Maxes, Unit } from "../../lib/types";

export type VolumeScope = "all" | "lift";

interface Props {
  days: DayMap;
  /** What can be picked. */
  library: Exercise[];
  /** Every definition, removed ones included, so old sets keep their group and timing. */
  catalog: Exercise[];
  maxes: Maxes;
  unit: Unit;
  today: string;
  volumeScope: VolumeScope;
  onVolumeScopeChange: (next: VolumeScope) => void;
  onOpenDay: (date: string) => void;
}

/** Which lift the manually-entered 1RM belongs to, for the reference line. */
const MAX_FOR: Record<string, keyof Maxes> = {
  "def-squat": "squat",
  "def-bench-press": "bench",
  "def-deadlift": "deadlift",
};

/** Five years of columns. Past that the grid is thousands of squares nobody can take in at once. */
const HEAT_WEEKS = 260;

/** How many records the card lists before it starts costing more than it gives. */
const PR_ROWS = 8;

/** Tonnage runs into six figures; the axis says 12k, the tooltip says the rest. */
function compact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 10000) return `${Math.round(value / 1000)}k`;
  if (abs >= 1000) return `${Number((value / 1000).toFixed(1))}k`;
  return String(Math.round(value));
}

export function ProgressPane({
  days,
  library,
  catalog,
  maxes,
  unit,
  today,
  volumeScope,
  onVolumeScopeChange,
  onOpenDay,
}: Props) {
  const [rangeKey, setRangeKey] = useLocalStorage<RangeKey>("ironlog.progress.range", "12w");
  const [liftId, setLiftId] = useLocalStorage<string>("ironlog.progress.lift", "");
  const [picking, setPicking] = useState(false);

  const { days: foodDays } = useFood();

  const range = useMemo(
    () => resolveRange(isRangeKey(rangeKey) ? rangeKey : "12w", dataBounds(days, foodDays)?.from ?? null, today),
    [rangeKey, days, foodDays, today],
  );

  const short = useMemo(() => dateLabeler(range.from, range.to), [range]);
  const isTimed = useMemo(() => timedIn(catalog), [catalog]);

  // The chart opens on whichever lift has been logged most, so the first thing
  // shown is the one there is most to say about.
  const defaultLift = useMemo(() => mostLoggedLift(days, library, isTimed), [days, library, isTimed]);

  // The picker never offers a timed hold, but the saved choice is only a string
  // in storage; a plank would chart its seconds as reps and invent a 1RM.
  const activeLift = library.some((e) => e.id === liftId && !e.timed) ? liftId : defaultLift;
  const lift = library.find((e) => e.id === activeLift) ?? null;
  const nameOf = useMemo(() => new Map(library.map((e) => [e.id, e.name])), [library]);

  const kpis = useMemo(() => trainingKpis(days, range, isTimed), [days, range, isTimed]);

  // Two series on purpose: the scoped one belongs to the volume card's own
  // toggle, while the tile and the shared-timeline panel always mean all lifts.
  // A control in one card must not quietly redraw another.
  const volume = useMemo(() => weeklyVolume(days, range, undefined, isTimed), [days, range, isTimed]);
  const scopedVolume = useMemo(
    () =>
      volumeScope === "all" || !activeLift
        ? volume
        : weeklyVolume(days, range, (s) => s.exerciseId === activeLift, isTimed),
    [volume, days, range, volumeScope, activeLift, isTimed],
  );
  const byGroup = useMemo(
    () => weeklySetsByGroup(days, catalog, range, GROUP_STACK),
    [days, catalog, range],
  );
  const heatFrom = addDays(range.to, 1 - HEAT_WEEKS * 7);
  const heatCut = heatFrom > range.from;
  const heat = useMemo(
    () => sessionHeatmap(days, heatCut ? { from: heatFrom, to: range.to } : range),
    [days, range, heatCut, heatFrom],
  );
  const records = useMemo(
    () => personalRecords(days, library, range, isTimed),
    [days, library, range, isTimed],
  );
  const e1rm = useMemo(
    () => (activeLift ? e1rmSeries(days, activeLift, range, isTimed) : []),
    [days, activeLift, range, isTimed],
  );

  // Weekly session counts, for the sparkline under the sessions tile.
  const sessionsPerWeek = useMemo(() => {
    const counts = new Map(volume.map((v) => [v.week, 0]));
    for (const [key, day] of Object.entries(days)) {
      if (day.sets.length === 0 || key < range.from || key > range.to) continue;
      const week = weekStart(key);
      if (counts.has(week)) counts.set(week, (counts.get(week) ?? 0) + 1);
    }
    return volume.map((v) => counts.get(v.week) ?? 0);
  }, [days, range, volume]);

  const bodyweight = useMemo(() => bodyweightSeries(foodDays, range), [foodDays, range]);
  const bwTrend = useMemo(() => ema(bodyweight, alphaForHalfLife(10)), [bodyweight]);
  const hasBodyweight = bodyweight.some((d) => d.value !== null);

  const w = (kg: number) => formatWeight(fromKg(kg, unit), unit);
  const maxKey = lift ? MAX_FOR[lift.id] : undefined;
  const manualMax = maxKey ? maxes[maxKey] : null;
  const hasManualMax = manualMax !== null && manualMax > 0;

  const newRecords = records.filter((r) => r.recent).length;
  // A lifter with twenty movements in their library would otherwise turn this
  // card into the longest thing on the page. The chart above covers the rest.
  const shownRecords = records.slice(0, PR_ROWS);
  const hiddenRecords = records.length - shownRecords.length;
  const trained = e1rm.length;
  const latest = e1rm[trained - 1] ?? null;
  const first = e1rm[0] ?? null;
  const gain = latest && first && trained > 1 ? latest.e1rm - first.e1rm : null;

  return (
    <div className="stagger">
      <RangeSeg
        value={isRangeKey(rangeKey) ? rangeKey : "12w"}
        onChange={setRangeKey}
        note={`${daysBetween(range.from, range.to) + 1} days · ${short(range.from)} — ${short(range.to)}`}
      />

      <div className="month-stats">
        <StatTile label="Sessions" value={String(kpis.sessions)} spark={sessionsPerWeek} />
        <StatTile label="Sets" value={String(kpis.sets)} />
        <StatTile
          label="Volume"
          value={Math.round(fromKg(kpis.volume, unit)).toLocaleString()}
          unit={unit}
          spark={volume.map((v) => v.value)}
          sparkColor={VIZ[0]}
        />
        <StatTile
          label="Avg session"
          value={kpis.avgMinutes === null ? "—" : formatDuration(kpis.avgMinutes)}
        />
        <StatTile
          label="Week streak"
          value={kpis.bestWeekStreak === 0 ? "—" : String(kpis.bestWeekStreak)}
        />
      </div>

      <ChartFrame
        title="Estimated 1RM"
        note={
          <button className="mc-ub" onClick={() => setPicking(true)}>
            {lift ? lift.name : "Pick a lift"}
          </button>
        }
        legend={
          hasManualMax
            ? [
                { label: lift?.name ?? "Lift", color: VIZ[0], line: true },
                { label: `Entered max ${w(manualMax)} ${unit}`, color: "var(--muted)", dashed: true },
              ]
            : undefined
        }
        summary={
          latest
            ? `Estimated one-rep max for ${lift?.name}, ${trained} sessions, latest ${w(latest.e1rm)} ${unit}.`
            : "Estimated one-rep max over time."
        }
        table={{
          head: ["Date", "Top set", `Estimated 1RM (${unit})`],
          onOpenDay,
          rows: () =>
            e1rm.map((p) => ({
              day: p.key,
              cells: [short(p.key), `${w(p.weight)} × ${p.reps}`, w(p.e1rm) + (p.pr ? " (PR)" : "")],
            })),
        }}
        empty={
          !lift
            ? "Add an exercise to the library first."
            : trained < 2
              ? `Log ${lift.name} on two or more days in this range to see a trend.`
              : null
        }
      >
        <LineChart
          labels={e1rm.map((p) => p.key)}
          series={[
            {
              label: lift?.name ?? "Lift",
              color: VIZ[0],
              data: e1rm.map((p) => p.e1rm),
              dots: true,
            },
          ]}
          highlight={e1rm.map((p, i) => (p.pr ? i : -1)).filter((i) => i >= 0)}
          refLines={hasManualMax ? [{ value: manualMax, label: "" }] : []}
          yFormat={(v) => w(v)}
          xFormat={short}
          groupBy="max"
          tip={(i) => {
            const p = e1rm[i];
            if (!p) return null;
            return {
              head: formatDateLong(p.key),
              rows: [
                { label: "Top set", value: `${w(p.weight)} ${unit} × ${p.reps}` },
                { label: p.pr ? "Estimated 1RM · all-time best" : "Estimated 1RM", value: `${w(p.e1rm)} ${unit}` },
              ],
            };
          }}
          onPick={(i) => e1rm[i] && onOpenDay(e1rm[i].key)}
        />

        {gain !== null && (
          <p className="chart-hint">
            {gain >= 0 ? (
              <>
                Up <b className="up">{w(gain)} {unit}</b> across {trained} sessions.
              </>
            ) : (
              <>
                Down <b className="down">{w(Math.abs(gain))} {unit}</b> across {trained} sessions.
              </>
            )}{" "}
            Epley estimate from the best set of each session — a hard triple can out-rank a lighter
            single.
          </p>
        )}
      </ChartFrame>

      <div className="card">
        <div className="card-head">
          <div className="card-title">Recent records</div>
          <span className="card-note">
            All-time bests
            {newRecords > 0 && ` · ${newRecords} new`}
          </span>
        </div>

        {records.length === 0 ? (
          <div className="mc-empty" style={{ marginTop: 14 }}>
            <span className="mc-pin">No records yet</span>
            Log a weighted set and the best estimate for each lift lands here.
          </div>
        ) : (
          <div className="log-table-wrap">
            <table className="log preview">
              <thead>
                <tr>
                  <th>Lift</th>
                  <th className="ralign">Best set</th>
                  <th className="ralign">Est. 1RM</th>
                  <th className="ralign">Set on</th>
                </tr>
              </thead>
              <tbody>
                {shownRecords.map((pr) => (
                  <tr key={pr.exerciseId}>
                    <td>
                      <div className="pr-name">
                        {nameOf.get(pr.exerciseId) ?? "Unknown"}
                        {pr.recent && <span className="auto-note">New</span>}
                      </div>
                    </td>
                    <td className="ralign">
                      <span className="wt">
                        {w(pr.weight)}
                        <span className="u">{unit}</span>
                      </span>
                      <span className="reps"> × {pr.reps}</span>
                      {/* The heaviest bar is its own kind of record, and it is
                          usually a different day to the best estimate. */}
                      {pr.topWeight > pr.weight && (
                        <div className="pr-sub">
                          heaviest {w(pr.topWeight)} {unit} × {pr.topWeightReps}
                        </div>
                      )}
                    </td>
                    <td className="ralign">
                      <span className="wt">
                        {w(pr.e1rm)}
                        <span className="u">{unit}</span>
                      </span>
                    </td>
                    <td className="ralign">
                      <button className="mc-ub" onClick={() => onOpenDay(pr.key)}>
                        {formatDateShort(pr.key, pr.key.slice(0, 4) !== today.slice(0, 4))}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="chart-hint">
          Best Epley estimate per lift, across everything logged — the range above only decides what
          counts as new. Timed holds and unweighted sets are left out.
          {hiddenRecords > 0 && (
            <>
              {" "}
              {hiddenRecords} older {hiddenRecords === 1 ? "lift is" : "lifts are"} not shown; pick
              one above to see its history.
            </>
          )}
        </p>
      </div>

      <ChartFrame
        title="Weekly volume"
        note={
          <span className="seg subtle" style={{ padding: 2 }}>
            {(
              [
                ["all", "All lifts"],
                ["lift", lift?.name ?? "Lift"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                className={volumeScope === key ? "seg-opt on" : "seg-opt"}
                style={{ fontSize: 10, padding: "3px 8px" }}
                aria-pressed={volumeScope === key}
                onClick={() => onVolumeScopeChange(key)}
              >
                {label}
              </button>
            ))}
          </span>
        }
        summary={`Weekly training volume in ${unit}, ${scopedVolume.length} weeks.`}
        table={{
          head: ["Week of", `Volume (${unit})`],
          rows: () => scopedVolume.map((v) => ({ cells: [short(v.week), Math.round(fromKg(v.value, unit))] })),
        }}
        empty={kpis.sessions === 0 ? "Nothing logged in this range yet." : null}
      >
        <BarChart
          labels={scopedVolume.map((v) => v.week)}
          series={[
            { label: "Volume", color: VIZ[0], data: scopedVolume.map((v) => fromKg(v.value, unit)) },
          ]}
          yFormat={compact}
          xFormat={short}
          tip={(i) => {
            const week = scopedVolume[i];
            if (!week) return null;
            return {
              head: `Week of ${short(week.week)}`,
              rows: [
                {
                  label: "Volume",
                  value: `${Math.round(fromKg(week.value, unit)).toLocaleString()} ${unit}`,
                },
              ],
            };
          }}
        />
        <p className="chart-hint">
          Weight × reps, summed over the week. Bodyweight movements logged at zero add nothing here.
        </p>
      </ChartFrame>

      <ChartFrame
        title="Weekly sets per group"
        note={`${GROUP_STACK.length} groups`}
        legend={GROUP_STACK.map((g) => ({ label: g, color: GROUP_COLOR[g] }))}
        summary="Sets logged per muscle group per week."
        table={{
          head: ["Week of", ...GROUP_STACK],
          rows: () => byGroup.map((w2) => ({ cells: [short(w2.week), ...GROUP_STACK.map((g) => w2.value[g] ?? 0)] })),
        }}
        empty={kpis.sessions === 0 ? "Nothing logged in this range yet." : null}
      >
        <BarChart
          labels={byGroup.map((w2) => w2.week)}
          series={GROUP_STACK.map((g) => ({
            label: g,
            color: GROUP_COLOR[g],
            data: byGroup.map((w2) => w2.value[g] ?? 0),
          }))}
          yFormat={(v) => String(Math.round(v))}
          xFormat={short}
          tip={(i) => {
            const week = byGroup[i];
            if (!week) return null;
            const rows = GROUP_STACK.filter((g) => (week.value[g] ?? 0) > 0).map((g) => ({
              label: g,
              value: String(week.value[g]),
              color: GROUP_COLOR[g],
            }));
            return {
              head: `Week of ${short(week.week)}`,
              rows:
                rows.length > 0
                  ? rows
                  : [{ label: "Sets", value: "0" }],
            };
          }}
        />
        <p className="chart-hint">
          Every logged set counts, warm-ups included. Programmes usually count only the hard ones, so
          expect this to read higher.
        </p>
      </ChartFrame>

      <ChartFrame
        title="Consistency"
        note={`${kpis.perWeek.toFixed(1)} / week`}
        summary={`Training days over ${heat.weeks.length} weeks; ${kpis.sessions} sessions.`}
        empty={kpis.sessions === 0 ? "Log a session to start the grid." : null}
      >
        <Heatmap cells={heat.cells} weeks={heat.weeks} onPick={onOpenDay} />
        {heatCut && <p className="chart-hint">Showing the last five years. The calendar has the rest.</p>}
      </ChartFrame>

      {hasBodyweight && kpis.sessions > 0 && (
        <ChartFrame
          title="Bodyweight vs volume"
          note="Shared timeline"
          summary="Bodyweight trend above, weekly training volume below, on one shared timeline."
          table={{
            head: ["Week of", `Bodyweight trend (${unit})`, `Volume (${unit})`],
            rows: () =>
              volume.map((v) => {
                const last = Math.min(bwTrend.length - 1, daysBetween(range.from, v.week) + 6);
                const trend = bwTrend[last] ?? null;
                return { cells: [short(v.week), trend === null ? "—" : w(trend), Math.round(fromKg(v.value, unit))] };
              }),
          }}
          empty={null}
        >
          <LineChart
            labels={bodyweight.map((d) => d.key)}
            series={[
              {
                label: "Bodyweight",
                color: VIZ[1],
                data: bodyweight.map((d) => (d.value === null ? null : fromKg(d.value, unit))),
                dotsOnly: true,
                dots: true,
                opacity: 0.45,
              },
              {
                label: "Trend",
                color: VIZ[1],
                data: bwTrend.map((v) => (v === null ? null : fromKg(v, unit))),
              },
            ]}
            height={120}
            yFormat={(v) => formatWeight(v, unit)}
            xFormat={short}
            hideXAxis
            positions={dayPositions(bodyweight.length)}
            tip={(i) => {
              const d = bodyweight[i];
              const t = bwTrend[i];
              if (!d || t === null) return null;
              return {
                head: formatDateLong(d.key),
                rows: [
                  ...(d.value !== null
                    ? [{ label: "Weighed", value: `${w(d.value)} ${unit}` }]
                    : []),
                  { label: "Trend", value: `${w(t)} ${unit}`, color: VIZ[1] },
                ],
              };
            }}
          />

          <BarChart
            labels={volume.map((v) => v.week)}
            series={[
              { label: "Volume", color: VIZ[0], data: volume.map((v) => fromKg(v.value, unit)) },
            ]}
            height={120}
            spans={weekSpans(volume.map((v) => v.week), range.from, range.to)}
            yFormat={compact}
            xFormat={short}
            tip={(i) => {
              const week = volume[i];
              if (!week) return null;
              return {
                head: `Week of ${short(week.week)}`,
                rows: [
                  {
                    label: "Volume",
                    value: `${Math.round(fromKg(week.value, unit)).toLocaleString()} ${unit}`,
                  },
                ],
              };
            }}
          />

          <p className="chart-hint">
            Two panels, one timeline — never two scales on one axis, which is the quickest way to
            invent a correlation that is not there.
          </p>
        </ChartFrame>
      )}

      {picking && (
        <ExercisePicker
          library={library.filter((e) => !e.timed)}
          selectedId={activeLift || null}
          onPick={(ex) => {
            setLiftId(ex.id);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}
