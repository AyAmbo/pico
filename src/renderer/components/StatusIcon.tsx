import type { SessionStatus } from "@shared/types";
import "./status-icon.css";

const LABELS: Record<SessionStatus, string> = {
  unknown: "Unknown",
  stopped: "Stopped",
  starting: "Starting",
  idle: "Ready",
  running: "Working",
  compacting: "Compacting",
  waiting: "Needs input",
  paused: "Paused",
  finished: "Finished",
  interrupted: "Interrupted",
  error: "Error",
};

export function statusLabel(s: SessionStatus): string {
  return LABELS[s];
}

/** Animated activity icon (16px). Animations are disabled with prefers-reduced-motion. */
export function StatusIcon({ status, unread, size = 16 }: { status: SessionStatus; unread?: boolean; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 16 16", "aria-label": LABELS[status], role: "img" as const };
  switch (status) {
    case "compacting":
    case "running":
      return (
        <svg {...common} className="si si-running">
          <circle cx="8" cy="8" r="6" className="si-track" />
          <g className="si-orbit">
            <circle cx="8" cy="2" r="2" className="si-dot" />
          </g>
          <circle cx="8" cy="8" r="2" className="si-core" />
        </svg>
      );
    case "starting":
      return (
        <svg {...common} className="si si-starting">
          <circle cx="8" cy="8" r="6" className="si-dash" />
        </svg>
      );
    case "unknown":
      return (
        <svg {...common} className="si si-waiting">
          <circle cx="8" cy="8" r="6.5" className="si-ring" />
          <path d="M6 6a2 2 0 1 1 3 1.7Q8 8.3 8 9.5M8 11.5v.1" className="si-mark" />
        </svg>
      );
    case "waiting":
      return (
        <svg {...common} className="si si-waiting">
          <circle cx="8" cy="8" r="6" className="si-pulse" />
          <circle cx="8" cy="8" r="3.4" className="si-fill" />
        </svg>
      );
    case "paused":
      return (
        <svg {...common} className="si si-paused">
          <circle cx="8" cy="8" r="6.5" className="si-ring" />
          <rect x="5.6" y="5" width="1.7" height="6" rx="0.8" />
          <rect x="8.7" y="5" width="1.7" height="6" rx="0.8" />
        </svg>
      );
    case "finished":
      return (
        <svg {...common} className={`si si-finished${unread ? " unread" : ""}`}>
          <circle cx="8" cy="8" r="6.5" className="si-bg" />
          <path d="M5 8.3 7.1 10.3 11 6" className="si-check" />
        </svg>
      );
    case "interrupted":
      return (
        <svg {...common} className="si si-interrupted">
          <circle cx="8" cy="8" r="6.5" className="si-ring" />
          <rect x="5.5" y="5.5" width="5" height="5" rx="1.2" />
        </svg>
      );
    case "error":
      return (
        <svg {...common} className="si si-error">
          <circle cx="8" cy="8" r="6.5" className="si-bg" />
          <path d="M8 4.6v4.2M8 11.1v.3" className="si-mark" />
        </svg>
      );
    case "idle":
      return (
        <svg {...common} className="si si-idle">
          <circle cx="8" cy="8" r="5.5" className="si-ring" />
          <circle cx="8" cy="8" r="2" />
        </svg>
      );
    default:
      return (
        <svg {...common} className="si si-stopped">
          <circle cx="8" cy="8" r="2.6" />
        </svg>
      );
  }
}
