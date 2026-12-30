import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const db = new PGlite();
const sql = name => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const id = n => "70400000-0000-4000-9000-" + String(n).padStart(12,"0");
const [writer,partner,outsider,carrier,deal] = [1,2,3,4,5].map(id);
await db.exec(`
  create role authenticated; create role anon; create role service_role;
  create schema auth;
  create function auth.uid() returns uuid language sql as $$select nullif(current_setting('fixture.agent',true),'')::uuid$$;
  create function api_is_full_reader() returns boolean language sql as $$select false$$;
  create function fn_carrier_visible_agent_ids() returns uuid[] language sql as $$select array[auth.uid()]$$;
  create function fn_carrier_status_label(text) returns text language sql as $$select initcap($1)$$;
  create table carrier_book_runs(run_at timestamptz,ok boolean,carrier text);
  create table carrier_book_policies(site_deal_id uuid,carrier text,policy_key text,underwriter text,status_bucket text,status_raw text,status_changed_on date,close_reason text,updated_at timestamptz);
  create table agents(id uuid primary key, display_name text);
  create table carriers(id uuid primary key, name text);
  create table deal_comp_splits(deal_id uuid primary key,posting_agent_id uuid,partner_agent_id uuid,posting_share_percent numeric,partner_posted_at timestamptz,used_partner_portal boolean default false);
  create table deals(id uuid primary key,agent_id uuid,carrier_id uuid,client_first_name text,client_last_name text,product_sold text,policy_number text,
    annual_premium numeric,posted_at timestamptz,created_at timestamptz,updated_at timestamptz,effective_date date,status text,source text,duplicate_of_deal_id uuid);
  create table v_carrier_dead_site_deals(deal_id uuid);
  create table v_agent_canonical_map(agent_id uuid,canonical_agent_id uuid);
  create table v_agentlink_book_scoped(deal_key text,agent_id uuid,agent_name text,client_name text,carrier text,product text,policy_number text,
    annual_premium numeric,posted_date date,effective_date date,status text,imported_at timestamptz,is_dead boolean,face_amount numeric);
  create table v_unlogged_carrier_book(row_key text,origin text,agent_id uuid,agent_name text,client_name text,carrier text,product text,policy_number text,
    annual_premium numeric,posted_date date,effective_date date,status text,synced_at timestamptz,counts_as_written boolean,status_bucket text);
  create table production_external_deals(id uuid,source text,external_ref text,agency_name text,agent_id uuid,agent_name text,carrier text,product text,
    policy_number text,monthly_premium numeric,annual_premium numeric,face_amount numeric,occurred_at timestamptz,posted_date date,status text,metadata jsonb,created_at timestamptz,updated_at timestamptz);
  create table truth_refresh_state(name text,dirty boolean,updated_at timestamptz);
  create function fn_carrier_pn_key(text) returns text language sql immutable as $$select nullif(lower(regexp_replace($1,'[^a-zA-Z0-9]','','g')),'')$$;
  create function fn_agent_is_roster_excluded(uuid) returns boolean language sql as $$select false$$;
  create function fn_book_agent_name_known(text) returns boolean language sql as $$select true$$;
  create function production_can_read_agent(uuid) returns boolean language sql as $$select $1=nullif(current_setting('fixture.agent',true),'')::uuid$$;
`);
const coverage = await sql("20261127050000_deal_coverage_review.sql");
await db.exec(coverage.slice(coverage.indexOf("create or replace function public.deal_coverage_name("),
  coverage.indexOf("create or replace function public.deal_coverage_phone(")));
