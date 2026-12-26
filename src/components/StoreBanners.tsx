import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { BackupButton } from "./BackupButton";
import { useStoreStatus } from "../hooks/useRecords";
import { appStore, unreadableKeys } from "../lib/appStore";
import { describeChange, describeRecord } from "../lib/describe";
import { migrationAvailable, runMigration } from "../lib/migrate";
import type { MigrationReport } from "../lib/migrate";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Banner({ tone, children, actions }: { tone: "alert" | "info"; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className={tone === "alert" ? "warn-banner" : "warn-banner info"} role={tone === "alert" ? "alert" : "status"}>
      <TriangleAlert aria-hidden="true" />
      <div className="warn-text">
        {children}
        {actions && <div className="warn-actions">{actions}</div>}
      </div>
    </div>
  );
}

/** What the user has to know about their data: unsaved, conflicting, unreadable, or waiting to be imported. */
export function StoreBanners() {
  const status = useStoreStatus();
  const [readabilityNoted, setReadabilityNoted] = useState(false);
  const { unsaved, copyFailed, unopened, error, conflicts, damaged } = status;
  const unreadable = unreadableKeys();
  // Storage keys mean nothing to the user; the days and lists in them do.
  const partly = [...new Set([...damaged, ...unreadable.filter((id) => id.includes("/"))])];

  return (
    <>
      {(unsaved.length > 0 || copyFailed || unopened) && (
        <Banner
          tone="alert"
          actions={
            <>
              <button className="btn btn-primary" onClick={() => void appStore().flush()}>
                Try again
              </button>
              <BackupButton className="btn btn-ghost">
                Download a backup
              </BackupButton>
            </>
          }
        >
          {unopened ? (
            <>
              This browser would not open your saved log: {error} What you see may not be everything, but
              nothing has been deleted. Try again, or reload the page.
              {unsaved.length > 0 &&
                ` New entries (${unsaved.slice(0, 4).map(describeRecord).join(", ")}) are added to it once it opens, so keep this tab open until then.`}
            </>
          ) : unsaved.length > 0 ? (
            <>
              This browser refused to save: {error}. Not saved yet: {unsaved.slice(0, 4).map(describeRecord).join(", ")}
              {unsaved.length > 4 && ` and ${unsaved.length - 4} more`}. Keep this tab open, or download a
              backup before closing it.
            </>
          ) : (
            <>
              Your log is safe and readable, but this browser would not make room to move it to its new
              storage: {error}. New entries may not be saved.
            </>
          )}
        </Banner>
      )}

      {conflicts.slice(0, 3).map((conflict) => (
        <Banner
          key={conflict.key}
          tone="info"
          actions={
            <>
              <button className="btn btn-primary" onClick={() => appStore().settle(conflict, false)}>
                Keep this one
              </button>
              <button className="btn btn-ghost" onClick={() => appStore().settle(conflict, true)}>
                Use the other one
              </button>
            </>
          }
        >
          {describeChange(conflict.recordId, conflict.path, conflict.kept)} was changed in two tabs at
          once. The change made here was kept{brief(conflict.kept, conflict.other)}.
        </Banner>
      ))}

      {!readabilityNoted && (unreadable.length > 0 || damaged.length > 0) && (
        <Banner
          tone="alert"
          actions={
            <>
              <BackupButton className="btn btn-primary">
                Download a backup
              </BackupButton>
              <button className="btn btn-ghost" onClick={() => setReadabilityNoted(true)}>
                Dismiss
              </button>
            </>
          }
        >
          Some saved data could not be read
          {partly.length > 0 && `: ${partly.slice(0, 4).map(describeRecord).join(", ")}`}. The original
          is untouched, and a backup file includes it.
        </Banner>
      )}
    </>
  );
}

/** Shows both sides of a conflict when they are short enough to compare. */
function brief(kept: unknown, other: unknown): string {
  const text = (v: unknown): string | null => {
    if (typeof v === "string" || typeof v === "number") return String(v).length <= 40 ? String(v) : null;
    if (typeof v === "object" && v !== null && "weight" in v && "reps" in v) return `${v.weight} kg × ${v.reps}`;
    return null;
  };
  const [a, b] = [text(kept), text(other)];
  return a === null || b === null || a === b ? "" : ` (${a}, not ${b})`;
}

/** Until the database opens there is no telling whether the import was already done. */
export function ImportBanner() {
  return useStoreStatus().unopened ? null : <ImportOffer />;
}

/** Offers the original build's data, and reports how bringing it in went. */
function ImportOffer() {
  // Reading it again after every save would be wasted work: only the store's
  // notes, and a restore that brings old data back, change the answer.
  const { notes } = useStoreStatus();
  const available = useMemo(() => migrationAvailable(appStore()), [notes]);
  const [dismissed, setDismissed] = useState(false);
  const offered = available && !dismissed;
  const [report, setReport] = useState<MigrationReport | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    const result = await runMigration(appStore());
    setReport(result);
    setBusy(false);
  }

  return (
    <>
      {report !== null && !report.ran && (
        <Banner tone="alert">
          The import did not finish ({report.reason}). The old data is untouched, so it is safe to try
          again.
        </Banner>
      )}

      {offered && (
        <Banner
          tone="info"
          actions={
            <>
              <button className="btn btn-primary" disabled={busy} onClick={() => void run()}>
                {busy ? "Importing…" : report === null ? "Import" : "Try again"}
              </button>
              <BackupButton className="btn btn-ghost">
                Download it
              </BackupButton>
              <button className="btn btn-ghost" onClick={() => setDismissed(true)}>
                Not now
              </button>
            </>
          }
        >
          Training data from the old version of Ironlog is on this device. Import it? You can keep
          logging in the meantime: importing later adds to what is here and never replaces it.
        </Banner>
      )}

      {report?.ran && (
        <Banner
          tone="info"
          actions={
            <button className="btn btn-ghost" onClick={() => setReport(null)}>
              Dismiss
            </button>
          }
        >
          <Summary report={report} />
        </Banner>
      )}
    </>
  );
}

function Summary({ report }: { report: MigrationReport }) {
  const { createdExercises, skippedNoReps, skippedUnnamed, leftBehind, conflicts } = report;
  return (
    <>
      Imported {plural(report.days, "day", "days")} and {plural(report.sets, "set", "sets")}
      {report.foodDays > 0 &&
        `, plus ${plural(report.foodEntries, "food entry", "food entries")} over ${plural(report.foodDays, "day", "days")}`}
      .
      {createdExercises.length > 0 &&
        ` Added ${createdExercises.length === 1 ? "an exercise" : "exercises"} the library did not have: ${createdExercises.join(", ")}.`}
      {skippedNoReps > 0 && ` Left out ${plural(skippedNoReps, "set", "sets")} with no reps.`}
      {skippedUnnamed > 0 && ` Left out ${plural(skippedUnnamed, "set", "sets")} that did not say which exercise.`}
      {leftBehind.length > 0 && ` The new version has no place for ${leftBehind.join(" or ")}.`} The old data
      stays on this device as it was.
      {conflicts.length > 0 && (
        <details>
          <summary>
            {plural(conflicts.length, "value", "values")} differed from what you had logged since, and
            yours {conflicts.length === 1 ? "was" : "were"} kept
          </summary>
          <ul>
            {conflicts.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
