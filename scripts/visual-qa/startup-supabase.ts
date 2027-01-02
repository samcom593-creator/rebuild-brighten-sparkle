// Isolated transport replies: no credentials, network, production rows or auth
// replacement. The 6.5 second profile delay is a real browser timer.
const parameters = new URLSearchParams(location.search);
const baseline = location.pathname.startsWith("/baseline/");
const stallMembership = parameters.get("scenario") === "membership-stall";
const priorSale = parameters.get("target") === "leads";
const userId = "startup-fixture-user";
const agentId = "startup-fixture-agent";
export const startupEvidence = {
  synthetic: true, policy: baseline ? "before: incomplete course blocks workspace" : "after: course gates Leads only",
  startedAt: 0, pathname: "", profileRequestedAt: 0, profileSettledAt: 0,
  membershipAttempts: 0, membershipSettledAt: 0, leadAccessSettledAt: 0,
  signInChecks: 0, signInCheckSettledAt: 0,
  mounts: [] as Array<{ name: string; at: number }>,
  inventoryReads: [] as number[], optionalUnavailable: [] as string[],
  unexpectedWrites: [] as string[],
};
Object.assign(window, { __startupQa: startupEvidence });

const user = { id: userId, email: "startup-fixture@example.test", aud: "authenticated",
  app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const session = { user, access_token: "synthetic-token", refresh_token: "synthetic-refresh",
  expires_in: 3600, token_type: "bearer" };
const agent = { id: agentId, user_id: userId, account_mode: "agent", agent_code: "QA-ONLY",
  display_name: "Fixture Agent", full_name: "Fixture Agent", status: "active",
  is_inactive: false, is_deactivated: false, canonical_agent_id: null,
  created_at: "2026-01-01T00:00:00Z", license_status: "licensed", license_progress: "licensed",
  onboarding_stage: "training", first_deal_at: priorSale ? "2026-01-02T00:00:00Z" : null };
type Reply = { data: unknown; error: { message: string; status?: number } | null; count?: number };
const ok = (data: unknown): Reply => ({ data, error: null, count: Array.isArray(data) ? data.length : 0 });
const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function builder(read: (single: boolean, signal?: AbortSignal) => Promise<Reply>) {
  let single = false;
  let signal: AbortSignal | undefined;
  let pending: Promise<Reply> | undefined;
  const run = () => pending ??= read(single, signal);
  const chain: Record<string, any> = {
    then: (resolve: (value: Reply) => unknown, reject: (error: unknown) => unknown) => run().then(resolve, reject),
    catch: (reject: (error: unknown) => unknown) => run().catch(reject),
    abortSignal: (value: AbortSignal) => { signal = value; return chain; },
    maybeSingle: () => { single = true; return chain; },
    single: () => { single = true; return chain; },
  };
  for (const method of ["select", "eq", "neq", "is", "not", "in", "or", "filter", "match", "gte", "gt", "lte", "lt", "order", "limit", "range", "contains", "ilike", "like", "throwOnError"]) {
    chain[method] = () => chain;
  }
  return chain;
}

function from(table: string) {
  const chain = builder(async (single) => {
    if (table === "profiles") {
      startupEvidence.profileRequestedAt ||= performance.now();
      await delay(6500);
      startupEvidence.profileSettledAt ||= performance.now();
      const profile = { id: "synthetic-profile", user_id: userId, email: user.email, full_name: "Fixture Agent" };
      return ok(single ? profile : [profile]);
    }
    const rows = table === "user_roles" ? [{ role: "agent" }]
      : table === "agents" ? [agent]
      : table === "v_agent_command_center" ? [{ ...agent, agent_id: agentId, manager_name: null,
        activity_state: "active", ap_mtd: 0, ap_wtd: 0, ap_30d: 0, deals_mtd: 0, deals_wtd: 0, deals_30d: 0 }]
      : [];
    return ok(single ? rows[0] ?? null : rows);
  });
  for (const method of ["insert", "upsert", "update", "delete"]) {
    chain[method] = () => {
      // Observability remains a no-op at the same isolated transport boundary.
      if (table !== "function_errors" && table !== "analytics_events") startupEvidence.unexpectedWrites.push(`${table}.${method}`);
      return builder(async () => ok(null));
    };
  }
  return chain;
}

function rpc(name: string) {
  return builder(async (_single, signal) => {
    if (name === "galaxy_workspace_admitted") {
      startupEvidence.membershipAttempts++;
      if (stallMembership && startupEvidence.membershipAttempts === 1) {
        // The real useAuth request deadline must release this first request.
        return await new Promise<Reply>((_resolve, reject) => {
          const abort = () => reject(new DOMException("Synthetic membership stalled", "AbortError"));
          if (signal?.aborted) abort();
          else signal?.addEventListener("abort", abort, { once: true });
        });
      }
      await delay(500);
      startupEvidence.membershipSettledAt = performance.now();
      return ok(!baseline);
    }
    if (name === "galaxy_lead_access") {
      await delay(40);
      startupEvidence.leadAccessSettledAt = performance.now();
      // Leads close for an owner pause or a missing team clearance, never for training.
      return ok({ allowed: priorSale, workspace_eligible: true, paused_by_owner: !priorSale, license_verified: true,
        license_required: false, course_complete: false, course_required: false,
        course_passed_count: 0, has_recorded_sale: priorSale });
    }
    if (name === "my_lead_list" || name === "my_lead_bundles") { startupEvidence.inventoryReads.push(performance.now()); return ok([]); }
    if (name === "galaxy_orientation_status") return ok({ track: "licensed", film: null, position: 0,
      orientation_complete: true, sales_complete: false, sales_passed_count: 0, workspace_eligible: true, admitted: false });
    if (name === "my_leads_state_prompt") return ok({ needs_state: false });
    if (name === "get_my_agent_momentum") return ok({ has_agent: true, deals_today: 0, deals_7d: 0,
      goal: 1, ap_target: 0, ap_today: 0, streak: 0, personal_deal_goal: 1, review_goal: 1,
      focus: "production", reviews_today: 0, review_points_week: 0, reviewed_call_ids: [],
      best_day_deals: 0, previous_best_day_deals: 0 });
    // Noncritical panels get an explicit unavailable reply, not invented
    // financial rows. Their actual recovery rendering remains in the fixture.
    if (!startupEvidence.optionalUnavailable.includes(name)) startupEvidence.optionalUnavailable.push(name);
    return { data: null, error: { message: `Optional fixture service unavailable: ${name}`, status: 503 } };
  });
}

const channel = () => {
  const value = { on: () => value, subscribe: () => value, unsubscribe: async () => "ok", send: async () => "ok" };
  return value;
};
export const supabase = {
  from, rpc, channel, removeChannel: async () => "ok",
  auth: {
    getSession: async () => ({ data: { session }, error: null }),
    getUser: async () => ({ data: { user }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signOut: async () => ({ error: null }),
  },
  functions: { invoke: async (name: string, options?: { body?: { action?: string } }) => {
    // The sign-in check for a device the account has already verified. It is the only
    // function this identity may call; resend and verify stay unexpected, so a code
    // screen on a known device still fails the run.
    if (name === "login-guard" && options?.body?.action === "check") {
      startupEvidence.signInChecks++;
      await delay(40);
      startupEvidence.signInCheckSettledAt = performance.now();
      return { data: { status: "verified" }, error: null };
    }
    startupEvidence.unexpectedWrites.push(`functions.${name}`);
    return { data: null, error: new Error("Functions are disabled in startup QA") };
  } },
  storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: "" } }) }) },
};
