-- After #603, #607 and #613. The worker owns allocation. Reads and owner switches never fill a pack.
insert into public.system_settings(key,value) values
  ('stock_floor','3000'),('stock_deal_days','2'),('stock_rotation_days','7')
on conflict (key) do nothing;

create table if not exists galaxy_operations.stock_control (
  agent_id uuid primary key references public.agents(id),
  forced boolean, changed_at timestamptz, changed_by uuid,
  bundle_id uuid references public.lead_bundles(id),
  checked_at timestamptz, due_at timestamptz, added integer, shortage boolean, blocked boolean
);
alter table galaxy_operations.stock_control enable row level security;
revoke all on galaxy_operations.stock_control from public, anon, authenticated;

-- The book is too expensive to expand per seller. Refresh only the state evidence
-- once per hour in a separate worker tick. Never infer a license from a phone.
create table if not exists galaxy_operations.stock_written_states (
  singleton boolean primary key default true check(singleton),
  refreshed_at timestamptz not null, by_agent jsonb not null
);
alter table galaxy_operations.stock_written_states enable row level security;
revoke all on galaxy_operations.stock_written_states from public, anon, authenticated;

create or replace view galaxy_operations.stock_rules as
with settings as (
  select greatest(1,coalesce(max(value::int) filter(where key='stock_floor'),3000)) as target,
         greatest(1,coalesce(max(value::int) filter(where key='stock_deal_days'),2)) as days
  from public.system_settings where key in ('stock_floor','stock_deal_days')
), sales as (
  select coalesce(s.canonical_agent_id,s.id) as agent_id,
    (max(d.posted_at) at time zone 'America/Phoenix')::date as sold
  from public.deals d
  left join public.pipeline_flip_referrals f on f.deal_id=d.id
  join public.agents s on s.id=coalesce(f.referrer_agent_id,d.agent_id)
  where d.posted_at<=now() and d.duplicate_of_deal_id is null
    and d.status::text not in ('draft','duplicate')
  group by 1
)
select a.id as agent_id,a.user_id,s.sold,k.target,k.days,c.forced,c.bundle_id,
  c.checked_at,c.due_at,c.shortage,c.blocked,
  coalesce(c.forced,s.sold >= (now() at time zone 'America/Phoenix')::date-(k.days-1),false) as stocked
from public.agents a cross join settings k
left join sales s on s.agent_id=a.id
left join galaxy_operations.stock_control c on c.agent_id=a.id
where a.user_id is not null and coalesce(a.canonical_agent_id,a.id)=a.id
  and a.status::text='active' and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
  and (coalesce(a.account_mode,'agent')<>'admin' or a.user_id='71826bba-5577-4810-a226-1f6f2ad5288a')
  and a.id::text not like '431dff0d%' and a.user_id::text not like '75b17131%';
revoke all on galaxy_operations.stock_rules from public,anon,authenticated;

-- A standing pack outlives the qualifying sale. Do not let a timer take it
-- back on day three. Revocation and explicit owner holds remain authoritative.
create or replace function galaxy_operations.stock_protected(p_user uuid)
returns boolean language sql stable set search_path='' as $$
  select exists(select from galaxy_operations.stock_rules r where r.user_id=p_user and r.stocked)
    or exists(select from public.lead_bundle_grants g join public.lead_bundles b on b.id=g.bundle_id
      where g.user_id=p_user and g.revoked_at is null and b.archived_at is null
        and b.criteria->>'pool'='producer_stock'
        and exists(select from public.lead_bundle_items i where i.bundle_id=b.id and i.removed_at is null
          and i.status in ('new','no_answer','callback','appointment')))
$$;
revoke all on function galaxy_operations.stock_protected(uuid) from public,anon,authenticated;

-- Phone uniqueness covers different packs. Reject sharing a single stock
-- pack too, except for the existing verified mirror of the owner's login.
create or replace function galaxy_operations.single_stock_recipient()
returns trigger language plpgsql security definer set search_path='' as $$
declare seller uuid;
begin
  if new.revoked_at is not null then return new; end if;
  select a.user_id into seller from public.lead_bundles b
    left join public.agents a on a.id::text=b.criteria->>'agent_id'
    where b.id=new.bundle_id and b.criteria->>'pool'='producer_stock';
  if found and seller is distinct from new.user_id and not coalesce(
    seller='71826bba-5577-4810-a226-1f6f2ad5288a'
    and new.user_id='811fc5f4-05f4-446e-a916-445ce7fd051f'
    and galaxy_operations.is_sam_login_mirror(new.bundle_id,new.user_id),false) then
    raise exception 'This pack already belongs to another seller.' using errcode='42501';
  end if;
  return new;
end $$;
revoke all on function galaxy_operations.single_stock_recipient() from public,anon,authenticated;
drop trigger if exists check_stock_recipient on public.lead_bundle_grants;
create trigger check_stock_recipient before insert or update of user_id,bundle_id,revoked_at
on public.lead_bundle_grants for each row execute function galaxy_operations.single_stock_recipient();

create or replace function galaxy_operations.delivery_states(p_agent uuid)
returns table(states text[],source text,home text) language sql stable set search_path='' as $$
  select case when a.license_status::text='unlicensed'
      then array(select t.state::text from public.us_state_timezones t order by t.state)
      else array(
        select st from unnest(coalesce(s.states,'{}') || array(
          select jsonb_array_elements_text(w.by_agent->a.id::text)
          from galaxy_operations.stock_written_states w where w.refreshed_at>now()-interval '2 hours'
        )) with ordinality ordered(st,priority)
        where st in (select state from public.us_state_timezones)
        group by st order by min(priority)
      ) end,
    case when a.license_status::text='unlicensed' then 'home_then_national' else coalesce(s.source,'written_policy') end,
    case when a.license_status::text='unlicensed' then
      coalesce((select t.state::text from public.us_state_timezones t where t.state=upper(btrim(pr.state))),s.states[1])
      when upper(btrim(pr.state))=any(s.states) then upper(btrim(pr.state)) end
  from public.agents a left join public.profiles pr on pr.id=a.profile_id
  left join lateral public.fn_agent_lead_states(a.id) s on true
  where a.id=p_agent and a.license_status::text in ('licensed','unlicensed')
