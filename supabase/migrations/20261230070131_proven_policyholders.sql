-- The live POS median on Dec 29 was $62.61 per month. Keep both knobs editable.
insert into public.system_settings(key,value) values
 ('premium_lead_min_deals','5'), ('premium_lead_monthly_median','62.61')
on conflict (key) do nothing;

create table if not exists galaxy_operations.proven_lead_agents (
  agent_id uuid primary key references public.agents(id),
  enabled boolean not null,
  changed_by uuid not null,
  changed_at timestamptz not null default now()
);
alter table galaxy_operations.proven_lead_agents enable row level security;
revoke all on galaxy_operations.proven_lead_agents from public, anon, authenticated;

create or replace function galaxy_operations.lead_owner_session()
returns boolean language sql stable set search_path = '' as $$
  select coalesce(public.is_sam() or (
    auth.uid()='811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid
    and exists(select from auth.sessions s where s.user_id=auth.uid()
      and s.id=nullif(auth.jwt()->>'session_id','')::uuid)
    and not public.fn_user_login_blocked(auth.uid())
    and not public.fn_user_is_suspended(auth.uid())),false)
$$;
revoke all on function galaxy_operations.lead_owner_session() from public,anon,authenticated;

create or replace function galaxy_operations.lead_proof(p_user uuid)
returns table(agent uuid, deals bigint, minimum integer, overridden boolean, proven boolean)
language sql stable set search_path = '' as $$
  -- Resolve duplicate logins to a single person. Never guess between families.
  with roots as (
    select distinct root.id from public.agents a
    join public.agents root on root.id=coalesce(a.canonical_agent_id,a.id)
      and coalesce(root.canonical_agent_id,root.id)=root.id
    where a.user_id=p_user
  ), target as (
    select id from roots where (select count(*) from roots)=1
  ), counts as (
    select t.id,
      (select count(*) from public.deals d
        left join public.pipeline_flip_referrals f on f.deal_id=d.id
        join public.agents s on s.id=coalesce(f.referrer_agent_id,d.agent_id)
        where coalesce(s.canonical_agent_id,s.id)=t.id and d.posted_at<=now()
          and d.duplicate_of_deal_id is null and d.status::text not in ('draft','duplicate')) n,
      (select greatest(0,value::int) from public.system_settings where key='premium_lead_min_deals') threshold,
      coalesce(o.enabled,false) forced
    from target t left join galaxy_operations.proven_lead_agents o on o.agent_id=t.id
  )
  select id,n,threshold,forced,forced or coalesce(n>=threshold,false)
    or p_user in ('71826bba-5577-4810-a226-1f6f2ad5288a'::uuid,'811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid)
  from counts
$$;
revoke all on function galaxy_operations.lead_proof(uuid) from public,anon,authenticated;

create or replace function public.owner_lead_proof(p_user uuid, p_enabled boolean default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  if not galaxy_operations.lead_owner_session() then
    raise exception 'Owner access required.' using errcode='42501';
  end if;
  select * into v from galaxy_operations.lead_proof(p_user);
  if not found then
    return jsonb_build_object('unresolved',true);
  end if;
  if p_enabled is not null then
    insert into galaxy_operations.proven_lead_agents(agent_id,enabled,changed_by)
    values(v.agent,p_enabled,auth.uid())
    on conflict(agent_id) do update set enabled=excluded.enabled,changed_by=excluded.changed_by,changed_at=now();
    select * into strict v from galaxy_operations.lead_proof(p_user);
  end if;
  return to_jsonb(v);
end $$;
revoke all on function public.owner_lead_proof(uuid,boolean) from public,anon;
grant execute on function public.owner_lead_proof(uuid,boolean) to authenticated;

create or replace function galaxy_operations.premium_policy(carrier text, monthly text, annual text, cutoff numeric)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(lower(btrim(carrier)) like 'americo%',false) or coalesce(
    coalesce(case when monthly ~ '^[0-9]+([.][0-9]+)?$' then monthly::numeric end,
             case when annual ~ '^[0-9]+([.][0-9]+)?$' then annual::numeric/12 end) >= cutoff,false)
$$;
revoke all on function galaxy_operations.premium_policy(text,text,text,numeric) from public,anon,authenticated;

-- Resolve the source as well as the card. Dialer handoffs can be phone-only.
create or replace function galaxy_operations.premium_item(p_lead uuid,p_phone text,p_attrs jsonb)
returns boolean language sql stable set search_path = '' as $$
  with threshold as (
    select (select value::numeric from public.system_settings where key='premium_lead_monthly_median') cutoff
  )
  select cutoff is null or galaxy_operations.premium_policy(p_attrs->>'policy_carrier',
      p_attrs->>'policy_monthly_premium',p_attrs->>'policy_annual_premium',cutoff)
    or exists (
      select from public.client_leads l
      where l.has_existing_policy and (l.id=p_lead or l.phone_digits in (p_phone,'1'||p_phone,p_attrs->>'replaced_phone10'))
        and galaxy_operations.premium_policy(l.policy_carrier,l.policy_monthly_premium::text,l.policy_annual_premium::text,cutoff))
    or exists (
      select from public.mat_lead_pool m join public.client_leads l on l.id=m.lead_id
      where m.phone10 in (p_phone,p_attrs->>'replaced_phone10') and m.source='marketing'
        and m.flags @> '{"pos_inventory":true}' and l.has_existing_policy
        and galaxy_operations.premium_policy(l.policy_carrier,l.policy_monthly_premium::text,l.policy_annual_premium::text,cutoff))
  from threshold
$$;
revoke all on function galaxy_operations.premium_item(uuid,text,jsonb) from public,anon,authenticated;

-- Same safety checks, state and tier indexes, and sold/DNC exclusions as the hourly blend.
-- Replacements check premiums on the shortlist first. On an empty result,
-- retry inside the indexed search so premium cards cannot hide later matches.
CREATE OR REPLACE FUNCTION galaxy_operations.refill_inventory(p_states text[], p_limit integer, p_recipe jsonb, p_held text[], p_released text[], p_sold uuid[], p_book_snapshot pg_snapshot)
 RETURNS TABLE(source text, lead_id uuid, phone10 text, first_name text, last_name text, email text, state text, age integer, tier text, tags text, flags jsonb, lead_age_days integer, under_9mo boolean, slice integer)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
 SET jit TO 'off'
AS $function$
declare
  r jsonb := coalesce(p_recipe, public.fn_lead_blend_recipe());
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), case when r->0->>'purpose'='replacement' then 500 else 25 end));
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
            and case when r->0->>'purpose'='replacement' and r->0->>'deep'='true' then
              not galaxy_operations.premium_item(p.lead_id,p.phone10,p.flags)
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

