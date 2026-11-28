create or replace function public.save_planner_recurring_block(
  p_id uuid,
  p_occurrence_id uuid,
  p_block_date date,
  p_title text,
  p_start_hour integer,
  p_end_hour integer,
  p_category text,
  p_notes text,
  p_recurrence text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_day integer;
  v_template public.recurring_calendar_blocks;
  v_block public.admin_calendar_blocks;
begin
  if v_user is null then
    raise exception 'Sign in to save a plan' using errcode = '42501';
  end if;

  if p_id is null or p_occurrence_id is null or p_block_date is null
    or nullif(btrim(p_title), '') is null or nullif(btrim(p_category), '') is null
    or p_start_hour is null or p_end_hour is null or p_start_hour not between 0 and 23
    or p_end_hour not between 1 and 24 or p_start_hour >= p_end_hour
    or p_recurrence is null or p_recurrence not in ('daily', 'weekly') then
    raise exception 'Invalid recurring block' using errcode = '22023';
  end if;

  if p_recurrence = 'weekly' then v_day := extract(dow from p_block_date); end if;

  insert into public.recurring_calendar_blocks
    (id, user_id, title, start_hour, end_hour, category, notes, recurrence_type, day_of_week)
  values (p_id, v_user, p_title, p_start_hour, p_end_hour, p_category, p_notes, p_recurrence, v_day)
  on conflict (id) do nothing;

  select rb.* into v_template from public.recurring_calendar_blocks rb
  where rb.id = p_id and rb.user_id = v_user
    and rb.title = p_title and rb.start_hour = p_start_hour and rb.end_hour = p_end_hour
    and rb.category = p_category and rb.notes is not distinct from p_notes
    and rb.recurrence_type = p_recurrence and rb.day_of_week is not distinct from v_day;
  if not found then raise exception 'Recurring block confirmation failed' using errcode = '23505'; end if;

  insert into public.admin_calendar_blocks
    (id, user_id, block_date, title, start_hour, end_hour, category, notes)
  values (p_occurrence_id, v_user, p_block_date, p_title, p_start_hour, p_end_hour, p_category, p_notes)
  on conflict (id) do nothing;

  select b.* into v_block from public.admin_calendar_blocks b
  where b.id = p_occurrence_id and b.user_id = v_user and b.block_date = p_block_date
    and b.title = p_title and b.start_hour = p_start_hour and b.end_hour = p_end_hour
    and b.category = p_category and b.notes is not distinct from p_notes;
  if not found then raise exception 'Day block confirmation failed' using errcode = '23505'; end if;

  return jsonb_build_object('template', to_jsonb(v_template), 'block', to_jsonb(v_block));
end;
$$;

revoke all on function public.save_planner_recurring_block(uuid, uuid, date, text, integer, integer, text, text, text)
  from public, anon, authenticated;
grant execute on function public.save_planner_recurring_block(uuid, uuid, date, text, integer, integer, text, text, text)
  to authenticated;
