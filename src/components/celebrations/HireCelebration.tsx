import { HIRE_BATCH_NAMES_SHOWN, hireHeadline, type HireCelebrationBatch } from "@/lib/hireCelebrations";
import { CelebrationSpotlight } from "./CelebrationSpotlight";
import "./hire-celebration.css";

/** Show only the permitted roster facts for this new hire or group of hires. */
export function HireCelebration({ batch, managerNames, onDismiss }: {
  batch: HireCelebrationBatch;
  managerNames: Record<string, string>;
  onDismiss: () => void;
}) {
  const shown = batch.hires.slice(0, HIRE_BATCH_NAMES_SHOWN);
  const more = batch.hires.length - shown.length;

  return (
    <CelebrationSpotlight kind="hire" people={shown.map(hire => ({ id: hire.id, name: hire.displayName }))} title={hireHeadline(batch)} onDismiss={onDismiss}>
      <ul className="hire-celebration-list">
        {shown.map((hire) => {
          const recruiter = hire.managerIds.map((id) => managerNames[id]).find(Boolean);
          return (
            <li key={hire.id} className="hire-celebration-hire">
              {shown.length > 1 && <strong className="hire-celebration-name">{hire.displayName}</strong>}
              <div className="hire-celebration-details">
                <span className={`hire-celebration-chip ${hire.licensed ? "hire-celebration-chip-licensed" : "hire-celebration-chip-prelicense"}`}>
                  {hire.licensed ? "Licensed" : "Pre-license"}
                </span>
                {hire.agentCode && <span className="hire-celebration-chip">{hire.agentCode}</span>}
                {recruiter && <span className="hire-celebration-recruiter">Recruited by {recruiter}</span>}
              </div>
            </li>
          );
        })}
        {more > 0 && <li className="celebration-spotlight-note">and {more} more</li>}
      </ul>
    </CelebrationSpotlight>
  );
}