-- Licensed sellers use the license resolver. The unlicensed track hands
-- sales to a contracted writer and prefers home before nationwide inventory.
create or replace function galaxy_operations.delivery_states(p_agent uuid)
returns table(states text[],source text,home text) language sql stable set search_path='' as $$
  select case when a.license_status::text='unlicensed'
      then array(select t.state::text from public.us_state_timezones t order by t.state)
      else s.states end,
    case when a.license_status::text='unlicensed' then 'home_then_national' else s.source end,
    case when a.license_status::text='unlicensed' then
      coalesce((select t.state::text from public.us_state_timezones t where t.state=upper(btrim(pr.state))),s.states[1]) end
  from public.agents a left join public.profiles pr on pr.id=a.profile_id
  left join lateral public.fn_agent_lead_states(a.id) s on true
  where a.id=p_agent and a.license_status::text in ('licensed','unlicensed')
$$;
revoke all on function galaxy_operations.delivery_states(uuid) from public,anon,authenticated;

create or replace function galaxy_operations.fill_standard_pack(p_bundle uuid,p_user uuid,p_need int)
returns int language plpgsql set search_path = '' as $$
declare
  states text[];
  preferred text;
  area text[];
  book record;
  refreshed boolean := false;
  added int := 0;
  n int;
  recipe jsonb := '[{"purpose":"replacement","source":"marketing","tiers":["A","B","C","D","pos","F","S"],"share":1}]';