$$;
revoke all on function galaxy_operations.delivery_states(uuid) from public,anon,authenticated;

create or replace function galaxy_operations.lead_stock(p_user uuid,p_states text[],p_hours boolean)
returns table(stock int, callable int, opens_at timestamptz, stale int, live int, untouched int)
language sql stable set search_path = '' as $$
  with cards as materialized (
    select i.id,i.status,i.phone10,i.attrs->>'replaced_phone10' prior_phone,
      upper(btrim(i.state)) st,i.callback_at,g.granted_at,b.criteria->>'pool' as pool
    from public.lead_bundle_grants g
    join public.lead_bundles b on b.id=g.bundle_id and b.archived_at is null
    join public.lead_bundle_items i on i.bundle_id=b.id and i.removed_at is null
    where g.user_id=p_user and g.revoked_at is null
  ), available as materialized (
    select c.st,count(*)::int n,
      count(*) filter(where c.status='new')::int fresh,
      count(*) filter(where c.status='new' and c.pool is distinct from 'producer_stock' and c.granted_at<now()-interval '3 days')::int old_n
    from cards c
    where c.st=any(p_states) and c.status in ('new','no_answer','callback','appointment')
      and (c.callback_at is null or c.callback_at<=now()) and c.phone10 ~ '^[0-9]{10}$'
      and not exists(select from public.lead_contact_dnc d where d.phone10 in (c.phone10,c.prior_phone))
      and not exists(select from galaxy_operations.my_leads_blocked_items x where x.item_id=c.id)
      and not exists(
        select from public.mat_lead_pool m where m.phone10=c.phone10 and (
          m.flags @> '{"true_dnc":true}' or
          (m.flags @> '{"current_client":true}' and not exists(
            select from galaxy_operations.my_leads_released_phones f where f.phone10=m.phone10)) or
          (m.flags @> '{"import_review_required":true}' and
            galaxy_operations.import_review_active(m.source,m.lead_id,m.phone10,m.flags))))
    group by c.st
  )
  select coalesce(sum(a.n),0)::int,coalesce(sum(a.n) filter(where w.callable),0)::int,
    min(w.opens_at),coalesce(sum(a.old_n),0)::int,(select count(*)::int from cards),coalesce(sum(a.fresh),0)::int
  from available a left join lateral public.lead_calling_window(a.st,null) w on p_hours
$$;
revoke all on function galaxy_operations.lead_stock(uuid,text[],boolean) from public,anon,authenticated;

