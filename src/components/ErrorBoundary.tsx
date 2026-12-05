import { Component, ErrorInfo, ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error.message || "Unexpected error" };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Application ErrorBoundary caught:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      let friendlyMessage = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message) as { error?: string; operationType?: string; path?: string };
        if (parsed.error) {
          friendlyMessage = `${parsed.error}${parsed.path ? ` (${parsed.operationType || "operation"} on ${parsed.path})` : ""}`;
        }
      } catch {
        // Not JSON, keep message as-is
      }

      return (
        <main className="landing-shell" style={{ justifyContent: "center", alignItems: "center", padding: "32px" }}>
          <section className="auth-modal" style={{ textAlign: "center" }}>
            <p className="eyebrow">Workspace recovery</p>
            <h2>Something went wrong</h2>
            <p className="auth-copy">{friendlyMessage}</p>
            <button
              className="new-note-button auth-submit"
              type="button"
              onClick={() => window.location.reload()}
            >
              Reload workspace
            </button>
          </section>
        </main>
      );
    }

    return this.props.children;
  }
}
