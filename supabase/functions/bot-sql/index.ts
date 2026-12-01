/**
 * bot-sql — authenticated SQL execution endpoint for the external Claude bot.
 *
 * Security model:
 *   - POST only (OPTIONS pre-flight allowed for CORS).
 *   - Bearer token must match APEX_BOT_TOKEN env secret OR the value in
 *     system_settings.apex_bot_token. Missing/wrong token → 401.
 *   - Rate-limit: 60 requests/min per token via in-memory sliding window.
 *
 * Execution:
 *   - Uses the Supabase service_role client (bypasses RLS).
 *   - Tries supabase.rpc('execute_sql', { q }) first — if that RPC doesn't
 *     exist, falls back to a direct Postgres connection via
 *     Deno's postgres driver using SUPABASE_DB_URL.
 *
 * Response: { rows, rowCount, error, duration_ms }
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

// Deploy trigger: commit 31bd32a — register bot-sql

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-request-id",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// ─── In-memory rate limit (60 req/min/token) ───────────────────────────────
const rateBuckets = new Map<string, number[]>();
function allow(token: string): boolean {
  const now = Date.now();
  const bucket = (rateBuckets.get(token) ?? []).filter(t => now - t < 60_000);
  if (bucket.length >= 60) {
    rateBuckets.set(token, bucket);
    return false;
  }
  bucket.push(now);
  rateBuckets.set(token, bucket);
  return true;
}

// Persistent access is environment-backed only. A previous fallback embedded
// a live bearer token in source control, which made rotation incomplete even
// after the environment secret changed.
const PERSISTENT_TOKEN = Deno.env.get("BOT_SQL_PERSISTENT_TOKEN")?.trim() ?? "";

// ─── Token resolution — accept env, system_settings, OR persistent fallback ──
// Env var WAS checked first and caused a drift bug: user rotates via UI
// (writes to system_settings), function still validates against stale env.
// Now all three are candidate tokens; caller's bearer is accepted if it
// matches any one.
//
// MP-SITE-SPEED (2026-11-27): this ran one system_settings read per request.
// Measured over 11 business hours (edge logs 2026-11-26 16:00Z-03:00Z): 17,670
// bot-sql invocations, and 17,699 of the 21,559 GETs on system_settings (82%)
// were this one unchanging row, ~27/min around the clock on a 1 GB Micro box
// that crashed twice in 34h. The resolved list is cached in the isolate for
// 60s. Rotation still works: an unknown bearer forces ONE fresh read before a
// 401 is returned, so a token written seconds ago is accepted on its first use,
// and the old token stops being accepted within TOKEN_CACHE_MS.
const TOKEN_CACHE_MS = 60_000;
let tokenCache: { tokens: string[]; at: number } | null = null;
async function resolveBotTokens(sb: ReturnType<typeof createClient>, force = false): Promise<string[]> {
  if (!force && tokenCache && Date.now() - tokenCache.at < TOKEN_CACHE_MS) return tokenCache.tokens;
  const tokens: string[] = [];
  if (PERSISTENT_TOKEN.length > 16) tokens.push(PERSISTENT_TOKEN);
  const env = Deno.env.get("APEX_BOT_TOKEN");
  if (env && env.length > 16) tokens.push(env);
  const { data, error } = await sb.from("system_settings").select("value").eq("key", "apex_bot_token").maybeSingle();
  const v = (data as { value?: string })?.value;
  if (v && v.length > 16) tokens.push(v);
  // Never cache a failed read: a transient DB error must not lock the
  // system_settings token out for the next 60s.
  if (!error) tokenCache = { tokens, at: Date.now() };
  return tokens;
}

// ─── Direct Postgres execution (for DDL / arbitrary queries) ───────────────
// RESILIENCE (2026-12-01): the 1 GB Micro DB box flaps under load (its own
// token-cache comment above records it "crashed twice in 34h"). A single
// `client.connect()` with no retry meant one transient
// "ConnectionRefused (os error 111)" turned into a hard 500 — and every bot
// (social / CFO / website) reads+writes ALL its Supabase state through this
// one endpoint, so a momentary refusal blinded a whole fire (fake-fail,
// dropped dashboard write, skipped SQL check). We now retry ONLY the connect
// phase (bounded, fast-capped). The query itself still runs exactly once, so
// a write is never re-applied — connect failures happen before any SQL is
// sent, so they are always safe to retry.
const CONNECT_TIMEOUT_MS = 4000; // cap a hung connect so it fails fast → retry
const CONNECT_MAX_ATTEMPTS = 3;
const CONNECT_BACKOFF_MS = [250, 700]; // between attempts 1→2 and 2→3

async function connectWithRetry(
  // deno-lint-ignore no-explicit-any
  ClientCtor: any,
  dbUrl: string,
  // deno-lint-ignore no-explicit-any
): Promise<any> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < CONNECT_MAX_ATTEMPTS; attempt++) {
    const client = new ClientCtor(dbUrl);
    try {
      await Promise.race([
        client.connect(),
        new Promise((_, rej) =>
          setTimeout(() => rej(new Error(`connect timeout (${CONNECT_TIMEOUT_MS}ms)`)), CONNECT_TIMEOUT_MS)
        ),
      ]);
      return client;
    } catch (err) {
      lastErr = err;
      try { await client.end(); } catch { /* empty-catch-allow:closing a never-connected client; nothing to recover */ }
      const backoff = CONNECT_BACKOFF_MS[attempt];
      if (backoff !== undefined) await new Promise(r => setTimeout(r, backoff));
    }
  }
  throw lastErr;
}

