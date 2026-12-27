import { Component, type ErrorInfo, type ReactNode } from "react";
import { PhoneOff, RotateCcw } from "lucide-react";
import { rememberError } from "@/lib/bugReportContext";
import { sendDialerCommand } from "@/lib/galaxyDialer";

type Props = { session: { login: string; pass: string }; compact: boolean; children: ReactNode };
type State = { failed: boolean; hangUp: "idle" | "sent" | "failed" };

/**
 * Catches an error inside the call screen only. The dialer frame beside it holds the call, so it must stay mounted:
 * without this, one bad row reached the app's root error screen and the frame (and the customer) went with it.
 * Hang up here sends the same order the call screen sends, straight to the dialer.
 */
export class GalaxyCallScreenBoundary extends Component<Props, State> {
  state: State = { failed: false, hangUp: "idle" };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Call screen error (the line stays up):", error, info.componentStack);
    rememberError(`Call screen: ${error.message}`);
  }

  private retry = () => this.setState({ failed: false, hangUp: "idle" });

  private hangUp = () => {
    void sendDialerCommand(this.props.session, { fn: "hangup" }).then((ok) => this.setState({ hangUp: ok ? "sent" : "failed" }));
  };

  render() {
    if (!this.state.failed) return this.props.children;
    const { hangUp } = this.state;
    const said = hangUp === "sent" ? "Hang up sent." : hangUp === "failed" ? "That did not reach the dialer. Press Hang up again." : null;
    if (this.props.compact) {
      return (
        <div className="gcs gcs--compact" role="region" aria-label="Your dialer line">
          <p className="gcs__mini-line" role="alert"><span>The call screen hit a problem. Your call is still on.</span></p>
          {said ? <p className="gcs__mini-note" role="status">{said}</p> : null}
          <div className="gcs__mini-row">
            <button type="button" className="gcs__mini-btn" onClick={this.retry}><RotateCcw className="size-4" aria-hidden />Try the call screen again</button>
            <button type="button" className="gcs__mini-btn gcs__mini-btn--hang" onClick={this.hangUp}><PhoneOff className="size-4" aria-hidden />Hang up</button>
          </div>
        </div>
      );
    }
    return (
      <div className="gcs">
        <div className="gcs__body">
          <div className="gcs__center">
            <h2 className="gcs__headline" role="alert">The call screen hit a problem</h2>
            <p className="gcs__sub">Your call is still on. Try the call screen again, or hang up from here.</p>
            <div className="gcs__row">
              <button type="button" className="gcs__btn" onClick={this.retry}><RotateCcw className="size-4" aria-hidden />Try the call screen again</button>
              <button type="button" className="gcs__btn gcs__btn--ghost" onClick={this.hangUp}><PhoneOff className="size-4" aria-hidden />Hang up</button>
            </div>
            {said ? <p className="gcs__sub" role="status">{said}</p> : null}
          </div>
        </div>
      </div>
    );
  }
}
