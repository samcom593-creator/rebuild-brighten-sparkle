-- Putting a removal back never lasted. lead_removal_restore marks the removal as put back, the scorecard
-- then ignores it and counts every lead the person has worked since their last sale again, and the
-- 200-lead rule takes the same leads away at its next run, ten minutes later at most.
--
-- A put-back is the owner handing the leads over again, so it starts a fresh count, the same as a new pack
-- after a removal already does. The rule itself is unchanged: 200 more worked with no sale from our leads
-- and the leads come back again.
--
-- Same columns as before. One change: counting_from also looks at the latest put-back.
-- (The second half of this file makes the put-back itself finish: see lead_removal_restore below.)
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
    select s.user_id, coalesce(d.posted_at, d.created_at) as sold_at,
           coalesce(o.origin, 'ours') <> 'outside' as ours
      from public.deals d join seat s on s.agent_id = d.agent_id
      left join galaxy_operations.deal_lead_origin o on o.deal_id = d.id
     where d.duplicate_of_deal_id is null
  ), hand as (
    select g.bundle_id, g.user_id, min(g.granted_at) as granted_at, bool_or(g.revoked_at is null) as open
      from public.lead_bundle_grants g group by g.bundle_id, g.user_id
  ), cut as (
    select distinct on (r.user_id) r.user_id, r.removed_at, r.kind, r.reason
      from galaxy_operations.lead_removal_runs r where r.restored_at is null
     order by r.user_id, r.removed_at desc
  ), back as (
    select r.user_id, max(r.restored_at) as put_back_at
      from galaxy_operations.lead_removal_runs r where r.restored_at is not null
     group by r.user_id
  ), mark as (
    select u.user_id,
           (select max(s.sold_at) from sale s where s.user_id = u.user_id and s.ours) as last_sale_at,
           c.removed_at as last_removed_at, c.kind as last_removed_kind, c.reason as last_removed_reason,
           k.put_back_at as last_put_back_at
      from (select distinct h.user_id from hand h) u
      left join cut c on c.user_id = u.user_id
      left join back k on k.user_id = u.user_id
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
                              and i.status_at > coalesce(greatest(m.last_sale_at, m.last_removed_at, m.last_put_back_at),
                                                         '-infinity'::timestamptz))::int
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
         greatest(m.last_sale_at, m.last_removed_at, m.last_put_back_at) as counting_from,
         t.worked_since, m.last_removed_at, m.last_removed_kind, m.last_removed_reason
    from tally t join mark m on m.user_id = t.user_id;
$$;

-- The put-back could not finish for a pack of any size. It returned leads one statement at a time, and every
-- statement on lead_bundle_items runs the assignment guards (do-not-call, current clients, protected policies)
-- against the whole lead book. On 2026-12-09, 747 leads ran past two minutes, hit the statement limit and put
-- nothing back.
--
-- Now the whole removal goes back in one statement, so the guards run once. If a lead in it has since become
-- held (3 of those 747 had), it goes in groups of 25 and only a group with a held lead in it goes one lead at a
-- time. Same answer as before: what went back, what stayed out.
create or replace function galaxy_operations.lead_removal_restore(p_run bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r galaxy_operations.lead_removal_runs;
  v_ids uuid[]; v_part uuid[]; v_id uuid;
  v_items integer := 0; v_left integer := 0; v_n integer := 0; v_from integer := 1;
  v_step constant integer := 25;
begin
  select * into r from galaxy_operations.lead_removal_runs where id = p_run for update;
  if r.id is null then raise exception 'No such removal.' using errcode = '22023'; end if;
  if r.restored_at is not null then raise exception 'That removal was already put back.' using errcode = '22023'; end if;

  update public.lead_bundles b set archived_at = null
   where b.id in (select p.bundle_id from galaxy_operations.lead_removal_packs p where p.run_id = p_run and p.closed);
  update public.lead_bundle_grants g set revoked_at = null, revoked_by = null
   where g.id in (select p.grant_id from galaxy_operations.lead_removal_packs p where p.run_id = p_run);

  -- a lead that has gone to someone else since stays there
  select coalesce(array_agg(i.id order by i.id), '{}'::uuid[]) into v_ids
    from galaxy_operations.lead_removal_items k join public.lead_bundle_items i on i.id = k.item_id
   where k.run_id = p_run and i.removed_at is not null
     and not exists (select 1 from public.lead_bundle_items o
                      where o.phone10 = i.phone10 and o.removed_at is null and o.id <> i.id);

  begin
    update public.lead_bundle_items set removed_at = null where id = any(v_ids);
    get diagnostics v_items = row_count;
  exception when check_violation or raise_exception or unique_violation then
    v_items := 0;
    while v_from <= cardinality(v_ids) loop
      v_part := v_ids[v_from : v_from + v_step - 1];
      begin
        update public.lead_bundle_items set removed_at = null where id = any(v_part);
        get diagnostics v_n = row_count;
        v_items := v_items + v_n;
      exception when check_violation or raise_exception or unique_violation then
        foreach v_id in array v_part loop
          begin
            update public.lead_bundle_items set removed_at = null where id = v_id;
            v_items := v_items + 1;
          exception when check_violation or raise_exception or unique_violation then
            v_left := v_left + 1;
          end;
        end loop;
      end;
      v_from := v_from + v_step;
    end loop;
  end;

  update public.lead_agent_holds set lifted_at = now()
   where user_id = r.user_id and lifted_at is null and reason = r.reason;
  update galaxy_operations.lead_removal_runs set restored_at = now() where id = p_run;
  return jsonb_build_object('leads_put_back', v_items, 'leads_left_out', v_left,
                            'leads_removed', r.leads_returned);
end $$;
revoke all on function galaxy_operations.lead_removal_restore(bigint) from public, anon, authenticated;
