import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const db = new PGlite();
const sql = name => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const id = n => "30601000-0000-4000-9000-" + String(n).padStart(12, "0");
const [owner, writer, partner, outsider] = [1, 2, 3, 4].map(id);
const [shared, other] = [5, 6].map(id);
await db.exec(`
  create role authenticated; create role anon;
  create schema auth;
  create function auth.uid() returns uuid language sql as $$select current_setting('fixture.user')::uuid$$;
  create function apex_is_admin() returns boolean language sql as $$select auth.uid()='${owner}'::uuid$$;
  create function fn_user_is_suspended(uuid) returns boolean language sql as $$select false$$;
  create function fn_user_login_blocked(uuid) returns boolean language sql as $$select false$$;
  create function fn_agent_is_roster_excluded(uuid) returns boolean language sql as $$select false$$;
  create function fn_agent_contract_pct(uuid) returns table(pct numeric,provenance text) language sql as $$select 70::numeric,'verified'::text$$;
  create function fn_hierarchy_first_hops(roots uuid[]) returns table(member uuid, first_hop uuid,depth int,parent_candidates int)
    language sql as $$select v.id,v.id,1,1 from (values ('${writer}'::uuid),('${partner}'::uuid)) v(id) where '${owner}'=any(roots)$$;
  create function fn_pace_projection(numeric,numeric,int,int,int) returns numeric language sql as $$select null::numeric$$;
  create table agents(id uuid,user_id uuid,display_name text,canonical_agent_id uuid,is_deactivated boolean,status text default 'active');
  create function fn_agent_is_placeholder(uuid) returns boolean language sql as $$select false$$;
  create table profiles(id uuid,full_name text);
  create table v_agent_canonical_map(agent_id uuid,canonical_agent_id uuid);
  create table deals(id uuid, posted_at timestamptz);
  create table mv_production_comp_truth(row_key text primary key,origin text,raw_agent_id uuid,agent_id uuid,agent_name text,annual_premium numeric,
    posted_date date default (now() at time zone 'America/Phoenix')::date,synced_at timestamptz,policy_number text default 'REUSED-12',
    carrier text default 'Example',client_name text,effective_date date,agency text default 'APEX Financial');
  create view v_production_canonical as select * from mv_production_comp_truth;`);
for (const agent of [owner,writer,partner,outsider]) await db.query("insert into agents(id,user_id,display_name) values($1,$1,$2)",[agent,"Agent " + agent.slice(-1)]);
await db.query("insert into deals values($1,now()),($2,now())",[shared,other]);
await db.query("insert into mv_production_comp_truth(row_key,origin,agent_id,agent_name,annual_premium) values($1,'apex_native',$3,'Writer',1000.01),('shared-deal:'||$1,'shared_deal',$4,'Assistant',null),($2,'apex_native',$3,'Writer',500.00)",[shared,other,writer,partner]);
const base = await sql("20260907190000_hierarchy_no_cycle_unlinked_producers.sql");
const before = base.slice(base.indexOf("CREATE OR REPLACE FUNCTION public.scoped_production_scoreboard_uncached"));
await db.exec(before.replace("public.scoped_production_scoreboard_uncached(", "public.scoped_production_scoreboard_before_outcomes("));
const wrapper = await sql("20261130235500_production_leaderboard_open_roster.sql");
await db.exec(wrapper.slice(wrapper.indexOf("create or replace function public.scoped_production_scoreboard_uncached")));
const projection = await sql("20261125130000_projection_runrate_inp_single_source.sql");
await db.exec(projection.slice(projection.indexOf("CREATE OR REPLACE FUNCTION public.scoped_production_projection_uncached"),projection.indexOf("revoke all on function public.scoped_production_projection_uncached")));
if (process.env.DASHBOARD_BASELINE_DIR) {
  for (const name of ["scoped_production_scoreboard_before_outcomes","scoped_production_scoreboard_uncached","scoped_production_projection_uncached"]) {
    await db.exec(await readFile(process.env.DASHBOARD_BASELINE_DIR + "/" + name + ".sql","utf8"));
  }
}
const get = async (who, name) => {
  await db.query("select set_config('fixture.user',$1,false)",[who]);
  const args = name.includes("scoreboard") ? "(null,null)" : "()";
  return (await db.query("select public."+name+args+" as data")).rows[0].data;
};
const board = who => get(who,"scoped_production_scoreboard_uncached");
const project = who => get(who,"scoped_production_projection_uncached");
assert.equal((await board(owner)).imo.policies,3,"reproduce two producer credits counted as separate policies");
await db.exec(await sql("20261204043000_dashboard_assisted_policies.sql"));
await db.exec(await sql("20261204043000_dashboard_assisted_policies.sql"));
let view = await board(owner);
assert.equal(view.imo.policies,2); assert.equal(view.direct_team.policies,2); assert.equal(view.downline_only.policies,2);
assert.equal(view.imo.ap,1500.01); assert.equal(view.personal.ap,0);
assert.equal((await project(owner)).imo.policies,2);
let assist = (await board(partner)).personal;
assert.deepEqual(assist,{policies:1,ap:0,assists:1,pending_assists:1});
assert.equal((await board(outsider)).team.policies,0);
await db.query("update mv_production_comp_truth set annual_premium=case origin when 'shared_deal' then 400.00 else 600.01 end where row_key=$1 or row_key='shared-deal:'||$1",[shared]);
assert.equal((await board(writer)).personal.ap,1100.01);
assert.deepEqual((await board(partner)).personal,{policies:1,ap:400,assists:1,pending_assists:0});
view = await board(owner); assert.equal(view.team.ap,1500.01); assert.equal(view.team.policies,2);
assert.equal((await project(owner)).team.policies,2);
await db.close();
console.log("Verified owner, writer, assistant and outsider dashboard scopes, exact cents, pending AP, unique team/direct/downline/IMO/projection counts, and a separate policy with the same number.");
