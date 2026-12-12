import assert from "node:assert/strict";

// The public RPCs, storage policies and worker commands are real. net.http_post
// records requests locally so this fixture cannot contact an external service.
export async function verifyCourseServices({db,id,signIn,value,migration}) {
  await db.exec("reset role");
  await db.exec(`
    grant usage on schema auth to service_role;
    create schema storage; create schema realtime; create schema net; create schema cron;
    create table storage.objects(name text primary key);
    create table realtime.messages(name text);
    create table public.course_test_new_publication(name text);
    alter publication supabase_realtime add table public.course_test_new_publication;
    insert into storage.objects values('private exhibit');
    insert into realtime.messages values('private channel');
    insert into public.course_test_new_publication values('new published item');
    grant usage on schema storage,realtime to authenticated;
    grant select,insert,update,delete on storage.objects,realtime.messages,public.course_test_new_publication to authenticated;
    alter table storage.objects enable row level security;
    alter table realtime.messages enable row level security;
    alter table public.course_test_new_publication enable row level security;
    create policy existing_object_access on storage.objects for all to authenticated using(true) with check(true);
    create policy existing_channel_access on realtime.messages for all to authenticated using(true) with check(true);
    create policy existing_table_access on public.course_test_new_publication for select to authenticated using(true);
    create table public.ics_feed_tokens(token text primary key,user_id uuid not null unique);
    create table public.system_settings(key text primary key,value text);
    insert into public.system_settings values('service_role_key','synthetic-worker-credential');
    create table public.readymode_sync_log(started_at timestamptz,status text,pulled_count integer,error_message text);
    create table public.course_test_worker_requests(id bigint generated always as identity,url text,headers jsonb,body jsonb);
    create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer)
    returns bigint language sql as $$
      insert into public.course_test_worker_requests(url,headers,body) values($1,$2,$3) returning id
    $$;
    create table cron.job(jobid bigint primary key,jobname text,command text,active boolean);
    create function cron.alter_job(job_id bigint,command text) returns void language sql as $$
      update cron.job set command=$2 where jobid=$1
    $$;
  `);
  const header = migration("20261111100200_wp3_recruit_sla.sql");
  const headerStart=header.indexOf("create or replace function public.fn_edge_auth_header()");
  await db.exec(header.slice(headerStart,header.indexOf("$$;",header.indexOf("as $$",headerStart))+3));
  const ready=migration("20260904224500_second_pass_usage_drain_controls.sql");
  const readyStart=ready.indexOf("create or replace function public.run_readymode_sync_if_due()");
  const readyEnd=ready.indexOf("to service_role;",ready.indexOf("revoke all on function public.run_readymode_sync_if_due()",readyStart));
  await db.exec(ready.slice(readyStart,readyEnd+"to service_role;".length));
  const churn=migration("20260517030000_wire_health_crons.sql");
  const churnStart=churn.indexOf("$cmd$",churn.indexOf("'apex-daily-churn-check',"));
  const command=churn.slice(churnStart+5,churn.indexOf("$cmd$",churnStart+5));
  await db.query("insert into cron.job values (1,'apex-daily-churn-check',$1,false),(2,'untouched-fixture',$1,false)",[command]);
  await db.query("insert into public.ics_feed_tokens values('pending-token',$1),('complete-token',$2)",[id(1),id(2)]);
  await db.query("update public.agents set contracted_at=now() where user_id=$1",[id(2)]);
  const controls=migration("20261204075328_course_access_storage_and_workers.sql");
  await db.exec(controls);
  await db.exec(controls);
  for (const [learner, expected] of [[1,0],[2,1]]) {
    await signIn(learner);
    for (const table of ["storage.objects","realtime.messages","public.course_test_new_publication"]) {
      assert.equal(await value("select count(*)::int from "+table),expected,table);
    }
    if (expected===0) {
      await assert.rejects(()=>db.exec("insert into storage.objects values('unauthorized upload')"),/row-level security/);
      await assert.rejects(()=>db.exec("insert into realtime.messages values('unauthorized message')"),/row-level security/);
      assert.equal((await db.query("delete from storage.objects returning name")).affectedRows,0);
    } else {
      await db.exec("insert into storage.objects values('allowed upload')");
    }
    await assert.rejects(()=>value("select public.galaxy_calendar_feed_owner('complete-token')"),/permission denied/);
    await assert.rejects(()=>value("select public.run_readymode_sync_if_due()"),/permission denied/);
    await assert.rejects(()=>value("select public.galaxy_worker_workspace_admitted($1)",[id(2)]),/permission denied/);
    await assert.rejects(()=>value("select public.galaxy_course_delivery_receipt('fixture','sent')"),/permission denied/);
  }

  // PostgREST may set an individual subject, a JWT claims document, or both.
  // The credential invokes the RPC with no human privilege of its own.
  await db.exec("reset role; set role service_role");
  assert.equal(await value("select public.galaxy_course_delivery_receipt('fixture')"),false);
  assert.equal(await value("select public.galaxy_course_delivery_receipt('fixture','sent')"),true);
  assert.equal(await value("select public.galaxy_course_delivery_receipt('fixture','replayed')"),true);
  for (const originalSub of [id(1),""]) {
    const claims=JSON.stringify({role:"service_role",sub:id(1)});
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",[originalSub,claims]);
    assert.equal(await value("select auth.uid()"),id(1));
    assert.equal(await value("select public.galaxy_worker_workspace_admitted($1)",[id(2)]),true);
    assert.equal(await value("select public.galaxy_worker_workspace_admitted($1)",[id(1)]),false);
    assert.equal(await value("select public.galaxy_calendar_feed_owner('complete-token')"),id(2));
    assert.equal(await value("select public.galaxy_calendar_feed_owner('pending-token')"),null);
    assert.equal(await value("select public.galaxy_calendar_feed_owner('unknown-token')"),null);
    assert.equal(await value("select auth.uid()"),id(1));
    assert.equal(await value("select current_setting('request.jwt.claim.sub')"),originalSub);
    assert.equal(await value("select current_setting('request.jwt.claims')"),claims);
  }
  // A JSON-only subject reader must see the same token owner. This also proves
  // that an existing unrelated worker/request subject never grants this feed.
  await db.exec(`reset role; create or replace function auth.uid() returns uuid language sql stable as $$
    select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$; set role service_role;`);
  assert.equal(await value("select auth.uid()"),id(1));
  assert.equal(await value("select public.galaxy_calendar_feed_owner('complete-token')"),id(2));
  assert.equal(await value("select public.galaxy_calendar_feed_owner('pending-token')"),null);
  assert.equal(await value("select auth.uid()"),id(1));
  assert.ok(await value("select public.run_readymode_sync_if_due()"));
  await db.exec("reset role");
  const scheduled=await value("select command from cron.job where jobid=1");
  assert.equal(scheduled.includes("apex_bot_token"),false);
  assert.equal(await value("select active from cron.job where jobid=1"),false);
  assert.equal(await value("select command from cron.job where jobid=2"),command);
  await db.exec(scheduled);
  assert.equal(await value("select count(*)::int from public.course_test_worker_requests where headers->>'Authorization'='Bearer synthetic-worker-credential'"),2);
  await db.exec("insert into public.readymode_sync_log values(now(),'ok',0,null)");
  assert.equal(await value("select public.run_readymode_sync_if_due()"),null);
  assert.equal(await value("select count(*)::int from public.course_test_worker_requests"),2);
  console.log("Verified Storage, Realtime, calendar feed ownership and claim restoration, worker credentials and throttling, and migration replay with existing records.");
}
