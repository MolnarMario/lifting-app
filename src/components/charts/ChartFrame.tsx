import { useMemo, useState } from "react";
import type { ReactNode } from "react";

export interface LegendItem {
  label: string;
  color: string;
  /** Draw the swatch as a line rather than a block — for overlays and trends. */
  line?: boolean;
  /** A dashed line swatch, for reference lines the plot has no room to label. */
  dashed?: boolean;
}

export interface TableRow {
  cells: (string | number)[];
  /** The day this row is about, when it can be opened. */
  day?: string;
}

export interface ChartTable {
  head: string[];
  /** Oldest first, as the chart draws them. Called only once the table is opened, so a closed one costs nothing. */
  rows: () => TableRow[];
  /** Makes the first cell of rows with a day a button that opens it. */
  onOpenDay?: (day: string) => void;
  /** For rows that are not in order of time: shown as given instead of newest first. */
  fixedOrder?: boolean;
}

interface Props {
  title: string;
  /** Small right-aligned note in the card head — usually the range or a total. */
  note?: ReactNode;
  legend?: LegendItem[];
  /** Sentence describing the chart for screen readers and for the empty state. */
  summary: string;
  /** The same data in text, so the chart is never the only way to read it. */
  table?: ChartTable;
  /** When set, the chart is replaced by this message. */
  empty?: string | null;
  children: ReactNode;
}

/**
 * The shell every chart sits in: card, heading, legend, and the same data as a
 * table. Written once here so no individual chart can forget the accessible
 * half — the SVG itself is always aria-hidden and the table carries the data,
 * and the way to a day for anyone not using a pointer.
 *
 * A legend is drawn for two or more series and omitted for one, where the title
 * already names what is plotted.
 */
export function ChartFrame({ title, note, legend, summary, table, empty, children }: Props) {
  const showLegend = !empty && legend && legend.length >= 2;

  return (
    <div className="card">
      <div className="card-head">
        <div className="card-title">{title}</div>
        {note && <span className="card-note">{note}</span>}
      </div>

      {empty ? (
        <div className="mc-empty" style={{ marginTop: 14 }}>
          <span className="mc-pin">Not enough data yet</span>
          {empty}
        </div>
      ) : (
        <figure className="chart-fig">
          <figcaption className="sr-only">{summary}</figcaption>
          {children}

          {showLegend && (
            <div className="chart-legend">
              {legend.map((item) => (
                <span className="chart-leg" key={item.label}>
                  <span
                    className={item.line || item.dashed ? "chart-leg-dot line" : "chart-leg-dot"}
                    style={
                      item.dashed
                        ? { backgroundImage: `repeating-linear-gradient(90deg, ${item.color} 0 4px, transparent 4px 7px)` }
                        : { background: item.color }
                    }
                  />
                  {item.label}
                </span>
              ))}
            </div>
          )}

          {table && <DataTable title={title} table={table} />}
        </figure>
      )}
    </div>
  );
}

const PAGE = 30;

/** The chart's numbers, newest first, a page at a time. */
function DataTable({ title, table }: { title: string; table: ChartTable }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="chart-data" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Show the numbers</summary>
      {open && <Pages title={title} table={table} />}
    </details>
  );
}

function Pages({ title, table }: { title: string; table: ChartTable }) {
  const [page, setPage] = useState(0);
  const rows = useMemo(() => {
    const all = table.rows();
    return table.fixedOrder ? all : all.reverse();
  }, [table]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const at = Math.min(page, pages - 1);

  return (
    <>
      <div className="log-table-wrap">
        <table className="log preview">
          <caption className="sr-only">{title}</caption>
          <thead>
            <tr>
              {table.head.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(at * PAGE, (at + 1) * PAGE).map(({ cells, day }, i) => (
              <tr key={day ?? i}>
                {cells.map((cell, j) => (
                  <td key={j}>
                    {j === 0 && day !== undefined && table.onOpenDay ? (
                      <button className="mc-ub" aria-label={`Open ${cell}`} onClick={() => table.onOpenDay?.(day)}>
                        {cell}
                      </button>
                    ) : (
                      cell
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {pages > 1 && (
        <div className="chart-pages">
          <button className="mc-mini" disabled={at === 0} onClick={() => setPage(at - 1)}>
            Newer
          </button>
          <span role="status">
            Page {at + 1} of {pages}
          </span>
          <button className="mc-mini" disabled={at === pages - 1} onClick={() => setPage(at + 1)}>
            Older
          </button>
        </div>
      )}
    </>
  );
}

interface TipProps {
  /** 0..1 across the plot, used to place the tooltip and flip it near an edge. */
  at: number;
  head: string;
  rows: { label: string; value: string; color?: string; tone?: "over" | "under" }[];
}

/**
 * The hover readout. Positioned in percent so it tracks the mark through a
 * resize, and clamped away from both edges so it never spills out of the card.
 */
export function ChartTip({ at, head, rows }: TipProps) {
  const clamped = Math.min(0.88, Math.max(0.12, at));

  return (
    <div className="chart-tip" style={{ left: `${clamped * 100}%`, top: -6 }}>
      <div className="chart-tip-head">{head}</div>
      {rows.map((row) => (
        <div className="chart-tip-row" key={row.label}>
          {row.color && <span className="chart-tip-dot" style={{ background: row.color }} />}
          <span className="k">{row.label}</span>
          <span className={row.tone ? `v ${row.tone}` : "v"}>{row.value}</span>
        </div>
      ))}
    </div>
  );
}
