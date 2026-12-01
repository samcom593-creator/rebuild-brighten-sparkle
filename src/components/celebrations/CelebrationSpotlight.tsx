import type { ReactNode } from "react";
import { Trophy, UserRoundPlus, X } from "lucide-react";
import "./celebration-spotlight.css";

interface CelebrationSpotlightProps {
  kind: "deal" | "hire";
  title: string;
  children: ReactNode;
  onDismiss: () => void;
}

export function CelebrationSpotlight({ kind, title, children, onDismiss }: CelebrationSpotlightProps) {
  const isHire = kind === "hire";
  const Icon = isHire ? UserRoundPlus : Trophy;
  return (
    <aside className={`celebration-spotlight ${kind}-celebration`} aria-label={isHire ? "New hire celebration" : "Production celebration"}>
      <div className={`celebration-spotlight-card ${kind}-celebration-card`}>
        <div className="celebration-spotlight-sparks" aria-hidden="true">
          {/* stable-key-allow:fixed-decorative-sparks */}
          {Array.from({ length: 8 }, (_, index) => <span key={index} />)}
        </div>
        <div className="celebration-spotlight-emblem" aria-hidden="true">
          <Icon size={32} strokeWidth={1.7} />
        </div>
        <div className="celebration-spotlight-content" role="status" aria-live="polite" aria-atomic="true">
          <p className="celebration-spotlight-label">{isHire ? "New hire" : "New deal"}</p>
          <p className="celebration-spotlight-title">{title}</p>
          {children}
        </div>
        <button className="celebration-spotlight-dismiss" type="button" aria-label={`Dismiss ${kind} celebration`} onClick={onDismiss}>
          <X aria-hidden="true" size={20} />
        </button>
      </div>
    </aside>
  );
}