-- Keep explicit reviews in force. Check the live, in-state denominator only
-- for a seller the current metrics would pause.
CREATE OR REPLACE FUNCTION galaxy_operations.fresh_lead_allocation_paused(p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select galaxy_operations.lead_under_review(p_user) or case when exists (
    select from galaxy_operations.lead_use_metrics m where m.user_id=p_user
      and m.calculated_at>now()-interval '1 hour' and m.stale_unworked>=25 and m.stale_unworked*5>=m.inventory*4
      and not galaxy_operations.lead_rule_exempt(p_user))
    then not galaxy_operations.stock_protected(p_user) and exists (
      select from public.agents a
      cross join lateral galaxy_operations.delivery_states(a.id) s
      cross join lateral galaxy_operations.lead_stock(p_user,s.states,false) l
      where a.user_id=p_user and coalesce(a.canonical_agent_id,a.id)=a.id
        and l.stale>=25 and l.stale*5>=l.stock*4)
    else false end
$function$;

-- The morning path keeps its own limit and roster. The worker can restrict
-- this same decision to one seller. NULL means the private seller roster.

create or replace function galaxy_operations.stock_routes(p_recent boolean,p_agent uuid)
returns table(agent_id uuid,user_id uuid,full_name text,mode text,last_sign_in_at timestamptz,
  license_states text[],state_source text,stock int,live int,callable int,opens_at timestamptz,untouched int,reason text)
language sql stable set search_path = '' set jit=off as $$
  with pop as materialized (
    select a.id,a.user_id,coalesce(a.account_mode,'agent') as mode,
      coalesce(nullif(btrim(a.display_name),''),nullif(btrim(pr.full_name),''),'there') as full_name,
      u.last_sign_in_at,a.license_status::text='licensed' licensed,
      galaxy_operations.lead_view_paused(a.user_id) paused
    from public.agents a left join auth.users u on u.id=a.user_id
    left join public.profiles pr on pr.id=a.profile_id
    where (p_agent is null or a.id=p_agent) and a.status::text='active' and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
      and coalesce(a.canonical_agent_id,a.id)=a.id and (coalesce(a.account_mode,'agent')<>'admin'
        or (p_recent is distinct from false and a.user_id='71826bba-5577-4810-a226-1f6f2ad5288a'))
      and (a.user_id is null or not public.is_placeholder_agent(a.agent_code,a.user_id))
      and not public.fn_agent_is_roster_excluded(a.id)
      and a.id::text not like '431dff0d%' and coalesce(a.user_id::text,'') not like '75b17131%'
      and case when p_recent is null then a.user_id is not null and a.license_status::text in ('licensed','unlicensed')
        when p_recent then (u.last_sign_in_at>=now()-interval '7 days' or exists(
          select from galaxy_operations.stock_rules r where r.agent_id=a.id and r.stocked))
        and not public.fn_agent_is_suspended(a.id) and not public.fn_user_is_suspended(u.id)
        and not public.fn_user_login_blocked(u.id)
        and (exists(select from public.dialer_agent_logins ds where ds.user_id=u.id and ds.active)
          or (galaxy_operations.workspace_membership(u.id) is not null and not galaxy_operations.lead_view_paused(u.id)))
        else a.license_status::text='licensed' or
          (a.license_status::text='unlicensed' and u.last_sign_in_at>=now()-interval '7 days'
           and galaxy_operations.workspace_membership(u.id) is not null) end
  ), inventory as materialized (
    select p.*,s.states,s.source,l.stock,l.live,l.callable,l.opens_at,l.untouched
    from pop p left join lateral galaxy_operations.delivery_states(p.id) s on true
    cross join lateral galaxy_operations.lead_stock(p.user_id,s.states,coalesce(p_recent,false)) l
  )
  select x.id,x.user_id,x.full_name,x.mode,x.last_sign_in_at,x.states,x.source,
    x.stock,x.live,case when x.paused then 0 else x.callable end,x.opens_at,x.untouched,
    case
      when x.user_id is null then 'no_login'
      when x.paused then 'view_pause'
      when x.licensed is null then 'license'
      when galaxy_operations.lead_under_review(x.user_id) then 'lead_review'
      when galaxy_operations.fresh_lead_allocation_paused(x.user_id) then 'stale'
      when not galaxy_operations.lead_recipient_available(x.user_id) then 'departed'
      when public.fn_agent_is_suspended(x.id) or public.fn_user_is_suspended(x.user_id) then 'suspended'
      when public.fn_user_login_blocked(x.user_id) then 'login_banned'
      when public.fn_agent_interview_state(x.id) in ('upcoming','missed','never') then 'not_interviewed_yet'
      when coalesce(cardinality(x.states),0)=0 then 'license_state_unknown'
      when x.licensed and not public.fn_agent_can_write_business(x.id) then 'not_contracted_yet'
      when h.id is not null and galaxy_operations.expired_lead_hold(h) then 'expired'
      when h.id is not null then 'leads_paused'
      when x.untouched>=10 then 'has_leads'
      when x.live>0 and not galaxy_operations.stock_protected(x.user_id) and exists(select from galaxy_operations.website_lead_inactivity w
        where w.user_id=x.user_id and w.reclaim_at<=now()) then 'inactive'
      when p_recent and exists(select from galaxy_operations.lead_refill_shortage f
        where f.agent_id=x.id and f.states=x.states and f.checked_at>now()-interval '1 hour') then 'empty'
      else 'ready' end
  from inventory x left join public.lead_agent_holds h on h.user_id=x.user_id and h.lifted_at is null
$$;

revoke all on function galaxy_operations.stock_routes(boolean,uuid) from public,anon,authenticated;

create or replace function galaxy_operations.lead_routing(p_recent boolean)
returns table(agent_id uuid,user_id uuid,full_name text,mode text,last_sign_in_at timestamptz,
  license_states text[],state_source text,stock int,live int,callable int,opens_at timestamptz,untouched int,reason text)
language sql stable set search_path = '' set jit=off as $$
  select * from galaxy_operations.stock_routes(p_recent,null)
$$;

create or replace function public.owner_lead_gap()
returns table(agent_id uuid,agent_name text,callable int,stock int,opens_at timestamptz,
  reason text,action text,can_refill boolean,waiting boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (galaxy_operations.lead_owner_session() or coalesce(auth.role()='service_role',false)
      or current_setting('role')='service_role') then
    raise exception 'Owner access required.' using errcode='42501';
  end if;
  return query
    with gaps as materialized (
      select r.*,f.target,f.shortage,case
        when f.stocked and r.stock<f.target and r.reason in ('ready','has_leads','empty') then 'floor'
        when not coalesce(f.stocked and r.stock<f.target,false) and r.stock>=20 and r.reason<>'view_pause' then 'hours' else r.reason end why
      from galaxy_operations.lead_routing(true) r left join galaxy_operations.stock_rules f using(agent_id)
      where r.callable<20 or (f.stocked and r.stock<f.target)
    )
    select g.agent_id,g.full_name,g.callable,g.stock,g.opens_at,
      case g.why
        when 'floor' then (g.target-g.stock)||' short of '||g.target||'.'
        when 'has_leads' then 'There are still uncalled leads.'
        when 'hours' then 'More leads open during calling hours.'
        when 'license' then 'License not verified.'
        when 'license_state_unknown' then 'No licensed states on file.'
        when 'not_contracted_yet' then 'No active contract on file.'
        when 'not_interviewed_yet' then 'Interview still open.'
        when 'view_pause' then 'My Leads is paused.'
        when 'leads_paused' then 'New leads are paused.'
        when 'expired' then 'The automatic hold has ended.'
        when 'lead_review' then 'Lead access is under review.'
        when 'stale' then 'Older leads are waiting for calls.'
        when 'inactive' then 'Website lead work paused for inactivity.'
        when 'empty' then 'No free matches in '||array_to_string(g.license_states,', ')||' at the last refill.'
        when 'ready' then case when g.live>g.stock then 'Too few open leads in the available states.'
          when g.live=0 then 'No active pack.' else 'Pack running low.' end
        else 'Account needs review.' end,
      case g.why
        when 'floor' then case when g.shortage then 'No more free matches. Check inventory in '||array_to_string(g.license_states,', ')||'.'
          else 'Automatic refill pending.' end
        when 'has_leads' then 'Refills start below 10 uncalled leads.'
        when 'hours' then 'Wait for the next calling window.'
        when 'license' then 'Verify the license and states.'
        when 'license_state_unknown' then 'Confirm licensed states.'
        when 'not_contracted_yet' then 'Verify the carrier contract.'
        when 'not_interviewed_yet' then 'Confirm the interview outcome.'
        when 'lead_review' then 'Decide whether to clear the review.'
        when 'stale' then 'Review the uncalled leads first.'
        when 'empty' then 'Add inventory in those states or retry after the next drop.'
        when 'expired' then case when g.untouched>=10 then 'Lift hold' else 'Lift hold and refill' end
        when 'ready' then case when g.state_source='home_then_national' then 'Refill nationwide' else 'Refill in their states' end
        when 'departed' then 'Verify active membership.'
        else 'Decide whether to resume access.' end,
      g.why in ('ready','expired'),g.why='hours'
    from gaps g order by (g.why in ('ready','expired')) desc,g.callable,g.stock,g.full_name,g.agent_id;
end $$;
revoke all on function public.owner_lead_gap() from public,anon;
grant execute on function public.owner_lead_gap() to authenticated,service_role;

-- Live cleanup bodies. A stock grant is never a morning_batch. Keep manual
-- controls and independent lead reviews, including the contact budget, intact.

CREATE OR REPLACE FUNCTION galaxy_operations.reclaim_inactive_website_leads()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
declare candidate record; pack record; returned integer; retained integer; changed integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('fn_grant_morning_leads',7))
    or not pg_try_advisory_xact_lock(hashtextextended('fn_grant_starter_packs',7)) then return 0; end if;
  for candidate in select user_id from galaxy_operations.website_lead_inactivity where reclaim_at<=now()
    and user_id not in (select k from galaxy_operations.lead_box_kept_users() k) order by user_id
  loop
    begin
      if not pg_try_advisory_xact_lock(hashtextextended(candidate.user_id::text,4831)) then continue; end if;
      perform 1 from public.lead_bundles b where exists (
        select 1 from public.lead_bundle_grants g where g.bundle_id=b.id and g.user_id=candidate.user_id and g.revoked_at is null
      ) order by b.id for update nowait;
      perform 1 from public.lead_bundle_grants g where g.user_id=candidate.user_id and g.revoked_at is null
        order by g.id for update nowait;
      if galaxy_operations.stock_protected(candidate.user_id) or not exists (select 1 from galaxy_operations.website_lead_inactivity
        where user_id=candidate.user_id and reclaim_at<=now()) then continue; end if;
      insert into public.lead_agent_holds (user_id, reason) values
        (candidate.user_id, 'No recorded website lead work for 48 hours')
        on conflict (user_id) where lifted_at is null do nothing;
      for pack in update public.lead_bundle_grants set revoked_at=now()
          where user_id=candidate.user_id and revoked_at is null returning bundle_id
      loop
        returned := 0;
        retained := 0;
        if not exists (select 1 from public.lead_bundle_grants where bundle_id=pack.bundle_id and revoked_at is null) then
          -- Keep declines, commitments and terminal records out of circulation. Preserve
          -- the original rows and their complete history on every return.
          update public.lead_bundle_items i set removed_at=now() where i.bundle_id=pack.bundle_id
            and i.removed_at is null and i.status in ('new','no_answer')
            and i.callback_at is null and nullif(trim(i.next_action),'') is null
            and not exists(select 1 from public.lead_bundle_events e where e.item_id=i.id and e.action='to_pipeline');
          get diagnostics returned = row_count;
          select count(*) into retained from public.lead_bundle_items i where i.bundle_id=pack.bundle_id and i.removed_at is null;
          if retained=0 then
            update public.lead_bundles set archived_at=now() where id=pack.bundle_id and archived_at is null;
          end if;
        end if;
        insert into public.lead_bundle_events (bundle_id,user_id,action,detail) values
          (pack.bundle_id,candidate.user_id,'revoked',jsonb_build_object('reason','website_inactive_48h','returned',returned,'retained_for_review',retained));
      end loop;
      changed := changed + 1;
    exception when lock_not_available or deadlock_detected then
      -- Leave the whole agent unchanged and retry on the next scheduled run.
      continue;
    end;
  end loop;
  return changed;
end $function$;

CREATE OR REPLACE FUNCTION galaxy_operations.lead_waste_sweep(p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare c record; v_out jsonb := '[]'::jsonb; v_res jsonb;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('galaxy:lead-waste-sweep', 0)) then
    return jsonb_build_object('skipped', 'another sweep is running');
  end if;
  perform galaxy_operations.deal_lead_origin_refresh();
  for c in
    select k.* from galaxy_operations.lead_scorecard() k
     where k.live > 0 and k.worked_since >= galaxy_operations.lead_waste_limit()
       and (k.last_sale_at is null or k.last_sale_at < now() - galaxy_operations.lead_waste_grace())
       and not galaxy_operations.stock_protected(k.user_id)
       and not galaxy_operations.lead_rule_exempt(k.user_id)
       and not galaxy_operations.lead_box_kept(k.user_id)
     order by k.worked_since desc
  loop
    if p_dry_run then
      v_res := jsonb_build_object('would_return', c.live);
    else
      v_res := galaxy_operations.lead_remove_all_as(
        c.user_id,
        format('%s leads worked since the last sale from our leads, no sale', c.worked_since),
        null, 'rule');
    end if;
    v_out := v_out || jsonb_build_object('user_id', c.user_id, 'worked_since', c.worked_since,
                                         'live', c.live, 'sales', c.sales, 'result', v_res);
  end loop;
  return jsonb_build_object('dry_run', p_dry_run, 'limit', galaxy_operations.lead_waste_limit(), 'cut', v_out);
end $function$;

CREATE OR REPLACE FUNCTION galaxy_operations.pos_reclaimable_items(p_source text, p_filters jsonb, p_recipient uuid DEFAULT NULL::uuid)
 RETURNS TABLE(item_id uuid, bundle_id uuid, phone10 text, tier text, bundle_created timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with cand as materialized (
    select m.phone10, m.tier from public.lead_pool_candidates_for_phones(p_source, p_filters, galaxy_operations.pos_drop_phones()) m
    where p_source = 'marketing' and coalesce(p_filters->'require_flags' ? 'pos_inventory', false)
      and coalesce((m.flags->>'in_bundle')::boolean, false)
      and not coalesce((m.flags->>'true_dnc')::boolean, false)
      and not coalesce((m.flags->>'current_client')::boolean, false)
      and not coalesce((m.flags->>'already_sold')::boolean, false)
      and not coalesce((m.flags->>'import_review_required')::boolean, false)
  )
  select i.id, i.bundle_id, i.phone10, cand.tier, b.created_at
  from public.lead_bundle_items i
  join public.lead_bundles b on b.id = i.bundle_id
  join cand on cand.phone10 = i.phone10
  where i.removed_at is null
    and i.status not in ('sold','bad_number','not_interested','do_not_call')
    and i.bundle_id not in (select kg.bundle_id from public.lead_bundle_grants kg where kg.revoked_at is null and kg.bundle_id is not null
                         and kg.user_id in (select k from galaxy_operations.lead_box_kept_users() k))
    and exists (select 1 from public.lead_bundle_grants g where g.bundle_id = i.bundle_id)
    and not exists (select 1 from public.lead_bundle_grants g
                    where g.bundle_id = i.bundle_id and g.revoked_at is null
                      and (g.user_id = p_recipient
                           or exists (select 1 from public.user_roles r where r.user_id = g.user_id and r.role = 'admin')))
    and (
      not exists (select 1 from public.lead_bundle_grants g where g.bundle_id = i.bundle_id and g.revoked_at is null)
      or ((case when b.criteria->>'pool'='producer_stock' then
            i.added_at < now()-make_interval(days=>greatest(7,(select value::int from public.system_settings where key='stock_rotation_days')))
            and nullif(btrim(i.next_action),'') is null
            and not exists(select from public.lead_phone_reveals r where r.item_id=i.id)
            and not exists(select from public.lead_bundle_events e where e.item_id=i.id)
            and exists(select from galaxy_operations.stock_rules s where s.bundle_id=b.id and s.stocked)
          else b.created_at < now() - interval '3 days' end)
          and i.status = 'new' and i.status_at is null and i.callback_at is null
          and coalesce(i.attempts, 0) = 0 and i.last_dialed_at is null
          and not exists (select 1 from public.lead_bundle_events e where e.item_id = i.id and e.action = 'dial_tap'))
    );
$function$;

-- Share #603’s ordered selection and suppression checks. The ordinary blend
-- stays at 25. A proven stock refill may include premium numbers.

CREATE OR REPLACE FUNCTION galaxy_operations.refill_inventory(p_states text[], p_limit integer, p_recipe jsonb, p_held text[], p_released text[], p_sold uuid[], p_book_snapshot pg_snapshot)
 RETURNS TABLE(source text, lead_id uuid, phone10 text, first_name text, last_name text, email text, state text, age integer, tier text, tags text, flags jsonb, lead_age_days integer, under_9mo boolean, slice integer)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
 SET jit TO 'off'
AS $function$
declare
  r jsonb := coalesce(p_recipe, public.fn_lead_blend_recipe());
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), case when r->0->>'purpose' in ('replacement','stock') then 500 else 25 end));
begin
  return query
  with recipe as (
    select (t.ord - 1)::integer as slice, t.e->>'source' as source,
           array(select jsonb_array_elements_text(t.e->'tiers')) as tiers,
           (t.e->>'share')::numeric as share,
           coalesce(t.e->>'order', 'newest') as ord,
           coalesce(t.e->>'require', '') = 'client_data' as need_data
      from jsonb_array_elements(r) with ordinality t(e, ord)
  ), floors as (
    select rc.slice, floor(rc.share * v_limit)::integer as q from recipe rc
  ), quota as (
    -- floors by share; the rounding remainder goes to the first slice
    select f.slice, f.q + case when f.slice = 0 then v_limit - (select sum(q) from floors) else 0 end as q from floors f
  ), released as materialized (
    select unnest(p_released) as phone10
  ), windows as (
    select rc.*, case when r->0->>'purpose'='replacement' then greatest(100, 4 * v_limit) else greatest(40, 4 * q.q) end as win
    from recipe rc join quota q using (slice)
  ), shortlist as materialized (
    select rc.slice, rc.ord, h.rid, h.tier_rank
    from windows rc
    cross join lateral (
      -- The global first N must occur in the first N of its own state
      -- and tier. Preserve recipe priority when merging these sorted heads.
      select b.rid, tr.tier_rank, b.lead_age_days, b.phone10
      from (select distinct s.state from unnest(p_states) s(state)) st
      cross join lateral (
        select t.tier, min(t.ord) as tier_rank
        from unnest(rc.tiers) with ordinality t(tier, ord) group by t.tier
      ) tr
      cross join lateral (
        with available as not materialized (
          select p.rid, p.phone10, p.lead_age_days
          from public.mat_lead_pool p
          where p.source = rc.source and p.tier = tr.tier and upper(btrim(p.state)) = st.state
            and p.phone10 ~ '^[0-9]{10}$'
            and not coalesce(p.dnc, false)
            and not coalesce((p.flags->>'dnc')::boolean, false)
            and not coalesce((p.flags->>'true_dnc')::boolean, false)
            and not coalesce((p.flags->>'import_review_required')::boolean, false)
            and (not coalesce((p.flags->>'current_client')::boolean, false)
                 or p.phone10 in (select r.phone10 from released r))
            and not exists (select 1 from public.lead_bundle_items i where i.phone10 = p.phone10 and i.removed_at is null)
            and case when r->0->>'purpose' in ('replacement','stock') and r->0->>'deep'='true' then
              (r->0->>'purpose'='stock' or not galaxy_operations.premium_item(p.lead_id,p.phone10,p.flags))
              and not (p.phone10=any(p_held))
              and not coalesce(p.lead_id=any(p_sold),false)
              and not exists(select from public.lead_contact_dnc d where d.phone10=p.phone10)
              and not exists(select from public.lead_resale_ledger x where x.phone10=p.phone10)
            else true end
            -- 2026-12-08 (Sam: "leads that are supposed to have client data just don't"): a slice marked
            -- require=client_data only takes leads whose card will show client details. Marketing: date of
            -- birth and street address on file, never the owner-dropped policyholder inventory. Dialer: the
            -- purchased file carried a date of birth or an address.
            and (not rc.need_data
                 or (rc.source = 'marketing'
                     and not coalesce((p.flags->>'pos_inventory')::boolean, false)
                     and exists (select 1 from public.client_leads cdl
                                  where cdl.id = p.lead_id and cdl.dob is not null
                                    and nullif(btrim(cdl.street_address), '') is not null))
                 or (rc.source = 'dialer'
                     and exists (select 1 from public.readymode_leads rml
                                  where rml.phone10 = p.phone10
                                    and (nullif(btrim(rml.attrs->>'Date Of Birth'), '') is not null
                                         or nullif(btrim(rml.attrs->>'Property Address'), '') is not null
                                         or nullif(btrim(rml.address), '') is not null))))
        )
        (select a.* from available a where rc.ord = 'oldest'
         order by a.lead_age_days desc nulls last, a.phone10 limit rc.win)
        union all
        (select a.* from available a where rc.ord <> 'oldest'
         order by a.lead_age_days asc nulls last, a.phone10 limit rc.win)
      ) b
      order by tr.tier_rank, case when rc.ord = 'oldest' then -b.lead_age_days else b.lead_age_days end asc nulls last, b.phone10
      limit rc.win
    ) h
  ), window_pick as materialized (
    select p.source, p.lead_id, p.phone10, p.first_name, p.last_name, p.email,
           p.state, p.age, p.tier, p.tags, p.flags, p.lead_age_days, p.under_9mo,
           s.slice, s.ord, s.tier_rank
    from shortlist s join public.mat_lead_pool p using (rid)
  ), ids as (
    select array(select distinct w.lead_id from window_pick w where w.lead_id is not null) as wanted
  ), known_sales as materialized (
    select unnest(p_sold) as lead_id
  ), possible_new_sales as materialized (
    -- An unrelated concurrent transaction must not make every recipient
    -- read the book again. Only native sales can back v_leads_sold_already.
    -- Use its exact phone normalization, then let the live view adjudicate
    -- releases and pending policies for any newly matching identity.
    select distinct l.id as lead_id
    from window_pick w join public.client_leads l on l.id=w.lead_id
    where p_book_snapshot::text is distinct from pg_current_snapshot()::text
      and not exists(select 1 from known_sales s where s.lead_id=l.id)
      and exists(select 1 from public.deals d
                 where right(regexp_replace(coalesce(d.client_phone,''),'[^0-9]','','g'),10)=l.phone_digits)
  ), sup as materialized (
    select d.lead_id from ids cross join lateral galaxy_operations.refill_dnc_ids(ids.wanted) d(lead_id)
    union all select s.lead_id from known_sales s
    union all
    select s.lead_id from public.v_leads_sold_already s
    where exists(select 1 from possible_new_sales)
      and s.lead_id = any(array(select n.lead_id from possible_new_sales n))
  ), held_phones as materialized (
    select unnest(p_held) as phone10
  ), cand as (
    select w.* from window_pick w
     where (r->0->>'purpose' is distinct from 'replacement' or r->0->>'deep'='true'
            or not galaxy_operations.premium_item(w.lead_id,w.phone10,w.flags))
       and (not coalesce((w.flags->>'current_client')::boolean,false)
            or p_book_snapshot::text = pg_current_snapshot()::text
            or w.phone10 in (select live.phone10 from public.released_book_phones live))
       and w.phone10 not in (select h.phone10 from held_phones h)
       and (w.flags->>'replaced_phone10' is null or w.flags->>'replaced_phone10' not in (select h.phone10 from held_phones h))
       and (r->0->>'floor' is distinct from 'true' or (
         not exists(select from public.mat_lead_pool x where x.phone10=w.phone10 and (
           coalesce((x.flags->>'true_dnc')::boolean,x.dnc and not coalesce((x.flags->>'current_client')::boolean,false))
           or (x.flags @> '{"current_client":true}' and x.phone10 not in (select rr.phone10 from released rr))
           or x.flags @> '{"import_review_required":true}'))
         and not exists(select from public.lead_contact_dnc d where d.phone10=w.flags->>'replaced_phone10')))
       and not exists (select 1 from public.lead_bundle_items i where i.phone10 = w.phone10 and i.status = 'do_not_call')
       and not exists (select 1 from public.lead_contact_dnc d where d.phone10 = w.phone10)
       and not exists (select 1 from public.readymode_dialer_calls c
                        where c.lead_phone10 = w.phone10 and lower(coalesce(c.disposition, '')) = 'do not call')
       and not exists (select 1 from public.lead_resale_ledger rl where rl.phone10 = w.phone10)
       and (w.lead_id is null or not exists (select 1 from sup s where s.lead_id = w.lead_id))
  ), one as (
    -- one row per phone: the earliest slice that holds it wins, then the best tier in that slice
    select c.*, row_number() over (partition by c.phone10 order by c.slice, c.tier_rank, c.lead_age_days asc nulls last) as pr
      from cand c
  ), ranked as (
    select o.*, row_number() over (
             partition by o.slice
             order by o.tier_rank,
                      case when o.ord = 'oldest' then -o.lead_age_days else o.lead_age_days end asc nulls last,
                      o.phone10) as rn
      from one o where o.pr = 1
  ), primary_pick as (
    select k.* from ranked k join quota q on q.slice = k.slice where k.rn <= q.q
  ), short as (
    select v_limit - count(*) as n from primary_pick
  ), spill as (
    select k.* from ranked k
     where not exists (select 1 from primary_pick pp where pp.phone10 = k.phone10)
     order by k.slice, k.rn
     limit (select greatest(0, n) from short)
  )
  select x.source, x.lead_id, x.phone10, x.first_name, x.last_name, x.email, x.state, x.age, x.tier, x.tags,
         x.flags, x.lead_age_days, x.under_9mo, x.slice
    from (select * from primary_pick union all select * from spill) x
   order by x.slice, x.rn;
