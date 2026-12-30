/**
 * AnimatedPlayerCard (Galaxy alive round, 2026-12-25): the profile's player card with its entrance.
 *
 * Same read, same markup, same classes as AgentPlayerCard (../dashboard/AgentPlayerCard.tsx).
 * It reuses usePlayerCard, so the page still makes the single agent_player_card call.
 * What it adds:
 *   - the overall rating and each stat rating count up once on mount, 40 ms apart,
 *     via CountOnMount (under prefers-reduced-motion they print at once)
 *   - one sheen sweep on mount (player-card-entrance.css: brand red, transform only,
 *     never white, off under reduced motion)
 * The numbers keep the exact calculation, names and colours of the dashboard card.
 */
import { CountOnMount } from "@/components/dashboard/CountOnMount";
import { usePlayerCard } from "@/components/dashboard/AgentPlayerCard";
import {
  POSITION_LABEL,
  TIER_LABEL,
  initials,
  statTone,
  tierFor,
  type PlayerCardData,
  type StatKey,
} from "@/lib/playerCard";
import "@/components/dashboard/player-card.css";
import "@/components/profile/player-card-entrance.css";

const STAT_WORD: Record<StatKey, string> = {
  PRD: "Production", DLS: "Deals", PER: "Persistency", ACT: "Activity", REC: "Recruits", CTR: "Contracting",
};

/**
 * The shared hook refuses a viewer without permission by throwing its NotAllowed
 * error. That class is not exported and the error keeps only the original message,
 * so the refusal is recognised the same way the hook raises it: the message says
 * "not allowed", or the error still carries the NotAllowed constructor name.
 * Anything else stays an error line, exactly like the dashboard card.
 */
function isNotAllowed(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /not allowed/i.test(error.message) || error.constructor?.name === "NotAllowed";
}

export function AnimatedPlayerCard({ agentId, name, avatarUrl }: { agentId: string; name: string; avatarUrl?: string | null }) {
  const query = usePlayerCard(agentId);
  if (query.error && isNotAllowed(query.error)) return null;
  if (query.isLoading) return <div className="galaxy-player-card galaxy-player-card--loading" aria-hidden />;
  if (query.isError || !query.data) {
    return (
      <p role="alert" className="text-sm text-rose-300">
        The player card could not load{query.error ? `: ${query.error.message}` : "."}
      </p>
    );
  }
  const card: PlayerCardData = query.data;
  const tier = tierFor(card.overall);
  return (
    <figure
      className="galaxy-player-card galaxy-player-card--entrance"
      data-tier={tier}
      aria-label={`${name}: overall ${card.overall}, ${POSITION_LABEL[card.position]}, ${TIER_LABEL[tier]} card`}
    >
      <div className="galaxy-player-card__face">
        <span className="galaxy-player-card__shine" aria-hidden />
        <div className="galaxy-player-card__top">
          <div className="galaxy-player-card__rating">
            <span className="galaxy-player-card__overall">
              <CountOnMount value={card.overall} />
            </span>
            <span className="galaxy-player-card__position">{POSITION_LABEL[card.position]}</span>
            <span className="galaxy-player-card__brand">Galaxy</span>
          </div>
          <div className="galaxy-player-card__photo">
            {avatarUrl ? <img src={avatarUrl} alt="" loading="lazy" /> : <span>{initials(name)}</span>}
          </div>
        </div>
        <figcaption className="galaxy-player-card__name" data-long={name.length > 16 || undefined} title={name}>{name}</figcaption>
        <dl className="galaxy-player-card__stats">
          {card.stats.map((stat, i) => (
            <div key={stat.key} className="galaxy-player-card__stat" style={{ "--i": i } as React.CSSProperties}>
              <dd data-tone={statTone(stat.rating)}>
                {stat.rating == null ? "--" : <CountOnMount value={stat.rating} delayMs={(i + 1) * 40} />}
              </dd>
              <dt>{STAT_WORD[stat.key]}</dt>
            </div>
          ))}
        </dl>
        <p className="galaxy-player-card__tier">{TIER_LABEL[tier]} · {POSITION_LABEL[card.position]}</p>
      </div>
    </figure>
  );
}
