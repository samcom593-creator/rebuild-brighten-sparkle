// Isolated PostgreSQL. Optionally pass the path to @electric-sql/pglite/dist/index.js.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const { PGlite } = await import(process.argv[2] ? pathToFileURL(process.argv[2]).href : '@electric-sql/pglite');
const db = new PGlite();
const file = path => readFileSync(new URL(path, import.meta.url),'utf8');
const id = n => '99999999-0000-4000-8000-' + String(n).padStart(12,'0');
const rows = async (sql,args=[]) => (await db.query(sql,args)).rows;
const value = async (sql,args=[]) => Object.values((await rows(sql,args))[0])[0];
const asOwner = () => db.exec('reset role');
const login = async n => {
  await asOwner();
  await db.query("select set_config('fixture.user',$1,false)",[id(n)]);
  await db.exec('set role authenticated');
};
const course = () => value('select public.galaxy_free_sales_course()');
const checkpoint = (m,n) => value('select public.galaxy_sales_lesson_checkpoint($1,$2)',[m.id,n]);
const answers = (m,correct=true) => Object.fromEntries(m.questions.map((q,i)=>[q.id,correct ? i : 2]));
const submit = (m,key,selected=answers(m)) => value('select public.galaxy_submit_sales_quiz($1,$2,$3)',[m.id,selected,id(key)]);
async function finishVideo(m) {
  let saved = await checkpoint(m,m.progress.position);
  if (saved.watched) return;
  await asOwner();
  await db.query("update galaxy_operations.free_sales_progress set pace_at=clock_timestamp()-interval '15 seconds',last_seen_at=clock_timestamp()-interval '10 seconds' where user_id=auth.uid() and module_id=$1",[m.id]);
  await db.exec('set role authenticated');
  saved = await checkpoint(m,m.duration_seconds);
  assert.equal(saved.watched,true);
}
try {
  await db.exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth; create schema galaxy_operations;
    create table auth.users(id uuid primary key, created_at timestamptz default now()-interval '1 year');
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('fixture.user',true),'')::uuid$$;
    create table public.agents(id uuid primary key,user_id uuid,canonical_agent_id uuid,has_training_course boolean default false,
      status text default 'active',is_inactive boolean default false,is_deactivated boolean default false,
      onboarding_stage text default 'training_online',field_training_started_at timestamptz,
      production_unlocked_at timestamptz,first_deal_at timestamptz,has_production_access boolean default false);
    create table public.user_roles(user_id uuid,role text);
    grant usage on schema auth,public to anon,authenticated;
    grant select on public.user_roles to authenticated,anon;
    create function public.training_canonical_self_id() returns uuid language sql stable security definer as $$
      select coalesce(canonical_agent_id,id) from public.agents where user_id=auth.uid() limit 1$$;
    create function public.is_agency_staff() returns boolean language sql stable as $$select exists(select 1 from public.user_roles where user_id=auth.uid() and role='admin')$$;
    create function galaxy_operations.required_orientation_track(p_user uuid) returns text language sql stable as $$
      select 'unlicensed' where p_user=auth.uid() and exists(select 1 from auth.users where id=p_user)
      and p_user<>'99999999-0000-4000-8000-000000000007'::uuid$$;
  `);
  await db.exec(file('fixtures/free-sales-course.sql'));
  await db.exec('create table public.hub_course_progress(id uuid primary key,passed boolean);');
  await db.exec(file('../../supabase/migrations/20260824140000_quiz_retake_cap.sql'));
  for(let n=1;n<=10;n++) await db.query('insert into auth.users values($1)',[id(n)]);
  await db.query('insert into user_roles values($1,\'admin\')',[id(6)]);
  // User 1 has a canonical alias. User 2 and 3 share a disputed legacy family.
  for(const a of [[21,1,null],[22,null,21],[23,2,null],[24,3,23],[25,4,null],[28,8,null],[29,9,null],[30,10,null]]) {
    await db.query('insert into agents(id,user_id,canonical_agent_id) values($1,$2,$3)',a.map(v=>v===null ? null:id(v)));
  }
  const mods=await rows('select id from onboarding_modules order by order_index');
  for(const [a,m,watch,score,tries,pass] of [[22,0,80,100,1,true],[21,1,12,null,0,false],[22,2,0,10,0,true],[23,0,100,100,1,true],[24,1,100,100,1,true]]) {
    await db.query('insert into onboarding_progress(agent_id,module_id,video_watched_percent,score,attempts,passed,completed_at) values($1,$2,$3,$4,$5,$6,now())',[id(a),mods[m].id,watch,score,tries,pass]);
  }
  await db.query("update auth.users set created_at=now()-interval '7 days' where id in($1,$2)",[id(8),id(10)]);
  await db.query('update auth.users set created_at=null where id=$1',[id(9)]);
  for(const a of [28,29]) {
    await db.query(`insert into onboarding_progress(agent_id,module_id,video_watched_percent,attempts,score,passed,started_at,completed_at)
      values($1,$2,100,1,100,true,now()-interval '32 days',now()-interval '31 days'),
            ($1,$3,75,0,null,false,now()-interval '20 days',null)`,[id(a),mods[0].id,mods[1].id]);
  }
  // A legitimate post-login pass can follow a manager's earlier blank enrollment.
  await db.query(`insert into onboarding_progress(agent_id,module_id,video_watched_percent,attempts,score,passed,started_at,completed_at)
    values($1,$2,80,1,100,true,now()-interval '30 days',now()-interval '1 day'),
          ($1,$3,90,1,100,true,now()+interval '1 day',now()-interval '1 day')`,[id(30),mods[0].id,mods[1].id]);
  const migration=file('../../supabase/migrations/20261204040000_required_free_sales_course.sql');
  await db.exec(migration);
  await db.exec(migration);
  // Production has this older trigger on onboarding_progress. The save functions run with an empty
  // search_path, so its unqualified table name broke every save past 10% of a lesson.
  await db.exec(`create function public.auto_pass_quizless_module() returns trigger language plpgsql as $t$ begin
      if new.passed is not true and new.video_watched_percent >= 80 and (select count(*) from onboarding_questions where module_id = new.module_id) = 0
      then new.passed := true; new.completed_at := coalesce(new.completed_at, now()); new.score := coalesce(new.score, 100); end if; return new; end $t$;
    create trigger trg_auto_pass_quizless before insert or update on public.onboarding_progress for each row execute function public.auto_pass_quizless_module();`);
  await db.exec(file('../../supabase/migrations/20261217201000_course_progress_saves.sql'));
  await login(1);
  let view=await course();
  assert.equal(view.modules.length,6);
  assert.equal(view.passed_count,1);
  assert.equal(view.modules[0].progress.passed,true);
  assert.equal(view.modules[1].progress.position,2);
  assert.equal(view.modules[2].progress.passed,false);
  assert.equal(await value('select count(*) from onboarding_questions'),0);
  assert.ok(!JSON.stringify(view).includes('correct_answer') && !JSON.stringify(view).includes('Staff key'));
  await assert.rejects(db.query('insert into onboarding_progress(agent_id,module_id,passed) values($1,$2,true)',[id(21),mods[3].id]));
  assert.equal((await rows('update onboarding_progress set passed=true,score=100 where module_id=$1 returning id',[mods[1].id])).length,0);
  await assert.rejects(value('select galaxy_operations.free_sales_course_completed($1)',[id(1)]));
  for(const n of [2,3,5,6]) {await login(n);assert.equal((await course()).passed_count,0);}
  for(const n of [8,9]) {
    await login(n); const history=await course(); assert.equal(history.passed_count,0);
    assert.equal(history.modules[0].progress.position,0);assert.equal(history.modules[1].progress.position,0);
  }
  await login(10); const preEnrolled=await course();assert.equal(preEnrolled.passed_count,1);
  assert.equal(preEnrolled.modules[1].progress.position,0);
  await asOwner();
  assert.equal(await value('select count(*) from onboarding_progress where agent_id in($1,$2,$3)',[id(28),id(29),id(30)]),6);
  await login(7); await assert.rejects(course());
  await db.exec('reset role; set role anon'); await assert.rejects(course());
  await login(4);
  view=await course();
  let m=view.modules[0];
  await assert.rejects(checkpoint(view.modules[1],0));
  assert.equal((await checkpoint(m,m.duration_seconds)).position,0);
  assert.equal((await checkpoint(m,m.duration_seconds)).position,0);
  await assert.rejects(submit(m,1));
  await finishVideo(m);
  await assert.rejects(submit(m,2,{}));
  await assert.rejects(submit(m,2,Object.fromEntries(m.questions.map(q=>[q.id,40]))));
  assert.equal((await course()).modules[0].progress.attempts,0);
  const fail=await submit(m,3,answers(m,false));
  assert.equal(fail.score,0); assert.equal(fail.attempts,1);
  assert.deepEqual(await submit(m,3,answers(m,false)),fail);
  await assert.rejects(submit(m,3));
  for(const k of [4,5,6]) await submit(m,k,answers(m,false));
  assert.ok((await submit(m,7)).retry_at);
  await asOwner();
  assert.equal(await value('select has_training_course from agents where id=$1',[id(25)]),true);
  assert.equal(await value('select attempts from onboarding_progress where agent_id=$1 and module_id=$2',[id(25),m.id]),4);
  await login(6); assert.equal(await value('select public.reset_quiz_attempts($1,$2)',[id(25),m.id]),1);
  await login(4);
  assert.equal((await course()).modules[0].progress.attempts,0);
  for(const k of [8,9,10,11]) await submit(m,k,answers(m,false));
  await asOwner(); await db.query("update galaxy_operations.free_sales_progress set retry_at=now()-interval '1 second' where user_id=$1 and module_id=$2",[id(4),m.id]);
  await login(4); assert.equal((await course()).modules[0].progress.attempts,0);
  for(const [i,lesson] of view.modules.entries()) {
    await finishVideo(lesson);
    const result=await submit(lesson,100+i);
    assert.equal(result.passed,true); assert.equal(result.score,100);
    assert.equal(result.attempts,1);
    assert.equal(result.completion_agent_id,i===5?id(25):undefined);
    assert.deepEqual(await submit(lesson,100+i),result);
  }
  assert.equal((await course()).complete,true);
  await asOwner();
  assert.equal(await value('select galaxy_operations.free_sales_course_completed($1)',[id(4)]),true);
  assert.equal(await value('select count(*) from onboarding_progress where agent_id=$1 and passed',[id(25)]),6);
  await login(6);
  assert.equal((await course()).passed_count,0);
  assert.equal(await value('select count(*) from onboarding_questions'),12);
  for(const [i,lesson] of (await course()).modules.entries()) {
    await finishVideo(lesson); const result=await submit(lesson,100+i);
    assert.equal(result.passed,true);assert.equal(result.completion_agent_id,undefined);
  }
  assert.equal((await course()).complete,true);
  await login(5); assert.equal((await course()).passed_count,0);
  assert.equal((await checkpoint((await course()).modules[0],0)).position,0);
  for(const [i,change] of [
    ['onboarding_stage','live'],['status','pending'],['onboarding_stage','onboarding'],
    ['field_training_started_at','2025-01-01'],['production_unlocked_at','2025-01-01'],
    ['first_deal_at','2025-01-01'],['has_production_access',true],['is_inactive',true],
    ['is_deactivated',true],['has_training_course',false],
  ].entries()) {
    await asOwner(); const u=id(50+i);
    await db.query('insert into auth.users values($1)',[u]);
    await db.query('insert into agents(id,user_id,has_training_course) values($1,$1,true)',[u]);
    await db.query('update agents set '+change[0]+'=$1 where id=$2',[change[1],u]);
    for(const [idx,module] of view.modules.entries()) {
      await db.query('insert into galaxy_operations.free_sales_progress(user_id,module_id,position,watched_at,passed_at) values($1,$2,20,now(),case when $3 then now() end)',[u,module.id,idx<5]);
    }
    await login(50+i); const result=await submit(view.modules[5],999);
    assert.equal(result.passed,true);
    assert.equal(result.completion_agent_id,undefined);
  }
  await login(6);
  await db.query('insert into onboarding_progress(agent_id,module_id) values($1,$2)',[id(81),mods[0].id]);
  await assert.rejects(db.query('insert into onboarding_progress(agent_id,module_id,passed,video_watched_percent) values($1,$2,true,100)',[id(82),mods[0].id]));
  console.log('Ten established, prospect, inactive and non-enrolled cases completed training without a graduation event. Authorized staff can enroll without setting grades.');
  console.log('Six authoritative quizzes, paced video, role-only keys, direct write guards, historical alias/partial ownership, duplicate requests, timed and staff recovery, legacy reports and separate agent-less staff progress passed.');
} finally {await db.close();}