end;
$function$;

create or replace function galaxy_operations.fill_pack(p_bundle uuid,p_user uuid,p_need int,p_stock boolean)
returns int language plpgsql set search_path = '' as $$
declare
  states text[];
  preferred text;
  license_only text[];
  proven boolean;
  area text[];
  book record;
  refreshed boolean := false;
  added int := 0;
  n int;
  recipe jsonb := '[{"purpose":"replacement","source":"marketing","tiers":["A","B","C","D","pos","F","S"],"share":1}]';
begin
  if p_need<=0 then return 0; end if;
  select s.states,s.home,p.proven,
      case when a.license_status::text='unlicensed' then s.states else coalesce(l.states,'{}') end
    into states,preferred,proven,license_only from galaxy_operations.lead_proof(p_user) p
    join public.agents a on a.id=p.agent
    cross join lateral galaxy_operations.delivery_states(a.id) s
    left join lateral public.fn_agent_lead_states(a.id) l on true
    where a.status::text='active'
      and galaxy_operations.lead_recipient_available(p_user);
  if coalesce(cardinality(states),0)=0 then return 0; end if;
  if p_stock then
    p_need:=least(500,p_need);
    -- Keep marketing first. If it runs short, take fresh dialer matches in
    -- the same states. The zero-share slice only participates in spill.
    recipe:=jsonb_set(recipe,'{0,floor}','true') ||
      '[{"source":"dialer","tiers":["A","B","C","D","pos","F"],"share":0}]'::jsonb;
    if proven then recipe:=jsonb_set(recipe,'{0,purpose}','"stock"'); end if;
  end if;
  -- Reuse Lead Manager's hold and release snapshots (live fallback after
  -- 15 minutes). Live assignment triggers remain authoritative. For
  -- replacements conservatively exclude every phone matching a native sale,
  -- including any released sale, without expanding the entire policy book.
  select array(select h.phone10 from galaxy_operations.lead_pool_held_phones_current h where h.phone10 is not null) held,
         array(select r.phone10 from galaxy_operations.lead_pool_released_phones_current r where r.phone10 is not null) released,
         array(select distinct l.id from public.deals d join public.client_leads l
           on l.phone_digits=right(regexp_replace(coalesce(d.client_phone,''),'[^0-9]','','g'),10)) sold,
         pg_current_snapshot() book_snapshot into strict book;
  -- Do not put the first fallback state in a two-state license search.
  -- A fresher fallback could otherwise outrank every licensed match.
  license_only:=array(select st from unnest(states) with ordinality s(st,k)
    where st=any(license_only) and st is distinct from preferred order by k);
  -- Home, then licensed batches, then one written state at a time by volume.
  for area in
    select batch from (
      select 0 as priority,array[preferred] as batch where preferred is not null
      union all
      select k,license_only[k:k+2] from generate_series(1,cardinality(license_only),3) k
      union all
      select cardinality(license_only)+k,array[st] from unnest(states) with ordinality s(st,k)
      where not (st=any(license_only)) and st is distinct from preferred
    ) batches order by priority
  loop
    exit when added>=p_need;
    recipe:=recipe #- '{0,deep}';
    while added<p_need loop
      begin
        insert into public.lead_bundle_items(bundle_id,lead_id,source_kind,phone10,first_name,last_name,
            email,state,age,quality_tier,quality_reason,status,attrs)
        select p_bundle,e.lead_id,e.source,e.phone10,e.first_name,e.last_name,e.email,e.state,e.age,
          e.tier,e.tags,'new',coalesce(e.flags,'{}'::jsonb)||jsonb_build_object('pool',e.source,'lead_age_days',e.lead_age_days)
        from galaxy_operations.refill_inventory(area,least(500,p_need-added),recipe,
          book.held,book.released,book.sold,book.book_snapshot) e
        on conflict (phone10) where removed_at is null do nothing;
        get diagnostics n=row_count;
      exception when check_violation then
        -- A new client hold can post between the snapshot and this insert.
        -- Retry the rejected statement once with the live protection lists.
        if refreshed or sqlerrm <> 'This client is protected from lead assignment.' then raise; end if;
        select * into strict book from galaxy_operations.refill_book_protections();
        refreshed:=true;
        continue;
      end;
      added:=added+n;
      if added<p_need and n=0 then
        exit when recipe->0->>'deep'='true';
        recipe:=jsonb_set(recipe,'{0,deep}','true'::jsonb);
      end if;
    end loop;
  end loop;
  return added;
