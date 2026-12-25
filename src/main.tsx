import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { openAppStore } from "./lib/appStore";
import "./styles/base.css";

async function start() {
  // Opened first, so the log is there in the first frame instead of an empty
  // day that fills in a moment later.
  // If it cannot open at all, rendering still reaches the error screen, which
  // can save the raw data to a file.
  await openAppStore().catch((error: unknown) => console.error("The store did not open:", error));
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}

void start();
