import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { scoreboardWindow } from "@/lib/scoreboardPeriod";
import { groupScoreboardAgents, type ScoreboardAgentRow } from "@/components/dashboard/ScopedProductionScoreboard";

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../${file}`), "utf8");

describe("scoped production scoreboard", () => {
  it("keeps different hierarchy IDs distinct when display names match", () => {
    const row = (agent_id: string, first_hop_id: string, ap: number): ScoreboardAgentRow => ({
      agent_id, name: "Synthetic producer", agency: "Galaxy", policies: 1, ap,
      seller_pct: 80, seller_pct_provenance: "account", override_pct_for_viewer: 10, est_override: ap * 0.1,
      is_self: false, first_hop_id, first_hop_name: "Same team name", first_hop_pct: 90,
      first_hop_pct_provenance: "account", last_sale_date: "2026-11-24",
    });
    const groups = groupScoreboardAgents([row("seller-1", "head-a", 1000), row("seller-2", "head-b", 3000), row("seller-3", "head-a", 500)]);
    expect(groups).toHaveLength(2);
    expect(groups.map((group) => ({ id: group.id, label: group.label, ap: group.ap, policies: group.policies }))).toEqual([
      { id: "hierarchy:head-b", label: "Same team name", ap: 3000, policies: 1 },
      { id: "hierarchy:head-a", label: "Same team name", ap: 1500, policies: 2 },
    ]);
    expect(groups.flatMap((group) => group.rows)).toHaveLength(3);
  });

  it("anchors every requested period to the chosen calendar date", () => {
    expect(scoreboardWindow("day", "2026-08-26")).toMatchObject({ start: "2026-08-26", end: "2026-08-27" });
    // The one-tap morning read: the single business day before the through-date,
    // including across a month boundary.
    expect(scoreboardWindow("yesterday", "2026-08-26")).toMatchObject({ start: "2026-08-25", end: "2026-08-26", label: "August 25, 2026" });
    expect(scoreboardWindow("yesterday", "2026-09-01")).toMatchObject({ start: "2026-08-31", end: "2026-09-01" });
    expect(scoreboardWindow("week", "2026-08-26")).toMatchObject({ start: "2026-08-24", end: "2026-08-27" });
    expect(scoreboardWindow("past_week", "2026-08-26")).toMatchObject({ start: "2026-08-20", end: "2026-08-27" });
    expect(scoreboardWindow("month", "2026-08-26")).toMatchObject({ start: "2026-08-01", end: "2026-08-27" });
    expect(scoreboardWindow("year", "2026-08-26")).toMatchObject({ start: "2026-01-01", end: "2026-08-27" });
  });

  it("MP-372: last month is the whole previous calendar month regardless of the through-date's day", () => {
    expect(scoreboardWindow("last_month", "2026-09-02")).toMatchObject({ start: "2026-08-01", end: "2026-09-01", label: "Aug 1, 2026 – Aug 31, 2026" });
    expect(scoreboardWindow("last_month", "2026-09-30")).toMatchObject({ start: "2026-08-01", end: "2026-09-01" });
    // January rolls back a year.
    expect(scoreboardWindow("last_month", "2027-01-15")).toMatchObject({ start: "2026-12-01", end: "2027-01-01" });
    // March follows a 28-day month.
    expect(scoreboardWindow("last_month", "2026-03-01")).toMatchObject({ start: "2026-02-01", end: "2026-03-01" });
  });

  it("OVERHAUL-home: the IMO tile counts the producers in its own window (the Who sold rows), not a roster", () => {
    const component = source("components/dashboard/ScopedProductionScoreboard.tsx");
    expect(component).toContain('${plural(data.by_agent.filter(row => !row.external).length, "producer")} in this window');
    expect(component).toContain("{data.by_agent.filter(row => !row.external).length} producers ·");
    // "135 current agents incl. you (213 on record)" was a roster count beside a production number.
    expect(component).not.toContain('"current agent")} incl. you');
  });

  it("Who sold is a ranked list on one scale, not a six-column table with raw dates", () => {
    const component = source("components/dashboard/ScopedProductionScoreboard.tsx");
    expect(component).toContain('<ol className="who-sold" aria-label="Who sold, by agency">');
    expect(component).toContain('data-testid="who-sold-row"');
    // Every bar is measured against the top producer in the window, so two teams compare directly.
    expect(component).toContain("row.ap / whoSoldTop * 100");
    expect(component).toContain("last sale ${saleDay(row.last_sale_date, businessToday)}");
    expect(component).not.toContain("<TableHead>Last sale</TableHead>");
    // The owner Home leads the block with the team graph; the lone personal tile left two empty boxes.
    expect(component).toContain("board={isAdmin}");
    expect(component).toContain("{!(isAdmin && control?.homeRecognition) && !(agentView && data.personal.ap <= 0) && <KPIStat");
  });

  it("MP-372: an empty window explains itself instead of reading as broken", () => {
    const component = source("components/dashboard/ScopedProductionScoreboard.tsx");
    expect(component).toContain('{ key: "last_month", label: "Last month" }');
    expect(component).toContain('supabase.rpc("production_book_freshness"');
    expect(component).toContain("Nothing posted in this window yet");
    expect(component).toContain("Show last month");
    expect(component).not.toContain("No policies posted in this window</p>");
    const migration = source("../supabase/migrations/20260902144800_production_book_freshness.sql");
    // Same truth view + same visibility predicate as the boards, or the line disagrees with the board it sits under.
    expect(migration).toContain("public.v_production_comp_truth");
    expect(migration).toContain("origin is distinct from 'external_daily_gap'");
    expect(migration).toContain("public.apex_is_admin() or public.crm_can_read_agent_scope(t.agent_id)");
    // The Leaderboard always offers last month too (OVERHAUL-leaderboards: one window switch,
    // Today · This week · This month · Last month), so the 1st of a month is never a dead end.
    expect(source("lib/leaderboardBoard.ts")).toContain('{ key: "last_month", label: "Last month" }');
    expect(source("pages/Leaderboard.tsx")).toContain("BOARD_WINDOWS.map(");
  });

  it("MP-394: warns staff when Discord-only production cannot reach the ledger", () => {
    const component = source("components/dashboard/ScopedProductionScoreboard.tsx");
    const migration = source("../supabase/migrations/20260903170000_discord_deal_feed_health_rpc.sql");

    expect(component).toContain('supabase.rpc("discord_deal_feed_health"');
    expect(component).toContain('f.status !== "healthy"');
    expect(component).toContain("Discord deal imports need attention:");
    expect(component).toContain("Discord-only deals may be missing. Agency totals received through the production API remain included.");
    expect(component).not.toContain("blockedFeeds.map((f) => (");
    expect(component).toContain("Deal-feed health could not be checked.");
    expect(component).toContain("void feed.refetch({ cancelRefetch: false })");
    expect(migration).toContain("security definer");
    expect(migration).toContain("public.apex_is_admin() or public.apex_has_any_role(array['manager'])");
    expect(migration).toContain("revoke all on function public.discord_deal_feed_health() from public");
  });

  it("MP-415: preserves verified Discord writer names while canonical identity still scopes and prices production", () => {
    const migration = source("../supabase/migrations/20260904040000_vantage_writer_identity.sql");

    expect(migration).toContain("when u.origin = 'discord_external' then u.agent_name");
    expect(migration).toContain("coalesce(m.canonical_agent_id, u.agent_id) as agent_id");
    expect(migration).toContain("coalesce(ca.explicit_comp, cbn.avg_comp_pct, ca.owner_comp, 60)");
    expect(migration).not.toContain("when u.origin = 'discord_external' then u.agent_id");
  });

  it("uses the unified ledger and recursively scopes non-admin hierarchy", () => {
    const migration = source("../supabase/migrations/20260825065000_scoped_production_scoreboard.sql");
    expect(migration).toContain("public.v_production_unified");
    expect(migration).toContain("with recursive caller_canon");
    expect(migration).toContain("child.invited_by_manager_id = parent.id");
    expect(migration).toContain("child.manager_id = parent.id");
    expect(migration).toContain("child.switched_to_manager_id = parent.id");
    expect(migration).toContain("where a.user_id = auth.uid()");
    expect(migration).toContain("revoke all on function public.scoped_production_scoreboard(date, date) from public, anon");
  });

  it("separates direct and override earnings without trusting the legacy 120 placeholder", () => {
    const migration = source("../supabase/migrations/20260826051000_production_comp_layering_scoreboard_v3.sql");
    expect(migration).toContain("public.agent_contract_levels");
    expect(migration).toContain("greatest(v_viewer_pct - coalesce(fp.pct, v_fallback), 0)");
    expect(migration).toContain("'direct', (select direct from earnings)");
    expect(migration).toContain("'override', (select override from earnings)");
    expect(migration).toContain("'recursive_team', jsonb_build_object");
    expect(migration).toContain("'external_gap_override'");

    const component = source("components/dashboard/ScopedProductionScoreboard.tsx");
    expect(component).toContain("data.earnings.direct");
    expect(component).toContain("data.earnings.override");
    expect(component).toContain("data.earnings.team_estimated");
    expect(component).toContain("data.downline_only ? money(data.downline_only.ap)");
    expect(component).toContain("data.imo.ap");
  });

  it("places the same scoreboard before agent, manager and agency-owner command views", () => {
    const dashboard = source("pages/Dashboard.tsx");
    // MP-332: agent, manager, AND agency_owner homes all open with the one
    // hierarchy-scoped scoreboard — the single production source on /dashboard.
    expect(dashboard.match(/<ScopedProductionScoreboard \/>/g)).toHaveLength(3);
    // Home mounts the same scoreboard and hands it the page's one date bar.
    expect(source("components/dashboard/AgentCloudHome.tsx")).toMatch(/<ScopedProductionScoreboard control=\{\{ period, throughDate, customStart, homeRecognition: true, hideControls: isAdmin, onPeriodChange: setPeriod, onThroughDateChange: setThroughDate \}\} \/>/);
  });

  it("MP-425 projects personal, scoped team, IMO and agency production from the canonical ledger", () => {
    const component = source("components/dashboard/ScopedProductionScoreboard.tsx");
    const migration = source("../supabase/migrations/20260904193000_scoped_production_projections.sql");

    expect(component).toContain('supabase.rpc("scoped_production_projection"');
    expect(component).toContain("My projected production");
    expect(component).toContain("My team projected");
    expect(component).toContain("Full IMO projected");
    expect(component).toContain("Agency projections");
    expect(component).toContain("void projection.refetch({ cancelRefetch: false })");
    expect(migration).toContain("public.v_production_comp_truth");
    expect(migration).toContain("c.agent_id = any(v_scope_ids)");
    expect(migration).toContain("public.fn_hierarchy_first_hops(v_personal_ids)");
    expect(migration).toContain("mtd_ap * 5");
    expect(migration).toContain("when v_is_admin then (select value -> 'imo'");
    expect(migration).toContain("grant execute on function public.scoped_production_projection() to authenticated, service_role");
  });
});
