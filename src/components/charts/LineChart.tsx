import { useMemo, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { ChartTip } from "./ChartFrame";
import { useElementWidth } from "../../hooks/useElementWidth";
import { combine, groupPoints, labelIndices, linePath, niceScale, scale, snap } from "../../lib/chart";
import type { Combine } from "../../lib/chart";

export interface LineSeries {
  label: string;
  color: string;
  /** Aligned with `labels`; null is a gap, not a zero. */
  data: (number | null)[];
  dots?: boolean;
  /** Draw the line dashed — used for smoothed or estimated series. */
  dashed?: boolean;
  /** Worked out from the others, with values on days nothing was logged. Never what a click opens. */
  derived?: boolean;
  /** Suppress the line and draw only the markers. */
  dotsOnly?: boolean;
  width?: number;
  opacity?: number;
}

export interface RefLine {
  value: number;
  label: string;
  color?: string;
}

interface Props {
  labels: string[];
  series: LineSeries[];
  height?: number;
  /** Y-axis and tooltip number formatting. */
  yFormat: (value: number) => string;
  /** How a label reads, on the axis and in the tooltip. */
  xFormat: (label: string) => string;
  /** Drop the axis labels, for the upper of two charts sharing one timeline. */
  hideXAxis?: boolean;
  /** Where each point sits, 0..1 across the plot. Evenly spread edge to edge when left out. */
  positions?: number[];
  /** What one mark says when it has to stand for several points. */
  groupBy?: Combine;
  /** Tooltip contents for the hovered index; null hides the tooltip. */
  tip: (index: number) => { head: string; rows: { label: string; value: string; color?: string }[] } | null;
  refLines?: RefLine[];
  /** A shaded target range, e.g. 1.6–2.2 g of protein per kg. */
  band?: { from: number; to: number };
  /** Marker indices to call out — PRs on the 1RM chart. */
  highlight?: number[];
  onPick?: (index: number) => void;
  /** Force the axis to include zero even when the data sits well above it. */
  includeZero?: boolean;
}

/** Closer together than this, neighbouring points are drawn as one. */
const MIN_SPACING = 4;
const PAD = { top: 14, right: 14, bottom: 22, left: 46 };

/**
 * Lines, dots and reference lines on a single shared y-axis.
 *
 * Deliberately single-axis: two measures of different scale get two charts or
 * a shared index, never a second y-axis, which is the fastest way to make a
 * chart say something the data does not.
 */
export function LineChart({
  labels,
  series,
  height = 190,
  yFormat,
  xFormat,
  hideXAxis,
  positions,
  groupBy = "mean",
  tip,
  refLines = [],
  band,
  highlight,
  onPick,
  includeZero,
}: Props) {
  const { ref, width } = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = Math.max(0, height - PAD.top - PAD.bottom);

  const groups = useMemo(() => groupPoints(labels.length, plotW / MIN_SPACING), [labels.length, plotW]);
  const grouped = groups.length < labels.length;
  const drawn = useMemo(
    () => (grouped ? series.map((s) => groups.map((g) => combine(s.data, g, groupBy))) : series.map((s) => s.data)),
    [grouped, series, groups, groupBy],
  );

  const axis = useMemo(() => {
    const values = [
      ...drawn.flatMap((data) => data.filter((v): v is number => v !== null)),
      ...refLines.map((r) => r.value),
      ...(band ? [band.from, band.to] : []),
    ];
    if (values.length === 0) return niceScale(0, 1);

    const lo = Math.min(...values, ...(includeZero ? [0] : []));
    const hi = Math.max(...values);
    return niceScale(lo, hi, 4);
  }, [drawn, refLines, band, includeZero]);

  /** 0..1 across the plot for a point, and for the middle of a group. */
  const at = (i: number) => positions?.[i] ?? (labels.length <= 1 ? 0.5 : i / (labels.length - 1));
  const centre = (g: number) => (at(groups[g].start) + at(groups[g].end)) / 2;
  const x = (g: number) => PAD.left + centre(g) * plotW;
  const y = (v: number) => scale(v, axis.min, axis.max, PAD.top + plotH, PAD.top);

  const xTicks = useMemo(() => labelIndices(groups.length, plotW > 420 ? 6 : 4), [groups.length, plotW]);

  /**
   * Null-separated runs, so a gap in logging leaves a gap in the line rather
   * than a straight segment implying data that was never there.
   */
  const runs = useMemo(
    () =>
      drawn.map((data) => {
        const out: { x: number; y: number }[][] = [];
        let current: { x: number; y: number }[] = [];
        data.forEach((v, i) => {
          if (v === null) {
            if (current.length > 0) out.push(current);
            current = [];
          } else {
            current.push({ x: x(i), y: y(v) });
          }
        });
        if (current.length > 0) out.push(current);
        return out;
      }),
    // x() and y() are rebuilt every render; the deps are what they read.
    [drawn, groups, positions, axis, plotW, plotH],
  );

  /** Structural on purpose — the same reader serves pointermove and click. */
  function pointerIndex(e: Pick<ReactPointerEvent<SVGRectElement>, "clientX" | "currentTarget">): number | null {
    if (groups.length === 0 || plotW <= 0) return null;
    // Points sit inside the padded plot, not across the whole SVG, so the
    // pointer is mapped into plot space before picking the nearest one.
    const box = e.currentTarget.getBoundingClientRect();
    const pos = (((e.clientX - box.left) / box.width) * width - PAD.left) / plotW;
    let nearest = 0;
    for (let g = 1; g < groups.length; g++) {
      if (Math.abs(centre(g) - pos) < Math.abs(centre(nearest) - pos)) nearest = g;
    }
    return nearest;
  }

  /** A mark for one point has its own readout; a mark for several says what they come to. */
  function readout(g: number) {
    const { start, end } = groups[g];
    if (start === end) return tip(start);
    const rows = series.flatMap((s, si) => {
      const v = drawn[si][g];
      return v === null ? [] : [{ label: `${s.label}, ${groupBy === "max" ? "best" : "average"}`, value: yFormat(v), color: s.color }];
    });
    return rows.length === 0 ? null : { head: `${xFormat(labels[start])} – ${xFormat(labels[end])}`, rows };
  }

  /** The point a click on a group opens: the one behind a best, or else the latest with anything in it. */
  function pickable(g: number): number {
    if (groupBy === "max") {
      for (let i = groups[g].start; i <= groups[g].end; i++) {
        if (series.some((s, si) => s.data[i] !== null && s.data[i] === drawn[si][g])) return i;
      }
    }
    for (let i = groups[g].end; i > groups[g].start; i--) if (series.some((s) => !s.derived && s.data[i] !== null)) return i;
    return groups[g].start;
  }

  // Fewer groups after a resize can leave the hover pointing past the end.
  const over = hover !== null && hover < groups.length ? hover : null;
  const tipData = over === null ? null : readout(over);
  const highlighted = useMemo(() => {
    const marks = highlight ?? [];
    return new Set(groups.flatMap((g, i) => (marks.some((m) => m >= g.start && m <= g.end) ? [i] : [])));
  }, [highlight, groups]);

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

          {band && (
            <rect
              className="chart-band"
              x={PAD.left}
              y={snap(y(band.to))}
              width={plotW}
              height={Math.max(0, snap(y(band.from) - y(band.to)))}
              fill="var(--good)"
            />
          )}

          {refLines.map((r) => (
            <g key={r.label}>
              <line
                className="chart-ref"
                x1={PAD.left}
                x2={width - PAD.right}
                y1={snap(y(r.value))}
                y2={snap(y(r.value))}
                stroke={r.color ?? "var(--muted)"}
              />
              {/* An empty label hands identification to the legend — once the
                  series climbs past the reference there is nowhere safe to
                  put text on the line itself. */}
              {r.label !== "" && (
                <text x={width - PAD.right} y={snap(y(r.value)) - 5} textAnchor="end" fill={r.color ?? "var(--muted)"}>
                  {r.label}
                </text>
              )}
            </g>
          ))}

          {!hideXAxis &&
            groups.map((g, i) =>
              xTicks.has(i) ? (
                <text key={labels[g.start]} x={snap(x(i))} y={height - 6} textAnchor={i === 0 ? "start" : i === groups.length - 1 ? "end" : "middle"}>
                  {xFormat(labels[g.start])}
                </text>
              ) : null,
            )}

          {over !== null && (
            <line className="chart-crosshair" x1={snap(x(over))} x2={snap(x(over))} y1={PAD.top} y2={PAD.top + plotH} />
          )}

          {series.map((s, si) => (
            <g key={s.label} opacity={s.opacity ?? 1}>
              {!s.dotsOnly &&
                runs[si].map((run, ri) => (
                  <path
                    key={ri}
                    className="chart-line"
                    d={linePath(run)}
                    stroke={s.color}
                    strokeWidth={s.width ?? 2}
                    strokeDasharray={s.dashed ? "5 4" : undefined}
                  />
                ))}

              {(s.dots || s.dotsOnly) &&
                drawn[si].map((v, i) =>
                  v === null ? null : (
                    <circle
                      key={i}
                      className={highlighted.has(i) ? "chart-pr" : "chart-dot"}
                      cx={snap(x(i))}
                      cy={snap(y(v))}
                      r={highlighted.has(i) ? 5 : over === i ? 5 : 3.5}
                      fill={highlighted.has(i) ? undefined : s.color}
                    />
                  ),
                )}
            </g>
          ))}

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

      {tipData && over !== null && <ChartTip at={centre(over)} {...tipData} />}
    </div>
  );
}
