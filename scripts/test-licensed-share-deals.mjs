// Sam 2026-12-24: a licensed agent without a carrier contract can share a sale with the contracted
// agent whose portal wrote it. Unlicensed agents still use Flip deal, and the recorded writing
// contract is always a verified holder. Runs the real trigger functions from the migration.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const db = new PGlite();
const read = name => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const id = n => "70500000-0000-4000-9000-" + String(n).padStart(12, "0");
const [writer, sharer, unlicensed, otherWriter, sharer2, offRoster, blocked, carrier] = [1, 2, 3, 4, 5, 6, 7, 8].map(id);

await db.exec(`
  create role authenticated; create role anon; create role service_role;
  create schema auth; create schema galaxy_operations;
  create function auth.uid() returns uuid language sql as $$select nullif(current_setting('fixture.user',true),'')::uuid$$;
  create table public.agents(id uuid primary key, user_id uuid, status text default 'active', license_status text,
    is_inactive boolean, is_deactivated boolean, canonical_agent_id uuid);
  create table public.carriers(id uuid primary key, name text);
  create table public.carrier_book_policies(agent_id uuid, carrier text, policy_number text);
  create table public.fixture_contracts(agent_id uuid, carrier_id uuid);
  create table public.fixture_blocked(user_id uuid);
  create function public.fn_user_login_blocked(uuid) returns boolean language sql as $$select exists(select from public.fixture_blocked b where b.user_id=$1)$$;
  create function public.fn_user_is_suspended(uuid) returns boolean language sql as $$select false$$;
  create function public.fn_agent_is_roster_excluded(uuid) returns boolean language sql as $$select false$$;
  create function public.apex_is_admin() returns boolean language sql as $$select false$$;
  create function public.repost_carrier_key(text) returns text language sql immutable as $$select lower($1)$$;
  create function public.repost_policy_key(text) returns text language sql immutable as $$select nullif(lower(regexp_replace(coalesce($1,''),'[^a-zA-Z0-9]','','g')),'')$$;
  create function public.fn_carrier_pn_key(text) returns text language sql immutable as $$select nullif(lower(regexp_replace(coalesce($1,''),'[^a-zA-Z0-9]','','g')),'')$$;
  create function galaxy_operations.verified_carrier_contract(p_agent uuid, p_carrier uuid) returns boolean language sql stable as
    $$select exists(select from public.fixture_contracts c where c.agent_id=p_agent and (p_carrier is null or c.carrier_id=p_carrier))$$;
  create table public.deals(id uuid primary key default gen_random_uuid(), agent_id uuid, carrier_id uuid, submitted_by_user_id uuid,
    contract_writer_agent_id uuid, status text, posted_at timestamptz, policy_number text, source text default 'apex_native');
  create table public.deal_comp_splits(deal_id uuid primary key, posting_agent_id uuid, partner_agent_id uuid, posting_share_percent numeric,
    used_partner_portal boolean default false, partner_posted_at timestamptz);
`);

const migration = await read("20261225031500_licensed_agents_share_deals.sql");
const submitAt = migration.indexOf("CREATE OR REPLACE FUNCTION public.submit_apex_deal(");
assert.ok(submitAt > 0, "the migration redefines submit_apex_deal");
await db.exec(migration.slice(migration.indexOf("create or replace function galaxy_operations.licensed_sale_sharer("), submitAt));
// The triggers themselves are unchanged: take them from the migration that created them.
const gate = await read("20261211034000_verified_contract_deal_access.sql");
for (const name of ["guard_deal_contract", "verify_deal_split_contracts"]) {
  const trigger = gate.match(new RegExp(`create trigger ${name}\\b[^;]+;`));
  assert.ok(trigger, `${name} trigger definition`);
  await db.exec(trigger[0]);
}

const agent = (agentId, license, extra = "") => `('${agentId}','${agentId}','${license}'${extra})`;
await db.exec(`
  insert into public.carriers values ('${carrier}','Ethos');
  insert into public.agents(id,user_id,license_status) values ${agent(writer, "licensed")}, ${agent(sharer, "licensed")},
    ${agent(unlicensed, "unlicensed")}, ${agent(otherWriter, "licensed")}, ${agent(sharer2, "licensed")}, ${agent(blocked, "licensed")};
  insert into public.agents(id,user_id,license_status,is_deactivated) values ${agent(offRoster, "licensed", ",true")};
  insert into public.fixture_contracts values ('${writer}','${carrier}'), ('${otherWriter}','${carrier}');
  insert into public.fixture_blocked values ('${blocked}');
`);

let seq = 0;
const post = async (poster, named = "") => {
  await db.query("select set_config('fixture.user',$1,false), set_config('galaxy.disclosed_contract_writer',$2,false)", [poster, named]);
  const { rows } = await db.query(
    "insert into public.deals(agent_id,carrier_id,status,posted_at,policy_number) values ($1,$2,'submitted',now(),$3) returning id, contract_writer_agent_id as writer",
    [poster, carrier, "PN" + ++seq]);
  return rows[0];
};
const split = (deal, posting, partner, portal = false) => db.query(
  "insert into public.deal_comp_splits(deal_id,posting_agent_id,partner_agent_id,used_partner_portal) values ($1,$2,$3,$4)", [deal, posting, partner, portal]);
const refused = (run, message) => assert.rejects(run, error => { assert.match(String(error.message), message); return true; });

const FLIP = /Use Flip deal to refer this client to a verified writer/;

// Posting a deal.
const own = await post(writer);
assert.equal(own.writer, writer, "a contracted agent still posts alone and is the recorded writer");
await refused(() => post(sharer), /Check Comp split with another agent/);
const shared = await post(sharer, writer);
assert.equal(shared.writer, writer, "a licensed agent posts by naming the contracted writer, who is recorded");
await refused(() => post(sharer, sharer2), /A verified Galaxy contract for this carrier is required/);
await refused(() => post(unlicensed, writer), FLIP);
await refused(() => post(offRoster, writer), FLIP);
await refused(() => post(blocked, writer), FLIP);

// Splitting a deal.
await split(own.id, writer, sharer);
await refused(async () => split((await post(writer)).id, writer, unlicensed), /Unlicensed agents use Flip deal for referrals/);
await split(shared.id, sharer, writer, true);
const third = await post(sharer, writer);
await refused(() => split(third.id, sharer, otherWriter), /needs the contracted writer and a licensed partner/);
await refused(() => split(third.id, sharer, sharer2), /needs the contracted writer and a licensed partner/);
await split((await post(writer)).id, writer, otherWriter);
await refused(async () => split((await post(writer)).id, writer, sharer, true), /The named portal differs from the recorded writing contract/);

// The submit RPC opens the same door and records the partner's portal for a poster without the contract.
const submit = migration.slice(submitAt);
assert.match(submit, /not v_holds_contract and not galaxy_operations\.licensed_sale_sharer\(v_agent\)/);
assert.match(submit, /if not v_holds_contract then\s+v_using_partner := true;/);
assert.doesNotMatch(submit, /if v_carrier is null or not galaxy_operations\.verified_carrier_contract\(v_agent,v_carrier\) then/);

console.log("✓ licensed agents share deals: 15 posting and split cases");
