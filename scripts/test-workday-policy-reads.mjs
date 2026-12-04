// Compare the old and new carrier match rules using synthetic PostgreSQL data.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const migration = async name => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const old = await migration("20261130222500_count_unlogged_carrier_policies.sql");
const fix = await migration("20261204051500_reduce_workday_policy_scans.sql");
const helpers = await migration("20261124031500_carrier_book_truth.sql");
const writer = "00000000-0000-4000-8000-000000000010";
try {
  await db.exec(`
    create role anon; create role authenticated;
    create table carriers(id int primary key, name text);
    create table agents(id uuid primary key, display_name text);
    create table deals(id int, source text, agent_id uuid, annual_premium numeric, status text, carrier_id int, policy_number text);
    create table carrier_book_policies(carrier text, policy_key text, site_deal_id int, agent_id uuid,
      agent_name text, client_name text, product text, policy_number text, annual_premium numeric,
      sold_on date, effective_on date, status_bucket text, updated_at timestamptz);
    create table carrier_policies(id int, matched_deal_id int, policy_number text, carrier_name text, agent_id uuid,
      agent_raw text,client_first_name text,client_last_name text,annual_premium numeric,effective_date date,
      policy_status text,updated_at timestamptz);
    create table production_external_deals(source text, carrier text, policy_number text, status text, agent_id uuid);
    create table v_carrier_dead_site_deals(deal_id int);
    create table v_agentlink_book_scoped(deal_key text,agent_id uuid,agent_name text,client_name text,carrier text,
      product text, policy_number text, annual_premium numeric, posted_date date,effective_date date,status text,
      imported_at timestamptz,face_amount numeric,is_dead boolean);
    create table v_deal_comp_split_credit(deal_key text);
    create function api_is_full_reader() returns boolean language sql stable as $$select false$$;
    create function production_can_read_agent(uuid) returns boolean language sql stable as
      $$select $1::text = current_setting('test.writer',true)$$;
    create function fn_agent_is_roster_excluded(uuid) returns boolean language sql stable as $$select false$$;
    create function fn_book_agent_name_known(text) returns boolean language sql stable as $$select true$$;
  `);
  await db.exec(helpers.slice(helpers.indexOf("create or replace function public.fn_carrier_bucket_written"),
    helpers.indexOf("create or replace function", helpers.indexOf("create or replace function public.fn_carrier_pn_key") + 1)));
  await db.exec(old.slice(0, old.indexOf("-- Preserve the canonical view OID")));
  // Exercise the migration's scoped-import rewrite on five reads and a separate split source.
  await db.exec(`create view v_production_canonical with (security_invoker=true) as
    with external_ranked as (select b.deal_key from v_agentlink_book_scoped b)
    select deal_key from external_ranked
    ${Array.from({length:4}, () => "union all select b.deal_key from v_agentlink_book_scoped b").join("\n")}
    union all select sc.deal_key from v_deal_comp_split_credit sc;
    insert into carriers values(1,'Chubb'),(2,'Other');
    insert into agents values('${writer}','Fixture');
    insert into deals values
      (1,'apex_native','${writer}',500,'active',1,'WR-1'),
      (2,'apex_native','${writer}',500,'lapsed',1,'LP-1'),
      (3,'apex_native','${writer}',500,'active',1,'DEAD-1'),
      (4,'apex_native','${writer}',500,'draft',1,'DF-1'),
      (5,'apex_native','${writer}',500,'active',2,'OC-1');
    insert into v_carrier_dead_site_deals values(3);
    insert into v_agentlink_book_scoped(deal_key) values('import');
    insert into v_deal_comp_split_credit values('split');
    insert into carrier_book_policies(carrier,policy_key,site_deal_id,agent_id,policy_number,status_bucket)
      select 'Combined',fn_carrier_pn_key(policy),link,'${writer}',policy,bucket from (values
        ('WR-1',null::int,'active'),('BY-ID',1,'active'),('LP-1',null,'declined'),
        ('DEAD-1',null,'active'),('DF-1',null,'active'),('OC-1',null,'active'),
        ('MISMATCH',2,'active'),('FRESH',null,'active')) t(policy,link,bucket);
  `);
  const policies = async () => (await db.query("select policy_number from v_unlogged_carrier_book order by 1")).rows.map(r => r.policy_number);
  const expected = ["DEAD-1","DF-1","FRESH","MISMATCH","OC-1"];
  assert.deepEqual(await policies(), expected);
  await db.exec(fix);
  await db.exec(fix);
  assert.deepEqual(await policies(), expected);
  assert.deepEqual((await db.query("select deal_key,count(*)::int n from v_production_canonical group by 1 order by 1")).rows,
    [{deal_key:"import",n:5},{deal_key:"split",n:1}]);
  await db.exec("set role authenticated");
  assert.deepEqual(await policies(), []);
  await db.exec(`set test.writer='${writer}'`);
  assert.deepEqual(await policies(), expected);
  await db.exec("set role anon");
  await assert.rejects(policies(), /permission denied/);
  console.log("Workday policy matching, canonical reads, retry and viewer scopes passed.");
} finally {
  await db.close();
}
