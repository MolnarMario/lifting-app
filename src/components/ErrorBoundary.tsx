import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { ConfirmButton } from "./ConfirmButton";
import { SECTIONS, clearEverything, clearSection, rescueToFile } from "../lib/reset";
import type { Section } from "../lib/records";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  problem: string;
}

/**
 * Without this, a render crash on malformed saved data leaves a blank page that
 * reloading cannot fix, because the bad data is still there. This is the way out:
 * a copy of everything first, then clearing only what has to go.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, problem: "" };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Ironlog crashed:", error, info.componentStack);
  }

  /** Clears, then reloads. A failure to clear is shown rather than reloaded away. */
  clear = (work: Promise<void>) => {
    work.then(
      () => window.location.reload(),
      (cause: unknown) => this.setState({ problem: cause instanceof Error ? cause.message : String(cause) }),
    );
  };

  render() {
    const { error, problem } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="wrap">
        <div className="card">
          <div className="card-head">
            <div className="card-title">Something broke</div>
          </div>
          <p className="modal-note">
            Ironlog hit an error it could not recover from. Your data is still on this device. Save a
            copy to a file first, then reload.
          </p>
          <pre className="crash-detail">{error.message}</pre>
          <div className="add-bar">
            <button className="btn btn-primary" onClick={() => window.location.reload()}>
              Reload
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => {
                rescueToFile().then(
                  (complete) =>
                    this.setState({
                      problem: complete
                        ? ""
                        : "The file was saved, but the browser's database could not be read, so it may not hold everything. Reload and try again before clearing anything.",
                    }),
                  (cause: unknown) => this.setState({ problem: `No file was saved: ${String(cause)}` }),
                );
              }}
            >
              Download my data
            </button>
          </div>
          {problem !== "" && (
            <p className="hint" role="alert">
              {problem}
            </p>
          )}

          <details className="reset">
            <summary>The same error keeps coming back</summary>
            <p className="modal-note">
              Something in the saved data is probably causing it. Clear the part that was on screen
              when it broke and leave the rest. It is then gone from the log, so download your data
              first. If you used an earlier version of Ironlog, what that version saved stays on this
              device and in every backup; clearing everything removes it too, apart from the food
              journal of the very first version.
            </p>
            <div className="reset-list">
              {(Object.keys(SECTIONS) as Section[]).map((key) => (
                <ConfirmButton
                  key={key}
                  label={`Clear: ${SECTIONS[key]}`}
                  confirm={`Clear ${SECTIONS[key].toLowerCase()} from the log?`}
                  onConfirm={() => this.clear(clearSection(key))}
                />
              ))}
              <ConfirmButton
                label="Clear everything"
                confirm="Delete everything for good?"
                onConfirm={() => this.clear(clearEverything())}
              />
            </div>
          </details>
        </div>
      </div>
    );
  }
}
