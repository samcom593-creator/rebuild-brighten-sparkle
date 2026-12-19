-- Required sales course: the two ReadyMode lessons (3 and 4 of 6) leave the course.
-- ReadyMode closed our account on 2026-12-10 and Sam ruled no dialer how-to for agents (2026-12-09).
-- Two complete non-dialer lessons take their places, cut from "Your first Galaxy shift" (Samuel James):
--   3. First Shift: Your Lead and the Carrier Question   (a8e1...0005, 51 s, 3 questions)
--   4. First Shift: Quote, Callback and the Saved Deal   (a8e1...0006, 71 s, 3 questions)
-- The course stays six lessons. Nobody loses a pass: a learner who passed the ReadyMode lesson that held a
-- slot keeps credit for that slot (measured 2026-12-19: 73 learners, 0 counts drop, 13 complete before and after).
-- No progress row is written, changed or deleted. Nothing is sent.
begin;
set local lock_timeout = '2s';

insert into public.onboarding_modules(id,order_index,title,description,video_url,pass_threshold,is_active,phase_key,
  duration_seconds,learning_objectives,transcript_segments,transcript_kind,media_has_audio,poster_url,video_parts,is_required)
values
  ('a8e10000-0000-4000-8000-000000000005'::uuid,2,'First Shift: Your Lead and the Carrier Question','Open an assigned lead, start with the approved opening, and answer a client who asks for a carrier you can’t offer.','https://galaxyfinancial.org/media/agent-training/2026-12-19/first-shift-lead.mp4',80,true,'systems',51,
   '["Confirm the carriers and products you’re cleared to sell before you call", "Open an assigned lead and check the client’s state, local time and contact details", "Answer a carrier request with the options you’re authorized to offer"]'::jsonb,
   '[{"text": "The phone rings.", "time": "0:00"}, {"text": "Your client asks for a carrier you don’t have.", "time": "0:01"}, {"text": "What do you say?", "time": "0:02"}, {"text": "Keep that question in mind.", "time": "0:03"}, {"text": "We’re going to take one practice call from your first hello to a saved deal.", "time": "0:05"}, {"text": "This is Samuel James, Galaxy Financial’s managing partner.", "time": "0:08"}, {"text": "Welcome to your first shift.", "time": "0:10"}, {"text": "Before you call anyone, find the carriers you’re actually cleared to sell.", "time": "0:12"}, {"text": "Here’s the rule.", "time": "0:15"}, {"text": "If Ethos is your only approved option, you sell only through Ethos.", "time": "0:16"}, {"text": "Check your appointment and the products you can write in the client’s state.", "time": "0:19"}, {"text": "If anything is pending or unclear, have your manager confirm it before you quote or take an application.", "time": "0:22"}, {"text": "In Galaxy, open My Leads.", "time": "0:26"}, {"text": "Pick a record assigned to you and check the client’s state, local time, and contact details.", "time": "0:27"}, {"text": "An empty list means there’s nothing assigned here yet.", "time": "0:31"}, {"text": "Ask your manager for your queue before you dial.", "time": "0:33"}, {"text": "When someone answers, introduce yourself with the approved opening.", "time": "0:35"}, {"text": "Ask who they want to protect, then give them time to answer.", "time": "0:37"}, {"text": "Back to our client.", "time": "0:40"}, {"text": "They ask about a different carrier, and you only have Ethos.", "time": "0:41"}, {"text": "What do you say?", "time": "0:43"}, {"text": "Try this: I’m appointed through Ethos.", "time": "0:45"}, {"text": "I can show you the options I’m authorized to offer.", "time": "0:46"}, {"text": "If those don’t fit, I’ll check with my manager about a next step.", "time": "0:49"}]'::jsonb,
   'edited-transcript',true,'https://galaxyfinancial.org/media/agent-training/2026-12-19/first-shift-lead.jpg','[]'::jsonb,true),
  ('a8e10000-0000-4000-8000-000000000006'::uuid,3,'First Shift: Quote, Callback and the Saved Deal','Quote and apply in your own agent portal, save a callback that helps, and post the written deal the right way.','https://galaxyfinancial.org/media/agent-training/2026-12-19/first-shift-deal.mp4',80,true,'systems',71,
   '["Create a quote and resume the same application if a call drops", "Save a callback with the time, the time zone and one useful note", "Post the written deal with the monthly premium entered correctly"]'::jsonb,
   '[{"text": "If you’re approved for Ethos and the client wants a quote, open Quote and application in your own agent portal.", "time": "0:00"}, {"text": "Select the eligible product and choose Create quote.", "time": "0:04"}, {"text": "Read the coverage amount and the payment frequency together.", "time": "0:06"}, {"text": "Let the client decide whether to continue.", "time": "0:09"}, {"text": "For an assisted case, choose Start application.", "time": "0:10"}, {"text": "Enter the client’s answers as given.", "time": "0:12"}, {"text": "The client completes their own signature and payment steps.", "time": "0:14"}, {"text": "If you get disconnected, open Customers and resume the existing application.", "time": "0:16"}, {"text": "Check its current status before telling the client what happened.", "time": "0:19"}, {"text": "Sometimes the answer is call me Friday.", "time": "0:22"}, {"text": "Choose a callback, confirm the time zone, and save one useful note: Friday at two Central, review the coverage amount.", "time": "0:23"}, {"text": "If they ask you to stop, choose Do Not Call.", "time": "0:28"}, {"text": "If you have a written case, open Post a Deal in Galaxy.", "time": "0:30"}, {"text": "Find the existing client, confirm the writing agent, and copy the carrier, product and application identifier from the case.", "time": "0:32"}, {"text": "A quote alone goes in your follow-up.", "time": "0:37"}, {"text": "Post the deal when you have the written application.", "time": "0:39"}, {"text": "Quick check.", "time": "0:41"}, {"text": "The policy is twenty-five thousand dollars of coverage and seventy-five dollars a month.", "time": "0:42"}, {"text": "What goes in the monthly premium field?", "time": "0:45"}, {"text": "Seventy-five dollars.", "time": "0:47"}, {"text": "Galaxy annualizes it to nine hundred.", "time": "0:49"}, {"text": "Twenty-five thousand is the face amount.", "time": "0:50"}, {"text": "Review the dates, payment frequency and any agreed split.", "time": "0:52"}, {"text": "Select Post and wait for Deal saved.", "time": "0:55"}, {"text": "Open My Deals and match the record to the carrier case.", "time": "0:56"}, {"text": "If you see queued offline, reconnect and check for the saved deal before you try again.", "time": "0:58"}, {"text": "You’re ready for your first block.", "time": "1:02"}, {"text": "Confirm your carrier, open one assigned lead and connect your headset.", "time": "1:03"}, {"text": "One authorized conversation.", "time": "1:06"}, {"text": "One clear outcome.", "time": "1:07"}, {"text": "Open My Leads and start there.", "time": "1:09"}]'::jsonb,
   'edited-transcript',true,'https://galaxyfinancial.org/media/agent-training/2026-12-19/first-shift-deal.jpg','[]'::jsonb,true)