await db.exec("revoke all on function deal_coverage_name(text,text) from public, anon, authenticated, service_role");
const comp = await sql("20261130204500_deal_comp_splits.sql");
await db.exec(comp.slice(comp.indexOf("create view public.v_deal_comp_split_credit"),comp.indexOf("revoke all on public.v_deal_comp_split_credit")));
if(process.env.SPLIT_CANONICAL_BASELINE){
  const base = await readFile(process.env.SPLIT_CANONICAL_BASELINE,"utf8");
  await db.exec("create view public.v_production_canonical with (security_invoker=true) as "+base);
} else {
  const canonical = comp.slice(comp.indexOf("create or replace view public.v_production_canonical"),comp.indexOf("create or replace function public.fn_stamp_contracted_at_from_deal"));
  await db.exec(canonical);
  const unlogged = await sql("20261130222500_count_unlogged_carrier_policies.sql");
  const start = unlogged.indexOf("do $migration$");
  const end = unlogged.indexOf("-- The detailed book");
  await db.exec(unlogged.slice(start,end).replace(/v_book text := .*?;/,"v_book text;")+"end; $migration$;");
}
await db.query("insert into agents values($1,'Writer'),($2,'Assistant'),($3,'Other')",[writer,partner,outsider]);
await db.query("insert into carriers values($1,'Ethos')",[carrier]);
await db.query("insert into deals values($1,$2,$3,'Fixture','One','Term','E-123',1000.01,now(),now(),now(),current_date,'submitted','apex_native',null)",[deal,writer,carrier]);
await db.query("insert into deal_comp_splits values($1,$2,$3,60,now())",[deal,writer,partner]);
await db.query("insert into v_agentlink_book_scoped values('book-42',$1,'Writer','Fixture One','Ethos','Term','E-123',1100.01,current_date,current_date,'active',now(),false,10000)",[writer]);
const statusBase = await sql("20261130225500_show_verified_book_policy_status.sql");
await db.exec(process.env.DASHBOARD_BASELINE_DIR ? await readFile(process.env.DASHBOARD_BASELINE_DIR + "/dashboard_deal_status.sql","utf8")
  : statusBase.slice(statusBase.indexOf("create or replace function public.dashboard_deal_status")));
const statuses = () => db.query("select dashboard_deal_status(current_date-1,current_date+2) as payload").then(result=>result.rows[0].payload.deals);
const read = async () => (await db.query("select row_key, origin, agent_id, annual_premium::float8 as ap from v_production_canonical order by row_key")).rows;
assert.equal((await read()).length,1,"baseline sync erased the assistant");
const migration = await sql("20261204042900_preserve_mirrored_split_ap.sql");
if (process.env.SPLIT_SCALE_TEST) {
  await db.exec("begin");
  await db.exec(`
    insert into v_agentlink_book_scoped
    select 'fixture-book-'||i,'${writer}','Writer','Synthetic '||i,'Ethos','Term','FX'||i,1200,current_date,current_date,'active',now(),false,50000
    from generate_series(1,3000) i;
    insert into deals
    select md5('sale'||i)::uuid,'${writer}','${carrier}','Synthetic',i::text,'Term','FX'||i,1200,now(),now(),now(),current_date,'active','apex_native',null
    from generate_series(1,60) i;
    insert into deal_comp_splits(deal_id,posting_agent_id,partner_agent_id,posting_share_percent)
    select md5('sale'||i)::uuid,'${writer}','${partner}',60 from generate_series(1,30) i;
    create index fixture_duplicate_ids on deals(duplicate_of_deal_id) where duplicate_of_deal_id is not null;
    analyze deals; analyze deal_comp_splits; analyze v_agentlink_book_scoped;`);
  const measure = async () => {
    const query = "select count(*)::int as rows,sum(annual_premium)::float8 as ap from v_production_canonical where posted_date=current_date";
    const result = (await db.query(query)).rows[0];
    const times = [];
    for (let run = 0; run < 3; run++) {
      const info = (await db.query("explain (analyze,format json) " + query)).rows[0]["QUERY PLAN"][0];
      times.push(info["Execution Time"]);
    }
    return { ...result, median_ms: times.sort((a,b)=>a-b)[1] };
  };
  const baseline = await measure();
  await db.exec(migration.replace(/^begin;/m,"").replace(/^commit;/m,""));
  const updated = await measure();
  assert.equal(updated.ap,baseline.ap);
  assert.equal(updated.rows,baseline.rows+31);
  console.log("Disposable 3,001 mirrors / 31 shared sales:",JSON.stringify({baseline,updated}));
  await db.exec("rollback");
}
await db.exec(migration); await db.exec(migration);
// The actual signed-in role hit this error even when the list had no matching splits.
await db.exec("set role authenticated");
await db.query("select set_config('fixture.agent',$1,false)",[writer]);
await assert.rejects(db.query("select * from v_posted_split_production"),
  { code: "42501", message: /permission denied for function deal_coverage_name/ });
