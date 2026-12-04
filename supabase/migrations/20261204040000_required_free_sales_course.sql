begin;
set local lock_timeout='2s';

-- Six tracked free sales lessons. Adding catalog content must not silently change the admission contract.
create or replace function galaxy_operations.free_sales_module_ids() returns uuid[]
language sql immutable set search_path='' as $$select array[
  '262a15a3-463b-48d7-965f-9ec18b5a8567','fe1ebd29-c76c-4bf3-a5d4-fb80f39960e1',
  'a8e10000-0000-4000-8000-000000000001','a8e10000-0000-4000-8000-000000000002',
  'a8e10000-0000-4000-8000-000000000003','a8e10000-0000-4000-8000-000000000004'
]::uuid[]$$;

-- Capture legacy records only at installation. A family associated with two logins
-- can never transfer one person's pass to the other. Existing source records remain intact.
do $bootstrap$
begin
  if to_regclass('galaxy_operations.free_sales_progress') is not null then return; end if;
  create table galaxy_operations.free_sales_progress (
    user_id uuid not null references auth.users(id) on delete cascade,
    module_id uuid not null references public.onboarding_modules(id),
    position integer not null default 0 check(position>=0),
    watched_at timestamptz, passed_at timestamptz, score integer check(score between 0 and 100),
    attempts integer not null default 0 check(attempts>=0), retry_at timestamptz,
    last_seen_at timestamptz, pace_at timestamptz,
    primary key(user_id,module_id), check(passed_at is null or watched_at is not null)
  );
  with families as (
    select coalesce(nullif(a.canonical_agent_id,a.id),a.id) root,min(a.user_id::text)::uuid user_id
    from public.agents a group by 1 having count(distinct a.user_id)=1
  ), history as (
    select f.user_id,p.module_id,m.duration_seconds,
      greatest(0,least(100,coalesce(p.video_watched_percent,0))) as pct,p.score,p.attempts,p.started_at,p.completed_at,
      coalesce(p.passed and p.score between coalesce(m.pass_threshold,80) and 100 and p.attempts>0
        and p.completed_at between u.created_at and statement_timestamp()
        and (p.started_at is null or p.started_at<=p.completed_at)
        and p.video_watched_percent>=80,false) as passed,
      -- A manager can pre-enroll someone before their login exists. A later
      -- scored completion is evidence; pre-login partial history is not.
      coalesce(p.started_at between u.created_at and statement_timestamp()
        and (p.completed_at is null or p.completed_at between p.started_at and statement_timestamp()),false) as dated_partial
    from public.onboarding_progress p join public.onboarding_modules m on m.id=p.module_id
    join public.agents a on a.id=p.agent_id join families f on f.root=coalesce(nullif(a.canonical_agent_id,a.id),a.id)
    join auth.users u on u.id=f.user_id
    where m.id=any(galaxy_operations.free_sales_module_ids()) and m.duration_seconds>0
      and not exists(select 1 from public.agents x where x.user_id=f.user_id and coalesce(nullif(x.canonical_agent_id,x.id),x.id)<>f.root)
  ), best as (
    select distinct on(user_id,module_id) * from history where passed or dated_partial
    order by user_id,module_id,passed desc,pct desc,completed_at desc nulls last,attempts desc nulls last
  )
  insert into galaxy_operations.free_sales_progress(user_id,module_id,position,watched_at,passed_at,score,attempts)
  select user_id,module_id,case when passed then duration_seconds else floor(pct::numeric*duration_seconds/100)::int end,
    case when passed or pct=100 then coalesce(completed_at,started_at,now()) end,
    case when passed then completed_at end,case when score between 0 and 100 then score end,
    case when not passed and coalesce(attempts,0)>=public.course_max_attempts() then 0 else greatest(0,coalesce(attempts,0)) end
  from best;
end $bootstrap$;

