import { useRef, useState } from "react";
import { Download, Upload, X } from "lucide-react";
import { Modal } from "./Modal";
import { BackupButton } from "./BackupButton";
import { ConfirmButton } from "./ConfirmButton";
import { appStore } from "../lib/appStore";
import { readBackup } from "../lib/backup";
import type { ReadBackup } from "../lib/backup";
import { UncheckedError } from "../lib/records";
import { restoreOriginals } from "../lib/migrate";

interface Props {
  onClose: () => void;
}

type Loaded = Extract<ReadBackup, { ok: true }>;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function describe(file: Loaded): string {
  const count = (kind: string) => file.records.filter((r) => r.id.startsWith(`${kind}/`)).length;
  const saved = new Date(file.savedAt);
  const when = Number.isNaN(saved.getTime()) ? "" : ` from ${saved.toLocaleDateString()}`;
  return (
    `Backup${when}: ${plural(count("workout"), "workout day", "workout days")} and ` +
    `${plural(count("food"), "food day", "food days")}.` +
    (file.skipped > 0 ? ` ${plural(file.skipped, "record is", "records are")} not fully readable; the file keeps the original.` : "")
  );
}

export function DataModal({ onClose }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const picked = useRef(0);

  async function load(file: File) {
    // The file before this one must not stay ready to restore, not even while
    // this one is being read.
    const turn = ++picked.current;
    setLoaded(null);
    setMessage("");
    const result = await file.text().then(readBackup, (cause: unknown): ReadBackup => ({
      ok: false,
      error: `That file could not be read (${cause instanceof Error ? cause.message : String(cause)}).`,
    }));
    if (turn !== picked.current) return;
    if (result.ok) setLoaded(result);
    else setMessage(result.error);
  }

  async function restore(file: Loaded, mode: "add" | "replace") {
    setBusy(true);
    let done = "";
    try {
      if (mode === "replace") {
        await appStore().replaceAll(file.records);
        done = "Restored. This device now holds what was in the backup.";
      } else {
        const { conflicts } = await appStore().mergeIn(file.records);
        done =
          conflicts.length === 0
            ? "Restored everything that was missing."
            : `Restored what was missing. ${plural(conflicts.length, "value", "values")} differed from what is here, and yours were kept.`;
      }
      setLoaded(null);
      // Only matters to someone who never imported the original build's data. The
      // log itself is already back, so this is an addition to the message.
      const old = await restoreOriginals(appStore(), file.originals, file.meta).catch(() => "failed" as const);
      if (old === "left out") {
        done += " The backup also has data from the original version of Ironlog that was never imported. This device already has old data of its own, so that part is still only in the file. To get it, restore the file in a browser that has never had Ironlog, and import it there.";
      } else if (old === "failed") {
        done += " The backup also carries data from an older version, which this browser had no room for. It is still in the file.";
      }
      setMessage(done);
    } catch (cause) {
      if (cause instanceof UncheckedError) {
        setLoaded(null);
        setMessage(
          `The backup was saved here, but could not be read back to check it (${cause.message}). Reload the page to see what is there. Restoring it again is safe.`,
        );
        return;
      }
      setMessage(`The backup could not be saved here (${cause instanceof Error ? cause.message : String(cause)}). Nothing was changed.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label="Backup and restore" onClose={onClose}>
      <div className="day-modal">
        <div className="day-modal-head">
          <div className="day-modal-title">Backup and restore</div>
          <button className="day-modal-x" onClick={onClose} aria-label="Close">
            <X aria-hidden="true" />
          </button>
        </div>

        <div className="day-modal-body">
          <p className="modal-note">
            Your log is only in this browser. A backup file is how to keep it safe or move it to
            another device.
          </p>
          <div className="reset-list">
            <BackupButton className="btn btn-primary">
              <Download aria-hidden="true" />
              Download a backup
            </BackupButton>
            <label className="btn btn-ghost file-btn">
              <Upload aria-hidden="true" />
              Restore from a file
              <input
                type="file"
                accept="application/json,.json"
                disabled={busy}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  // Cleared so picking the same file again still counts as a change.
                  event.target.value = "";
                  if (file) void load(file);
                }}
              />
            </label>
          </div>

          {loaded !== null && (
            <div className="restore-file">
              <p className="modal-note">{describe(loaded)}</p>
              <div className="reset-list">
                <button className="btn btn-primary" disabled={busy} onClick={() => void restore(loaded, "add")}>
                  Add what is missing here
                </button>
                <ConfirmButton
                  label="Replace everything here"
                  confirm="Delete what is here and use the backup?"
                  onConfirm={() => void restore(loaded, "replace")}
                />
              </div>
            </div>
          )}

          <p className="hint" role="status">
            {message}
          </p>
        </div>
      </div>
    </Modal>
  );
}
