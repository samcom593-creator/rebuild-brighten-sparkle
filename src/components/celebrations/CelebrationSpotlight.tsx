import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Trophy, UserRoundPlus, X } from "lucide-react";
import "./celebration-spotlight.css";
import { CelebrationPortrait } from "./CelebrationPortrait";

interface CelebrationSpotlightProps {
  kind: "deal" | "hire";
  title: string;
  children: ReactNode;
  people?: { id: string; name: string }[];
  onDismiss: () => void;
}

export function CelebrationSpotlight({ kind, title, children, people = [], onDismiss }: CelebrationSpotlightProps) {
  const isHire = kind === "hire";
  const Icon = isHire ? UserRoundPlus : Trophy;
  useEffect(() => {
    if (typeof navigator.vibrate !== "function" || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
    navigator.vibrate(isHire ? 45 : [60, 55, 130]);
  }, [isHire]);
  return (
    <aside className={`celebration-spotlight celebration-takeover ${kind}-celebration`} aria-label={isHire ? "New hire celebration" : "Production celebration"}>
      {/* MP-HYPE takeover: full-screen strike, slash streaks and a slammed headline. Decorative only. */}
      <div className="celebration-takeover-backdrop" aria-hidden="true" onClick={onDismiss} />
      <div className="celebration-takeover-slashes" aria-hidden="true"><i /><i /><i /></div>
      <p className="celebration-takeover-slam" aria-hidden="true">{isHire ? "New hire" : "Deal closed"}</p>
      {typeof document !== "undefined" && createPortal(
        <div className={`celebration-screen-burst celebration-screen-burst--${kind}`} aria-hidden="true">
          <span /><span /><span />
        </div>,
        document.body,
      )}
      <div className={`celebration-spotlight-card ${kind}-celebration-card`}>
        <div className="celebration-spotlight-sparks" aria-hidden="true">
          {/* stable-key-allow:fixed-decorative-sparks */}
          {Array.from({ length: 8 }, (_, index) => <span key={index} />)}
        </div>
        <div className="celebration-spotlight-emblem" aria-hidden="true">
          {people.length ? people.slice(0, 3).map(person => <CelebrationPortrait key={person.id} {...person} />) : <Icon size={32} strokeWidth={1.7} />}
        </div>
        <div className="celebration-spotlight-content" role="status" aria-live="polite" aria-atomic="true">
          <p className="celebration-spotlight-label">{isHire ? "New hire" : "New deal"}</p>
          <p className="celebration-spotlight-title">{title}</p>
          <p className="celebration-takeover-powerup" aria-hidden="true">{isHire ? "⚡ Team power-up · +1 agent" : "⚡ Power-up · +1 on the board"}</p>
          {children}
        </div>
        <button className="celebration-spotlight-dismiss" type="button" aria-label={`Dismiss ${kind} celebration`} onClick={onDismiss}>
          <X aria-hidden="true" size={20} />
        </button>
      </div>
    </aside>
  );
}
