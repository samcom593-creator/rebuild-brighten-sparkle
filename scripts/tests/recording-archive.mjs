// Rehearse the deployed functions with synthetic seats and recordings.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const { PGlite } = await import(pathToFileURL(process.argv[2]).href);
const db = new PGlite();
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const read = async (name) => readFile(new URL(`../../supabase/migrations/${name}`, import.meta.url), "utf8");
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('app.uid',true),'')::uuid $$;
    create function public.is_sam() returns boolean language sql stable as $$ select auth.uid()='${id(1)}'::uuid $$;
    create function public.is_owner() returns boolean language sql stable as $$ select false $$;
    create function public.can_review_team_recordings() returns boolean language sql stable as $$ select auth.uid() in ('${id(1)}','${id(3)}') $$;
    create function public.my_additional_readymode_agent_ids() returns setof uuid language sql as $$ select null::uuid where false $$;
    create table agents(id uuid primary key,user_id uuid,display_name text);
    create table readymode_dialer_calls(id uuid primary key, external_call_id text, call_started_at timestamptz, agent_id uuid,
      agent_raw text,raw jsonb,campaign_name text,disposition text,duration_seconds integer,lead_first_name text,lead_last_name text,lead_phone10 text,lead_phone text);
    create table readymode_call_audio(call_id uuid primary key, duration_seconds integer);
    create table readymode_call_transcripts(call_id uuid,transcribed_at timestamptz,segments jsonb);
    create table lead_contact_dnc(phone10 text primary key);
    insert into agents values ('${id(12)}','${id(2)}','Practice Agent'), ('${id(14)}','${id(4)}','Other Agent');
    insert into readymode_dialer_calls
    select md5(n::text)::uuid, 'galaxy-dialer:'||n,
      timestamp with time zone '2026-12-15 08:00-07' + n * interval '1 minute',
      '${id(12)}','seat-a','{"source":"galaxy_dialer","recording_id":"known"}','Practice','NA',10,'Sample','Client',null,null
    from generate_series(1,2500) n;
    insert into readymode_dialer_calls values
      ('${id(101)}','galaxy-dialer:101','2026-12-01 00:00-07','${id(12)}','seat-a','{"source":"galaxy_dialer","recording_id":"101"}','Practice','SALE',20,'Review','Client','2025550101',null),
      ('${id(102)}','galaxy-dialer:102','2026-12-01 00:00-07','${id(12)}','seat-a','{"source":"galaxy_dialer","recording_id":"102"}','Practice','SALE',300,'Review','Client','2025550102',null),
      ('${id(103)}','galaxy-dialer:103','2026-12-01 23:59:59-07','${id(14)}','seat-b','{"source":"galaxy_dialer","recording_id":"103"}','Practice','SALE',300,'Other','Client','2025550103',null),
      ('${id(104)}','galaxy-dialer:104','2026-12-02 00:00-07','${id(12)}','seat-a','{"source":"galaxy_dialer","recording_id":"104"}','Practice','SALE',300,'Next','Day',null,null),
      ('${id(105)}','galaxy-dialer:105',null,'${id(12)}','seat-a','{"source":"galaxy_dialer","recording_id":"105"}','Practice','SALE',null,'Pending','Recording',null,null);
    insert into readymode_call_audio select id,case when id='${id(101)}' then 300 else duration_seconds end from readymode_dialer_calls where id<>'${id(105)}';
    insert into readymode_call_transcripts values ('${id(101)}',now(),'[{"t":"0:04","text":"four 42"}]');
    insert into lead_contact_dnc values ('2025550102');
    create index on readymode_dialer_calls(agent_id,call_started_at desc);
    create index on readymode_call_transcripts(call_id);
    analyze;
  `);
  const migration = await read("20261217004500_search_recordings.sql");
  await db.exec(migration);
  await db.exec(migration);
  await db.exec("set role authenticated");
  const login = async user => rows("select set_config('app.uid',$1,false)",[id(user)]);
  await login(2);
  const filter = "p_from=>'2026-12-01',p_through=>'2026-12-01',p_min_seconds=>300,p_max_seconds=>300,p_search=>'review client'";
  const page = async args => rows(`select * from search_call_recordings(${args})`);
  const matches = await page(filter);
  assert.deepEqual(matches.map(r=>r.call_id),[id(102),id(101)]);
  assert.equal(matches[0].transcript,null);
  assert.equal(matches[0].lead_phone10,null);
  const [next] = await page(`${filter},p_before=>'2026-12-01 00:00-07',p_before_id=>'${id(102)}'`);
  assert.equal(next.call_id,id(101));
  assert.equal((await page("p_search=>'5550102'")).length,0);
  assert.equal((await page(`p_call_id=>'${id(103)}'`)).length,0);
  assert.equal((await page("p_view=>'team'")).length,0);
  const [detail] = await page(`p_call_id=>'${id(101)}',p_include_transcript=>true`);
  assert.equal(detail.transcript[0].text,"# ##");
  assert.equal(detail.duration_seconds,300);
  assert.equal((await page(`p_call_id=>'${id(105)}'`))[0].audio_published,false);
  const legacy = await rows("select * from call_recordings_list('mine',200,'2026-12-02 00:00-07')");
  assert.equal(legacy.length,2);
  assert.deepEqual(legacy.find(r=>r.call_id===id(101)).transcript,detail.transcript);
  await login(3);
  const delegated = await page("p_view=>'team:seat-b',p_from=>'2026-12-01',p_through=>'2026-12-01'");
  assert.equal(delegated.length,1);
  assert.equal(delegated[0].lead_phone10,null);
  assert.equal((await page("p_view=>'team',p_search=>'5550103'")).length,0);
  await login(1);
  assert.equal((await page(`p_view=>'team',p_call_id=>'${id(101)}',p_include_transcript=>true`))[0].transcript[0].text,"four 42");
  await db.exec("reset role; set role anon");
  await assert.rejects(page(""),/permission denied/);
  console.log("Recording archive verified across 2,505 synthetic calls: archive-wide filters, Arizona date and duration boundaries, tied cursors, pending audio, exact-call access, redaction, DNC and legacy clients.");
} finally {
  await db.close();
}
