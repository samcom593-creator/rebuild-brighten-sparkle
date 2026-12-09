-- Lockdown 3 of 3 (Sam 2026-12-08): agents who have not closed a deal within 7 days of first getting leads
-- should not have leads.
--
-- Rule: first lead pack granted 7+ days ago AND no deal posted since that first pack -> leads off.
-- "Off" is the existing owner pause (galaxy_operations.lead_view_pauses + lead_agent_holds): every lead they
-- hold disappears from My Leads, opening a number is refused, and no automatic pack is sent.
-- Producers are never touched: one posted deal since the first pack keeps leads on.
-- Sam/Aisha undo it in Lead Manager > resume (or lead_view_pause_set(user,false)); a resumed person is never
-- cut again by this rule. Runs hourly. Switch: system_settings leads_no_deal_cutoff_days ('0' = off).

create table if not exists galaxy_operations.lead_no_deal_cutoffs (
  user_id uuid primary key,
  cut_at timestamptz not null default now(),
  first_lead_at timestamptz not null,
  days_rule integer not null,
  open_items integer not null default 0,
  already_paused boolean not null default false,
  resumed_at timestamptz
);
alter table galaxy_operations.lead_no_deal_cutoffs enable row level security;
revoke all on galaxy_operations.lead_no_deal_cutoffs from public, anon, authenticated;

insert into public.system_settings (key, value) values ('leads_no_deal_cutoff_days', '7')
on conflict (key) do nothing;

-- Who the rule applies to right now (read-only; also used by the proof harness).
create or replace function galaxy_operations.lead_no_deal_candidates(p_days integer)
returns table (user_id uuid, first_lead_at timestamptz, open_items integer, already_paused boolean)
language sql
stable
security definer
set search_path to ''
as $$
  with first_pack as (
    select g.user_id, min(g.granted_at) as first_lead_at
    from public.lead_bundle_grants g
    group by g.user_id
  )
  select f.user_id, f.first_lead_at,
    (select count(*)::integer from public.lead_bundle_grants gg
       join public.lead_bundle_items i on i.bundle_id = gg.bundle_id and i.removed_at is null
      where gg.user_id = f.user_id and gg.revoked_at is null) as open_items,
    exists (select 1 from galaxy_operations.lead_view_pauses v where v.user_id = f.user_id) as already_paused
  from first_pack f
  where p_days > 0
    and f.first_lead_at <= now() - make_interval(days => p_days)
    and not exists (select 1 from galaxy_operations.lead_no_deal_cutoffs c where c.user_id = f.user_id)
    and not exists (select 1 from public.user_roles r where r.user_id = f.user_id and r.role::text = 'admin')
    and not exists (
      select 1
      from public.agents me
      join public.agents a on a.id = me.id or a.canonical_agent_id = me.id or a.id = me.canonical_agent_id
      join public.deals d on d.agent_id = a.id
      where me.user_id = f.user_id
        and d.posted_at is not null
        and d.posted_at >= f.first_lead_at);
$$;
revoke execute on function galaxy_operations.lead_no_deal_candidates(integer) from public, anon, authenticated;

create or replace function galaxy_operations.lead_no_deal_sweep()
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  days integer := coalesce(nullif((select s.value from public.system_settings s where s.key = 'leads_no_deal_cutoff_days'), '')::integer, 7);
  r record;
  held integer;
  cut integer := 0;
begin
  if days <= 0 then return jsonb_build_object('enabled', false); end if;
  for r in select * from galaxy_operations.lead_no_deal_candidates(days) loop
    if not r.already_paused then
      insert into public.lead_agent_holds (user_id, held_by, reason)
      values (r.user_id, null, 'No deal within 7 days of first leads')
      on conflict (user_id) where lifted_at is null do nothing;
      get diagnostics held = row_count;
      insert into galaxy_operations.lead_view_pauses (user_id, paused_by, made_hold)
      values (r.user_id, null, held > 0)
      on conflict (user_id) do nothing;
    end if;
    insert into galaxy_operations.lead_no_deal_cutoffs (user_id, first_lead_at, days_rule, open_items, already_paused)
    values (r.user_id, r.first_lead_at, days, r.open_items, r.already_paused)
    on conflict (user_id) do nothing;
    cut := cut + 1;
  end loop;
  return jsonb_build_object('enabled', true, 'days', days, 'cut', cut);
end $$;
revoke execute on function galaxy_operations.lead_no_deal_sweep() from public, anon, authenticated;

-- Resume lifts this rule's hold too, and records that the owner overrode it.
do $patch$
declare def text := pg_get_functiondef('public.lead_view_pause_set(uuid, boolean)'::regprocedure);
begin
  if def not like '%No deal within 7 days of first leads%' then
    def := replace(def,
      $a$where user_id = p_user and lifted_at is null and reason = 'Leads paused by owner';$a$,
      $a$where user_id = p_user and lifted_at is null
         and reason in ('Leads paused by owner', 'No deal within 7 days of first leads');
    end if;
    if true then
      update galaxy_operations.lead_no_deal_cutoffs set resumed_at = now()
       where user_id = p_user and resumed_at is null;$a$);
    if def not like '%No deal within 7 days of first leads%' then
      raise exception 'lead_view_pause_set body changed; patch by hand';
    end if;
    execute def;
  end if;
end $patch$;

select cron.unschedule(jobid) from cron.job where jobname = 'galaxy-leads-no-deal-7d';
select cron.schedule('galaxy-leads-no-deal-7d', '23 * * * *', 'select galaxy_operations.lead_no_deal_sweep()');

select galaxy_operations.lead_no_deal_sweep();
