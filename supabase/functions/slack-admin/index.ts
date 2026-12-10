// slack-admin — the one place workspace housekeeping runs with the bot's own token.
//
// Sam, 2026-12-09: "remove all the clutter ... make sure Slack's perfect. Make sure all
// agents are inside that Slack for all announcements." The bot token lives only in this
// project's function secrets, so channel upkeep (create / archive / topic / invite) had no
// way to run. This is that way, kept narrow:
//   * caller must present the APEX bot token or the service-role key,
//   * `call` only reaches the allow-listed Slack methods below,
//   * `sync_members` puts every real member of the workspace into the team rooms
//     (#general and #announcements) and is what pg_cron runs.
// Slack answers HTTP 200 when it refuses; `ok:false` is passed straight back, never hidden.
import { createClient } from "npm:@supabase/supabase-js@2.90.1";

const SLACK_BOT_TOKEN = (Deno.env.get("SLACK_BOT_TOKEN") ?? "").trim();
const APEX_BOT_TOKEN = (Deno.env.get("APEX_BOT_TOKEN") ?? "").trim();
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();

const READ = new Set([
  "auth.test", "conversations.list", "conversations.info", "conversations.members", "conversations.history",
  "users.list", "users.info", "users.lookupByEmail",
]);
const WRITE = new Set([
  "conversations.create", "conversations.archive", "conversations.unarchive", "conversations.invite",
  "conversations.join", "conversations.setTopic", "conversations.setPurpose", "conversations.rename",
  "chat.postMessage", "chat.update", "chat.delete",
  // Pin the channel guide (Sam 2026-12-09, #resources).
  "pins.add", "pins.remove",
]);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function slack(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const post = WRITE.has(method);
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(post ? `https://slack.com/api/${method}` : `https://slack.com/api/${method}?${qs}`, {
      method: post ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${SLACK_BOT_TOKEN}`,
        ...(post ? { "content-type": "application/json; charset=utf-8" } : {}),
      },
      body: post ? JSON.stringify(params) : undefined,
    });
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, (Number(res.headers.get("retry-after") ?? "2") + 1) * 1000));
      continue;
    }
    return (await res.json().catch(() => ({ ok: false, error: `non-json ${res.status}` }))) as Record<string, unknown>;
  }
  return { ok: false, error: "rate_limited" };
}

async function paged(method: string, params: Record<string, unknown>, key: string): Promise<{ items: unknown[]; error: string | null }> {
  const items: unknown[] = [];
  let cursor = "";
  for (let page = 0; page < 30; page++) {
    const r = await slack(method, { ...params, limit: 200, ...(cursor ? { cursor } : {}) });
    if (!r.ok) return { items, error: String(r.error ?? "unknown") };
    items.push(...((r[key] as unknown[] | undefined) ?? []));
    cursor = String((r.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? "");
    if (!cursor) break;
  }
  return { items, error: null };
}

type SlackUser = { id: string; deleted?: boolean; is_bot?: boolean; is_app_user?: boolean; is_restricted?: boolean; is_ultra_restricted?: boolean };

// Every real, full member of the workspace belongs in the team rooms. Guests are left alone:
// a guest is limited to the rooms an admin chose for them, and that choice is not ours to widen.
async function syncMembers(channels: string[], dryRun: boolean): Promise<Record<string, unknown>> {
  const users = await paged("users.list", {}, "members");
  if (users.error) return { ok: false, error: `users.list: ${users.error}` };
  const people = (users.items as SlackUser[])
    .filter((u) => !u.deleted && !u.is_bot && !u.is_app_user && u.id !== "USLACKBOT" && !u.is_restricted && !u.is_ultra_restricted)
    .map((u) => u.id);
  const out: Record<string, unknown> = { ok: true, people: people.length, channels: {} as Record<string, unknown> };
  for (const channel of channels) {
    const members = await paged("conversations.members", { channel }, "members");
    if (members.error) { (out.channels as Record<string, unknown>)[channel] = { error: members.error }; out.ok = false; continue; }
    const have = new Set(members.items as string[]);
    const missing = people.filter((id) => !have.has(id));
    let added = 0;
    const errors: Record<string, number> = {};
    if (!dryRun) {
      for (const id of missing) {
        const r = await slack("conversations.invite", { channel, users: id });
        if (r.ok || r.error === "already_in_channel") added += 1;
        else errors[String(r.error ?? "unknown")] = (errors[String(r.error ?? "unknown")] ?? 0) + 1;
      }
    }
    (out.channels as Record<string, unknown>)[channel] = { members: have.size, missing: missing.length, added, errors };
    if (Object.keys(errors).length) out.ok = false;
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  const auth = req.headers.get("Authorization") ?? "";
  const authorized = (APEX_BOT_TOKEN && auth === `Bearer ${APEX_BOT_TOKEN}`) || (SERVICE_ROLE && auth === `Bearer ${SERVICE_ROLE}`);
  if (!authorized) return json({ ok: false, error: "unauthorized" }, 401);
  if (!SLACK_BOT_TOKEN) return json({ ok: false, error: "SLACK_BOT_TOKEN not set" }, 503);

  const body = (await req.json().catch(() => ({}))) as {
    action?: string; method?: string; params?: Record<string, unknown>; channels?: string[]; dry_run?: boolean;
  };

  if (body.action === "call") {
    const method = String(body.method ?? "");
    if (!READ.has(method) && !WRITE.has(method)) return json({ ok: false, error: `method not allowed: ${method}` }, 400);
    if (method === "users.list" || method === "conversations.members" || method === "conversations.list") {
      const key = method === "conversations.list" ? "channels" : "members";
      const all = await paged(method, body.params ?? {}, key);
      return json({ ok: all.error === null, error: all.error, [key]: all.items });
    }
    return json(await slack(method, body.params ?? {}));
  }

  if (body.action === "sync_members") {
    const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });
    let channels = (body.channels ?? []).filter((c) => /^C[A-Z0-9]{8,}$/.test(c));
    if (!channels.length) {
      // The team rooms are whatever the database says they are: #general and #announcements.
      const { data, error } = await db.from("messaging_destinations")
        .select("channel_id, purpose").in("purpose", ["general_licensed", "announcements"]).eq("is_enabled", true);
      if (error) return json({ ok: false, error: error.message }, 500);
      channels = (data ?? []).map((d) => String(d.channel_id));
    }
    if (!channels.length) return json({ ok: false, error: "no team rooms enabled" }, 409);
    const result = await syncMembers(channels, body.dry_run === true);
    if (!body.dry_run) {
      const changed = Object.values(result.channels as Record<string, { added?: number; errors?: Record<string, number>; error?: string }>)
        .some((c) => (c.added ?? 0) > 0 || c.error || Object.keys(c.errors ?? {}).length > 0);
      if (changed) {
        const now = new Date().toISOString();
        await db.from("automation_run_log").insert({
          job_name: "slack_team_rooms_sync", status: result.ok ? "ok" : "error", triggered_at: now, completed_at: now, response_body: result,
        });
      }
    }
    return json(result, result.ok ? 200 : 502);
  }

  return json({ ok: false, error: "unknown action" }, 400);
});
