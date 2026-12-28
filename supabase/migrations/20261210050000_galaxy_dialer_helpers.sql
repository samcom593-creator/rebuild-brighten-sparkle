-- Galaxy Dialer: "merge in someone to help or close" (Sam, 2026-12-09).
-- The teammates an agent on a live call can ring into the call. The dialer does the three-way (agent API
-- transfer_conference DIAL_WITH_CUSTOMER); this only says who is reachable and how they are doing.
-- Phone comes from the agent's profile. Agents without a number on file are listed so the caller knows to ask for one.

create or replace function public.galaxy_dialer_helpers()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  if not (public.is_active_agent_login() or public.is_owner() or public.api_is_admin_role()) then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(h) order by h.on_dialer desc, h.owner desc, h.deals_30d desc, h.name)
    from (
      select a.id as agent_id,
             coalesce(nullif(btrim(a.display_name), ''), a.agent_code) as name,
             right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 10) as phone,
             exists (select 1 from public.dialer_agent_logins l join public.dialer_agent_state s on s.dialer_user = l.dialer_user
                     where l.user_id = a.user_id and s.updated_at > now() - interval '3 minutes' and s.status not in ('offline', 'dead', 'problem')) as on_dialer,
             (select count(*) from public.deals d join public.agents x on x.id = d.agent_id
              where coalesce(x.canonical_agent_id, x.id) = a.id and d.duplicate_of_deal_id is null
                and coalesce(d.posted_at, d.submitted_at, d.created_at) >= now() - interval '30 days')::int as deals_30d,
             exists (select 1 from public.agent_ethos_contract_status s where s.agent_id = a.id and s.state = 'owner') as owner
      from public.agents a
      left join public.profiles p on p.user_id = a.user_id
      where a.status = 'active' and a.canonical_agent_id is null and a.user_id is not null and a.user_id <> uid
    ) h
    where length(h.phone) = 10 or h.on_dialer
  ), '[]'::jsonb);
end $$;
revoke all on function public.galaxy_dialer_helpers() from public, anon;
grant execute on function public.galaxy_dialer_helpers() to authenticated;
