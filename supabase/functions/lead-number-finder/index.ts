// lead-number-finder: a working number for leads agents marked bad number (Sam, 2026-12-29: "yes" to an automatic
// number lookup, prepaid Tracerfy credits).
//
// Each run takes up to `limit` bad-number leads that an agent still holds and Galaxy has a street address for
// (public.number_finder_targets), asks Tracerfy's instant lookup who lives there under the lead's name, keeps only
// the person who is the lead (_shared/number-finder.ts: name, age, not deceased, not a litigator) and only numbers
// Tracerfy does not mark Do Not Call or TCPA, then hands them to public.number_finder_record, which puts the first
// one that passes the agent-fix rules on the card and sends the lead back to To call. Every lookup is recorded, so
// a person is never paid for twice.
//
// Spend: 5 credits ($0.10) per person found, nothing for a miss. A run stops at TRACERFY_DAILY_CREDIT_CAP credits
// in 24 hours (default 300 = $6) and when the prepaid balance cannot cover one more hit; a balance under
// LOW_BALANCE raises one alert a day so Sam can top it up.
//
// Callers: pg_cron hourly (Authorization: Bearer <apex_bot_token vault secret>), the service role, or an operator.
// Body: { limit?: number, dry_run?: boolean, mock?: boolean }.
//   dry_run: lists what would be looked up; calls nothing, writes nothing.
//   mock:    runs the lookups against Tracerfy's mock sandbox and reports the verdicts; writes nothing.
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { raiseApexAlert } from "../_shared/alert-raise.ts";
import { bestEmail, callableNumbers, pickPerson, type TracerfyPerson } from "../_shared/number-finder.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const LIVE_BASE = "https://tracerfy.com/v1/api";
const MOCK_BASE = "https://mock.tracerfy.com/v1/api";
// Tracerfy sits behind Cloudflare, which refuses requests without a User-Agent.
const USER_AGENT = "galaxy-number-finder/1.0";
const CREDITS_PER_HIT = 5;
const LOW_BALANCE = 100;
const DEFAULT_LIMIT = 15;
const HARD_CAP = 60;
const RUN_BUDGET_MS = 100_000;
const LOOKUP_TIMEOUT_MS = 25_000;

type Target = {
  item_id: string;
  person_key: string;
  first_name: string | null;
  last_name: string | null;
  street: string;
  city: string;
  state: string;
  zip: string | null;
  age: number | null;
  dob: string | null;
  phone10: string | null;
  has_email: boolean;
};

type LookupResponse = { hit?: boolean; credits_deducted?: number; persons?: TracerfyPerson[] };

