create or replace function public.save_hub_course_progress(
  p_course_id text,
  p_item_id text,
  p_kind text,
  p_score integer default null,
  p_passed boolean default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_progress public.hub_course_progress;
begin
  if v_user_id is null then
    raise exception 'Sign in to save progress' using errcode = '42501';
  end if;

  if p_kind is null or p_kind not in ('lesson', 'quiz')
     or nullif(btrim(p_course_id), '') is null or nullif(btrim(p_item_id), '') is null
     or (p_kind = 'quiz' and (p_score is null or p_score not between 0 and 100 or p_passed is null))
     or (p_kind = 'lesson' and (p_score is not null or p_passed is not null)) then
    raise exception 'Invalid course progress' using errcode = '22023';
  end if;

  insert into public.hub_course_progress as progress
    (user_id, course_id, item_id, kind, score, passed, attempts)
  values (v_user_id, p_course_id, p_item_id, p_kind, p_score, p_passed,
          case when p_kind = 'quiz' then 1 else 0 end)
  on conflict on constraint hub_course_progress_user_course_item_key do update
  set score = greatest(progress.score, excluded.score),
      passed = case when excluded.kind = 'quiz' then coalesce(progress.passed, false) or excluded.passed
                    else progress.passed end,
      attempts = case when excluded.kind = 'quiz' and not coalesce(progress.passed, false)
                      then progress.attempts + 1 else progress.attempts end,
      updated_at = now()
  where progress.kind = excluded.kind
  returning progress.* into v_progress;

  if not found then
    raise exception 'Course item type changed' using errcode = '22023';
  end if;

  return to_jsonb(v_progress);
end;
$$;

revoke all on function public.save_hub_course_progress(text, text, text, integer, boolean) from public, anon, authenticated;
grant execute on function public.save_hub_course_progress(text, text, text, integer, boolean) to authenticated;
