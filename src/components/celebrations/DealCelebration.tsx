import { dealHeadline, type DealCelebrationBatch } from "@/lib/dealCelebrations";
import { CelebrationSpotlight } from "./CelebrationSpotlight";
import "./deal-celebration.css";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

/** Display only the posted record and the separately authorized agent names. */
export function DealCelebration({ batch, agentNames, onDismiss }: { batch: DealCelebrationBatch; agentNames: Record<string, string>; onDismiss: () => void }) {
  const namedAgents = Object.entries(batch.agentCounts).filter(([agentId]) => agentNames[agentId]);
  const showNames = namedAgents.length > 1 || (namedAgents.length === 1 && namedAgents[0][1] !== batch.count);
  return (
    <CelebrationSpotlight kind="deal" people={namedAgents.map(([id]) => ({ id, name: agentNames[id] }))} title={dealHeadline(batch, agentNames)} onDismiss={onDismiss}>
      {batch.annualPremium !== null && (
        <p className="deal-celebration-amount">
          <strong>{money.format(batch.annualPremium)}</strong> <span>annual premium</span>
        </p>
      )}
      {showNames && (
        <ul className="deal-celebration-agents">
          {namedAgents.slice(0, 4).map(([agentId, count]) => (
            <li key={agentId}>{agentNames[agentId]} closed {count === 1 ? "a deal" : `${count} deals`}</li>
          ))}
          {namedAgents.length > 4 && <li>and {namedAgents.length - 4} more agents</li>}
        </ul>
      )}
      <p className="celebration-spotlight-note">Saved to deal records. Carrier status is tracked separately.</p>
    </CelebrationSpotlight>
  );
}
