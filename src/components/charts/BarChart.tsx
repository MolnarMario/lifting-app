import { useMemo, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { ChartTip } from "./ChartFrame";
import { useElementWidth } from "../../hooks/useElementWidth";
import { barPath, combine, groupPoints, labelIndices, linePath, niceScale, scale, snap } from "../../lib/chart";

export interface BarSeries {
  label: string;
  color: string;
  /** Null where nothing was logged: no bar, and left out of any average. */
  data: (number | null)[];
}

interface Props {
  labels: string[];
  /** More than one series stacks; the draw order is the array order. */
  series: BarSeries[];
  /** Normalise each column to 100 % — for composition over time. */
  percent?: boolean;
  height?: number;
  /** The part of the plot each column covers, 0..1. Equal shares when left out. */
  spans?: { start: number; end: number }[];
  yFormat: (value: number) => string;
  xFormat: (label: string) => string;
  tip: (index: number) => { head: string; rows: { label: string; value: string; color?: string; tone?: "over" | "under" }[] } | null;
  /** A line drawn over the columns — the rolling average on the calorie chart. */
  overlay?: { label: string; color: string; data: (number | null)[] };
  refLine?: { value: number; label: string; color?: string };
  onPick?: (index: number) => void;
}

/** Narrower than this, neighbouring columns are drawn as one. */
const MIN_COLUMN = 4;
const PAD = { top: 14, right: 14, bottom: 22, left: 46 };
/** Surface showing between segments is what separates them without a second colour. */
const SEGMENT_GAP = 2;

/**
 * Columns, stacked or plain, with an optional overlay line and target line.
 *
 * Bars are anchored to the baseline with only their top corners rounded, so a
 * short column still reads as starting at zero.
 */
export function BarChart({
  labels,
  series,
  percent,
  height = 190,
  spans,
  yFormat,
  xFormat,
  tip,
  overlay,
  refLine,
  onPick,
}: Props) {
  const { ref, width } = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = Math.max(0, height - PAD.top - PAD.bottom);

  const groups = useMemo(() => groupPoints(labels.length, plotW / MIN_COLUMN), [labels.length, plotW]);
  const drawn = useMemo(() => series.map((s) => groups.map((g) => combine(s.data, g))), [series, groups]);
  const line = useMemo(() => overlay && groups.map((g) => combine(overlay.data, g)), [overlay, groups]);

  const totals = useMemo(
    () => groups.map((_, i) => drawn.reduce((sum, data) => sum + (data[i] ?? 0), 0)),
    [groups, drawn],
  );

  const axis = useMemo(() => {
    if (percent) return { ticks: [0, 0.25, 0.5, 0.75, 1], min: 0, max: 1 };
    const values = [
      ...totals,
      ...(line?.filter((v): v is number => v !== null) ?? []),
      ...(refLine ? [refLine.value] : []),
    ];
    return niceScale(0, values.length === 0 ? 1 : Math.max(...values), 4);
  }, [totals, line, refLine, percent]);

  /** The slot a column has to itself, in pixels from the left of the plot. */
  const slot = (i: number) => {
    const { start, end } = groups[i];
    const from = spans ? spans[start].start : start / labels.length;
    const to = spans ? spans[end].end : (end + 1) / labels.length;
    return { left: from * plotW, width: (to - from) * plotW };
  };
  const x = (i: number) => PAD.left + slot(i).left + slot(i).width / 2;
  // Slim marks with room to breathe, but never so thin they stop being a bar.
  const barW = (i: number) => Math.max(2, Math.min(28, slot(i).width * 0.66));
  const y = (v: number) => scale(v, axis.min, axis.max, PAD.top + plotH, PAD.top);
  const baseY = PAD.top + plotH;

  const xTicks = useMemo(() => labelIndices(groups.length, plotW > 420 ? 6 : 4), [groups.length, plotW]);

  const overlayRuns = useMemo(() => {
    if (!line) return [];
    const out: { x: number; y: number }[][] = [];
    let current: { x: number; y: number }[] = [];
    line.forEach((v, i) => {
      if (v === null) {
        if (current.length > 0) out.push(current);
        current = [];
      } else {
        current.push({ x: x(i), y: y(v) });
      }
    });
    if (current.length > 0) out.push(current);
    return out;
  }, [line, groups, spans, axis, plotW, plotH]);

  /** Structural on purpose — the same reader serves pointermove and click. */
  function pointerIndex(e: Pick<ReactPointerEvent<SVGRectElement>, "clientX" | "currentTarget">): number | null {
    if (groups.length === 0 || plotW <= 0) return null;
    const box = e.currentTarget.getBoundingClientRect();
    const pos = ((e.clientX - box.left) / box.width) * width - PAD.left;
    const found = groups.findIndex((_, i) => pos < slot(i).left + slot(i).width);
    return found === -1 ? groups.length - 1 : found;
  }

  /** A column for one point has its own readout; one for several says what they average. */
  function readout(g: number) {
    const { start, end } = groups[g];
    if (start === end) return tip(start);
    const show = (v: number) => yFormat(percent ? v / totals[g] : v);
    const rows = [
      ...series.map((s, si) => ({ label: s.label, color: s.color, value: drawn[si][g] })),
      ...(overlay ? [{ label: overlay.label, color: overlay.color, value: line?.[g] ?? null }] : []),
    ].flatMap((r) => (r.value === null || r.value === 0 ? [] : [{ label: `${r.label}, average`, color: r.color, value: show(r.value) }]));
    return rows.length === 0 ? null : { head: `${xFormat(labels[start])} – ${xFormat(labels[end])}`, rows };
  }

  /** The point a click on a column opens: its latest with anything in it. */
  function pickable(g: number): number {
    for (let i = groups[g].end; i > groups[g].start; i--) if (series.some((s) => s.data[i] !== null)) return i;
    return groups[g].start;
  }

  // Fewer groups after a resize can leave the hover pointing past the end.
  const over = hover !== null && hover < groups.length ? hover : null;
  const tipData = over === null ? null : readout(over);

  return (
    <div className={hover === null ? "chart-wrap" : "chart-wrap hovering"} ref={ref}>
      {width > 0 && (
        <svg className="chart-svg" width={width} height={height} aria-hidden="true">
          {axis.ticks.map((t) => (
            <g key={t}>
              <line className="chart-grid" x1={PAD.left} x2={width - PAD.right} y1={snap(y(t))} y2={snap(y(t))} />
              <text x={PAD.left - 8} y={snap(y(t)) + 3.5} textAnchor="end">
                {yFormat(t)}
              </text>
            </g>
          ))}

          {groups.map((group, i) => {
            const total = percent ? (totals[i] === 0 ? 0 : 1) : totals[i];
            if (total <= 0) return null;

            // Stack upward from the baseline, in series order.
            let cursor = 0;
            return (
              <g key={labels[group.start]} className={over === i ? "chart-bar on" : "chart-bar"}>
                {series.map((s, si) => {
                  const raw = drawn[si][i] ?? 0;
                  const value = percent ? (totals[i] === 0 ? 0 : raw / totals[i]) : raw;
                  if (value <= 0) return null;

                  const top = y(cursor + value);
                  const bottom = y(cursor);
                  cursor += value;

                  // Only the topmost drawn segment keeps rounded corners; the
                  // gap below every upper segment is what separates them.
                  const isTop = drawn.slice(si + 1).every((rest) => (rest[i] ?? 0) <= 0);
                  const gap = si === 0 ? 0 : SEGMENT_GAP;
                  const h = Math.max(0, bottom - top - gap);

                  return (
                    <path
                      key={s.label}
                      d={barPath(x(i) - barW(i) / 2, top, barW(i), h, isTop ? 4 : 0)}
                      fill={s.color}
                    />
                  );
                })}
              </g>
            );
          })}

          {refLine && (
            <g>
              <line
                className="chart-ref"
                x1={PAD.left}
                x2={width - PAD.right}
                y1={snap(y(refLine.value))}
                y2={snap(y(refLine.value))}
                stroke={refLine.color ?? "var(--muted)"}
              />
              {/* An empty label means the legend names this line instead —
                  over dense columns there is nowhere for the text to sit. */}
              {refLine.label !== "" && (
                <text x={width - PAD.right} y={snap(y(refLine.value)) - 5} textAnchor="end" fill={refLine.color ?? "var(--muted)"}>
                  {refLine.label}
                </text>
              )}
            </g>
          )}

          {overlay &&
            overlayRuns.map((run, i) => (
              <path key={i} className="chart-line" d={linePath(run)} stroke={overlay.color} />
            ))}

          {groups.map((group, i) =>
            xTicks.has(i) ? (
              <text key={labels[group.start]} x={snap(x(i))} y={height - 6} textAnchor="middle">
                {xFormat(labels[group.start])}
              </text>
            ) : null,
          )}

          <line className="chart-baseline" x1={PAD.left} x2={width - PAD.right} y1={baseY} y2={baseY} />

          <rect
            className="chart-hit"
            x={0}
            y={0}
            width={width}
            height={height}
            onPointerMove={(e) => setHover(pointerIndex(e))}
            onPointerLeave={() => setHover(null)}
            onClick={(e) => {
              const i = pointerIndex(e);
              if (i !== null && onPick) onPick(pickable(i));
            }}
          />
        </svg>
      )}

      {tipData && over !== null && width > 0 && (
        <ChartTip at={x(over) / width} {...tipData} />
      )}
    </div>
  );
}
