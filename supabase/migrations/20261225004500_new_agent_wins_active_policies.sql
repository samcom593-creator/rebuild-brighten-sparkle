-- Applicant emails said "New Galaxy agents getting paid right now: Meja got licensed 86 days ago and has already
-- written $21,594". licensed_at is the day the account was made for nearly every new agent, not a license date, and
-- none of those 15 policies was active. Count days since joining, and only policies recorded as Active.
-- Same shape (first_name, days, alp), so the email and the status-page assistant keep reading it.
create or replace function public.fn_new_agent_wins(p_limit integer default 3)
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select coalesce(jsonb_agg(w order by w.alp desc), '[]'::jsonb)
  from (
    select split_part(coalesce(nullif(btrim(ag.display_name), ''), 'A teammate'), ' ', 1) as first_name,
           ((now() at time zone 'America/Phoenix')::date - (ag.created_at at time zone 'America/Phoenix')::date) as days,
           round(sum(m.annual_premium))::bigint as alp
    from public.agents ag
    join public.mat_production_unified m on m.agent_id = ag.id
    left join public.deals d on m.origin = 'apex_native' and d.id::text = m.row_key::text
    where ag.created_at >= now() - interval '90 days'
      and ag.license_status::text = 'licensed'
      and ag.status::text = 'active'
      and coalesce(ag.is_deactivated, false) = false
      and coalesce(ag.is_inactive, false) = false
      and m.posted_date >= (ag.created_at at time zone 'America/Phoenix')::date
      -- Our own deals carry the policy status on the deal; carrier-book rows carry the carrier's status.
      and (d.policy_status_standard::text = 'Active' or (m.origin = 'carrier_book' and lower(m.status) = 'active'))
      and not public.fn_agent_is_roster_excluded(ag.id)
    group by ag.id, ag.display_name, ag.created_at
    having sum(m.annual_premium) > 0
    order by sum(m.annual_premium) desc
    limit greatest(1, least(coalesce(p_limit, 3), 10))
  ) w;
$function$;

create or replace function public.fn_unlicensed_wins_lines(p_limit integer default 3)
 returns text
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select coalesce(string_agg(format('   • *%s* joined %s days ago and has *%s* a year in active policies',
                    w->>'first_name', w->>'days', to_char((w->>'alp')::numeric, 'FM$999,999,990')), chr(10)), '')
  from jsonb_array_elements(public.fn_new_agent_wins(p_limit)) w;
$function$;

revoke all on function public.fn_new_agent_wins(integer) from public, anon, authenticated;
grant execute on function public.fn_new_agent_wins(integer) to service_role;
