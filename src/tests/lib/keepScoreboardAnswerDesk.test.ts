import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// MP-316 The Keep, night 0. Behavior is proven in scripts/test-keep-answer-desk.mjs (PGlite); this file pins
// the lines that must not drift: who may read agency-wide numbers, what the seat rule is allowed to write,
// that nothing here can text the owner, and the exact words an agent reads.
const sql = readFileSync(
  resolve(__dirname, "../../../supabase/migrations/20261225081500_keep_scoreboard_and_answer_desk.sql"),
  "utf8",
);
const code = sql.replace(/^\s*--.*$/gm, "");

function fn(name: string): string {
  const start = code.indexOf(`create or replace function ${name}(`);
  expect(start, `${name} not found`).toBeGreaterThan(-1);
  const end = code.indexOf("end $$;", start);
  const sqlEnd = code.indexOf("\n$$;", start);
  const stops = [end, sqlEnd].filter((i) => i > -1);
  return code.slice(start, Math.min(...stops));
}

describe("keep scoreboard", () => {
  it("uses one shared hire filter", () => {
    const view = code.slice(code.indexOf("create or replace view galaxy_operations.v_keep_hires"), code.indexOf("revoke all on galaxy_operations.v_keep_hires"));
    expect(view).toContain("a.created_at >= timestamptz '2026-10-01 00:00:00 America/Phoenix'");
    expect(view).toContain("a.canonical_agent_id is null");
    expect(view).toContain("coalesce(a.metadata->>'source', '') <> 'ethos_hierarchy'");
    expect(view).toContain("coalesce(a.origin, '') <> 'import'");
    expect(view).toContain("not public.is_placeholder_agent(a.agent_code, a.user_id)");
    expect(view).toContain("coalesce(a.metadata->>'keep_test', '') <> 'true'");
    expect(view).toContain("71826bba-5577-4810-a226-1f6f2ad5288a");
    expect(fn("galaxy_operations.keep_scoreboard_compute")).toContain("from galaxy_operations.v_keep_hires k");
  });

  it("is owner-only: is_sam() gate, invoker view, owner-read snapshot", () => {
    const gate = fn("public.keep_scoreboard");
    expect(gate).toMatch(/if auth\.uid\(\) is null or not coalesce\(public\.is_sam\(\), false\) then\s+raise exception 'Owner only' using errcode = '42501';/);
    expect(code).toContain("create or replace view public.v_keep_scoreboard with (security_invoker = on) as\nselect * from public.keep_scoreboard();");
    expect(code).toContain("revoke all on function public.keep_scoreboard() from public, anon;");
    expect(code).toContain("revoke all on public.v_keep_scoreboard from public, anon;");
    expect(code).toContain("revoke all on public.keep_scoreboard_snapshots from public, anon, authenticated;");
    expect(code).toContain("alter table public.keep_scoreboard_snapshots enable row level security;");
    expect(code).toMatch(/create policy keep_scoreboard_snapshots_owner_read on public\.keep_scoreboard_snapshots\s+for select to authenticated using \(\(select public\.is_sam\(\)\)\);/);
    for (const internal of ["keep_scoreboard_compute()", "keep_scoreboard_snapshot()", "help_clear_dialer_seats()"]) {
      expect(code).toContain(`revoke all on function galaxy_operations.${internal} from public, anon, authenticated;`);
    }
  });

  it("the snapshot carries every column the scoreboard shows", () => {
    const returns = fn("galaxy_operations.keep_scoreboard_compute").match(/returns table \(([\s\S]*?)\)\s*language/)![1];
    const columns = returns.split(",").map((c) => c.trim().split(/\s+/)[0]);
    const table = code.slice(code.indexOf("create table if not exists public.keep_scoreboard_snapshots"), code.indexOf("primary key (snapshot_on, cohort)"));
    for (const column of columns) expect(table, column).toMatch(new RegExp(`\\b${column} (integer|text|timestamptz)`));
    expect(columns).toEqual(expect.arrayContaining(["help_waiting_24h", "help_waiting_oldest_hours", "desk_waiting_24h", "desk_past_promise"]));
  });

  it("snapshots daily at a quiet hour and once at migration time", () => {
    expect(code).toContain("select cron.schedule('galaxy-keep-scoreboard-daily', '41 10 * * *',");
    expect(code).toMatch(/do \$first_snapshot\$\s+begin\s+perform galaxy_operations\.keep_scoreboard_snapshot\(\);\s+exception when others then/);
    expect(fn("galaxy_operations.keep_scoreboard_snapshot")).toContain("on conflict (snapshot_on, cohort) do nothing");
  });
});

describe("answer desk", () => {
  it("never pages or texts the owner", () => {
    expect(code).not.toMatch(/owner_priority_items|owner_sms_outbox|bot_alerts|page_owner_priority|net\.http_post/);
  });

  it("the seat rule writes only the request and an in-app notice", () => {
    const rule = fn("galaxy_operations.help_clear_dialer_seats");
    // search_path is '' so every write names its schema; "for update of s" is a row lock, not a write.
    const writes = [...rule.matchAll(/\b(update|insert into|delete from)\s+([a-z_]+\.[a-z_]+)/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(writes).toEqual(["update public.support_requests", "insert into public.notifications"]);
    expect(rule).not.toMatch(/galaxy_seat_requests|galaxy_owner_dialer_seat|galaxy_dialer_payments|dialer_seat_rule_log/);
    expect(rule).toContain("galaxy_operations.dialer_seat_eval() e where e.active and e.block is null");
    expect(rule).toContain("for update of s skip locked");
    expect(rule).toContain("if not galaxy_operations.keep_answer_desk_on() then");
    expect(code).toContain("select cron.schedule('galaxy-help-seat-rule', '12-59/15 * * * *',");
  });

  it("a failed acknowledgment never blocks filing", () => {
    const ack = fn("galaxy_operations.help_request_acknowledge");
    expect(ack).toMatch(/begin\s+insert into public\.notifications[\s\S]*exception when others then\s+raise warning/);
  });

  it("agents read plain words", () => {
    const agentCopy = [
      "We got your request",
      "Got it. Our team has your request. While you wait, keep going with your next step on Home. You will see the answer in Help, under Support Desk.",
      "Your dialer seat is on",
      "Your dialer seat is on. Open Galaxy Dialer from the menu.",
      "Your request has an answer",
      "Your request is closed.",
      "Your request is done.",
      " See it in Help, under Support Desk.",
    ];
    for (const line of agentCopy) {
      expect(code).toContain(`'${line}'`);
      expect(line).not.toMatch(/[\u2013\u2014]|ready ?mode|inactive|income|commission/i);
    }
    expect(sql).not.toMatch(/[\u2013\u2014]/);
    // A time that depends on a person answering is never promised to a hire (MP-316).
    expect(fn("galaxy_operations.help_request_acknowledge")).not.toMatch(/answer by|answer_by at time zone|to_char/i);
  });
});