create table if not exists galaxy_operations.free_sales_quiz_receipts(
  user_id uuid not null references auth.users(id) on delete cascade, attempt_id uuid not null,
  module_id uuid not null, answers jsonb not null, result jsonb not null,
  primary key(user_id,attempt_id)
);
alter table galaxy_operations.free_sales_progress enable row level security;
alter table galaxy_operations.free_sales_quiz_receipts enable row level security;
revoke all on galaxy_operations.free_sales_progress,galaxy_operations.free_sales_quiz_receipts from public,anon,authenticated;

create or replace function galaxy_operations.free_sales_passed_count(p_user uuid) returns integer
language sql stable set search_path='' as $$
  select count(*)::integer from galaxy_operations.free_sales_progress p where p.user_id=p_user
    and p.module_id=any(galaxy_operations.free_sales_module_ids()) and p.watched_at is not null and p.passed_at is not null
$$;

create or replace function galaxy_operations.free_sales_course_completed(p_user uuid) returns boolean
language sql stable set search_path='' as $$select galaxy_operations.free_sales_passed_count(p_user)=6$$;

create or replace function galaxy_operations.sales_progress_json(p galaxy_operations.free_sales_progress) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('position',coalesce(p.position,0),'watched',p.watched_at is not null,'passed',p.passed_at is not null,
    'score',p.score,'attempts',case when p.retry_at<=now() then 0 else coalesce(p.attempts,0) end,
    'retry_at',case when p.retry_at>now() then p.retry_at end)
$$;

create or replace function galaxy_operations.free_sales_self() returns uuid
language plpgsql stable set search_path='' as $$
declare u uuid:=auth.uid();
begin
  if u is null or galaxy_operations.required_orientation_track(u) is null then
    raise insufficient_privilege using message='Sign in with an active account to open the course.';
  end if;
  return u;
end $$;

-- Reports follow the canonical agent when this login unambiguously owns the family.
-- A student without an agency record still keeps their own user-keyed receipt.
create or replace function galaxy_operations.sales_reporting_agent(p_user uuid) returns uuid
language sql stable set search_path='' as $$
  select r.id from public.agents r where r.id=public.training_canonical_self_id()
    and not exists(select 1 from public.agents a where coalesce(nullif(a.canonical_agent_id,a.id),a.id)=r.id
                   and a.user_id is not null and a.user_id<>p_user)
$$;

create or replace function public.galaxy_free_sales_course() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare u uuid:=galaxy_operations.free_sales_self(); result jsonb;
begin
  select jsonb_build_object('modules',jsonb_agg((jsonb_build_object(
    'id',m.id,'order_index',f.ord-1,'title',m.title,'description',m.description,'video_url',m.video_url,
    'poster_url',m.poster_url,'video_parts',m.video_parts,'duration_seconds',m.duration_seconds,
    'media_has_audio',m.media_has_audio,'transcript_kind',m.transcript_kind,'transcript_segments',m.transcript_segments,
    'learning_objectives',m.learning_objectives,'pass_threshold',coalesce(m.pass_threshold,80),'phase_key',m.phase_key,
    'questions',q.items,'progress',galaxy_operations.sales_progress_json(p))) order by f.ord),
    'passed_count',count(p.passed_at),'complete',count(p.passed_at)=6) into result
  from unnest(galaxy_operations.free_sales_module_ids()) with ordinality f(id,ord)
  join public.onboarding_modules m on m.id=f.id and m.is_active and m.duration_seconds>0
  left join galaxy_operations.free_sales_progress p on p.user_id=u and p.module_id=m.id
  cross join lateral (select jsonb_agg(jsonb_build_object('id',x.id,'question',x.question,'options',x.options,
    'order_index',x.order_index) order by x.order_index,x.id) as items from public.onboarding_questions x where x.module_id=m.id) q
  where q.items is not null;
  if coalesce(jsonb_array_length(result->'modules'),0)<>6 then
    raise exception 'A required lesson or quiz is unavailable. Your saved progress is safe.';
  end if;
  return result;
end $$;