begin
  if p_need<=0 then return 0; end if;
  select s.states,s.home into states,preferred from galaxy_operations.lead_proof(p_user) p
    join public.agents a on a.id=p.agent
    cross join lateral galaxy_operations.delivery_states(a.id) s
    where a.status::text='active'
      and galaxy_operations.lead_recipient_available(p_user);
  if coalesce(cardinality(states),0)=0 then return 0; end if;
  -- Reuse Lead Manager's hold and release snapshots (live fallback after
  -- 15 minutes). Live assignment triggers remain authoritative. For
  -- replacements conservatively exclude every phone matching a native sale,
  -- including any released sale, without expanding the entire policy book.
  select array(select h.phone10 from galaxy_operations.lead_pool_held_phones_current h where h.phone10 is not null) held,
         array(select r.phone10 from galaxy_operations.lead_pool_released_phones_current r where r.phone10 is not null) released,
         array(select distinct l.id from public.deals d join public.client_leads l
           on l.phone_digits=right(regexp_replace(coalesce(d.client_phone,''),'[^0-9]','','g'),10)) sold,
         pg_current_snapshot() book_snapshot into strict book;
  -- Limit each indexed search to a few states even for national refills.
  for area in
    select batch from (
      select 0 as priority,array[preferred] as batch where preferred is not null
      union all
      select k,states[k:k+2] from generate_series(1,cardinality(states),3) k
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
revoke all on function galaxy_operations.fill_standard_pack(uuid,uuid,int) from public,anon,authenticated;

create table if not exists galaxy_operations.premium_skips (
  grant_id uuid primary key,
  skipped integer not null,
  filled integer not null,
  checked_at timestamptz not null default now()
);
alter table galaxy_operations.premium_skips add column if not exists unresolved_user uuid;
alter table galaxy_operations.premium_skips enable row level security;
revoke all on galaxy_operations.premium_skips from public,anon,authenticated;

create or replace function galaxy_operations.pack_receipt(p_bundle uuid,p_user uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('premium_skipped',coalesce(s.skipped,0),'replacements',coalesce(s.filled,0),
    'skip_reason',case when s.unresolved_user is not null then 'Check the agent linked to this login. The pack was left unchanged.'
      when s.skipped>0 then 'Premium policyholders reserved for proven agents' end,
    'items',(select count(*) from public.lead_bundle_items i where i.bundle_id=p_bundle and i.removed_at is null))
  from public.lead_bundle_grants g left join galaxy_operations.premium_skips s on s.grant_id=g.id
  where g.bundle_id=p_bundle and g.user_id=p_user and g.revoked_at is null
  order by g.granted_at desc limit 1
$$;
revoke all on function galaxy_operations.pack_receipt(uuid,uuid) from public,anon,authenticated;

-- Serialize the two sides of the same entitlement. Never strip an existing
-- holder's cards when a second login is given access to an older pack.
create or replace function galaxy_operations.guard_premium_grant()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  ids uuid[];
  is_proven boolean;
  need int;
  filled int;
begin
  if new.revoked_at is not null then return new; end if;
  if tg_op='UPDATE' and old.revoked_at is null and old.bundle_id=new.bundle_id and old.user_id=new.user_id then return new; end if;
  perform 1 from public.lead_bundles where id=new.bundle_id for update;
  select proven into is_proven from galaxy_operations.lead_proof(new.user_id);
  if not found then
    -- No client data in the private audit. The owner can trace the original
    -- bundle and login by grant ID even after a subsequent revocation.
    insert into galaxy_operations.premium_skips(grant_id,skipped,filled,unresolved_user)
      values(new.id,0,0,new.user_id)
      on conflict(grant_id) do update set skipped=0,filled=0,unresolved_user=excluded.unresolved_user,checked_at=now();
    return new;
  end if;
  if is_proven then return new; end if;
  select array_agg(i.id) into ids from public.lead_bundle_items i
    where i.bundle_id=new.bundle_id and i.removed_at is null
      and galaxy_operations.premium_item(i.lead_id,i.phone10,i.attrs);
  if ids is null then return new; end if;
  need:=cardinality(ids);
  if exists(select from public.lead_bundle_grants g where g.bundle_id=new.bundle_id)
    or exists(select from public.lead_bundle_items i where i.id=any(ids) and
      (i.status<>'new' or i.callback_at is not null or exists(select from public.lead_phone_reveals r where r.item_id=i.id)
       or exists(select from public.lead_bundle_events e where e.item_id=i.id))) then
    -- Phone uniqueness prevents copying a shared pack. Give the new recipient
    -- an independent pack of the same size and leave all prior grants intact.
    select count(*) into need from public.lead_bundle_items where bundle_id=new.bundle_id and removed_at is null;
    insert into public.lead_bundles(name,format,criteria,created_by)
      values ('Leads in your states','client_leads',jsonb_build_object('pool','marketing','limit',need),new.granted_by)
      returning id into new.bundle_id;
  else
    update public.lead_bundle_items set removed_at=now() where id=any(ids) and removed_at is null;
  end if;
  filled:=galaxy_operations.fill_standard_pack(new.bundle_id,new.user_id,need);
  insert into galaxy_operations.premium_skips(grant_id,skipped,filled)
    values(new.id,cardinality(ids),filled)
    on conflict(grant_id) do update set skipped=excluded.skipped,filled=excluded.filled,unresolved_user=null,checked_at=now();
  raise notice 'Skipped % premium policyholders for a new agent. Filled % places.',cardinality(ids),filled;
  return new;
end $$;
revoke all on function galaxy_operations.guard_premium_grant() from public,anon,authenticated;
drop trigger if exists guard_premium_grant on public.lead_bundle_grants;
create trigger guard_premium_grant before insert or update of bundle_id,user_id,revoked_at on public.lead_bundle_grants
for each row execute function galaxy_operations.guard_premium_grant();

-- Grant-first builders, later handoffs, restored items, moves and contact edits.
create or replace function galaxy_operations.guard_premium_item()
returns trigger language plpgsql security definer set search_path = '' as $$
declare target record; n int:=0;
begin
  if new.removed_at is not null then return new; end if;
  if tg_op='UPDATE' and old.removed_at is null and
      (old.bundle_id,old.lead_id,old.phone10) is not distinct from (new.bundle_id,new.lead_id,new.phone10)
      and (old.attrs is not distinct from new.attrs or galaxy_operations.premium_item(old.lead_id,old.phone10,old.attrs))
    then return new; end if;
  if not galaxy_operations.premium_item(new.lead_id,new.phone10,new.attrs) then return new; end if;
  perform 1 from public.lead_bundles where id=new.bundle_id for update;
  select g.id,g.user_id into target from public.lead_bundle_grants g
   where g.bundle_id=new.bundle_id and g.revoked_at is null
     and exists(select from galaxy_operations.lead_proof(g.user_id) where not proven)
   order by g.granted_at limit 1;
  if not found then return new; end if;
  -- A kept appointment stays with the person who already worked it.
  if tg_op='UPDATE' and old.removed_at is null and old.attrs->>'keep_for'=target.user_id::text
    and old.phone10=new.phone10 and old.lead_id is not distinct from new.lead_id
    and exists(select from public.lead_bundle_grants g where g.bundle_id=old.bundle_id and g.user_id=target.user_id)
    and (select count(*) from public.lead_bundle_grants where bundle_id=new.bundle_id and revoked_at is null)=1
  then return new; end if;
  if tg_op='INSERT' and (select count(*) from public.lead_bundle_grants where bundle_id=new.bundle_id and revoked_at is null)=1 then
    n:=galaxy_operations.fill_standard_pack(new.bundle_id,target.user_id,1);
  end if;
  insert into galaxy_operations.premium_skips as s(grant_id,skipped,filled)
    values(target.id,1,n) on conflict(grant_id) do update set skipped=s.skipped+1,filled=s.filled+excluded.filled,checked_at=now();
  raise notice 'Skipped a premium policyholder for a new agent.';
  return null;
end $$;
revoke all on function galaxy_operations.guard_premium_item() from public,anon,authenticated;
drop trigger if exists guard_premium_item on public.lead_bundle_items;
create trigger guard_premium_item before insert or update of bundle_id,removed_at,phone10,lead_id,attrs on public.lead_bundle_items
for each row execute function galaxy_operations.guard_premium_item();

CREATE OR REPLACE FUNCTION public.lead_pool_assign(p_source text, p_filters jsonb, p_limit integer, p_agent_user_id uuid, p_name text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '30s'
AS $function$
declare v_agent text; v_bundle uuid; v_n int; v_name text;
  v_proposed integer; v_reread boolean := false; v_reclaimed integer := 0; v_ready integer := 0;
  is_pos boolean := p_source='marketing' and coalesce(p_filters->'require_flags' ? 'pos_inventory',false);
  v_home text;
  v_states text[];
  v_allowed text[];
  v_sort text := coalesce(p_filters->>'sort', 'tier');
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can drop leads into a portal.' using errcode = '42501';
  end if;
  if p_agent_user_id = auth.uid() and not public.is_sam() then
    raise exception 'You cannot hand leads to yourself. Ask Sam to drop them to you.' using errcode = '42501';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 5000 then
    raise exception 'A pack holds 1 to 5,000 leads.' using errcode = '22023';
  end if;
  if p_source not in ('marketing','dialer','rewrite','winback') then raise exception 'Unknown lead pool.' using errcode = '22023'; end if;
  select a.display_name into v_agent from public.agents a
  where a.user_id = p_agent_user_id and a.status = 'active' and galaxy_operations.lead_recipient_available(p_agent_user_id)
    and coalesce(a.is_deactivated, false) = false and coalesce(a.is_inactive, false) = false
    and not public.fn_agent_is_roster_excluded(a.id)
  order by (a.canonical_agent_id is null) desc, a.created_at limit 1;
  if v_agent is null then raise exception 'Pick a live agent with a portal login.' using errcode = '22023'; end if;

  select s.home,s.states into v_home,v_states from galaxy_operations.lead_proof(p_agent_user_id) p
    cross join lateral galaxy_operations.delivery_states(p.agent) s;

  if coalesce(cardinality(v_states),0)=0 then
    raise exception '% has no state on file they can write in. Add it to their license record, then drop again.', v_agent using errcode='22023';
  end if;
  v_allowed:=v_states;
  if jsonb_typeof(p_filters->'states')='array' and jsonb_array_length(p_filters->'states')>0 then
    v_states:=array(select s from unnest(v_states) s where (p_filters->'states') ? s);
  end if;
  if coalesce(cardinality(v_states),0)=0 then
    raise exception '% can only take leads from: %. Choose one of those states and drop again.', v_agent, array_to_string(v_allowed,', ') using errcode='22023';
  end if;
  p_filters:=coalesce(p_filters,'{}'::jsonb)||jsonb_build_object('states',v_states);

  -- Policyholders are a small book. One left untouched in a pack for 3 days, or sitting
  -- in a pack nobody can open, goes to the agent who will call it now.
  -- Free leads go first: take back only what the drop is short.
  if is_pos then
    select count(distinct m.phone10) into v_ready
    from public.lead_pool_candidates_for_phones(p_source, p_filters, galaxy_operations.pos_drop_phones()) m
    where not (m.flags->>'blocked')::boolean;
  end if;
  if is_pos and v_ready < p_limit then
    with stale as (
      select r.item_id from galaxy_operations.pos_reclaimable_items(p_source, p_filters, p_agent_user_id) r
      left join public.lead_bundle_items held on held.id = r.item_id
      where upper(btrim(held.state))=any(v_states)
        and (exists(select from galaxy_operations.lead_proof(p_agent_user_id) where proven)
         or not galaxy_operations.premium_item(held.lead_id,held.phone10,held.attrs))
      order by case when v_sort = 'premium' and (held.attrs->>'policy_monthly_premium') ~ '^[0-9]+(\.[0-9]+)?$' then (held.attrs->>'policy_monthly_premium')::numeric end desc nulls last,
               r.bundle_created limit p_limit - v_ready
    ), freed as (
      update public.lead_bundle_items x set removed_at = now()
      from stale s where x.id = s.item_id and x.removed_at is null
      returning x.bundle_id
    ), logged as (
      insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
      select f.bundle_id,
             (select g.user_id from public.lead_bundle_grants g where g.bundle_id = f.bundle_id order by g.revoked_at desc nulls first, g.granted_at desc limit 1),
             auth.uid(), 'pulled_back',
             jsonb_build_object('items', count(*), 'reason', 'untouched policyholders given to ' || v_agent)
      from freed f group by f.bundle_id
      returning 1
    )
    select count(*) into v_reclaimed from freed;
    if v_reclaimed > 0 then
      perform pg_advisory_xact_lock(hashtextextended('galaxy:lead-pool-hold-snapshot', 0));
      perform galaxy_operations.refresh_lead_pool_hold_snapshot();
      perform pg_advisory_xact_lock(hashtextextended('galaxy:my-leads-book-snapshot', 0));
      perform galaxy_operations.refresh_my_leads_book_snapshot();
      v_reread := true;
    end if;
  end if;

  v_name := coalesce(nullif(btrim(p_name), ''),
    v_agent || ' - ' || to_char(now() at time zone 'America/Phoenix', 'Mon DD') || ' (' || p_source || ')');
  insert into public.lead_bundles (name, format, criteria, note, created_by)
  values (v_name, 'client_leads',
          coalesce(p_filters, '{}'::jsonb) || jsonb_build_object('pool', p_source, 'limit', p_limit),
          nullif(btrim(p_note), ''), auth.uid())
  returning id into v_bundle;

  for v_collision_attempt in 1..3 loop begin
    with proposed as materialized (
  select v_bundle, e.lead_id, p_source, e.phone10, e.first_name, e.last_name, e.email, e.state, e.age,
         e.tier, e.tags, 'new',
         e.flags || jsonb_build_object('lead_age_days', e.lead_age_days, 'under_9mo', e.under_9mo, 'pool', p_source),
         coalesce((e.flags->>'times_called')::integer,0), public.lead_context_time(e.flags->>'last_touched_at'),
         e.flags->>'last_outcome', e.flags->>'last_caller', public.lead_context_time(e.flags->>'callback_at'), e.flags->>'next_action'
  from (
    -- One row per phone: the unique index is phone-grain, so the selection must
    -- be too. rank 1 = the best row for that phone under the caller's sort.
    select q.*, row_number() over (
      partition by q.phone10
      order by
        case when v_sort = 'premium' and (q.flags->>'policy_monthly_premium') ~ '^[0-9]+(\.[0-9]+)?$' then (q.flags->>'policy_monthly_premium')::numeric end desc nulls last,
        case when v_sort = 'chargeback' then (case when q.under_9mo then 0 else 1 end) end asc nulls last,
        case when v_sort = 'oldest' then q.lead_age_days end desc, case when v_sort='departed' then public.pos_departed_priority(p_source,q.phone10) end asc nulls last,
        array_position(array['S','pos','A','B','F','C','D'], q.tier), q.lead_age_days asc
    ) as rn
    from (
      select m.* from public.lead_pool_candidates_for_phones(p_source,p_filters,
        case when is_pos then galaxy_operations.pos_drop_phones() else array[]::text[] end) m
      where is_pos and not (m.flags->>'blocked')::boolean
      union all
      select picked.* from (
      with selected_phones as materialized (
        select r.phone10 from (
          select c.phone10,c.tier,c.lead_age_days,c.under_9mo,
            row_number() over (partition by c.phone10 order by
              case when v_sort = 'chargeback' then (case when c.under_9mo then 0 else 1 end) end asc nulls last,
              case when v_sort = 'oldest' then c.lead_age_days end desc, case when v_sort='departed' then public.pos_departed_priority(p_source,c.phone10) end asc nulls last,
              array_position(array['S','pos','A','B','F','C','D'],c.tier),c.lead_age_days asc) as rn
          from public.lead_pool_preview_candidates(p_source,p_filters) c
          where not (c.true_dnc or c.current_client or c.needs_review or c.already_sold or c.in_bundle)
        ) r where r.rn=1 order by
          case when v_sort = 'chargeback' then (case when r.under_9mo then 0 else 1 end) end asc nulls last,
          case when v_sort = 'oldest' then r.lead_age_days end desc, case when v_sort='departed' then public.pos_departed_priority(p_source,r.phone10) end asc nulls last,
          array_position(array['S','pos','A','B','F','C','D'],r.tier),r.lead_age_days asc
        limit least(p_limit * 2 + 100, 10100)
      )
      select m.* from public.lead_pool_candidates_for_phones(
        p_source,p_filters,array(select phone10 from selected_phones)) m
      where not (m.flags->>'blocked')::boolean
      ) picked where not is_pos
    ) q
  ) e
  where e.rn = 1 and upper(btrim(e.state))=any(v_states)
  order by (upper(btrim(e.state))=v_home) desc nulls last,
    case when v_sort = 'premium' and (e.flags->>'policy_monthly_premium') ~ '^[0-9]+(\.[0-9]+)?$' then (e.flags->>'policy_monthly_premium')::numeric end desc nulls last,
        case when v_sort = 'chargeback' then (case when e.under_9mo then 0 else 1 end) end asc nulls last,
    case when v_sort = 'oldest' then e.lead_age_days end desc, case when v_sort='departed' then public.pos_departed_priority(p_source,e.phone10) end asc nulls last,
    array_position(array['S','pos','A','B','F','C','D'], e.tier), e.lead_age_days asc
  limit p_limit
    ), written as (
  insert into public.lead_bundle_items
    (bundle_id, lead_id, source_kind, phone10, first_name, last_name, email, state, age,
     quality_tier, quality_reason, status, attrs, attempts, last_dialed_at, last_disposition, last_agent, callback_at, next_action)
    select * from proposed
  on conflict (phone10) where (removed_at is null) do nothing
    returning 1
    )
    select (select count(*) from written), (select count(*) from proposed)
      into v_n, v_proposed;
    exception when check_violation then
      -- The insert guard met a hold newer than the snapshot. Read the live book once and select again.
      if v_reread or v_collision_attempt=3 or current_setting('transaction_isolation')<>'read committed' then raise; end if;
      v_reread := true;
      perform pg_advisory_xact_lock(hashtextextended('galaxy:lead-pool-hold-snapshot', 0));
      perform galaxy_operations.refresh_lead_pool_hold_snapshot();
      perform pg_advisory_xact_lock(hashtextextended('galaxy:my-leads-book-snapshot', 0));
      perform galaxy_operations.refresh_my_leads_book_snapshot();
      continue;
    end;
    exit when v_n>0 or v_proposed=0;
    if v_collision_attempt=3 or current_setting('transaction_isolation')<>'read committed' then
      raise exception 'Another drop claimed these leads. Try the drop again.' using errcode='40001';
    end if;
  end loop;
  if v_n = 0 then raise exception 'No assignable leads remain for these filters. Refresh the preview.' using errcode = '22023'; end if;

  insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note)
  values (v_bundle, p_agent_user_id, auth.uid(), nullif(btrim(p_note), ''));
  v_n:=(galaxy_operations.pack_receipt(v_bundle,p_agent_user_id)->>'items')::int;
    insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
  values (v_bundle, p_agent_user_id, auth.uid(), 'granted',
          jsonb_build_object('agent', v_agent, 'items', v_n, 'pool', p_source, 'reclaimed', v_reclaimed));
  return jsonb_build_object('bundle_id', v_bundle, 'items', v_n, 'agent', v_agent, 'reclaimed', v_reclaimed) || galaxy_operations.pack_receipt(v_bundle,p_agent_user_id);
end $function$;

CREATE OR REPLACE FUNCTION public.lead_bundle_assign(p_filters jsonb, p_limit integer, p_agent_user_id uuid, p_name text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_agent_name text; v_name text; v_res jsonb; v_bundle uuid; v_items int;
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can drop leads into a portal.' using errcode = '42501';
  end if;
  select a.display_name into v_agent_name
  from public.agents a
  where a.user_id = p_agent_user_id and a.status = 'active'
    and coalesce(a.is_deactivated, false) = false and coalesce(a.is_inactive, false) = false
    and not public.fn_agent_is_roster_excluded(a.id)
  order by (a.canonical_agent_id is null) desc, a.created_at
  limit 1;
  if v_agent_name is null then
    raise exception 'Pick a live agent with a portal login.' using errcode = '22023';
  end if;

  v_name := coalesce(nullif(btrim(p_name), ''),
    v_agent_name || ' - ' || to_char(now() at time zone 'America/Phoenix', 'Mon DD') || ' leads');
  v_res := public.lead_bundle_build(v_name, p_filters, p_limit, p_note);
  v_bundle := (v_res->>'bundle_id')::uuid;
  v_items  := (v_res->>'items')::int;

  insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note)
  values (v_bundle, p_agent_user_id, auth.uid(), nullif(btrim(p_note), ''));
  v_items:=(galaxy_operations.pack_receipt(v_bundle,p_agent_user_id)->>'items')::int;
    insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
  values (v_bundle, p_agent_user_id, auth.uid(), 'granted',
          jsonb_build_object('agent', v_agent_name, 'items', v_items));

  return jsonb_build_object('bundle_id', v_bundle, 'items', v_items, 'agent', v_agent_name) || galaxy_operations.pack_receipt(v_bundle,p_agent_user_id);
end $function$;

CREATE OR REPLACE FUNCTION public.lead_move_unworked(p_from uuid, p_to uuid, p_limit integer DEFAULT NULL::integer, p_pause boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_to text; v_from text; v_ids uuid[]; v_bundles uuid[]; v_bundle uuid; v_n int := 0;
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can move leads.' using errcode = '42501';
  end if;
  if p_to = auth.uid() and not public.is_sam() then
    raise exception 'You cannot hand leads to yourself. Ask Sam to drop them to you.' using errcode = '42501';
  end if;
  if p_from = p_to then raise exception 'Pick a different agent to move the leads to.' using errcode = '22023'; end if;
  select a.display_name into v_to from public.agents a
   where a.user_id = p_to and a.status = 'active'
     and coalesce(a.is_deactivated, false) = false and coalesce(a.is_inactive, false) = false
     and not public.fn_agent_is_roster_excluded(a.id)
   order by (a.canonical_agent_id is null) desc, a.created_at limit 1;
  if v_to is null then raise exception 'Pick a live agent with a portal login.' using errcode = '22023'; end if;
  select coalesce((select a.display_name from public.agents a where a.user_id = p_from
                    order by (a.canonical_agent_id is null) desc, a.created_at limit 1), 'agent') into v_from;

  select array_agg(s.item_id), array_agg(distinct s.bundle_id) into v_ids, v_bundles
    from (select u.item_id, u.bundle_id from public.fn_lead_unworked_items(p_from) u where
             not exists(select from public.lead_phone_reveals r where r.item_id=u.item_id)
             and not exists(select from public.lead_bundle_events e where e.item_id=u.item_id)
             and u.item_id not in (select item_id from public.policy_repost_blocked_items)
           limit greatest(1, least(coalesce(p_limit, 5000), 5000))) s;
  if v_ids is null then
    return jsonb_build_object('moved', 0, 'agent', v_to);
  end if;

  insert into public.lead_bundles (name, format, criteria, note, created_by)
  values (v_to || ' - ' || to_char(now() at time zone 'America/Phoenix', 'Mon DD') || ' (moved from ' || v_from || ')',
          'client_leads', jsonb_build_object('pool', 'moved', 'moved_from', p_from), null, auth.uid())
  returning id into v_bundle;

  -- free the phones first: live items are unique per phone
  update public.lead_bundle_items set removed_at = now() where id = any(v_ids) and removed_at is null;
  insert into public.lead_bundle_items
    (bundle_id, lead_id, source_kind, phone10, first_name, last_name, email, state, age,
     quality_tier, quality_reason, attempts, last_dialed_at, last_disposition, last_agent, status, attrs, status_note, status_at, status_by, callback_at, next_action)
  select v_bundle, i.lead_id, i.source_kind, i.phone10, i.first_name, i.last_name, i.email, i.state, i.age,
         i.quality_tier, i.quality_reason, i.attempts, i.last_dialed_at, i.last_disposition, i.last_agent, 'new',
         coalesce(i.attrs, '{}'::jsonb) || jsonb_build_object('moved_from', v_from, 'origin_item_id', coalesce(i.attrs->>'origin_item_id', i.id::text)),
         i.status_note, i.status_at, i.status_by, i.callback_at, i.next_action
    from public.lead_bundle_items i where i.id = any(v_ids)
  on conflict (phone10) where (removed_at is null) do nothing;
  get diagnostics v_n = row_count;

  insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note) values (v_bundle, p_to, auth.uid(), 'moved from ' || v_from);
  v_n:=(galaxy_operations.pack_receipt(v_bundle,p_to)->>'items')::int;
    insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
  values (v_bundle, p_to, auth.uid(), 'granted', jsonb_build_object('agent', v_to, 'items', v_n, 'pool', 'moved', 'moved_from', p_from));
  insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
  select x.bundle_id, p_from, auth.uid(), 'moved_out', jsonb_build_object('items', x.n, 'to', p_to)
    from (select u.bundle_id, count(*)::int as n from public.fn_lead_unworked_items_from(v_ids) u group by 1) x;
  update public.lead_bundles b set archived_at = now()
   where b.id = any(v_bundles) and b.archived_at is null
     and not exists (select 1 from public.lead_bundle_items i where i.bundle_id = b.id and i.removed_at is null);
  if p_pause then perform public.lead_hold_set(p_from, true, 'unworked leads moved to ' || v_to); end if;
  return jsonb_build_object('moved', v_n, 'agent', v_to, 'bundle_id', v_bundle, 'paused', p_pause) || galaxy_operations.pack_receipt(v_bundle,p_to);
end $function$;

CREATE OR REPLACE FUNCTION public.lead_bundle_handoff(p_phone10 text, p_user uuid, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_bundle uuid; v_name text; v_q record;
begin
  if not public.can_view_sold_calls() then raise exception 'Only Sam and Aisha can hand a lead to a closer.' using errcode = '42501'; end if;
  if not exists (select 1 from auth.users where id = p_user) then raise exception 'No login %.', p_user using errcode = '22023'; end if;
  select * into v_q from public.v_readymode_lead_quality where phone10 = p_phone10 limit 1;
  if v_q.phone10 is null then raise exception 'That number is not in the dialer history.' using errcode = '22023'; end if;
  if v_q.quality_tier = 'blocked' then raise exception 'That number asked not to be called.' using errcode = '22023'; end if;
  if exists (select 1 from public.lead_bundle_items where phone10 = p_phone10 and removed_at is null) then
    raise exception 'That lead is already with someone.' using errcode = '22023';
  end if;
  select coalesce((select a.display_name from public.agents a where a.user_id = p_user order by (a.canonical_agent_id is null) desc limit 1), 'closer') into v_name;
  select b.id into v_bundle from public.lead_bundles b where b.archived_at is null and b.criteria ->> 'handoff_to' = p_user::text order by b.created_at desc limit 1;
  if v_bundle is null then
    insert into public.lead_bundles (name, format, criteria, note, created_by)
    values ('Handoffs for ' || v_name, 'called_leads', jsonb_build_object('handoff_to', p_user::text), 'Warm leads handed over one at a time', auth.uid())
    returning id into v_bundle;
  end if;
  insert into public.lead_bundle_items (bundle_id, phone10, first_name, last_name, email, quality_tier, quality_reason, attempts, last_dialed_at, last_disposition, last_agent, status_note)
  values (v_bundle, v_q.phone10, v_q.first_name, v_q.last_name, v_q.email, v_q.quality_tier, v_q.quality_reason, v_q.attempts, v_q.last_dialed_at, v_q.last_disposition, v_q.last_agent, left(nullif(btrim(p_note), ''), 500));
  if not exists (select 1 from public.lead_bundle_grants where bundle_id = v_bundle and user_id = p_user and revoked_at is null) then
    insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note) values (v_bundle, p_user, auth.uid(), 'handoff');
  end if;
  insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail) values (v_bundle, p_user, auth.uid(), 'handoff', jsonb_build_object('phone_last4', right(p_phone10, 4)));
  return jsonb_build_object('bundle_id', v_bundle, 'closer', v_name) || galaxy_operations.pack_receipt(v_bundle,p_user);
end $function$;

CREATE OR REPLACE FUNCTION public.lead_bundle_grant(p_bundle uuid, p_user uuid, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_id uuid;
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can give lead access.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.lead_bundles where id = p_bundle and archived_at is null) then
    raise exception 'No open bundle %.', p_bundle using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'No login %.', p_user using errcode = '22023';
  end if;
  select id into v_id from public.lead_bundle_grants where bundle_id = p_bundle and user_id = p_user and revoked_at is null;
  if v_id is null then
        if exists(select 1 from public.lead_bundle_items i where i.bundle_id=p_bundle and i.removed_at is null)
            and not exists(select 1 from public.lead_bundle_items i where i.bundle_id=p_bundle and i.removed_at is null
              and i.id not in (select item_id from public.policy_repost_blocked_items)) then
          raise exception 'This pack contains only protected clients.' using errcode='23514';
        end if;
    insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note) values (p_bundle, p_user, auth.uid(), nullif(btrim(p_note), '')) returning id,bundle_id into v_id,p_bundle;
    insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail) values (p_bundle, p_user, auth.uid(), 'granted', jsonb_build_object('note', p_note));
  end if;
  return jsonb_build_object('grant_id', v_id, 'bundle_id', p_bundle) || galaxy_operations.pack_receipt(p_bundle,p_user);