function tokenMatches(presented: string, expected: string): boolean {
  if (!presented || !expected || presented.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) diff |= presented.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

function tracerfyHeaders(key: string): HeadersInit {
  return { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "User-Agent": USER_AGENT };
}

async function balanceOf(base: string, key: string): Promise<number | null> {
  try {
    const res = await fetch(`${base}/analytics/`, {
      headers: tracerfyHeaders(key),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const j = await res.json();
    const n = Number(j?.balance);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  const botToken = (Deno.env.get("APEX_BOT_TOKEN") ?? "").trim();
  if (!tokenMatches(presented, SERVICE_ROLE) && !tokenMatches(presented, botToken)) {
    return json({ error: "unauthorized" }, 401);
  }

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { body = {}; }
  const dryRun = body.dry_run === true;
  const mock = body.mock === true;
  const limit = Math.min(Math.max(Math.trunc(Number(body.limit ?? DEFAULT_LIMIT)) || DEFAULT_LIMIT, 1), HARD_CAP);
  const dailyCap = Math.max(Number(Deno.env.get("TRACERFY_DAILY_CREDIT_CAP") ?? "300") || 300, 0);
  const key = (Deno.env.get("TRACERFY_API_KEY") ?? "").trim();

  const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", SERVICE_ROLE, {
    auth: { persistSession: false },
  });

  const { data: targetRows, error: targetErr } = await supabase.rpc("number_finder_targets", { p_limit: limit });
  if (targetErr) return json({ ok: false, error: `targets: ${targetErr.message}` }, 500);
  const targets = (targetRows ?? []) as Target[];

  if (dryRun) {
    return json({
      ok: true, dry_run: true, targets: targets.length,
      most_credits: targets.length * CREDITS_PER_HIT,
      sample: targets.slice(0, 5).map((t) => ({ item_id: t.item_id, state: t.state, has_zip: Boolean(t.zip), age: t.age })),
    });
  }
  if (!key) return json({ ok: false, error: "TRACERFY_API_KEY is not set" }, 500);
  if (targets.length === 0) return json({ ok: true, looked_up: 0, note: "no bad-number lead with an address is waiting" });

  const base = mock ? MOCK_BASE : LIVE_BASE;
  let budget = Number.POSITIVE_INFINITY;
  let balance: number | null = null;
  if (!mock) {
    const { data: spent, error: spentErr } = await supabase.rpc("number_finder_spent", { p_hours: 24 });
    if (spentErr) return json({ ok: false, error: `spent: ${spentErr.message}` }, 500);
    const spentCredits = Number((spent as { credits?: number })?.credits ?? 0);
    const idle = (spent as { idle_seconds?: number | null })?.idle_seconds;
    // Another run recorded a lookup moments ago: it may still be going, and two runs could pay for one person.
    if (typeof idle === "number" && idle < 120) {
      return json({ ok: true, looked_up: 0, stopped: "another run is in progress", idle_seconds: idle });
    }
    budget = dailyCap - spentCredits;
    if (budget < CREDITS_PER_HIT) {
      return json({ ok: true, looked_up: 0, stopped: "daily cap", spent_24h: spentCredits, cap: dailyCap });
    }
    balance = await balanceOf(base, key);
    if (balance === null) return json({ ok: false, error: "could not read the Tracerfy balance" }, 502);
    if (balance < CREDITS_PER_HIT) {
      const alert = await lowBalanceAlert(supabase, balance);
      return json({ ok: true, looked_up: 0, stopped: "no credits", balance, alert });
    }
  }

  const started = Date.now();
  const results: Record<string, unknown>[] = [];
  const tally = { applied: 0, no_match: 0, no_safe_number: 0, refused: 0, error: 0, credits: 0 };
  let stopped: string | null = null;

  for (const t of targets) {
    if (Date.now() - started > RUN_BUDGET_MS) { stopped = "time"; break; }
    if (budget - tally.credits < CREDITS_PER_HIT) { stopped = "daily cap"; break; }
    if (balance !== null && balance - tally.credits < CREDITS_PER_HIT) { stopped = "no credits"; break; }

    let res: Response;
    try {
      res = await fetch(`${base}/trace/lookup/`, {
        method: "POST",
        headers: tracerfyHeaders(key),
        body: JSON.stringify({
          address: t.street, city: t.city, state: t.state, ...(t.zip ? { zip: t.zip } : {}),
          find_owner: false, first_name: t.first_name ?? "", last_name: t.last_name ?? "",
        }),
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      });
    } catch (e) {
      await record(t, "error", [], null, 0, `transport: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
      continue;
    }
    const raw = await res.text().catch(() => "");
    if (res.status === 402 || (!res.ok && /insufficient|not enough credits/i.test(raw))) { stopped = "no credits"; break; }
    if (res.status === 429) { stopped = "rate limited"; break; }
    if (res.status === 401 || res.status === 403) {
      return json({ ok: false, error: `Tracerfy refused the key (${res.status})`, results }, 502);
    }
    if (!res.ok) {
      // A 4xx names a bad request for this address: free, and asking again would not change it.
      const outcome = res.status >= 500 ? "error" : "refused";
      await record(t, outcome, [], null, 0, `provider http ${res.status}: ${raw.slice(0, 120)}`);
      continue;
    }
    let j: LookupResponse = {};
    try { j = JSON.parse(raw); } catch {
      await record(t, "error", [], null, 0, `provider sent non-JSON: ${raw.slice(0, 80)}`);
      continue;
    }
    const credits = Math.max(Number(j.credits_deducted ?? (j.hit ? CREDITS_PER_HIT : 0)) || 0, 0);
    if (!j.hit || !Array.isArray(j.persons) || j.persons.length === 0) {
      await record(t, "no_match", [], null, credits, "nobody under that name at the address");
      continue;
    }
    const verdict = pickPerson({ first_name: t.first_name, last_name: t.last_name, age: t.age, dob: t.dob }, j.persons);
    if (!verdict.person) {
      await record(t, "refused", [], null, credits, `not the lead: ${verdict.why}`);
      continue;
    }
    const phones = callableNumbers(verdict.person);
    const listed = verdict.person.phones?.length ?? 0;
    const email = t.has_email ? null : bestEmail(verdict.person);
    await record(t, "found", phones, email, credits,
      `${verdict.why}; ${phones.length} of ${listed} numbers clear of Do Not Call and litigator flags`);
  }

  if (mock) {
    return json({ ok: true, mock: true, looked_up: results.length, results });
  }
  const balanceAfter = balance === null ? null : balance - tally.credits;
  let alert: unknown = null;
  if (balanceAfter !== null && balanceAfter < LOW_BALANCE) alert = await lowBalanceAlert(supabase, balanceAfter);
  return json({ ok: true, looked_up: results.length, ...tally, stopped, balance_after: balanceAfter, alert, results });

  async function record(t: Target, outcome: string, phones: string[], email: string | null, credits: number,
                        note: string) {
    tally.credits += credits;
    if (mock) {
      results.push({ item_id: t.item_id, would_record: outcome, phones: phones.length, email: Boolean(email), credits, note });
      return;
    }
    const { data, error } = await supabase.rpc("number_finder_record", {
      p_item: t.item_id, p_person_key: t.person_key, p_outcome: outcome, p_phones: phones,
      p_email: email, p_credits: credits, p_note: note,
    });
    const final = error ? "error" : String((data as { outcome?: string })?.outcome ?? outcome);
    if (final in tally) (tally as Record<string, number>)[final] += 1;
    results.push({ item_id: t.item_id, outcome: final, ...(error ? { error: error.message } : {}) });
  }
});

// One alert a day at most: the dispatcher's own table is the record of the last one.
async function lowBalanceAlert(
  // deno-lint-ignore no-explicit-any
  supabase: SupabaseClient<any, "public", any>,
  balance: number,
): Promise<string> {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { data: recent } = await supabase.from("bot_alerts").select("id")
    .eq("source", "lead-number-finder").eq("event_type", "number_finder_low_credits")
    .gte("created_at", since).limit(1);
  if (recent && recent.length > 0) return "already raised today";
  const lookups = Math.floor(Math.max(balance, 0) / CREDITS_PER_HIT);
  const r = await raiseApexAlert({
    source: "lead-number-finder",
    eventType: "number_finder_low_credits",
    severity: "warn",
    subject: `Number finder: ${Math.max(balance, 0)} Tracerfy credits left`,
    body: `The bad-number finder has ${Math.max(balance, 0)} credits left, enough for ${lookups} more people found ` +
      `($0.10 each, misses are free). It stops at zero until credits are added at tracerfy.com/recharge.`,
    smsBody: `Number finder: ${lookups} lookups left. Top up at tracerfy.com/recharge`,
    actionLink: "https://www.tracerfy.com/recharge/",
  });
  return r.receipt;
}
