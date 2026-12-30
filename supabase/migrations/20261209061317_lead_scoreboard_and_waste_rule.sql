-- Leads versus sales, and the 200-lead rule.
--
-- The owner's holder board counts a lead as "sold" only when the agent marks it sold on the lead, which almost
-- nobody does, so everyone reads as zero sales. This adds a scorecard fed by posted deals, an owner action that
-- takes every lead back from one agent, and the rule the owner set on 2026-12-08: anyone who has worked 200
-- leads since their last posted sale (or ever, if they have never posted one) loses their leads at once.
-- A sale protects for three days, so a producer who sold this morning is not cut the same afternoon.
--
-- Every removal is recorded lead by lead so it can be put back (galaxy_operations.lead_removal_restore).
-- Nothing here changes an existing function, view or table.

set local lock_timeout = '2s';

create table if not exists galaxy_operations.lead_removal_runs (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  kind text not null check (kind in ('owner', 'rule')),
  reason text not null,
  actor uuid,
  removed_at timestamptz not null default now(),
  leads_returned integer not null default 0,
  packs_closed integer not null default 0,
  shared_packs_left integer not null default 0,
  worked_since_sale integer,
  handed integer,
  sales integer,
  last_sale_at timestamptz,
  restored_at timestamptz
);
create index if not exists lead_removal_runs_user on galaxy_operations.lead_removal_runs (user_id, removed_at desc);

create table if not exists galaxy_operations.lead_removal_items (
  run_id bigint not null references galaxy_operations.lead_removal_runs (id) on delete cascade,
  item_id uuid not null,
  bundle_id uuid not null,
  status text not null,
  primary key (run_id, item_id)
);

create table if not exists galaxy_operations.lead_removal_packs (
  run_id bigint not null references galaxy_operations.lead_removal_runs (id) on delete cascade,
  grant_id uuid not null,
  bundle_id uuid not null,
  closed boolean not null,
  primary key (run_id, grant_id)
);

alter table galaxy_operations.lead_removal_runs enable row level security;
alter table galaxy_operations.lead_removal_items enable row level security;
alter table galaxy_operations.lead_removal_packs enable row level security;
revoke all on galaxy_operations.lead_removal_runs, galaxy_operations.lead_removal_items, galaxy_operations.lead_removal_packs
  from public, anon, authenticated;
grant select on galaxy_operations.lead_removal_runs, galaxy_operations.lead_removal_items, galaxy_operations.lead_removal_packs
  to service_role;

-- The rule's one number.
create or replace function galaxy_operations.lead_waste_limit()
returns integer language sql immutable set search_path = '' as $$ select 200 $$;

-- How long a posted sale protects an agent from the rule.
create or replace function galaxy_operations.lead_waste_grace()
returns interval language sql immutable set search_path = '' as $$ select interval '3 days' $$;