end $function$;

CREATE OR REPLACE FUNCTION public.fn_grant_starter_packs(p_dry_run boolean DEFAULT true, p_limit integer DEFAULT 10)
 RETURNS TABLE(agent_id uuid, first_name text, license_states text[], leads_selected integer, decision text, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c record;
  v_granted integer := 0;
  v_cap integer := greatest(0, least(coalesce(p_limit, 10), 50));
  v_avail integer;
  v_bundle uuid;
  v_n integer;
  v_day text := to_char(now() at time zone 'America/Phoenix', 'Mon DD');
  v_subject text;
  v_text text;
  v_html text;
  v_email_id uuid;
begin
  if not p_dry_run then
    -- one live run at a time: two concurrent runs must not hand the same agent two packs
    perform pg_advisory_xact_lock(hashtextextended('fn_grant_starter_packs', 7));
  end if;

  for c in
    select * from public.fn_starter_pack_candidates() k
     order by k.eligible desc, k.hired_at desc
  loop
    agent_id := c.agent_id;
    first_name := c.first_name;
    license_states := c.license_states;
    leads_selected := 0;

    if not c.eligible then
      decision := 'skip';
      reason := c.reason;
      return next;
      continue;
    end if;

    if v_granted >= v_cap then
      decision := 'deferred_limit';
      reason := 'p_limit reached; eligible again on the next run';
      return next;
      continue;
    end if;

    select count(*)::int into v_avail from public.fn_starter_pack_inventory(c.license_states, 25);
    leads_selected := v_avail;
    if v_avail < 10 then
      decision := 'skip';
      reason := 'only ' || v_avail || ' clean tier A/B lead(s) in ' || array_to_string(c.license_states, ', ');
      return next;
      continue;
    end if;

    if p_dry_run then
      decision := 'would_grant';
      reason := v_avail || ' leads in ' || array_to_string(c.license_states, ', ') || ' (states from ' || c.state_source || ')';
      v_granted := v_granted + 1;
      return next;
      continue;
    end if;

    -- Live: the same rows lead_pool_assign writes.
    insert into public.lead_bundles (name, format, criteria, note, created_by)
    values ('Starter pack · ' || c.first_name || ' · ' || v_day,
            'client_leads',
            jsonb_build_object('pool', 'starter_pack', 'starter_pack', true, 'agent_id', c.agent_id,
                               'states', to_jsonb(c.license_states), 'state_source', c.state_source,
                               'tiers', jsonb_build_array('A', 'B'), 'limit', 25,
                               'granted_by', 'fn_grant_starter_packs'),
            null, null)
    returning id into v_bundle;

    insert into public.lead_bundle_items
      (bundle_id, lead_id, source_kind, phone10, first_name, last_name, email, state, age,
       quality_tier, quality_reason, status, attrs)
    select v_bundle, e.lead_id, e.source, e.phone10, e.first_name, e.last_name, e.email, e.state, e.age,
           e.tier, e.tags, 'new',
           coalesce(e.flags, '{}'::jsonb) || jsonb_build_object('lead_age_days', e.lead_age_days,
                                                                'under_9mo', e.under_9mo,
                                                                'pool', e.source,
                                                                'starter_pack', true)
      from public.fn_starter_pack_inventory(c.license_states, 25) e
    on conflict (phone10) where (removed_at is null) do nothing;
    get diagnostics v_n = row_count;

    if v_n < 10 then
      -- a concurrent drop took the leads between the count and the insert: no thin pack
      delete from public.lead_bundles where id = v_bundle;
      decision := 'skip';
      reason := 'only ' || v_n || ' lead(s) could be placed; nothing granted';
      leads_selected := v_n;
      return next;
      continue;
    end if;

    insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note)
    values (v_bundle, c.user_id, null, 'starter pack (automatic, PKG2)');
  v_n:=(galaxy_operations.pack_receipt(v_bundle,c.user_id)->>'items')::int;
    insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
    values (v_bundle, null, null, 'created',
            jsonb_build_object('items', v_n, 'starter_pack', true, 'states', to_jsonb(c.license_states))),
           (v_bundle, c.user_id, null, 'granted',
            jsonb_build_object('agent_id', c.agent_id, 'items', v_n, 'starter_pack', true));

    if v_n=0 then
      decision:='skip'; leads_selected:=0;
      reason:='Premium policyholders skipped, no replacements in these states';
      return next;
      continue;
    end if;
    -- ONE email per agent, ever (one touch per person per purpose).
    v_subject := c.first_name || ', your first ' || v_n || ' leads are in My Leads';
    v_text := c.first_name || ', your first ' || v_n || ' leads are in My Leads. '
           || 'Call them from your phone between 8 AM and 7 PM their time, and log each call.' || E'\n\n'
           || 'Open My Leads: {{login_link}}' || E'\n\n' || 'Sam';
    v_html := '<p>' || public.fn_pkg2_html_escape(c.first_name) || ', your first ' || v_n || ' leads are in My Leads. '
           || 'Call them from your phone between 8 AM and 7 PM their time, and log each call.</p>'
           || '<p><a href="{{login_link}}" style="display:inline-block;padding:10px 18px;background:#EDB81D;color:#0a0f1a;'
           || 'text-decoration:none;border-radius:6px;font-weight:600;">Open My Leads</a></p>'
           || '<p>Sam</p>';
    v_email_id := public.fn_hire_lane_email_enqueue(
      'starter_pack', 'starter_pack:' || c.agent_id::text, c.user_id, c.agent_id,
      v_subject, v_text, v_html, null, 'leads',
      jsonb_build_object('bundle_id', v_bundle, 'items', v_n));

    v_granted := v_granted + 1;
    decision := 'granted';
    leads_selected := v_n;
    reason := v_n || ' leads in ' || array_to_string(c.license_states, ', ') || '; skipped premium ' || (galaxy_operations.pack_receipt(v_bundle,c.user_id)->>'premium_skipped') || '; bundle ' || v_bundle::text
           || case when v_email_id is null then '; email already sent before' else '; email queued' end;
    return next;
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public.fn_perf_return_deals_to_leads(p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_grace int := coalesce(nullif((select value from system_settings where key = 'perf_policy_grace_days'), '')::int, 14);
  r record; v_user uuid; v_name text; v_bundle uuid; v_item uuid; v_first text; v_last text; v_live_bundle uuid;
  n_due int := 0; n_done int := 0; n_already int := 0; n_skip int := 0; n_held int := 0; v_ap numeric := 0;
begin
  for r in
    select f.deal_id, f.canonical_agent_id as aid, f.annual_premium, f.policy_grade, f.posted_date, f.p10
      from perf_deal_facts() f
     where f.source in ('apex_native','apex') and f.policy_grade in ('blank','placeholder')
       and f.posted_date <= (now() at time zone 'America/Phoenix')::date - v_grace
       and length(f.p10) = 10
       and not exists (select 1 from deal_lead_returns x where x.deal_id = f.deal_id)
  loop
    n_due := n_due + 1;
    if p_dry_run then continue; end if;

    -- A phone can sit in only one live bundle. If this customer is already someone's lead, link to that lead
    -- instead of duplicating or moving it; the page lists these separately.
    select i.id, i.bundle_id into v_item, v_live_bundle from lead_bundle_items i where i.phone10 = r.p10 and i.removed_at is null limit 1;
    if v_item is not null then
      insert into deal_lead_returns (deal_id, agent_id, bundle_id, item_id, policy_grade, annual_premium, outcome)
      values (r.deal_id, r.aid, v_live_bundle, v_item, r.policy_grade, r.annual_premium, 'already_a_lead') on conflict (deal_id) do nothing;
      n_already := n_already + 1;
      continue;
    end if;

    select a.user_id, coalesce(a.display_name, 'Agent') into v_user, v_name from agents a where a.id = r.aid;
    if v_user is null then n_skip := n_skip + 1; continue; end if;

    select b.id into v_bundle from lead_bundles b
     where b.archived_at is null and b.criteria->>'kind' = 'deal_no_policy' and b.criteria->>'agent_id' = r.aid::text limit 1;
    -- On lead review or gone: the grant guard refuses them. Leave the deal due, so it is handed over
    -- the day they can take leads again, and carry on with everyone else.
    if not galaxy_operations.lead_recipient_available(v_user)
       and not exists (select 1 from lead_bundle_grants g where g.bundle_id = v_bundle and g.user_id = v_user and g.revoked_at is null) then
      n_held := n_held + 1;
      continue;
    end if;
    if v_bundle is null then
      insert into lead_bundles (name, format, criteria, note)
      values ('Confirm these deals: ' || v_name, 'client_leads', jsonb_build_object('kind', 'deal_no_policy', 'agent_id', r.aid),
              'Deals posted without a real policy number. Confirm the number with the carrier, then re-submit the deal.')
      returning id into v_bundle;
    end if;
    if not exists (select 1 from lead_bundle_grants g where g.bundle_id = v_bundle and g.user_id = v_user and g.revoked_at is null) then
      insert into lead_bundle_grants (bundle_id, user_id, note) values (v_bundle, v_user, 'perf bot: deals without a policy number');
    end if;

    select d.client_first_name, d.client_last_name into v_first, v_last from deals d where d.id = r.deal_id;
    v_item := null;
    begin
      insert into lead_bundle_items (bundle_id, phone10, first_name, last_name, source_kind, status, status_note)
      values (v_bundle, r.p10, v_first, v_last, 'rewrite', 'new',
              'Sold ' || r.posted_date::text || ' for $' || round(r.annual_premium)::text || ' a year with no real policy number. Get the number from the carrier and re-submit the deal.')
      returning id into v_item;
    exception when unique_violation then
      n_already := n_already + 1;
      continue;
    end;

    if v_item is null then n_held:=n_held+1; continue; end if;
    insert into deal_lead_returns (deal_id, agent_id, bundle_id, item_id, policy_grade, annual_premium)
    values (r.deal_id, r.aid, v_bundle, v_item, r.policy_grade, r.annual_premium) on conflict (deal_id) do nothing;
    n_done := n_done + 1; v_ap := v_ap + coalesce(r.annual_premium, 0);
  end loop;
  return jsonb_build_object('dry_run', p_dry_run, 'due', n_due, 'returned', n_done, 'already_a_lead', n_already, 'skipped_no_login', n_skip, 'waiting_on_lead_access', n_held, 'returned_ap', round(v_ap), 'grace_days', v_grace);
end $function$;