-- Serialize both browser tabs and transitions to the next lesson.
create or replace function galaxy_operations.lock_sales_lesson(p_user uuid,p_module uuid) returns integer
language plpgsql volatile set search_path='' as $$
declare ids uuid[]:=galaxy_operations.free_sales_module_ids(); seconds integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,92164));
  select m.duration_seconds into seconds from public.onboarding_modules m
    where m.id=p_module and m.id=any(ids) and m.is_active and m.duration_seconds>0;
  if seconds is null then raise invalid_parameter_value using message='Select one of the six required lessons.'; end if;
  if exists(select 1 from unnest(ids) with ordinality f(id,ord) where f.ord<array_position(ids,p_module)
    and not exists(select 1 from galaxy_operations.free_sales_progress p where p.user_id=p_user and p.module_id=f.id and p.passed_at is not null))
  then raise insufficient_privilege using message='Pass the previous lesson first.'; end if;
  return seconds;
end $$;

create or replace function public.galaxy_sales_lesson_checkpoint(p_module_id uuid,p_position integer) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare u uuid:=galaxy_operations.free_sales_self(); seconds integer; t timestamptz; delta integer; agent uuid;
  p galaxy_operations.free_sales_progress;
begin
  seconds:=galaxy_operations.lock_sales_lesson(u,p_module_id);
  if p_position is null or p_position not between 0 and seconds then raise invalid_parameter_value using message='Invalid lesson position.'; end if;
  t:=clock_timestamp();
  insert into galaxy_operations.free_sales_progress(user_id,module_id) values(u,p_module_id) on conflict do nothing;
  select * into strict p from galaxy_operations.free_sales_progress x where x.user_id=u and x.module_id=p_module_id;
  if p.watched_at is not null or p_position<p.position then return galaxy_operations.sales_progress_json(p); end if;
  delta:=p_position-p.position;
  if delta=0 or p.last_seen_at is null or t-p.last_seen_at>interval '45 seconds' then
    if p.last_seen_at is null then
      agent:=galaxy_operations.sales_reporting_agent(u);
      update public.agents a set has_training_course=true where a.id=agent and a.has_training_course is not true;
    end if;
    update galaxy_operations.free_sales_progress x set last_seen_at=t,pace_at=greatest(t-interval '1 second',x.pace_at)
      where x.user_id=u and x.module_id=p_module_id;
    return galaxy_operations.sales_progress_json(p);
  end if;
  if delta>90 or delta>extract(epoch from t-p.pace_at)*2 then return galaxy_operations.sales_progress_json(p); end if;
  update galaxy_operations.free_sales_progress x set position=p_position,last_seen_at=t,
    pace_at=greatest(t-interval '1 second',x.pace_at+delta*interval '0.5 second'),
    watched_at=case when p_position=seconds then t end
  where x.user_id=u and x.module_id=p_module_id returning * into p;
  if p.watched_at is not null or floor(p_position*10.0/seconds)>floor((p_position-delta)*10.0/seconds) then
    agent:=galaxy_operations.sales_reporting_agent(u);
    if agent is not null then
      insert into public.onboarding_progress(agent_id,module_id,video_watched_percent)
      values(agent,p_module_id,floor(p_position*100.0/seconds)::integer)
      on conflict(agent_id,module_id) do update set video_watched_percent=greatest(public.onboarding_progress.video_watched_percent,excluded.video_watched_percent);
    end if;
  end if;
  return galaxy_operations.sales_progress_json(p);
end $$;

