/**
 * AgentPlayerCard (Sam, 2026-12-08): "everyone's profiles ... more aesthetic, show more data ... F50 overlay"
 * (a FIFA-style card on a full-screen profile). He picked "FIFA card + full screen".
 *
 * Two pieces share one read (agent_player_card, react-query key below):
 *   <AgentPlayerCard>   the card: overall, position, photo, name, six stats, tier glow
 *   <AgentPlayerStats>  each stat with the real value behind it and a bar
 * Black and Galaxy red; green only for strong numbers; red-orange for weak ones. No grey, no gold.
 * Not allowed to read (not admin, not the agent, not upline) = the card is left out, not an error.
 */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import {
  POSITION_LABEL,
  TIER_LABEL,
  initials,
  parsePlayerCard,
  rankLine,
  statTone,
  statValueLine,
  tierFor,
  type PlayerCardData,
  type StatKey,
} from "@/lib/playerCard";
import "@/components/dashboard/player-card.css";

type RpcFn<T> = (fn: string, args?: Record<string, unknown>) => Promise<{ data: T | null; error: { message: string; code?: string } | null }>;

class NotAllowed extends Error {}

export function usePlayerCard(agentId: string | null | undefined) {
  return useQuery<PlayerCardData | null>({
    queryKey: ["agent-player-card", agentId],
    enabled: Boolean(agentId),
    queryFn: async () => {
      const { data, error } = await (supabase.rpc as unknown as RpcFn<unknown>)("agent_player_card", { p_agent: agentId });
      if (error) {
        if (error.code === "42501" || /not allowed/i.test(error.message)) throw new NotAllowed(error.message);
        throw new Error(error.message);
      }
      return data ? parsePlayerCard(data) : null;
    },
    retry: (count, error) => !(error instanceof NotAllowed) && count < 1,
    staleTime: 60_000,
  });
}

/** The card prints the word, not the three-letter code. */
const STAT_WORD: Record<StatKey, string> = {
  PRD: "Production", DLS: "Deals", PER: "Persistency", ACT: "Activity", REC: "Recruits", CTR: "Contracting",
};

export function AgentPlayerCard({ agentId, name, avatarUrl }: { agentId: string; name: string; avatarUrl?: string | null }) {
  const query = usePlayerCard(agentId);
  if (query.error instanceof NotAllowed) return null;
  if (query.isLoading) return <div className="galaxy-player-card galaxy-player-card--loading" aria-hidden />;
  if (query.isError || !query.data) {
    return (
      <p role="alert" className="text-sm text-rose-300">
        The player card could not load{query.error ? `: ${query.error.message}` : "."}
      </p>
    );
  }
  const card = query.data;
  const tier = tierFor(card.overall);
  return (
    <figure
      className="galaxy-player-card"
      data-tier={tier}
      aria-label={`${name}: overall ${card.overall}, ${POSITION_LABEL[card.position]}, ${TIER_LABEL[tier]} card`}
    >
      <div className="galaxy-player-card__face">
        <span className="galaxy-player-card__shine" aria-hidden />
        <div className="galaxy-player-card__top">
          <div className="galaxy-player-card__rating">
            <span className="galaxy-player-card__overall">{card.overall}</span>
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
              <dd data-tone={statTone(stat.rating)}>{stat.rating ?? "--"}</dd>
              <dt>{STAT_WORD[stat.key]}</dt>
            </div>
          ))}
        </dl>
        <p className="galaxy-player-card__tier">{TIER_LABEL[tier]} · {POSITION_LABEL[card.position]}</p>
      </div>
    </figure>
  );
}

export function AgentPlayerStats({ agentId }: { agentId: string }) {
  const query = usePlayerCard(agentId);
  if (!query.data) return null;
  const card = query.data;
  const rank = rankLine(card);
  return (
    <section aria-label="Player stats" className="galaxy-player-stats">
      {rank && <p className="galaxy-player-stats__rank">{rank}</p>}
      <ul>
        {card.stats.map((stat, i) => {
          const tone = statTone(stat.rating);
          return (
            <li key={stat.key} style={{ "--i": i } as React.CSSProperties}>
              <div className="galaxy-player-stats__head">
                <span className="galaxy-player-stats__label">{stat.label}</span>
                <span className={cn("galaxy-player-stats__rating", `is-${tone}`)}>{stat.rating ?? "--"}</span>
              </div>
              <div className="galaxy-player-stats__track" aria-hidden>
                <span className={cn("galaxy-player-stats__fill", `is-${tone}`)} style={{ width: `${stat.rating ?? 0}%` }} />
              </div>
              <p className="galaxy-player-stats__value">{statValueLine(stat)}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