end $$;

revoke all on function galaxy_operations.fill_pack(uuid,uuid,int,boolean) from public,anon,authenticated;
create or replace function galaxy_operations.fill_standard_pack(p_bundle uuid,p_user uuid,p_need int)
returns int language sql set search_path='' as $$
  select galaxy_operations.fill_pack(p_bundle,p_user,p_need,false)
$$;

create or replace function public.owner_stock_board()
returns table(agent_id uuid,agent_name text,stock integer,floor integer,stocked boolean,
  last_deal date,window_days integer,forced boolean,shortage boolean,blocked boolean,short_states text[])
language plpgsql stable security definer set search_path='' as $$
begin
  if not galaxy_operations.lead_owner_session() then
    raise exception 'Owner access required.' using errcode='42501';
  end if;
  return query
    with roster as materialized (
      select f.*,coalesce(nullif(btrim(a.display_name),''),nullif(btrim(p.full_name),''),'Seller') as name
      from galaxy_operations.stock_rules f
      join public.agents a on a.id=f.agent_id
      left join public.profiles p on p.id=a.profile_id
      where a.license_status::text in ('licensed','unlicensed')
        and not public.is_placeholder_agent(a.agent_code,a.user_id)
        and not public.fn_agent_is_roster_excluded(a.id)
    ), holders as materialized (
      select r.agent_id,r.user_id from roster r
      where exists(select from public.lead_bundle_grants g join public.lead_bundles b on b.id=g.bundle_id
        where g.user_id=r.user_id and g.revoked_at is null and b.archived_at is null)
    ), counts as materialized (
      select h.agent_id,l.stock,s.states from holders h
      cross join lateral galaxy_operations.delivery_states(h.agent_id) s
      cross join lateral galaxy_operations.lead_stock(h.user_id,s.states,false) l
    )
    select r.agent_id,r.name,coalesce(c.stock,0),r.target,r.stocked,r.sold,r.days,r.forced,
      coalesce(r.shortage,false) and r.stocked and coalesce(c.stock,0)<r.target,
      coalesce(r.blocked,false) or exists(select from public.lead_agent_holds h where h.user_id=r.user_id and h.lifted_at is null),
      case when r.shortage and r.stocked and coalesce(c.stock,0)<r.target then c.states end
    from roster r left join counts c on c.agent_id=r.agent_id
    order by r.stocked desc,coalesce(c.stock,0),r.name,r.agent_id;
