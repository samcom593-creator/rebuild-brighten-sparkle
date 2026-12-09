/** A realistic owner_carrier_coverage() result, shared by the parser and card tests. */
export const coveragePayload = (over: Record<string, unknown> = {}) => ({
  as_of: "2026-12-09T01:40:00Z", window_days: 60,
  sources: [
    { carrier: "Combined", last_ok_at: "2026-11-24T00:17:29Z", hours_stale: 361.3 },
    { carrier: "Ethos", last_ok_at: "2026-12-09T01:27:27Z", hours_stale: 0.2 },
  ],
  merged: { linked: 5, numbers: 9, blocked: 5 },
  totals: { posted: 226, on_file: 57, other_code: 45, missing: 89, missing_ap: 140328.84, no_feed: 35, agents_missing: 14, agents_empty_tab: 4 },
  agents: [
    { agent_id: "a1", name: "Jordan Example", posted: 59, on_file: 0, other_code: 36, other_code_names: "Mike Example, Sam Example",
      missing: 21, missing_ap: 30032.64, no_feed: 2, top_reason: "no_writing_code", last_posted_on: "2026-12-08", tab_empty: false },
    { agent_id: "a2", name: "Mia Example", posted: 14, on_file: 0, other_code: 0, other_code_names: null,
      missing: 13, missing_ap: 18433.44, no_feed: 1, top_reason: "no_writing_code", last_posted_on: "2026-12-05", tab_empty: true },
  ],
  deals: [
    { deal_id: "d1", agent_id: "a1", agent: "Jordan Example", client: "Bev Example", carrier: "Ethos", policy_number: "Ta109418552",
      posted_on: "2026-12-01", annual_premium: 775.8, reason: "match_other_code", written_under: "Mike Example", other_poster: null, carrier_number: "TA1094185552" },
    { deal_id: "d2", agent_id: "a2", agent: "Mia Example", client: null, carrier: "Ethos", policy_number: null,
      posted_on: "2026-12-05", annual_premium: null, reason: "no_policy_number", written_under: null, other_poster: null, carrier_number: null },
  ],
  counted_twice: { count: 1, annual_premium: 1925, rows: [
    { agent: "Jordan Example", policy_number: "TA8598189450", source: "discord_external", extra_ap: 1925, site_ap: 1925.76, posted_on: "2026-10-02" },
  ] },
  trend: [
    { day: "2026-12-07", missing: 92, missing_ap: 150000, other_code: 44, counted_twice: 16 },
    { day: "2026-12-08", missing: 89, missing_ap: 140328.84, other_code: 45, counted_twice: 16 },
  ],
  ...over,
});