on conflict (id) do update set order_index=excluded.order_index,title=excluded.title,description=excluded.description,
  video_url=excluded.video_url,pass_threshold=excluded.pass_threshold,is_active=excluded.is_active,phase_key=excluded.phase_key,
  duration_seconds=excluded.duration_seconds,learning_objectives=excluded.learning_objectives,
  transcript_segments=excluded.transcript_segments,transcript_kind=excluded.transcript_kind,
  media_has_audio=excluded.media_has_audio,poster_url=excluded.poster_url,video_parts=excluded.video_parts,
  is_required=excluded.is_required;

insert into public.onboarding_questions(id,module_id,question,options,correct_answer,explanation,order_index)
values
  ('a8e15000-0000-4000-8000-000000000001'::uuid,'a8e10000-0000-4000-8000-000000000005'::uuid,'Your list in My Leads is empty. What do you do?','["Call numbers from an old list", "Ask your manager for your queue before you dial", "Post a practice deal", "Wait until tomorrow"]'::jsonb,1,'An empty list means nothing is assigned to you yet. Your manager gives you your queue.',1),
  ('a8e15000-0000-4000-8000-000000000002'::uuid,'a8e10000-0000-4000-8000-000000000005'::uuid,'Someone answers. After the approved opening, what comes next?','["Quote a price right away", "Ask who they want to protect, then give them time to answer", "Read every product you know", "Ask them to call you back"]'::jsonb,1,'Ask who they want to protect, then let them answer.',2),
  ('a8e15000-0000-4000-8000-000000000003'::uuid,'a8e10000-0000-4000-8000-000000000005'::uuid,'You’re appointed only through Ethos and the client asks about a different carrier. What do you say?','["Tell them that carrier isn’t worth it", "Write it under another agent’s login", "“I’m appointed through Ethos. I can show you the options I’m authorized to offer. If those don’t fit, I’ll check with my manager about a next step.”", "End the call"]'::jsonb,2,'Offer only what you’re authorized to sell, and bring your manager in for anything else.',3),
  ('a8e15000-0000-4000-8000-000000000004'::uuid,'a8e10000-0000-4000-8000-000000000006'::uuid,'A client says “call me Friday.” What do you save?','["Nothing, you’ll remember", "A callback with the time, the time zone and one useful note", "A posted deal", "A Do Not Call result"]'::jsonb,1,'For example: Friday at two Central, review the coverage amount.',1),
  ('a8e15000-0000-4000-8000-000000000005'::uuid,'a8e10000-0000-4000-8000-000000000006'::uuid,'When do you post the deal in Galaxy?','["As soon as you send a quote", "When you have the written application", "Only after the policy is in force", "At the end of the week"]'::jsonb,1,'A quote alone goes in your follow-up. Post the deal when you have the written application.',2),
  ('a8e15000-0000-4000-8000-000000000006'::uuid,'a8e10000-0000-4000-8000-000000000006'::uuid,'The policy is $25,000 of coverage at $75 a month. What goes in the monthly premium field?','["$25,000", "$900", "$75", "$2,083"]'::jsonb,2,'Enter 75. Galaxy annualizes it to 900, and 25,000 is the face amount.',3)
