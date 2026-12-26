/**
 * The check every test file uses. A failure fails the run when the process
 * exits, with nothing for a test file to remember to do.
 */

interface NodeProcess {
  exitCode?: number;
  on(event: "exit", listener: (code: number) => void): void;
}
// Typed by hand: node's own definitions would leak into a DOM-only tsconfig.
const { process } = globalThis as unknown as { process: NodeProcess };

let fails = 0;

process.on("exit", (code) => {
  // A file that threw part-way has already said so.
  if (code === 0) console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILURES`);
  if (fails > 0) process.exitCode = 1;
});

export function check(name: string, got: unknown, want: unknown): void {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) {
    console.log(`ok   ${name}  -> ${JSON.stringify(got)}`);
    return;
  }
  fails++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
}