-- Owners and the people who run the lead desk are never cut by the rule.
create or replace function galaxy_operations.lead_rule_exempt(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.has_role(p_user, 'admin'::public.app_role)
      or exists (select 1 from public.call_access_grants g where g.user_id = p_user);
$$;

-- One row per person who has ever been handed leads. Sales are posted deals, not the "sold" mark on a lead.
-- worked_since counts the leads this person worked after their last posted sale or their last removal,
-- whichever is later; a new sale or a fresh start after a removal sets it back to zero.
create or replace function galaxy_operations.lead_scorecard()
returns table (
  user_id uuid, first_lead_at timestamptz, handed integer, live integer, unworked integer, worked integer,
  follow_ups integer, stale_unworked integer, last_worked_at timestamptz,
  sales integer, sales_all integer, last_sale_at timestamptz,
  counting_from timestamptz, worked_since integer,
  last_removed_at timestamptz, last_removed_kind text, last_removed_reason text
)
language sql stable security definer set search_path = '' as $$
  with seat as (
    select a.id as agent_id, a.user_id from public.agents a where a.user_id is not null
  ), sale as (
    select s.user_id, coalesce(d.posted_at, d.created_at) as sold_at
      from public.deals d join seat s on s.agent_id = d.agent_id
     where d.duplicate_of_deal_id is null
  ), hand as (
    select g.bundle_id, g.user_id, min(g.granted_at) as granted_at, bool_or(g.revoked_at is null) as open
      from public.lead_bundle_grants g group by g.bundle_id, g.user_id
  ), cut as (
    select distinct on (r.user_id) r.user_id, r.removed_at, r.kind, r.reason
      from galaxy_operations.lead_removal_runs r where r.restored_at is null
     order by r.user_id, r.removed_at desc
  ), mark as (
    select u.user_id,
           (select max(s.sold_at) from sale s where s.user_id = u.user_id) as last_sale_at,
           c.removed_at as last_removed_at, c.kind as last_removed_kind, c.reason as last_removed_reason
      from (select distinct h.user_id from hand h) u left join cut c on c.user_id = u.user_id
  ), tally as (
    select h.user_id,
           min(h.granted_at) as first_lead_at,
           count(*)::int as handed,
           count(*) filter (where h.open and b.archived_at is null and i.removed_at is null)::int as live,
           count(*) filter (where h.open and b.archived_at is null and i.removed_at is null and i.status = 'new')::int as unworked,
           count(*) filter (where h.open and b.archived_at is null and i.removed_at is null and i.status <> 'new')::int as worked,
           count(*) filter (where h.open and b.archived_at is null and i.removed_at is null
                              and i.status in ('callback', 'appointment'))::int as follow_ups,
           count(*) filter (where h.open and b.archived_at is null and i.removed_at is null and i.status = 'new'
                              and h.granted_at < now() - interval '3 days')::int as stale_unworked,
           max(i.status_at) filter (where i.status <> 'new' and coalesce(i.status_by, h.user_id) = h.user_id) as last_worked_at,
           count(*) filter (where i.status <> 'new' and coalesce(i.status_by, h.user_id) = h.user_id
                              and i.status_at > coalesce(greatest(m.last_sale_at, m.last_removed_at), '-infinity'::timestamptz))::int
             as worked_since
      from hand h
      join public.lead_bundles b on b.id = h.bundle_id
      join public.lead_bundle_items i on i.bundle_id = b.id
      join mark m on m.user_id = h.user_id
     group by h.user_id
  )
  select t.user_id, t.first_lead_at, t.handed, t.live, t.unworked, t.worked, t.follow_ups, t.stale_unworked, t.last_worked_at,
         (select count(*)::int from sale s where s.user_id = t.user_id and s.sold_at >= t.first_lead_at) as sales,
         (select count(*)::int from sale s where s.user_id = t.user_id) as sales_all,
         m.last_sale_at,
         greatest(m.last_sale_at, m.last_removed_at) as counting_from,
         t.worked_since, m.last_removed_at, m.last_removed_kind, m.last_removed_reason
    from tally t join mark m on m.user_id = t.user_id;
$$;

-- Take every lead back from one agent. Packs only they hold are closed and the leads return to the pool;
-- a pack shared with someone else stays with the other holder. The agent gets no automatic leads until the
-- owner resumes them.
create or replace function galaxy_operations.lead_remove_all_as(p_user uuid, p_reason text, p_actor uuid, p_kind text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_run bigint; v_items integer := 0; v_packs integer := 0; v_shared integer := 0;
  v_reason text := left(coalesce(nullif(btrim(p_reason), ''), 'Leads removed by owner'), 200);
  s record;
begin
  if p_user is null then raise exception 'Pick an agent.' using errcode = '22023'; end if;
  if p_kind not in ('owner', 'rule') then raise exception 'Unknown removal kind.' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('galaxy:lead-remove:' || p_user::text, 0));
  select c.* into s from galaxy_operations.lead_scorecard() c where c.user_id = p_user;

  insert into galaxy_operations.lead_removal_runs (user_id, kind, reason, actor, worked_since_sale, handed, sales, last_sale_at)
  values (p_user, p_kind, v_reason, p_actor, s.worked_since, s.handed, s.sales, s.last_sale_at)
  returning id into v_run;

  insert into galaxy_operations.lead_removal_packs (run_id, grant_id, bundle_id, closed)
  select v_run, g.id, g.bundle_id,
         not exists (select 1 from public.lead_bundle_grants o
                      where o.bundle_id = g.bundle_id and o.revoked_at is null and o.user_id <> p_user)
    from public.lead_bundle_grants g
   where g.user_id = p_user and g.revoked_at is null;

  with gone as (
    update public.lead_bundle_items i set removed_at = now()
     where i.removed_at is null
       and i.bundle_id in (select p.bundle_id from galaxy_operations.lead_removal_packs p where p.run_id = v_run and p.closed)
    returning i.id, i.bundle_id, i.status
  ), kept as (
    insert into galaxy_operations.lead_removal_items (run_id, item_id, bundle_id, status)
    select v_run, gone.id, gone.bundle_id, gone.status from gone
    returning bundle_id
  )
  select count(*)::int into v_items from kept;

  update public.lead_bundle_grants g set revoked_at = now(), revoked_by = p_actor
   where g.id in (select p.grant_id from galaxy_operations.lead_removal_packs p where p.run_id = v_run);

  update public.lead_bundles b set archived_at = now()
   where b.archived_at is null
     and b.id in (select p.bundle_id from galaxy_operations.lead_removal_packs p where p.run_id = v_run and p.closed);
  get diagnostics v_packs = row_count;

  select count(*)::int into v_shared from galaxy_operations.lead_removal_packs p where p.run_id = v_run and not p.closed;

  insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
  select p.bundle_id, p_user, p_actor, case when p.closed then 'archived' else 'revoked' end,
         jsonb_build_object('removal_run', v_run, 'reason', v_reason, 'kind', p_kind,
           'leads_returned', (select count(*) from galaxy_operations.lead_removal_items x where x.run_id = v_run and x.bundle_id = p.bundle_id))
    from galaxy_operations.lead_removal_packs p where p.run_id = v_run;

  insert into public.lead_agent_holds (user_id, held_by, reason) values (p_user, p_actor, v_reason)
  on conflict (user_id) where lifted_at is null
  do update set reason = excluded.reason, held_by = excluded.held_by, held_at = now();

  update galaxy_operations.lead_removal_runs
     set leads_returned = v_items, packs_closed = v_packs, shared_packs_left = v_shared
   where id = v_run;

  return jsonb_build_object('removal_run', v_run, 'leads_returned', v_items, 'packs_closed', v_packs,
                            'shared_packs_left', v_shared, 'reason', v_reason);
end $$;

-- Put one removal back. A lead that has gone to someone else since, or that may no longer be handed out,
-- stays where it is.
create or replace function galaxy_operations.lead_removal_restore(p_run bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r galaxy_operations.lead_removal_runs; x record; v_items integer := 0; v_left integer := 0;
begin
  select * into r from galaxy_operations.lead_removal_runs where id = p_run for update;
  if r.id is null then raise exception 'No such removal.' using errcode = '22023'; end if;
  if r.restored_at is not null then raise exception 'That removal was already put back.' using errcode = '22023'; end if;

  update public.lead_bundles b set archived_at = null
   where b.id in (select p.bundle_id from galaxy_operations.lead_removal_packs p where p.run_id = p_run and p.closed);
  update public.lead_bundle_grants g set revoked_at = null, revoked_by = null
   where g.id in (select p.grant_id from galaxy_operations.lead_removal_packs p where p.run_id = p_run);

  for x in
    select i.id from galaxy_operations.lead_removal_items k join public.lead_bundle_items i on i.id = k.item_id
     where k.run_id = p_run and i.removed_at is not null
       and not exists (select 1 from public.lead_bundle_items o
                        where o.phone10 = i.phone10 and o.removed_at is null and o.id <> i.id)
  loop
    begin
      update public.lead_bundle_items set removed_at = null where id = x.id;
      v_items := v_items + 1;
    exception when check_violation or raise_exception then
      v_left := v_left + 1;
    end;
  end loop;

  update public.lead_agent_holds set lifted_at = now()
   where user_id = r.user_id and lifted_at is null and reason = r.reason;
  update galaxy_operations.lead_removal_runs set restored_at = now() where id = p_run;
  return jsonb_build_object('leads_put_back', v_items, 'leads_left_out', v_left,
                            'leads_removed', r.leads_returned);
end $$;

-- The rule. Runs every few minutes; p_dry_run lists who would be cut and changes nothing.
create or replace function galaxy_operations.lead_waste_sweep(p_dry_run boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c record; v_out jsonb := '[]'::jsonb; v_res jsonb;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('galaxy:lead-waste-sweep', 0)) then
    return jsonb_build_object('skipped', 'another sweep is running');
  end if;
  for c in
    select k.* from galaxy_operations.lead_scorecard() k
     where k.live > 0 and k.worked_since >= galaxy_operations.lead_waste_limit()
       and (k.last_sale_at is null or k.last_sale_at < now() - galaxy_operations.lead_waste_grace())
       and not galaxy_operations.lead_rule_exempt(k.user_id)
     order by k.worked_since desc
  loop
    if p_dry_run then
      v_res := jsonb_build_object('would_return', c.live);
    else
      v_res := galaxy_operations.lead_remove_all_as(
        c.user_id,
        format('%s leads worked since the last sale, no sale', c.worked_since),
        null, 'rule');
    end if;
    v_out := v_out || jsonb_build_object('user_id', c.user_id, 'worked_since', c.worked_since,
                                         'live', c.live, 'sales', c.sales, 'result', v_res);
  end loop;
  return jsonb_build_object('dry_run', p_dry_run, 'limit', galaxy_operations.lead_waste_limit(), 'cut', v_out);
end $$;

-- Owner action behind "Remove all leads" on the Lead Manager.
create or replace function public.lead_remove_all(p_user uuid, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can remove an agent''s leads.' using errcode = '42501';
  end if;
  return galaxy_operations.lead_remove_all_as(p_user, p_reason, auth.uid(), 'owner');
end $$;

-- Owner view: leads against posted sales for everyone who has been handed leads.
create or replace function public.lead_scoreboard()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not public.can_view_sold_calls() then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(t) order by t.rank, t.worked_since desc, t.handed desc), '[]'::jsonb) into v
  from (
    select c.user_id,
           coalesce((select a.display_name from public.agents a where a.user_id = c.user_id
                      order by (a.canonical_agent_id is null) desc, a.created_at limit 1), 'Agent') as name,
           c.first_lead_at, c.handed, c.live, c.unworked, c.worked, c.follow_ups, c.stale_unworked, c.last_worked_at,
           c.sales, c.sales_all, c.last_sale_at, c.counting_from, c.worked_since,
           case when c.sales > 0 then round(c.handed::numeric / c.sales)::int end as leads_per_sale,
           c.last_removed_at, c.last_removed_kind, c.last_removed_reason,
           e.exempt,
           galaxy_operations.lead_waste_limit() as waste_limit,
           v.verdict,
           case v.verdict when 'waste' then 0 when 'close' then 1 when 'not_working' then 2
                          when 'removed' then 3 when 'ok' then 4 else 5 end as rank
      from galaxy_operations.lead_scorecard() c
      cross join lateral (select galaxy_operations.lead_rule_exempt(c.user_id) as exempt) e
      cross join lateral (select case
             when c.live = 0 and c.last_removed_at > now() - interval '30 days' then 'removed'
             when c.live = 0 then 'none'
             when not e.exempt and c.worked_since >= galaxy_operations.lead_waste_limit()
                  and (c.last_sale_at is null or c.last_sale_at < now() - galaxy_operations.lead_waste_grace()) then 'waste'
             when not e.exempt and c.worked_since >= galaxy_operations.lead_waste_limit() * 3 / 4 then 'close'
             when c.stale_unworked >= 25 then 'not_working'
             else 'ok' end as verdict) v
  ) t;
  return v;
end $$;

revoke all on function galaxy_operations.lead_waste_limit(), galaxy_operations.lead_waste_grace(), galaxy_operations.lead_rule_exempt(uuid),
  galaxy_operations.lead_scorecard(), galaxy_operations.lead_remove_all_as(uuid, text, uuid, text),
  galaxy_operations.lead_removal_restore(bigint), galaxy_operations.lead_waste_sweep(boolean)
  from public, anon, authenticated;
grant execute on function galaxy_operations.lead_waste_limit(), galaxy_operations.lead_waste_grace(), galaxy_operations.lead_rule_exempt(uuid),
  galaxy_operations.lead_scorecard(), galaxy_operations.lead_remove_all_as(uuid, text, uuid, text),
  galaxy_operations.lead_removal_restore(bigint), galaxy_operations.lead_waste_sweep(boolean)
  to service_role;
revoke all on function public.lead_remove_all(uuid, text), public.lead_scoreboard() from public, anon;
grant execute on function public.lead_remove_all(uuid, text), public.lead_scoreboard() to authenticated, service_role;

select cron.schedule(
  'galaxy-lead-waste-sweep', '4-59/10 * * * *',
  $job$set lock_timeout = '2s'; set statement_timeout = '60s'; select galaxy_operations.lead_waste_sweep();$job$
);
