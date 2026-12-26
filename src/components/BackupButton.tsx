import { useState } from "react";
import type { ReactNode } from "react";
import { saveBackup } from "../lib/reset";

/** Downloads a backup, and says so when the file may not hold everything. */
export function BackupButton({ className, children }: { className: string; children: ReactNode }) {
  const [problem, setProblem] = useState("");

  async function run() {
    setProblem("");
    try {
      if (await saveBackup()) return;
      setProblem(
        "The file was saved, but the browser's database could not be read, so it may not hold everything. Reload and try again before clearing anything.",
      );
    } catch (cause) {
      setProblem(`No file was saved: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  return (
    <>
      <button className={className} onClick={() => void run()}>
        {children}
      </button>
      {problem !== "" && (
        <p className="hint" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}
