// v_unlogged_carrier_book computes its AgentLink-book and external-deal lookups once per read
// (MATERIALIZED CTEs) instead of once per policy. The rows must not change: this runs the view as
// defined before (20261219223500) and after (20261220060000) on the same synthetic data, with
// every branch of both lookups exercised, and requires identical output.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const migration = async name => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const helpers = await migration("20261124031500_carrier_book_truth.sql");
const before = await migration("20261219223500_board_ethos_alternate_applications.sql");
const after = await migration("20261220060000_carrier_book_lookups_once.sql");
const writer = "00000000-0000-4000-8000-000000000010";
const excluded = "00000000-0000-4000-8000-000000000099";

const snapshot = async () =>
  (await db.query("select to_jsonb(v)::text as row from v_unlogged_carrier_book v order by row_key")).rows.map(r => r.row);

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table carriers(id int primary key, name text);
    create table agents(id uuid primary key, display_name text);
    create table deals(id int, source text, agent_id uuid, annual_premium numeric, status text, carrier_id int,
      policy_number text, client_first_name text, client_last_name text, client_dob date,
      application_date date, created_at timestamptz default now());
    create table carrier_book_policies(carrier text, policy_key text, site_deal_id int, agent_id uuid,
      agent_name text, client_name text, product text, policy_number text, annual_premium numeric,
      sold_on date, effective_on date, status_bucket text, status_pre text, insured_age smallint, updated_at timestamptz);
    create table carrier_policies(id int, matched_deal_id int, policy_number text, carrier_name text, agent_id uuid,
      agent_raw text, client_first_name text, client_last_name text, annual_premium numeric, effective_date date,
      policy_status text, updated_at timestamptz);
    create table production_external_deals(source text, carrier text, policy_number text, status text, agent_id uuid);
    create table v_carrier_dead_site_deals(deal_id int);
    create table v_agentlink_book_scoped(carrier text, policy_number text, agent_id uuid, agent_name text, is_dead boolean);
    create function api_is_full_reader() returns boolean language sql stable as $$select false$$;
    create function production_can_read_agent(uuid) returns boolean language sql stable as $$select true$$;
    create function fn_agent_is_roster_excluded(uuid) returns boolean language sql stable
      as $$select $1 = '${excluded}'::uuid$$;
    create function fn_book_agent_name_known(text) returns boolean language sql stable
      as $$select $1 is not null and $1 <> 'nobody'$$;
  `);
  await db.exec(helpers.slice(helpers.indexOf("create or replace function public.fn_carrier_bucket_written"),
    helpers.indexOf("create or replace function", helpers.indexOf("create or replace function public.fn_carrier_pn_key") + 1)));
  await db.exec(before);

  await db.exec(`
    insert into carriers values (1,'Americo'),(2,'Chubb');
    insert into agents values ('${writer}','Writer'),('${excluded}','Excluded');
    insert into carrier_book_policies(carrier,policy_key,agent_id,client_name,policy_number,annual_premium,sold_on,status_bucket)
      select c, fn_carrier_pn_key(pn), '${writer}'::uuid, who, pn, ap, '2026-12-10'::date, bucket from (values
        ('Americo','7100000001','Al Book',1000,'pending'),   -- AgentLink holds it, agent known: dropped
        ('Americo','7100000002','Nob Name',1000,'active'),   -- AgentLink row has no agent and unknown name: kept
        ('Americo','7100000003','Dee Dead',1000,'active'),   -- AgentLink row dead, policy written: kept
        ('Americo','7100000004','Dec Lined',1000,'declined'), -- AgentLink row dead, policy not written: dropped
        ('Chubb','7100000005','Chu Bb',1000,'active'),       -- AgentLink 'Chubb' maps to Combined: dropped
        ('Americo','7100000006','Man Ual',1000,'active'),    -- manual external deal: dropped
        ('Americo','7100000007','Dup Lic',1000,'active'),    -- external deal marked duplicate: kept
        ('Americo','7100000008','Eth Os',1000,'active'),     -- external row from the Ethos feed: kept
        ('Americo','7100000009','Ex Cluded',1000,'active'),  -- external deal of a roster-excluded agent: kept
        ('Americo','7100000010','No Match',1000,'active')    -- nothing holds it: kept
      ) v(c,pn,who,ap,bucket);
    insert into v_agentlink_book_scoped values
      ('Americo','7100000001','${writer}',null,false),
      ('Americo','7100000002',null,'nobody',false),
      ('Americo','7100000003','${writer}',null,true),
      ('Americo','7100000004','${writer}',null,true),
      ('Chubb','7100000005',null,'Known Name',false);
    insert into production_external_deals values
      ('manual','Americo','7100000006','submitted','${writer}'),
      ('manual','Americo','7100000007','duplicate','${writer}'),
      ('carrier_ethos','Americo','7100000008','submitted','${writer}'),
      ('manual','Americo','7100000009','submitted','${excluded}');
  `);

  const old = await snapshot();
  const kept = old.map(r => JSON.parse(r).policy_number).sort();
  assert.deepEqual(kept, ["7100000002", "7100000003", "7100000007", "7100000008", "7100000009", "7100000010"],
    "fixture must exercise every AgentLink and external-deal branch");

  await db.exec(after);
  const def = (await db.query("select pg_get_viewdef('v_unlogged_carrier_book'::regclass) as d")).rows[0].d;
  assert.match(def, /agentlink_keys AS MATERIALIZED/);
  assert.match(def, /external_keys AS MATERIALIZED/);
  assert.doesNotMatch(def, /FROM v_agentlink_book_scoped b\s+WHERE\s+CASE/, "per-policy AgentLink subquery is gone");
  assert.deepEqual(await snapshot(), old, "rows must be identical before and after");
  console.log("carrier-book-lookups-once: 6 kept, 4 dropped, identical before and after; lookups materialized once");
} finally {
  await db.close();
}