await db.exec("reset role");
const readerRepair = await sql("20261204215500_restore_book_split_reader.sql");
await db.exec(readerRepair);
await db.exec(readerRepair);
await db.query("update deals set client_first_name='  FiXTure  ', client_last_name=' One ' where id=$1",[deal]);
await db.exec("set role authenticated");
const writerRows = (await db.query("select agent_id, annual_premium::float8 as ap from v_posted_split_production")).rows;
assert.deepEqual(writerRows, [{agent_id:writer, ap:660.01}]);
assert.equal((await db.query("select count(*)::integer as n from v_posted_split_production")).rows[0].n, 1);
assert.equal((await db.query("select has_function_privilege(current_user,'deal_coverage_name(text,text)','execute') as allowed")).rows[0].allowed, false);
await db.exec("reset role");
let rows = await read();
assert.deepEqual(rows.map(r=>[r.agent_id,r.ap]),[[writer,660.01],[partner,440]]);
await db.query("update v_agentlink_book_scoped set agent_id=$1, policy_number='E123'",[partner]);
assert.deepEqual((await read()).map(r=>r.ap),[660.01,440]);
await db.exec("update deal_comp_splits set posting_share_percent=null");
assert.deepEqual((await read()).map(r=>r.ap),[1100.01,null]);
await db.query("insert into v_agentlink_book_scoped select 'other-book',$1,'Other','Another Insured','Other Carrier',product,policy_number,annual_premium,posted_date,effective_date,status,imported_at,is_dead,face_amount from v_agentlink_book_scoped",[outsider]);
assert.equal((await read()).length,3);
await db.query("select set_config('fixture.agent',$1,false)",[partner]);
await db.exec("insert into carrier_book_policies values(null,'Ethos','e123','Fixture','active','sensitive text',current_date,'sensitive text',now())");
let status = (await statuses())[0];
assert.equal(status.bucket,"active"); assert.equal(status.client,null); assert.equal(status.policy_number,null); assert.equal(status.close_reason,null); assert.equal(status.status_raw,null);
await db.exec("update carrier_book_policies set status_bucket='lapsed'");
await db.exec("update v_agentlink_book_scoped set is_dead=true where deal_key='book-42'");
assert.deepEqual((await read()).map(r=>r.row_key),["other-book"]);
status = (await statuses())[0]; assert.equal(status.bucket,"lapsed"); assert.equal(status.counted,false);
await db.exec("delete from v_agentlink_book_scoped where deal_key='book-42'");
assert.equal((await read()).length,3);
await db.exec("grant select on v_posted_split_production to authenticated; set role authenticated;");
await db.query("select set_config('fixture.agent',$1,false)",[partner]);
const only = (await db.query("select agent_id,client_name,policy_number,annual_premium from v_posted_split_production")).rows;
assert.deepEqual(only,[{agent_id:partner,client_name:null,policy_number:null,annual_premium:null}]);
await db.query("select set_config('fixture.agent',$1,false)",[outsider]);
assert.equal((await db.query("select * from v_posted_split_production")).rows.length,0);
await db.close();
console.log("Verified mirrored split on both portals, authoritative AP revision, rounding, pending, dead mirror, unrelated carrier, no mirror and scoped private fields.");