on conflict (id) do update set module_id=excluded.module_id,question=excluded.question,options=excluded.options,
  correct_answer=excluded.correct_answer,explanation=excluded.explanation,order_index=excluded.order_index;

-- The ReadyMode lessons stay on file with their history; they just stop being offered.
update public.onboarding_modules set is_active=false
 where id in ('a8e10000-0000-4000-8000-000000000001','a8e10000-0000-4000-8000-000000000002') and is_active;

-- The Ethos quiz used the old dialer's name in a wrong answer. Same position, same answer key.
update public.onboarding_questions set options=jsonb_set(options,'{2}',to_jsonb('Your call count for the day'::text))
 where id='a8e14000-0000-4000-8000-000000000003' and options->>2='The number of completed calls in ReadyMode';

create or replace function galaxy_operations.free_sales_module_ids() returns uuid[]
language sql immutable set search_path='' as $$select array[
  '262a15a3-463b-48d7-965f-9ec18b5a8567','fe1ebd29-c76c-4bf3-a5d4-fb80f39960e1',
  'a8e10000-0000-4000-8000-000000000005','a8e10000-0000-4000-8000-000000000006',
  'a8e10000-0000-4000-8000-000000000003','a8e10000-0000-4000-8000-000000000004'
]::uuid[]$$;

