#!/usr/bin/env node
// A writer can post a Not Taken number again; a live number, a retry and a refused post change nothing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const read = (f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), "utf8");
const migration = read("20261224181500_same_writer_reposts_not_taken.sql");
const def = (sql, name) => {
  const rest = sql.slice(sql.search(new RegExp(`create or replace function public\\.${name}\\(`, "i")));
  const tag = rest.match(/\$[a-zA-Z_]*\$/)[0];
  return rest.slice(0, rest.indexOf(tag, rest.indexOf(tag) + tag.length) + tag.length) + ";";
};
const db = new PGlite();
const U = "00000000-0000-4000-8000-000000000001", A = "00000000-0000-4000-8000-000000000101", C = "00000000-0000-4000-8000-000000000201";
const key = (n) => `00000000-0000-4000-8000-${String(9000 + n).padStart(12, "0")}`;
await db.exec(`
  create schema extensions; create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select '${U}'::uuid $$;
  create table public.agents (id uuid primary key, user_id uuid, nipr_number text, created_at timestamptz default now());
  create table public.deals (id uuid primary key default gen_random_uuid(), carrier_id uuid, policy_number text, writing_npn text,
    status text default 'submitted', policy_status_standard text, idempotency_key uuid, correlation_id uuid,
    duplicate_of_deal_id uuid references public.deals(id), created_at timestamptz default clock_timestamp());
  create unique index deals_policy_identity_unique on public.deals (carrier_id, lower(btrim(policy_number)), writing_npn)
    where carrier_id is not null and nullif(btrim(policy_number), '') is not null and writing_npn is not null and duplicate_of_deal_id is null;
  create function public.apex_is_admin() returns boolean language sql as $$ select false $$;
  create function public.apex_has_any_role(text[]) returns boolean language sql as $$ select false $$;
  create function public.apex_can_read_agent(uuid) returns boolean language sql as $$ select false $$;
  create function public.fn_normalize_policy_number(text) returns text language sql as $$ select btrim(coalesce($1, '')) $$;
  -- The parts of the real writer that matter here: retry receipt, live-number refusal, insert.
  create function public.submit_apex_deal_ledger_impl(k uuid, p jsonb, a uuid) returns jsonb language plpgsql as $$
  declare d uuid; begin
    select id into d from public.deals where idempotency_key = k;
    if found then return jsonb_build_object('ok', true, 'replayed', true, 'dealId', d); end if;
    if p->>'refuse' is not null then raise exception 'refused'; end if;
    if p->>'policyNumber' <> '' and exists (select from public.deals x where lower(btrim(x.policy_number)) = lower(p->>'policyNumber')
               and x.policy_status_standard is distinct from 'Not Taken') then raise exception 'live number' using errcode = '23505'; end if;
    insert into public.deals(carrier_id, policy_number, writing_npn, policy_status_standard, idempotency_key)
      values ((p->>'carrierId')::uuid, p->>'policyNumber', '12345', 'Issued, Not Paid', k) returning id into d;
    return jsonb_build_object('ok', true, 'dealId', d);
  end $$;
  insert into public.agents(id, user_id, nipr_number) values ('${A}', '${U}', '12345');
`);
await db.exec(def(read("20260825232500_deals_idempotency.sql"), "submit_apex_deal")
  .replace("public.submit_apex_deal(", "public.submit_apex_deal_before_coverage_review("));
// The outer check, cut from its real migration, around the same call.
const outer = read("20261128155130_deal_coverage_followup.sql");
const from = outer.indexOf("  if v_policy <> '' and v_npn is not null and exists (");
const guard = outer.slice(from, outer.indexOf("  end if;", from) + 9);
await db.exec(`create function public.submit_apex_deal_without_pipeline_attribution(p_idempotency_key uuid, p_payload jsonb, p_agent_id uuid default null)
  returns jsonb language plpgsql as $f$
declare v_policy text := p_payload->>'policyNumber'; v_npn text := '12345'; v_carrier uuid := (p_payload->>'carrierId')::uuid;
begin
${guard}
  return public.submit_apex_deal_before_coverage_review(p_idempotency_key, p_payload, p_agent_id) || '{"coverageMatches":0}';
end $f$`);

const submit = async (n, number, extra = {}) => (await db.query(
  "select public.submit_apex_deal_without_pipeline_attribution($1, $2, $3) r",
  [key(n), JSON.stringify({ carrierId: C, policyNumber: number, ...extra }), A])).rows[0].r;
const deal = async (id) => (await db.query("select * from public.deals where id = $1", [id])).rows[0];
const total = async () => (await db.query("select count(*)::int n from public.deals")).rows[0].n;

const first = await submit(1, "P-1");
await db.query("update public.deals set policy_status_standard = 'Not Taken' where id = $1", [first.dealId]);

// The bug, before the migration.
assert.equal((await submit(2, "P-1")).status, "already_recorded");
assert.equal(await total(), 1);

await db.exec(migration);
await db.exec(migration); // safe to run twice

// A refused post leaves the dead one as it was.
await assert.rejects(submit(3, "P-1", { refuse: 1 }), /refused/);
assert.equal((await deal(first.dealId)).duplicate_of_deal_id, null);

// A retry of the original post is still that post, not a new sale.
assert.equal((await submit(1, "P-1")).dealId, first.dealId);
assert.equal((await deal(first.dealId)).duplicate_of_deal_id, null);
assert.equal(await total(), 1);

// The fixed payment posts as a new sale, and the dead post points at it.
const second = await submit(4, "p-1");
assert.notEqual(second.dealId, first.dealId);
assert.equal((await deal(first.dealId)).duplicate_of_deal_id, second.dealId);
assert.equal((await deal(second.dealId)).duplicate_of_deal_id, null);

// Posting a live number again is still answered, never posted twice.
const again = await submit(5, "P-1");
assert.equal(again.status, "already_recorded");
assert.equal(again.dealId, second.dealId);
assert.equal(await total(), 2);

// It can fail and be fixed a second time.
await db.query("update public.deals set policy_status_standard = 'Not Taken' where id = $1", [second.dealId]);
const third = await submit(6, "P-1");
assert.equal((await deal(second.dealId)).duplicate_of_deal_id, third.dealId);
assert.equal(await total(), 3);

// An ordinary sale and one still waiting on its number are untouched.
assert.ok((await submit(7, "P-2")).dealId);
assert.ok((await submit(8, "")).dealId);
assert.ok((await submit(9, "")).dealId);
assert.equal(await total(), 6);
console.log("PASS a writer can post a Not Taken number again; live numbers, retries and refusals are unchanged");