create or replace function public.galaxy_submit_sales_quiz(p_module_id uuid,p_answers jsonb,p_attempt_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare u uuid:=galaxy_operations.free_sales_self(); p galaxy_operations.free_sales_progress;
  receipt galaxy_operations.free_sales_quiz_receipts; agent uuid; n integer; answered integer; correct integer;
  threshold integer; invalid_keys integer; marks integer; t timestamptz; answer_list jsonb; result jsonb;
begin
  perform galaxy_operations.lock_sales_lesson(u,p_module_id);
  if p_attempt_id is null or jsonb_typeof(p_answers) is distinct from 'object' then
    raise invalid_parameter_value using message='Submit your selected answers for this attempt.'; end if;
  select * into receipt from galaxy_operations.free_sales_quiz_receipts r where r.user_id=u and r.attempt_id=p_attempt_id;
  if found then
    if receipt.module_id<>p_module_id or receipt.answers<>p_answers then
      raise invalid_parameter_value using message='Start a new quiz attempt for different answers.'; end if;
    return receipt.result;
  end if;
  select * into p from galaxy_operations.free_sales_progress x where x.user_id=u and x.module_id=p_module_id;
  if p.watched_at is null then raise insufficient_privilege using message='Finish the lesson before taking its quiz.'; end if;
  if p.passed_at is not null then return galaxy_operations.sales_progress_json(p); end if;
  t:=clock_timestamp();
  if p.retry_at>t then return galaxy_operations.sales_progress_json(p); end if;
  select count(*),count(o.ord),count(*) filter(where q.correct_answer=o.ord-1),
    count(*) filter(where q.correct_answer is null or q.correct_answer not between 0 and jsonb_array_length(q.options)-1),
    jsonb_agg(p_answers->q.id::text order by q.order_index,q.id)
    into n,answered,correct,invalid_keys,answer_list from public.onboarding_questions q
  left join lateral (select opt.ord from jsonb_array_elements(q.options) with ordinality opt(value,ord)
    where to_jsonb((opt.ord-1)::integer)=p_answers->q.id::text) o on true
  where q.module_id=p_module_id;
  if n<1 or answered<>n or (select count(*) from jsonb_object_keys(p_answers))<>n then
    raise invalid_parameter_value using message='Choose one valid answer for every question.'; end if;
  select coalesce(m.pass_threshold,80) into threshold from public.onboarding_modules m where m.id=p_module_id;
  if invalid_keys>0 or threshold not between 1 and 100 then raise exception 'The quiz configuration needs review. This attempt was not counted.'; end if;
  marks:=round(100.0*correct/n)::integer;
  update galaxy_operations.free_sales_progress x set score=marks,attempts=case when x.retry_at is null then x.attempts+1 else 1 end,
    passed_at=case when marks>=threshold then t end,
    retry_at=case when marks<threshold and x.retry_at is null and x.attempts+1>=public.course_max_attempts() then t+interval '15 minutes' end
  where x.user_id=u and x.module_id=p_module_id returning * into p;
  agent:=galaxy_operations.sales_reporting_agent(u);
  if agent is not null then
    insert into public.onboarding_progress(agent_id,module_id,video_watched_percent,score,attempts,passed,completed_at,answers)
      values(agent,p_module_id,100,marks,p.attempts,p.passed_at is not null,p.passed_at,answer_list)
    on conflict(agent_id,module_id) do update set video_watched_percent=100,score=excluded.score,attempts=excluded.attempts,
      passed=excluded.passed,completed_at=excluded.completed_at,answers=excluded.answers;
  end if;
  result:=galaxy_operations.sales_progress_json(p);
  -- A required website course does not promote a prospect or move an established
  -- producer backwards. The existing manager enrollment action sets training_online.
  if p.passed_at is not null and galaxy_operations.free_sales_course_completed(u) and exists(
    select 1 from public.agents a where a.id=agent and a.status::text='active'
      and not coalesce(a.is_inactive,false) and not coalesce(a.is_deactivated,false) and a.has_training_course
      and a.onboarding_stage::text='training_online' and a.field_training_started_at is null
      and a.production_unlocked_at is null and a.first_deal_at is null and not coalesce(a.has_production_access,false)
  ) then
    result:=result||jsonb_build_object('completion_agent_id',agent);
  end if;
  insert into galaxy_operations.free_sales_quiz_receipts(user_id,attempt_id,module_id,answers,result)
  values(u,p_attempt_id,p_module_id,p_answers,result);
  return result;
end $$;

-- Keep the existing staff-only reset action effective on both the report
-- and the authoritative learner record. Staff without an agent recover on the timer.
create or replace function public.reset_quiz_attempts(p_agent_id uuid,p_module_id uuid) returns integer
language plpgsql security definer set search_path='' as $$
declare n integer; k integer:=0; u uuid; root uuid;
begin
  if not public.is_agency_staff() then raise insufficient_privilege using message='Only authorized staff can reset quiz attempts.'; end if;
  select coalesce(nullif(a.canonical_agent_id,a.id),a.id) into root from public.agents a where a.id=p_agent_id;
  select min(a.user_id::text)::uuid into u from public.agents a
    where coalesce(nullif(a.canonical_agent_id,a.id),a.id)=root having count(distinct a.user_id)=1;
  if u is not null and not exists(select 1 from public.agents a where a.user_id=u and coalesce(nullif(a.canonical_agent_id,a.id),a.id)<>root) then
    perform pg_advisory_xact_lock(hashtextextended(u::text,92164));
    update galaxy_operations.free_sales_progress p set attempts=0,retry_at=null,score=null
      where p.user_id=u and p.module_id=p_module_id and p.passed_at is null;
    get diagnostics k=row_count;
  end if;
  update public.onboarding_progress set attempts=0,score=null,answers=null
    where agent_id=p_agent_id and module_id=p_module_id and coalesce(passed,false)=false;
  get diagnostics n=row_count;
  return greatest(n,k);
end $$;

-- The original training reports can read the legacy progress records, but learners
-- cannot manufacture grades or retrieve staff answer keys over the table API.
do $policies$
declare ids uuid[]:=galaxy_operations.free_sales_module_ids(); op text;
  staff constant text:='exists(select 1 from public.user_roles r where r.user_id=(select auth.uid())
      and r.role::text in (''admin'',''manager'',''va_manager'',''va'',''recruiter''))';