-- The lesson that held a slot before 2026-12-19. A pass recorded on it still counts for that slot.
create or replace function galaxy_operations.free_sales_legacy_module(p_module uuid) returns uuid
language sql immutable set search_path='' as $$
  select case p_module
    when 'a8e10000-0000-4000-8000-000000000005'::uuid then 'a8e10000-0000-4000-8000-000000000001'::uuid
    when 'a8e10000-0000-4000-8000-000000000006'::uuid then 'a8e10000-0000-4000-8000-000000000002'::uuid
  end
$$;

create or replace function galaxy_operations.free_sales_passed_count(p_user uuid) returns integer
language sql stable set search_path='' as $$
  select count(*)::integer from unnest(galaxy_operations.free_sales_module_ids()) f(id)
  where exists(select 1 from galaxy_operations.free_sales_progress p where p.user_id=p_user
    and p.module_id in (f.id, galaxy_operations.free_sales_legacy_module(f.id))
    and p.watched_at is not null and p.passed_at is not null)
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
    'questions',q.items,'progress',galaxy_operations.sales_progress_json(
      case when p.passed_at is null and lp.user_id is not null then lp else p end))) order by f.ord),
    'passed_count',count(*) filter (where p.passed_at is not null or lp.user_id is not null),
    'complete',count(*) filter (where p.passed_at is not null or lp.user_id is not null)=6) into result
  from unnest(galaxy_operations.free_sales_module_ids()) with ordinality f(id,ord)
  join public.onboarding_modules m on m.id=f.id and m.is_active and m.duration_seconds>0
  left join galaxy_operations.free_sales_progress p on p.user_id=u and p.module_id=m.id
  left join galaxy_operations.free_sales_progress lp on lp.user_id=u
    and lp.module_id=galaxy_operations.free_sales_legacy_module(m.id) and lp.watched_at is not null and lp.passed_at is not null
  cross join lateral (select jsonb_agg(jsonb_build_object('id',x.id,'question',x.question,'options',x.options,
    'order_index',x.order_index) order by x.order_index,x.id) as items from public.onboarding_questions x where x.module_id=m.id) q
  where q.items is not null;
  if coalesce(jsonb_array_length(result->'modules'),0)<>6 then
    raise exception 'A required lesson or quiz is unavailable. Your saved progress is safe.';
  end if;
  return result;
end $$;

create or replace function galaxy_operations.lock_sales_lesson(p_user uuid,p_module uuid) returns integer
language plpgsql volatile set search_path='' as $$
declare ids uuid[]:=galaxy_operations.free_sales_module_ids(); seconds integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,92164));
  select m.duration_seconds into seconds from public.onboarding_modules m
    where m.id=p_module and m.id=any(ids) and m.is_active and m.duration_seconds>0;
  if seconds is null then raise invalid_parameter_value using message='Select one of the six required lessons.'; end if;
  if exists(select 1 from unnest(ids) with ordinality f(id,ord) where f.ord<array_position(ids,p_module)
    and not exists(select 1 from galaxy_operations.free_sales_progress p where p.user_id=p_user
      and p.module_id in (f.id, galaxy_operations.free_sales_legacy_module(f.id)) and p.passed_at is not null))
  then raise insufficient_privilege using message='Pass the previous lesson first.'; end if;
  return seconds;
end $$;

-- Re-create the server-only progress and answer-key policies over the new lessons, still covering the
-- retired ReadyMode lessons so their history and answer keys stay protected.
do $policies$
declare ids uuid[]:=galaxy_operations.free_sales_module_ids()
    ||array['a8e10000-0000-4000-8000-000000000001','a8e10000-0000-4000-8000-000000000002']::uuid[]; op text;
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

revoke all on function galaxy_operations.free_sales_module_ids(),galaxy_operations.free_sales_legacy_module(uuid),
  galaxy_operations.free_sales_passed_count(uuid),galaxy_operations.lock_sales_lesson(uuid,uuid) from public,anon,authenticated;
revoke all on function public.galaxy_free_sales_course() from public,anon;
grant execute on function public.galaxy_free_sales_course() to authenticated;
commit;
