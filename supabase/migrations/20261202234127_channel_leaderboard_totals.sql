-- Capture the complete team before limiting the weekly Slack podium to five names.
create or replace function public.fn_enqueue_weekly_leaderboard(p_week_start date default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_start date := coalesce(p_week_start, date_trunc('week', v_today)::date - 7);  -- last completed Mon-Sun
  v_end date;
  v_entries jsonb;
  v_team_ap numeric;
  v_agent_count bigint;
  v_event_id uuid;
begin
  if coalesce(auth.role(), '') not in ('service_role', '') and not coalesce(public.apex_is_admin(), false) then
    raise exception 'service role or admin required' using errcode = '42501';
  end if;
  v_end := v_start + 6;
  if v_end >= v_today then
    return jsonb_build_object('ok', false, 'reason', 'week not complete', 'week_start', v_start);
  end if;
  if exists (select 1 from public.channel_celebration_ledger l
             where l.kind = 'weekly_leaderboard' and l.subject_key = 'org' and l.period_key = v_start::text) then
    return jsonb_build_object('ok', true, 'reason', 'already handled', 'week_start', v_start);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('rank', rnk, 'firstName', first_name, 'alp', round(alp)) order by rnk) filter (where rnk <= 5), '[]'::jsonb),
         coalesce(sum(alp), 0), count(*)
    into v_entries, v_team_ap, v_agent_count
  from (
    select row_number() over (order by sum(m.annual_premium) desc, a.id) as rnk,
           split_part(coalesce(nullif(btrim(a.display_name), ''), 'Galaxy producer'), ' ', 1) as first_name,
           sum(m.annual_premium) as alp
    from public.mat_production_unified m
    join public.agents a on a.id = coalesce(public.fn_canonical_agent_id(m.agent_id), m.agent_id)
    where m.posted_date between v_start and v_end
      and lower(coalesce(m.status, '')) not in
          ('lapsed', 'cancelled', 'canceled', 'charged_back', 'chargeback', 'withdrawn', 'not_taken', 'declined', 'terminated')
      and a.status::text = 'active'
      and coalesce(a.is_deactivated, false) = false
      and coalesce(a.is_inactive, false) = false
      and not public.fn_agent_is_roster_excluded(a.id)
    group by a.id, a.display_name
    having sum(m.annual_premium) > 0
  ) t;

  if jsonb_array_length(v_entries) = 0 then
    insert into public.channel_celebration_ledger(kind, subject_key, period_key, tier, state, reason)
    values ('weekly_leaderboard', 'org', v_start::text, 0, 'skipped', 'no posted production that week')
    on conflict do nothing;
    return jsonb_build_object('ok', true, 'reason', 'no production', 'week_start', v_start);
  end if;

  insert into public.outbox_events(aggregate_type, aggregate_id, event_type, destination, payload, idempotency_key, correlation_id)
  values ('leaderboard', md5('leaderboard.weekly:' || v_start::text)::uuid, 'leaderboard.weekly', 'slack',
          jsonb_build_object(
            'weekLabel', to_char(v_start, 'Mon FMDD') || ' – ' || to_char(v_end, 'Mon FMDD'),
            'entries', v_entries, 'teamAP', v_team_ap, 'agentCount', v_agent_count,
            'openUrl', 'https://apex-financial.org/dashboard/production'),
          'leaderboard.weekly:' || v_start::text || ':slack', gen_random_uuid())
  on conflict (idempotency_key) do nothing
  returning id into v_event_id;
  insert into public.channel_celebration_ledger(kind, subject_key, period_key, tier, state, outbox_event_id)
  values ('weekly_leaderboard', 'org', v_start::text, 0, 'enqueued', v_event_id)
  on conflict do nothing;
  return jsonb_build_object('ok', true, 'week_start', v_start, 'entries', jsonb_array_length(v_entries), 'outbox_event_id', v_event_id);
end;
$function$;

-- Print seven featured producers while counting the full ranked team.
create or replace function galaxy_operations.production_poster_report(p_day date)
returns jsonb language sql stable security definer set search_path = '' as $$
  with report as materialized (select galaxy_operations.production_recognition_report(p_day, true, null) as v)
  select v || jsonb_build_object(
    'headline', coalesce((select headline from galaxy_operations.production_poster_headlines
      where (kind = 'edition' and day = p_day) or (kind = 'default' and day <= p_day)
      order by (kind = 'edition') desc, day desc limit 1), 'One Day Production'),
    'agent_count', jsonb_array_length(v->'producers'),
    'producers', coalesce((
      select jsonb_agg(p.item || jsonb_build_object('first_month',
        coalesce(p_day - h.hire_day between 0 and 29, false)) order by p.ord)
      from jsonb_array_elements(v->'producers') with ordinality p(item, ord)
      left join galaxy_operations.verified_agent_hire_dates h on h.agent_id = (p.item->>'id')::uuid
      where p.ord <= 7
    ), '[]'::jsonb)
  ) from report;
$$;
