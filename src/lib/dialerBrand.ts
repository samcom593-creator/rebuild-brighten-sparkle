// dialerBrand: how agent-facing copy names the phone system call logs come from (Sam 2026-12-18).
//
// The ReadyMode dialer still imports call logs into Galaxy, so the tables, RPCs and data keep their readymode_*
// names. The copy an agent reads never names the vendor: it says "dialer" or "your calls". When the dialer
// changes, this file is the one edit. Pinned by src/tests/lib/dialerBrand.test.ts.

/** Lowercase noun for use inside a sentence: "a dialer call", "Last dialer import". */
export const DIALER = "dialer";

export const DIALER_LABEL = {
  /** Headline metric for logged calls. */
  calls: "Dialer calls",
  /** Detail line under the logged-calls bar. */
  allCallLogs: "All logged dialer calls",
  /** Caption over the per-result table. */
  results: "Call results",
  /** Evidence label for calls whose campaign came straight from the dialer's export. */
  export: "Dialer export",
  /** Heading over the per-campaign cards. */
  campaigns: "Dialer campaign performance",
  /** Assignment coverage column: an outbound dialer call matched the lead. */
  attempt: "Dialer attempt",
  /** Lead call evidence column. */
  callMatched: "Dialer call matched",
  /** Leader-only list of dialer logins not linked to an agent. */
  unlinkedLogins: "Review unlinked dialer logins",
} as const;

/** Where an agent asks for help linking their dialer calls. */
export const SUPPORT_DESK_PATH = "/dashboard/help?tab=desk";