async function execViaPostgres(query: string): Promise<{ rows: unknown[]; rowCount: number | null }> {
  const { Client } = await import("https://deno.land/x/postgres@v0.19.3/mod.ts");
  const dbUrl = Deno.env.get("SUPABASE_DB_URL");
  if (!dbUrl) throw new Error("SUPABASE_DB_URL not available in this runtime");
  const client = await connectWithRetry(Client, dbUrl);
  try {
    const result = await client.queryObject(query);
    return { rows: result.rows, rowCount: result.rowCount ?? null };
  } finally {
    await client.end();
  }
}

// ─── Main handler ──────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const sb = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    { auth: { persistSession: false } },
  );

  // ─── Parse body first (we may need it for bootstrap) ──
  let body: { query?: string; action?: string; token?: string };
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // ─── Auth ──
  const authHeader = req.headers.get("Authorization") ?? req.headers.get("authorization") ?? "";
  const presented  = authHeader.replace(/^Bearer\s+/i, "").trim();
  let validTokens = await resolveBotTokens(sb);
  if (presented && !validTokens.includes(presented)) {
    // Cache miss on the bearer: re-read once so a just-rotated token is
    // accepted immediately instead of 401ing until the cache expires.
    validTokens = await resolveBotTokens(sb, true);
  }
  const expected   = validTokens[0] ?? null; // for 503 "not configured" check

  // ─── First-run bootstrap: anyone may claim the install IF no token is set ──
  // After the first successful bootstrap the path is locked out forever.
  if (body.action === "bootstrap") {
    if (expected) {
      return new Response(JSON.stringify({ error: "Already configured — use rotate with current token" }), {
        status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const newToken = typeof body.token === "string" && body.token.length >= 32
      ? body.token
      : Array.from(crypto.getRandomValues(new Uint8Array(32)))
          .map(b => b.toString(16).padStart(2, "0")).join("");
    const { error: upsertErr } = await sb.from("system_settings").upsert(
      { key: "apex_bot_token", value: newToken },
      { onConflict: "key" },
    );
    tokenCache = null; // the row just changed; never serve the pre-bootstrap list
    if (upsertErr) {
      return new Response(JSON.stringify({ error: `Bootstrap failed: ${upsertErr.message}` }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({
      ok: true,
      bootstrapped: true,
      token: newToken,
      message: "Bot token configured. Store this value securely — it will not be shown again.",
    }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }

  if (!expected) {
    return new Response(JSON.stringify({
      error: "Bot token not configured",
      hint:  "POST {\"action\":\"bootstrap\"} to set one (one-time; any caller may claim)",
    }), { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
  if (!presented || !validTokens.includes(presented)) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // ─── Rate limit ──
  if (!allow(presented)) {
    return new Response(JSON.stringify({ error: "Rate limit exceeded (60/min)" }), {
      status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // ─── Payload (already parsed above) ──
  const query = typeof body.query === "string" ? body.query.trim() : undefined;
  if (!query) {
    return new Response(JSON.stringify({ error: "Missing 'query' string in body" }), {
      status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // ─── Execute ──
  // 2026-05-19: JSON.stringify can't handle BigInt — Postgres BIGINT / COUNT(*) /
  // SUM() / EXTRACT(epoch) all come back as JS BigInt and throw. We now walk
  // the response and coerce BigInt → string (preserves precision; loses BigInt
  // type but no caller of this fn distinguishes BigInt from string anyway).
  const started = Date.now();
  const stripBigInt = (_k: string, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v;
  try {
    const { rows, rowCount } = await execViaPostgres(query);
    return new Response(JSON.stringify({
      ok: true,
      rows,
      rowCount,
      duration_ms: Date.now() - started,
    }, stripBigInt), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (err) {
    return new Response(JSON.stringify({
      ok: false,
      error: String(err),
      duration_ms: Date.now() - started,
    }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