end $$;
revoke all on function public.owner_stock_board() from public,anon,service_role;
grant execute on function public.owner_stock_board() to authenticated;

create or replace function public.owner_stock_set(p_agent uuid,p_enabled boolean)
returns boolean language plpgsql security definer set search_path='' set lock_timeout='200ms' as $$
begin
  if not galaxy_operations.lead_owner_session() then
    raise exception 'Owner access required.' using errcode='42501';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended(p_agent::text,4832)) then
    raise exception 'Refill in progress. Try again.' using errcode='55P03';
  end if;
  if not exists(select from galaxy_operations.stock_routes(null,p_agent)) then
    raise exception 'Refresh the seller list.' using errcode='22023';
  end if;
  insert into galaxy_operations.stock_control(agent_id,forced,changed_at,changed_by)
    values(p_agent,p_enabled,now(),auth.uid())
    on conflict(agent_id) do update set forced=excluded.forced,changed_at=now(),changed_by=auth.uid(),
      due_at=null,blocked=false;
  return true;
end $$;
revoke all on function public.owner_stock_set(uuid,boolean) from public,anon,service_role;
grant execute on function public.owner_stock_set(uuid,boolean) to authenticated;

-- One tick is one transaction and at most one seller. The first tick each
-- hour refreshes policy evidence instead of issuing leads. Oldest check first
-- lets a narrow state or a blocked recipient yield to the rest of the roster.
create or replace function galaxy_operations.stock_tick()
returns integer language plpgsql set search_path='' set lock_timeout='150ms' set jit=off as $$
declare
  f record;
  r record;
  pack uuid;
  need int:=0;
  added int:=0;
  retry boolean:=false;
  denied boolean;
