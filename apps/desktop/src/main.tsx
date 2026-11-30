import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

interface ErrorBoundaryState {
  error: string | null;
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      error:
        error instanceof Error
          ? `${error.name}: ${error.message}\n${error.stack ?? ""}`
          : String(error),
    };
  }

  componentDidCatch(error: unknown) {
    console.error("RootErrorBoundary caught:", error);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-full flex-col items-center justify-center bg-slate-950 p-6 text-slate-100">
          <div className="w-full max-w-2xl rounded-xl border border-rose-500/40 bg-rose-950/30 p-5">
            <h2 className="text-base font-semibold text-rose-300">
              VeloDesk UI Error
            </h2>
            <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap font-mono text-xs text-rose-200">
              {this.state.error}
            </pre>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

window.addEventListener("error", (ev) => {
  const root = document.getElementById("root");
  if (root && root.childElementCount === 0) {
    root.innerHTML = `<div style="padding:24px;color:#fda4af;font-family:monospace;white-space:pre-wrap;">Runtime Error: ${ev.message}</div>`;
  }
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </React.StrictMode>
);