begin
  drop policy if exists required_sales_quiz_keys on public.onboarding_questions;
  execute format('create policy required_sales_quiz_keys on public.onboarding_questions as restrictive for select to public
    using (module_id<>all(%L::uuid[]) or %s)',ids,staff);
  foreach op in array array['insert','update','delete'] loop
    execute format('drop policy if exists %I on public.onboarding_progress','required_sales_server_'||op);
    execute format('create policy %I on public.onboarding_progress as restrictive for %s to public %s',
      'required_sales_server_'||op,op, case op when 'insert' then format('with check(module_id<>all(%L::uuid[]) or
        (%s and not coalesce(passed,false) and coalesce(video_watched_percent,0)=0 and coalesce(attempts,0)=0
         and score is null and answers is null and completed_at is null))',ids,staff)
      when 'delete' then format('using(module_id<>all(%L::uuid[]) or %s)',ids,staff)
      else format('using(module_id<>all(%L::uuid[])) with check(module_id<>all(%L::uuid[]))',ids,ids) end);
  end loop;
end $policies$;

revoke all on function galaxy_operations.free_sales_passed_count(uuid),galaxy_operations.free_sales_course_completed(uuid),galaxy_operations.free_sales_module_ids(),
  galaxy_operations.sales_progress_json(galaxy_operations.free_sales_progress),galaxy_operations.free_sales_self(),
  galaxy_operations.sales_reporting_agent(uuid),galaxy_operations.lock_sales_lesson(uuid,uuid) from public,anon,authenticated;
revoke all on function public.galaxy_free_sales_course(),public.galaxy_sales_lesson_checkpoint(uuid,integer),
  public.galaxy_submit_sales_quiz(uuid,jsonb,uuid) from public,anon;
grant execute on function public.galaxy_free_sales_course(),public.galaxy_sales_lesson_checkpoint(uuid,integer),
  public.galaxy_submit_sales_quiz(uuid,jsonb,uuid) to authenticated;
commit;
