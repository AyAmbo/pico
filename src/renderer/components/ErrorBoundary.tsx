import { Component, type ReactNode } from "react";
import { invoke } from "../lib/api";

/**
 * Contains rendering errors (e.g. from malformed transcript or model output) to the part of the
 * UI that failed, instead of blanking the whole window.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; label?: string; resetKey?: unknown; recoverWindow?: boolean }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error("Unexpected display error") };
  }

  override componentDidCatch(error: Error) {
    console.error(`render error in ${this.props.label ?? "view"}`, error);
  }

  override componentDidUpdate(prev: { resetKey?: unknown }) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  override render() {
    if (this.state.error)
      return (
        <div className="banner danger" role="alert" style={{ margin: "8px 0" }}>
          <span className="grow">
            This {this.props.label ?? "part of the view"} could not be displayed. {this.state.error.message}
          </span>
          {this.props.recoverWindow && (
            <button className="btn sm" onClick={() => void invoke("app:recoverWindow", undefined)}>
              Reopen window
            </button>
          )}
        </div>
      );
    return this.props.children;
  }
}
