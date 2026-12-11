import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Synthetic production stays in this disposable database. Exercise the real
// admission RPCs and existing RLS policies without manufacturing course passes.
export async function verifyProducerCourseExemption({db,id,value,migration,watch,salesPasses}) {
  await db.exec("reset role");
  await db.exec(`
    create or replace function auth.uid() returns uuid language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
    $$;
    create table public.producer_course_live_fixture (
      agent_id uuid, posted_date date, effective_date date, origin text,
      annual_premium numeric, status text, row_key text
    );
    create view public.v_production_canonical as select * from public.producer_course_live_fixture;
    create table public.mat_production_unified (like public.producer_course_live_fixture);
    create index producer_course_unified_agent_date on public.mat_production_unified(agent_id,posted_date);
  `);
  await db.exec("create function public.is_sam() returns boolean language sql stable as $$select auth.uid()='"+id(30)+"'::uuid$$");
  for (let n=30;n<=48;n++) await db.query("insert into auth.users(id) values($1)",[id(n)]);
  await db.query("insert into user_roles values($1,'admin')",[id(30)]);
  for (const n of [31,32,33,34,35,36,37,38,40,41,42,43,44,45,46,47,48]) {
    await db.query("insert into agents(id,user_id,has_production_access) values($1,$1,$2)",[id(n),n!==38]);
  }
  await db.query("update agents set first_deal_at='2023-01-01' where id=any($1::uuid[])",[[31,40,41,42,43,44,45,46].map(id)]);
  await db.query("insert into agents(id,canonical_agent_id,first_deal_at,status) values($1,$2,'2022-01-01','inactive')",[id(320),id(32)]);
  await db.query("insert into agents(id,user_id,has_production_access) values($1,$2,true)",[id(450),id(45)]);
  await db.query("update agents set is_inactive=true where id=$1",[id(42)]);
  await db.query("update agents set is_deactivated=true where id=$1",[id(43)]);
  await db.query("update agents set status='terminated' where id=$1",[id(44)]);
  await db.query("update agents set first_deal_at=now()+interval '3 days' where id=$1",[id(36)]);
  await db.query(`insert into producer_course_live_fixture(agent_id,posted_date,origin,annual_premium,status,row_key)
    values($1,current_date-1,'apex_native',1200,'submitted','current-sale'),
      ($2,current_date+3,'apex_native',1200,'submitted','future-sale'),
      ($3,current_date-1,'apex_native',1200,'submitted','not-approved'),
      ($4,current_date-1,'apex_native',1200,'submitted','someone-else')`,[id(33),id(36),id(38),id(470)]);
  await db.query(`insert into mat_production_unified(agent_id,posted_date,origin,annual_premium,status,row_key)
    values($1,'2023-01-01','agentcloud_producer',1200,'issued','historical-unified-only'),
      ($2,current_date+3,'agentcloud_producer',1200,'issued','future-unified'),
      ($3,'2023-01-01','external_daily_gap',5000,'submitted','aggregate-only')`,[id(34),id(36),id(37)]);
  await db.exec("create or replace function public.fn_user_login_blocked(uuid) returns boolean language sql as $$select $1 in ('"+id(5)+"'::uuid,'"+id(40)+"'::uuid)$$");
  await db.exec("create or replace function public.fn_user_is_suspended(uuid) returns boolean language sql as $$select $1='"+id(41)+"'::uuid$$");
  await db.exec("create or replace function public.fn_agent_is_suspended(uuid) returns boolean language sql as $$select $1='"+id(46)+"'::uuid$$");

  await db.exec(migration("20261204142000_verified_owner_home_admission.sql"));
  const oid=await value("select 'public.galaxy_workspace_admitted()'::regprocedure::oid");
  const policyOid=await value("select oid from pg_policy where polname='team_workspace_admission' and polrelid='public.workspace_private'::regclass");
  const rollout=migration("20261204142500_existing_producer_course_exemption.sql");
  await db.exec(rollout);
  await db.exec(rollout);
  assert.equal(await value("select 'public.galaxy_workspace_admitted()'::regprocedure::oid"),oid);
  assert.equal(await value("select oid from pg_policy where polname='team_workspace_admission' and polrelid='public.workspace_private'::regclass"),policyOid);

  async function signIn(n) {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims','{}',false)",[n===null?"":id(n)]);
    await db.exec("set role authenticated");
  }
  async function owner(sql,args=[]) {
    await db.exec("reset role");
    try { return await db.query(sql,args); } finally { await db.exec("set role authenticated"); }
  }
  const status=()=>value("select public.galaxy_orientation_status()");
  const admitted=()=>value("select public.galaxy_workspace_admitted()");
  const route=async path=>{
    await db.query("select set_config('request.path',$1,false)",[path]);
    return db.exec("select public.galaxy_require_workspace()");
  };
  const receipts=async n=>{
    const {rows}=await owner(`select
      (select count(*)::int from galaxy_operations.orientation_progress where user_id=$1) as films,
      (select count(*)::int from galaxy_operations.free_sales_progress where user_id=$1) as lessons`,[id(n)]);
    return rows[0];
  };

  for (const n of [30,31,32,33,34]) {
    await signIn(n);
    const state=await status();
    assert.equal(await admitted(),true,"Owner or prior producer "+n+" is admitted");
    assert.equal(state.admitted,true);
    assert.equal(state.film,null,"An exempt account must never receive a required film");
    assert.equal(state.orientation_complete,false,"An exemption is not fabricated playback");
    assert.equal(state.sales_complete,false,"An exemption is not a fabricated quiz pass");
    assert.equal(state.sales_passed_count,0);
    assert.deepEqual(await receipts(n),{films:0,lessons:0});
    await route("/deals");
    assert.equal(await value("select count(*)::int from public.workspace_private"),1);
    assert.ok(await value("select count(*)::int from storage.objects")>0);
    assert.equal(await value("select count(*)::int from realtime.messages"),1);
  }

  for (const n of [35,36,37,47,48]) {
    await signIn(n);
    assert.equal(await admitted(),false,"No prior sale for account "+n);
    assert.equal((await status()).film,"licensed-handoff");
    await assert.rejects(()=>route("/deals"),/Complete your required courses/);
    assert.equal(await value("select count(*)::int from public.workspace_private"),0);
    assert.equal(await value("select count(*)::int from storage.objects"),0);
    assert.equal(await value("select count(*)::int from realtime.messages"),0);
  }

  // New agents still use the saved playback and quiz path, once per login identity.
  await signIn(35);
  await watch("licensed-handoff",56);
  await signIn(35);
  assert.equal((await status()).film,"field-guide");
  await watch("field-guide",139);
  assert.equal(await admitted(),false);
  await salesPasses(35,5);
  assert.equal(await admitted(),false);
  await salesPasses(35);
  assert.equal(await admitted(),true);
  assert.equal((await status()).orientation_complete,true);
  assert.equal((await status()).sales_complete,true);
  const completedReceipts=await receipts(35);
  await signIn(35);
  assert.equal((await status()).film,null);
  assert.equal(await admitted(),true);
  assert.deepEqual(await receipts(35),completedReceipts);
  await route("/deals");

  // A real sale changes admission immediately, without replacing saved progress.
  await signIn(48);
  await owner("insert into producer_course_live_fixture(agent_id,posted_date,origin,annual_premium,status,row_key) values($1,current_date-1,'apex_native',1200,'submitted','newly-recorded-sale')",[id(48)]);
  assert.equal(await admitted(),true);
  assert.equal((await status()).film,null);
  assert.deepEqual(await receipts(48),{films:0,lessons:0});

  // Sales exempt the course only. They never create membership or restore a disabled identity.
  for (const n of [38,39,40,41,42,43,44,45,46,49,null]) {
    await signIn(n);
    assert.equal(await admitted(),false,"Ineligible account "+n+" remains denied");
    assert.equal((await status()).admitted,false);
    assert.equal(await value("select count(*)::int from public.workspace_private"),0);
    await assert.rejects(()=>route("/deals"),/Complete your required courses/);
  }
  await signIn(31);
  await owner("update agents set is_inactive=true where id=$1",[id(31)]);
  assert.equal(await admitted(),false);
  await owner("update agents set is_inactive=false where id=$1",[id(31)]);
  assert.equal(await admitted(),true);
  await owner("delete from user_roles where user_id=$1",[id(30)]);
  await signIn(30);
  assert.equal(await admitted(),false);
  await owner("insert into user_roles values($1,'admin')",[id(30)]);
  assert.equal(await admitted(),true);
  await owner("create or replace function public.fn_user_login_blocked(uuid) returns boolean language sql as $$select $1 in ('"+id(30)+"'::uuid,'"+id(40)+"'::uuid)$$");
  assert.equal(await admitted(),false);

  await signIn(34);
  await assert.rejects(()=>value("select galaxy_operations.orientation_has_recorded_sale($1)",[id(34)]),/permission denied/);
  const crossIdentity=await owner("select galaxy_operations.orientation_has_recorded_sale($1) as allowed",[id(31)]);
  assert.equal(crossIdentity.rows[0].allowed,false);
  await db.exec("reset role; set role service_role");
  assert.equal(await value("select public.galaxy_worker_workspace_admitted($1)",[id(34)]),true);
  assert.equal(await value("select public.galaxy_worker_workspace_admitted($1)",[id(36)]),false);
  await db.exec("reset role; set role anon");
  await assert.rejects(()=>status(),/permission denied/);
  await assert.rejects(()=>admitted(),/permission denied/);
  console.log("Verified owner and lifetime-producer course exemptions, merged history, live and unified imports, new-agent completion and resumption, disabled-account denial, unchanged receipts, REST/Storage/Realtime/worker admission and migration replay.");
}