begin
  -- Replication senders are permanently active, even on an idle database.
  if not exists(select from public.system_settings where key='morning_leads_enabled' and lower(btrim(value))='true')
    or not pg_try_advisory_xact_lock(hashtextextended('galaxy:producer-stock',0))
    or exists(select from pg_catalog.pg_stat_activity where backend_type='client backend'
      and datname=current_database() and pid<>pg_backend_pid()
      and state='active' and (wait_event_type='Lock' or query_start<clock_timestamp()-interval '2 seconds'))
    or (select count(*) from pg_catalog.pg_stat_activity where backend_type='client backend'
      and datname=current_database()
      and pid<>pg_backend_pid() and state='active')>=4 then return 0; end if;

  if not exists(select from galaxy_operations.stock_written_states where refreshed_at>now()-interval '1 hour') then
    insert into galaxy_operations.stock_written_states(refreshed_at,by_agent)
    select now(),coalesce(jsonb_object_agg(w.id,w.states),'{}'::jsonb)
    from (
      select id,array_agg(st order by policies desc,st) states
      from (
        select coalesce(a.canonical_agent_id,a.id) id,b.client_state st,
          count(distinct b.policy_number) policies
        from public.v_book_of_business b join public.agents a on a.id=b.agent_id
        where b.client_state_source='on_file' and nullif(btrim(b.policy_number),'') is not null
          and b.client_state is not null
        group by 1,2
      ) counts group by id
    ) w
    on conflict(singleton) do update set refreshed_at=now(),by_agent=excluded.by_agent;
    return 0;
  end if;

  select * into f from galaxy_operations.stock_rules s
  -- Read only a committed morning receipt. No work runs in its lock or request.
  where s.stocked
    -- Neither a new morning receipt nor a repeated owner switch should
    -- immediately rescan a depleted pool.
    and (s.shortage is not true or s.checked_at<=now()-interval '30 minutes')
    and (s.due_at is null or s.due_at<=now() or s.checked_at<(
    select h.completed_at from galaxy_operations.hourly_refill_receipt h where h.singleton))
  order by s.checked_at nulls first,s.agent_id limit 1;
  if not found or not pg_try_advisory_xact_lock(hashtextextended(f.agent_id::text,4832))
    or not pg_try_advisory_xact_lock(hashtextextended(f.user_id::text,4831)) then return 0; end if;

  select * into f from galaxy_operations.stock_rules s where s.agent_id=f.agent_id and s.stocked;
  if not found then return 0; end if;
  pack:=f.bundle_id;
  select * into r from galaxy_operations.stock_routes(true,f.agent_id);
  denied:=not found or r.reason not in ('ready','has_leads','empty');
  begin
    if not denied and r.stock<f.target then
      need:=least(500,f.target-r.stock);
      if not exists(select from public.lead_bundles b join public.lead_bundle_grants g on g.bundle_id=b.id
        where b.id=pack and b.archived_at is null and b.criteria->>'pool'='producer_stock'
          and b.criteria->>'agent_id'=f.agent_id::text and g.revoked_at is null and g.user_id=f.user_id
        for update of b,g nowait) then
        insert into public.lead_bundles(name,format,criteria)
          values('Calling list','client_leads',jsonb_build_object('pool','producer_stock','agent_id',f.agent_id))
          returning id into pack;
        insert into public.lead_bundle_grants(bundle_id,user_id,note) values(pack,f.user_id,'Automatic refill');
      end if;
      added:=galaxy_operations.fill_pack(pack,f.user_id,need,true);
      if added>0 then
        insert into public.lead_bundle_events(bundle_id,user_id,action,detail)
          values(pack,f.user_id,'granted',jsonb_build_object('items',added,'refill',true));
      end if;
      retry:=added=need and r.stock+added<f.target;
    end if;
  exception when check_violation then
    -- Roll back the entire batch on a new hold. Yield this turn to other
    -- sellers instead of retrying the same recipient every minute.
    pack:=f.bundle_id;
    denied:=true;
    need:=0;
    added:=0;
    retry:=false;
    raise warning 'Stock refill skipped after a protection check (%)',sqlstate;
  end;
  insert into galaxy_operations.stock_control(agent_id,bundle_id,checked_at,due_at,added,shortage,blocked)
    values(f.agent_id,pack,now(),case when retry then now()
      when added<need then now()+interval '30 minutes' else now()+interval '55 minutes' end,added,added<need,denied)
    on conflict(agent_id) do update set bundle_id=excluded.bundle_id,checked_at=now(),
      due_at=excluded.due_at,added=excluded.added,shortage=excluded.shortage,blocked=excluded.blocked;
  return added;
exception when lock_not_available or deadlock_detected then
  return 0;
end $$;
revoke all on function galaxy_operations.stock_tick() from public,anon,authenticated,service_role;

-- Deployment registers the database job only. 05:00 through 21:59 Phoenix
-- covers the morning build and mainland through Hawaii calling hours.
do $schedule$
begin
  if exists(select from pg_catalog.pg_extension where extname='pg_cron') then
    perform cron.schedule('galaxy-producer-stock','* 0-4,12-23 * * *',
      'set statement_timeout=''10s''; select galaxy_operations.stock_tick()');
  end if;
end $schedule$;