// The final policy moves training and verified licensing to Leads. The earlier
// fixture above remains a regression test for the historical migration order.
export async function verifyLeadTrainingAccess({db,id,value,migration,salesPasses}) {
  function sourceFunction(file,name) {
    const source=migration(file);
    const start=source.search(new RegExp("create (?:or replace )?function public\\."+name+"\\(","i"));
    assert.ok(start>=0,"Missing production function "+name);
    const rest=source.slice(start);
    const delimiter=rest.match(/\$[a-zA-Z_]*\$/)?.[0];
    assert.ok(delimiter);
    return rest.slice(0,rest.indexOf(delimiter,rest.indexOf(delimiter)+delimiter.length)+delimiter.length+1);
  }
  await db.exec("reset role");
  await db.exec(`
    alter table public.agents add column nipr_number text, add column nipr_verified boolean default false,
      add column nipr_verified_at timestamptz, add column license_expires_at timestamptz,
      add column source_application_id uuid, add column license_number text,
      add column license_states text[], add column licensed_at timestamptz,
      add column contracting_contact_name text, add column eo_policy_number text,
      add column eo_expires_at date, add column eo_certificate_url text,
      add column eft_ready boolean, add column created_at timestamptz default now(),
      add column invited_by_manager_id uuid, add column manager_id uuid;
    alter table public.applications add column nipr_number text, add column nipr_verified boolean default false,
      add column nipr_verified_at timestamptz;
    create table public.notification_log(notification_type text,status text,metadata jsonb,created_at timestamptz);
    create table public.contracting_ethos_approvals(agent_id uuid,evidence_mode text default 'verified',
      npn_verified_at timestamptz,npn_verified_source text,npn_verified_by uuid,
      license_verified_at timestamptz,license_evidence_ref text,license_verified_by uuid);
    create type public.license_status as enum ('licensed','unlicensed','pending');
    create domain public.app_role as text check(value in ('admin','manager','agent','va_manager','va','recruiter'));
    create table public.profiles(user_id uuid,email text,created_at timestamptz default now());
    create table public.contracting_intakes(agent_id uuid,email text,npn text);
    create table public.audit_log(action text,actor_role text,actor_user_id uuid,
      entity_type text,entity_id text,before_data jsonb,after_data jsonb);
  `);
  const ownerSql=migration("20260831050000_owner_only_money_views.sql");
  const ownerGrant="grant execute on function public.is_owner() to authenticated, service_role;";
  await db.exec(ownerSql.slice(ownerSql.indexOf("create or replace function public.is_owner()"),ownerSql.indexOf(ownerGrant)+ownerGrant.length));
  // Use the production self-service reader/writer, not a substitute function.
  // Its SECURITY DEFINER update path must obey the same expiry boundary.
  await db.exec(migration("20260902190000_agent_self_profile_rpc.sql"));
  await db.exec(sourceFunction("20260812140000_apex_contracting_intake.sql","fn_normalize_contracting_npn"));
  // A domain keeps the pre-existing text-role fixture compatible with the exact
  // production has_role predicate and catalog-captured policy expressions.
  await db.exec(sourceFunction("20260110020505_c77cf6c5-2796-4b4b-ae09-876e386c3fbc.sql","has_role"));
  await db.exec(migration("20260317032216_59c5ecff-1866-44f2-82b5-341082e6c03f.sql"));
  const leadTables=["lead_bundles","lead_bundle_items","lead_bundle_grants","lead_bundle_events","lead_item_recordings"];
  for (const table of leadTables) {
    await db.exec(`create table public.${table}(id integer primary key,fixture text);
      insert into public.${table} values(1,'assigned lead fixture');
      alter table public.${table} enable row level security;
      grant select on public.${table} to authenticated;
      create policy existing_lead_fixture_read on public.${table} for select to authenticated using(true);`);
  }
  await db.exec("create or replace function public.is_sam() returns boolean language sql stable security definer set search_path='' as $$select auth.uid()='"+id(60)+"'::uuid$$");
  await db.exec("create function public.can_view_sold_calls() returns boolean language sql stable security definer set search_path='' as $$select auth.uid() in ('"+id(60)+"'::uuid,'"+id(91)+"'::uuid)$$");
  await db.exec("create or replace function public.fn_user_login_blocked(uuid) returns boolean language sql as $$select $1='"+id(75)+"'::uuid$$");
  await db.exec("create or replace function public.fn_user_is_suspended(uuid) returns boolean language sql as $$select $1='"+id(76)+"'::uuid$$");
  for (let n=60;n<=91;n++) {
    await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",[id(n),`agent-${n}@example.invalid`]);
    if (![60,81,91].includes(n)) await db.query(
      "insert into agents(id,user_id,has_production_access) values($1,$1,$2)",[id(n),n!==78]);
  }
  for (const n of [93,94]) {
    await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",[id(n),`agent-${n}@example.invalid`]);
    await db.query("insert into agents(id,user_id,has_production_access,first_deal_at) values($1,$1,true,'2023-01-01')",[id(n)]);
  }
  await db.query("insert into user_roles values($1,'admin'),($2,'manager')",[id(60),id(91)]);
  await db.query("update agents set first_deal_at='2023-01-01' where id=any($1::uuid[])",
    [[65,66,67,68,69,70,71,72,73,74,75,76,77,79,80,82,83,84,85,86,87,88,89,90].map(id)]);
  await db.query("update agents set is_deactivated=true where id=$1",[id(77)]);
  await db.query("update agents set is_inactive=true where id=$1",[id(79)]);
  await db.query("insert into agents(id,user_id,has_production_access) values($1,$2,true)",[id(800),id(80)]);

  async function signIn(n) {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims','{}',false)",[n===null?"":id(n)]);
    await db.exec("set role authenticated");
  }
  async function owner(sql,args=[]) {
    await db.exec("reset role");
    try { return await db.query(sql,args); } finally { await db.exec("set role authenticated"); }
  }
  const npn=n=>String(100000+n);
  async function registry(n,{future=false,mismatch=false,wrongTime=false,missingExpiry=false}={}) {
    await owner(`update agents set nipr_number=$2,nipr_verified=true,nipr_verified_at=now()-interval '1 day',
      license_expires_at=case when $4 then null else now()+interval '1 year' end,source_application_id=$3 where id=$1`,
    [id(n),npn(n),id(6000+n),missingExpiry]);
    await owner(`insert into applications(id,email,license_status,nipr_number,nipr_verified,nipr_verified_at,created_at)
      values($1,$2,'licensed',$3,true,case when $4 then now()+interval '1 day' else now()-interval '1 day' end,now())`,
    [id(6000+n),`agent-${n}@example.invalid`,mismatch?npn(n+1000):npn(n),future]);
    await owner(`insert into notification_log(notification_type,status,metadata,created_at)
      select 'recruit_license_verification','verified',jsonb_build_object('application_id',a.id,'npn',a.nipr_number,
        'source','registry','verified_by',$3::uuid),a.nipr_verified_at+case when $2 then interval '1 second' else interval '0 seconds' end
      from applications a where a.id=$1`,[id(6000+n),wrongTime,id(60)]);
  }
  async function staff(n,{mode="verified",future=false,alias=false}={}) {
    await owner(`update agents set nipr_number=$2,nipr_verified=true,nipr_verified_at=now()-interval '1 day',
      license_expires_at=now()+interval '1 year' where id=$1`,[id(n),npn(n)]);
    const evidenceAgent=alias?id(n*10):id(n);
    if (alias) await owner("insert into agents(id,canonical_agent_id,nipr_number,nipr_verified,status) values($1,$2,$3,true,'inactive')",
      [evidenceAgent,id(n),npn(n)]);
    await owner(`insert into contracting_ethos_approvals(agent_id,evidence_mode,npn_verified_at,npn_verified_source,
      npn_verified_by,license_verified_at,license_evidence_ref,license_verified_by)
      values($1,$2,now()-interval '1 day','official-registry-fixture',$3,
        case when $4 then now()+interval '1 day' else now()-interval '1 day' end,'verified-license-fixture',$3)`,
    [evidenceAgent,mode,id(60),future]);
  }
  for (const n of [62,64,67,75,76,77,78,79,80,83,84,85]) await registry(n);
  await registry(70,{future:true});
  await registry(71,{mismatch:true});
  await registry(72,{missingExpiry:true});
  await registry(82,{wrongTime:true});
  await registry(94);
  for (const n of [66,87,88,89]) await staff(n);
  await staff(69,{mode:"attested"});
  await staff(73,{future:true});
  await staff(74,{alias:true});
  await staff(86,{future:true});
  await staff(90,{alias:true});
  const expireYesterday = () => owner(`update agents set license_expires_at =
    (((now() at time zone 'America/Phoenix')::date - 1)::timestamp at time zone 'UTC')
    where id=$1`,[id(67)]);
  await expireYesterday();
  await owner("update agents set nipr_number=$2,nipr_verified=true,nipr_verified_at=now()-interval '1 day',license_expires_at=now()+interval '1 year' where id=$1",[id(68),npn(68)]);
  await owner("update agents set source_application_id=$2 where id=$1",[id(83),id(6000+62)]);
  await owner("update agents set nipr_number=null where id=$1",[id(84)]);
  await owner("update agents set license_status='unlicensed' where id=$1",[id(85)]);
  await owner("update contracting_ethos_approvals set npn_verified_at=now()+interval '1 day' where agent_id=$1",[id(87)]);
  await owner("update contracting_ethos_approvals set license_verified_by=null where agent_id=$1",[id(88)]);
  await owner("update contracting_ethos_approvals set npn_verified_source=' ' where agent_id=$1",[id(89)]);
  await owner("update agents set nipr_number=$2 where id=$1",[id(900),npn(190)]);
  // Copying another person's application link and public NPN is not ownership
  // of their registry receipt. The authenticated, confirmed email must match.
  await owner(`update agents set source_application_id=$2,nipr_number=$3,nipr_verified=true,
    nipr_verified_at=now()-interval '1 day',license_expires_at=now()+interval '1 year' where id=$1`,
  [id(93),id(6062),npn(62)]);
  // The real registry writer records application evidence without updating the
  // agent mirror. Its trusted receipt must work while that mirror is still false.
  await owner("update agents set nipr_verified=false,nipr_verified_at=null where id=$1",[id(94)]);

  // Reproduce the historical bypass through the exposed RPC before the guard:
  // an expired producer can erase the date while retaining verified evidence.
  await signIn(67);
  const originalProfile=await value("select public.update_my_agent_profile($1::jsonb)",[{license_expires_at:null}]);
  assert.equal(originalProfile.license_expires_at,null);
  assert.equal(originalProfile.nipr_verified,true);
  await expireYesterday();

  const migrationSql=migration("20261204145000_lead_training_access.sql");
  await db.exec("reset role");
  const workspaceOid=await value("select 'public.galaxy_workspace_admitted()'::regprocedure::oid");
  const profileOid=await value("select 'public.update_my_agent_profile(jsonb,uuid)'::regprocedure::oid");
  await db.exec(migrationSql);
  await db.exec(migrationSql);
  assert.equal(await value("select 'public.galaxy_workspace_admitted()'::regprocedure::oid"),workspaceOid);
  assert.equal(await value("select 'public.update_my_agent_profile(jsonb,uuid)'::regprocedure::oid"),profileOid);
  const access=()=>value("select public.galaxy_lead_access()");
  const admitted=()=>value("select public.galaxy_workspace_admitted()");
  const route=async path=>{
    await db.query("select set_config('request.path',$1,false)",[path]);
    return db.exec("select public.galaxy_require_workspace()");
  };
  const privateRows=async expected=>{
    for (const table of leadTables) assert.equal(await value("select count(*)::int from public."+table),expected,table);
  };

  await signIn(60);
  const ownerAccess=await access();
  assert.equal(ownerAccess.allowed,true);
  assert.equal(ownerAccess.license_required,false);
  assert.equal(ownerAccess.course_required,false);
  assert.equal(ownerAccess.course_complete,false);
  await privateRows(1);

  for (const n of [61,62,63,64,65,66,67,68,69,70,71,72,73,74,82,83,84,85,86,87,88,89,90,93,94]) {
    await signIn(n);
    assert.equal(await admitted(),true,"Eligible login must not require videos, course, or license: "+n);
    assert.equal((await access()).workspace_eligible,true);
    assert.equal(await value("select count(*)::int from public.workspace_private"),1);
    assert.ok(await value("select count(*)::int from storage.objects")>0);
    for (const path of ["/agents","/profiles","/rpc/galaxy_orientation_status","/rpc/galaxy_free_sales_course","/rpc/galaxy_lead_access"]) await route(path);
  }
  await signIn(61);
  assert.equal((await access()).license_verified,false);
  assert.equal((await access()).license_required,true);
  assert.equal((await access()).course_required,true);
  assert.equal((await access()).allowed,false);
  for (const path of ["/rpc/my_lead_bundles","/rpc/my_lead_detail","/rpc/my_lead_reveal_phone","/rpc/my_lead_to_pipeline",
    "/rpc/my_lead_source_history","/rpc/my_lead_call_evidence","/rpc/my_lead_schedule_outcome","/rpc/my_lead_dial_tap",
    "/rpc/lead_bundle_item_set","/rpc/lead_bundle_item_log","/rpc/lead_bundle_followup_set","/rpc/lead_item_add_recording",
    "/rpc/lead_item_recordings_list","/rpc/lead_pool_counts","/rpc/lead_call_evidence_audit",...leadTables.map(t=>"/"+t)]) {
    await assert.rejects(()=>route(path),/license|training|course|leads/i,path);
  }
  await privateRows(0);

  await signIn(62);
  assert.equal((await access()).license_verified,true);
  assert.equal((await access()).course_complete,false);
  assert.equal((await access()).allowed,false);
  await privateRows(0);
  await salesPasses(62,5);
  assert.equal((await access()).course_passed_count,5);
  assert.equal((await access()).allowed,false);
  await salesPasses(62);
  assert.equal((await access()).allowed,true);
  assert.equal((await access()).course_passed_count,6);
  assert.equal((await value("select public.galaxy_orientation_status()")).orientation_complete,false,
    "Leads unlock from the sales course and verified license, without an intro-video login requirement");
  await route("/rpc/my_lead_bundles");
  await privateRows(1);
  await signIn(62);
  assert.equal((await access()).allowed,true,"Course completion persists across login");

  await signIn(63);
  await salesPasses(63);
  assert.equal((await access()).course_complete,true);
  assert.equal((await access()).license_verified,false);
  assert.equal((await access()).allowed,false,"Course alone never substitutes for license verification");
  await privateRows(0);
  await signIn(64);
  await salesPasses(64);
  assert.equal((await access()).allowed,true);
  await privateRows(1);

  await signIn(65);
  assert.equal((await access()).has_recorded_sale,true);
  assert.equal((await access()).course_required,false);
  assert.equal((await access()).allowed,false,"A past sale does not verify a current license");
  for (const n of [66,72,74,94]) {
    await signIn(n);
    const state=await access();
    assert.equal(state.license_verified,true,"Trusted current evidence for producer "+n);
    assert.equal(state.course_complete,false);
    assert.equal(state.course_required,false);
    assert.equal(state.allowed,true);
    await privateRows(1);
  }
  for (const n of [67,68,69,70,71,73,82,83,84,85,86,87,88,89,90,93]) {
    await signIn(n);
    assert.equal((await access()).license_verified,false,"Insufficient/expired/mismatched evidence for "+n);
    assert.equal((await access()).allowed,false);
    await privateRows(0);
  }
  await signIn(66);
  await owner("update agents set nipr_verified=false where id=$1",[id(66)]);
  assert.equal((await access()).allowed,false,"Changing identity/verification invalidates stale license proof");
  await owner("update agents set nipr_verified=true where id=$1",[id(66)]);
  assert.equal((await access()).allowed,true);

  for (const n of [75,76,77,78,79,80,81,92,null]) {
    await signIn(n);
    assert.equal(await admitted(),false,"Account and membership controls still gate login: "+n);
    assert.equal((await access()).allowed,false);
    assert.equal(await value("select public.galaxy_leads_admitted()"),false);
    await privateRows(0);
  }
  await signIn(91);
  assert.equal(await admitted(),true);
  assert.equal((await access()).allowed,false,"Lead operator privilege is not personal license proof");
  await route("/rpc/lead_pool_counts");
  await route("/rpc/lead_bundle_items_manage");
  await assert.rejects(()=>route("/rpc/my_lead_bundles"),/license|training|course|leads/i);
  await privateRows(1); // Existing staff lead administration remains available.

  // Use the catalog-captured production policies, including permissive own-row
  // UPDATE and the restrictive agents_update_scoped rule. Keep NPN itself outside
  // SELECT permissions, just as the production column lockdown does.
  await db.exec("reset role");
  await db.exec(`grant usage on schema auth to authenticated;
    grant select(id,user_id,first_deal_at,display_name,license_expires_at,nipr_verified,nipr_verified_at),insert,update on public.agents to authenticated;
    grant select on public.user_roles to authenticated;`);
  await db.exec(readFileSync(new URL("../../fixtures/personal-task-agents-policies.sql",import.meta.url),"utf8"));
  await signIn(61);
  assert.equal((await access()).has_recorded_sale,false);
  await db.query("update agents set display_name='A real profile update' where id=$1",[id(61)]);
  assert.equal(await value("select display_name from agents where id=$1",[id(61)]),"A real profile update");
  const refusesFakeSale=async write=>assert.rejects(write,error=>{
    assert.equal(error.code,"42501");
    assert.match(error.message,/first|sale|history|owner|server|milestone/i);
    assert.doesNotMatch(error.message,/permission denied for (table|schema)/i);
    return true;
  });
  await refusesFakeSale(()=>db.query("update agents set first_deal_at=now() where id=$1",[id(61)]));
  await refusesFakeSale(()=>db.query("insert into agents(id,user_id,first_deal_at) values($1,$2,now())",[id(619),id(61)]));
  assert.equal((await access()).has_recorded_sale,false);
  assert.equal((await access()).course_required,true);
  await owner("update agents set first_deal_at='2023-01-01' where id=$1",[id(61)]);
  assert.equal((await access()).has_recorded_sale,true,"A genuine server-recorded milestone still grants the course exemption");
  assert.equal((await access()).course_required,false);
  assert.equal((await access()).allowed,false,"A server-recorded sale still does not waive license verification");
  await refusesFakeSale(()=>db.query("update agents set first_deal_at=null where id=$1",[id(61)]));
  await refusesFakeSale(()=>db.query("update agents set first_deal_at='2022-01-01' where id=$1",[id(61)]));
  await db.query("update agents set first_deal_at=first_deal_at where id=$1",[id(61)]);
  assert.equal((await access()).has_recorded_sale,true);
  await signIn(60);
  await db.query("insert into agents(id,user_id,first_deal_at) values($1,$2,'2023-01-01')",[id(60600),id(60)]);
  await db.query("update agents set first_deal_at='2022-01-01' where id=$1",[id(60600)]);
  assert.ok(await value("select first_deal_at from agents where id=$1",[id(60600)]),"The verified owner retains direct historical correction access");

  // A prior contracting receipt belongs to the verified identity at review time.
  // The real self-profile RPC clears its mirror when the user changes NPN; the
  // user's otherwise-permitted direct UPDATE must not promote it again.
  await signIn(66);
  assert.equal((await access()).allowed,true);
  const changedNpn=await value("select public.update_my_agent_profile($1::jsonb)",[{nipr_number:"7654366"}]);
  assert.equal(changedNpn.nipr_verified,false);
  assert.equal(changedNpn.nipr_verified_at,null);
  assert.equal((await access()).allowed,false);
  assert.equal(await value("select has_column_privilege('authenticated','public.agents','nipr_verified','UPDATE')"),true);
  assert.equal(await value("select has_column_privilege('authenticated','public.agents','nipr_number','SELECT')"),false);
  const refusesVerificationForgery=async write=>assert.rejects(write,error=>{
    assert.equal(error.code,"42501");
    assert.match(error.message,/NPN verification.*authorized/i);
    assert.doesNotMatch(error.message,/permission denied for (table|schema)/i);
    return true;
  });
  await refusesVerificationForgery(()=>db.query("update agents set nipr_verified=true where id=$1",[id(66)]));
  await refusesVerificationForgery(()=>db.query("update agents set nipr_verified_at=now() where id=$1",[id(66)]));
  assert.equal((await access()).allowed,false,"Old contracting evidence cannot verify a changed NPN");

  await signIn(60);
  await db.query("update agents set nipr_verified=true,nipr_verified_at=now() where id=$1",[id(66)]);
  await signIn(66);
  assert.equal((await access()).allowed,true,"The existing administrator verification path remains available");
  await db.query("update agents set nipr_number='7654367' where id=$1",[id(66)]);
  const directlyChangedNpn=await value("select public.my_agent_profile()");
  assert.equal(directlyChangedNpn.nipr_verified,false);
  assert.equal(directlyChangedNpn.nipr_verified_at,null);
  assert.equal((await access()).allowed,false,"A direct NPN change invalidates trusted mirror fields");
  await db.query("update agents set nipr_number='7654368',nipr_verified=true,nipr_verified_at=now() where id=$1",[id(66)]);
  assert.equal((await value("select public.my_agent_profile()")).nipr_verified,false,"A combined direct edit cannot preserve verification");
  assert.equal((await access()).allowed,false);
  await owner("update agents set nipr_verified=true,nipr_verified_at=now() where id=$1",[id(66)]);
  assert.equal((await access()).allowed,true,"Trusted server verification still works");
  await signIn(94);
  assert.equal((await access()).allowed,true,"Registry evidence still works without a copied agent verification flag");

  // Even inside the actual SECURITY DEFINER profile RPC, the authenticated role
  // cannot clear/extend an existing expiry and revive a stale verified receipt.
  await signIn(67);
  assert.equal((await access()).allowed,false);
  const originalExpiry=await value("select license_expires_at from agents where id=$1",[id(67)]);
  const refusesExpiryBypass=async write=>assert.rejects(write,error=>{
    assert.equal(error.code,"42501");
    assert.match(error.message,/recorded license expiry.*administrative review/i);
    assert.doesNotMatch(error.message,/permission denied for (table|schema)/i);
    return true;
  });
  for (const expiry of [null,"2099-12-31T00:00:00Z"]) {
    await refusesExpiryBypass(()=>value("select public.update_my_agent_profile($1::jsonb)",[{license_expires_at:expiry}]));
    await refusesExpiryBypass(()=>db.query("update agents set license_expires_at=$2::timestamptz where id=$1",[id(67),expiry]));
    assert.deepEqual(await value("select license_expires_at from agents where id=$1",[id(67)]),originalExpiry);
    assert.equal((await access()).allowed,false,"Rejected edits cannot revive expired license evidence");
  }
  const changedProfile=await value("select public.update_my_agent_profile($1::jsonb)",[{display_name:"Updated without altering license proof"}]);
  assert.equal(changedProfile.display_name,"Updated without altering license proof");
  await db.query("update agents set license_expires_at=license_expires_at where id=$1",[id(67)]);
  await value("select public.update_my_agent_profile($1::jsonb)",[{license_expires_at:"2020-01-01T00:00:00Z"}]);
  assert.equal((await access()).allowed,false,"A safer earlier expiry remains editable");
  await signIn(72);
  await value("select public.update_my_agent_profile($1::jsonb)",[{license_expires_at:"2099-01-01T00:00:00Z"}]);
  assert.equal((await access()).allowed,true,"An uncaptured expiry can still be entered");

  // Established administrators can verify a renewal through the unchanged RPC.
  await signIn(60);
  const renewedProfile=await value("select public.update_my_agent_profile($1::jsonb,$2)",[{license_expires_at:"2099-12-31T00:00:00Z"},id(67)]);
  assert.match(renewedProfile.license_expires_at,/^2099-12-31/);
  await signIn(67);
  assert.equal((await access()).allowed,true,"An administrator-recorded renewal restores Leads");
  await owner("update agents set license_expires_at='2020-01-01' where id=$1",[id(67)]);
  assert.equal((await access()).allowed,false);
  await db.exec("reset role; grant select,update on public.agents to service_role; alter role service_role bypassrls; set role service_role");
  await db.query("update agents set license_expires_at='2099-12-31' where id=$1",[id(67)]);
  await db.query("update agents set nipr_verified=true,nipr_verified_at=now() where id=$1",[id(66)]);
  await signIn(67);
  assert.equal((await access()).allowed,true,"Trusted service verification can extend expiry");

  await db.exec("reset role; set role service_role");
  assert.equal(await value("select public.galaxy_worker_workspace_admitted($1)",[id(61)]),true,
    "Training no longer blocks unrelated worker/workspace access");
  await db.exec("reset role; set role anon");
  await assert.rejects(()=>access(),/permission denied/);
  await assert.rejects(()=>value("select public.galaxy_leads_admitted()"),/permission denied/);
  console.log("Verified unrestricted eligible login, separate verified-license and sales-course Leads gates, trusted registry/staff evidence, producer course exemption, owner/staff administration, expired and spoofed proof rejection, protected first-sale history, NPN verification and recorded expiry through the actual self-profile RPC and catalog policies, saved completion, direct API/RLS denial and preserved account controls.");
}
