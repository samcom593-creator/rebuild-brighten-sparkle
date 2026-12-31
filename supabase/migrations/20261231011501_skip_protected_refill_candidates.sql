-- N4. A statement-level refusal rolls back every row. Keep the normal single
-- insert, but retain its ordered candidates so we can retry just the safe rows.
-- No job changes, persistent identity cache or changes to the assignment guard.
set local lock_timeout = '2s';

create or replace function galaxy_operations.insert_refill_batch(
  p_bundle uuid, p_items jsonb[], p_morning boolean, p_split boolean default false,
  out added integer, out skipped text[]
) returns record language plpgsql security invoker set search_path='' set jit=off as $$
declare
  retry_items jsonb[];
  half integer;
  part record;
begin
  added:=0;
  skipped:='{}';
  if coalesce(cardinality(p_items),0)=0 then return; end if;
  begin
    insert into public.lead_bundle_items(bundle_id,lead_id,source_kind,phone10,first_name,last_name,
        email,state,age,quality_tier,quality_reason,status,attrs)
    select p_bundle,e.lead_id,e.source,e.phone10,e.first_name,e.last_name,e.email,e.state,e.age,
      e.tier,e.tags,'new',coalesce(e.flags,'{}'::jsonb)
        || jsonb_build_object('pool',e.source,'lead_age_days',e.lead_age_days)
        || case when p_morning then jsonb_build_object('under_9mo',e.under_9mo,'slice',e.slice,'morning_batch',true)
                else '{}'::jsonb end
    from jsonb_to_recordset(to_jsonb(p_items)) e(lead_id uuid,source text,phone10 text,
      first_name text,last_name text,email text,state text,age integer,tier text,tags text,
      flags jsonb,lead_age_days integer,under_9mo boolean,slice integer)
    on conflict (phone10) where removed_at is null do nothing;
    get diagnostics added=row_count;
    return;
  exception when check_violation then
    if sqlerrm <> 'This client is protected from lead assignment.' then raise; end if;
  end;

  if cardinality(p_items)=1 then
    skipped:=array[p_items[1]->>'phone10'];
    return;
  end if;

  if not p_split then
    -- Mirror guard_lead_book_assignment on this failed batch only. Keep
    -- source ID and normalized phone lookups parameterized, using the PK
    -- and client_leads_policy_identity_phone. Join each key separately.
    with cand as materialized (
      select e.phone10,e.lead_id,e.first_name,e.last_name,e.flags
      from jsonb_to_recordset(to_jsonb(p_items)) e(phone10 text,lead_id uuid,first_name text,last_name text,flags jsonb)
    ), identities as materialized (
      select w.phone10 as candidate, w.flags->>'replaced_phone10' as old_phone,
        public.consumer_phone10(coalesce(l.phone_digits,l.phone_e164)) as source_phone,
        public.repost_policy_key(l.policy_number) as source_policy,
        public.repost_policy_key(w.flags->>'policy_number') as item_policy,
        l.dob,public.fn_carrier_name_key(concat_ws(' ',w.first_name,w.last_name)) as name_key
      from cand w left join lateral (
        select phone_digits,phone_e164,policy_number,dob from public.client_leads where id=w.lead_id limit 1
      ) l on true
    ), submitted as materialized (
      select distinct i.candidate,p.phone
      from identities i cross join lateral unnest(array[i.candidate,i.old_phone,i.source_phone]) p(phone)
      where p.phone is not null
    ), linked as materialized (
      select s.candidate,public.repost_policy_key(l.policy_number) policy_key,l.dob,
        public.fn_carrier_name_key(concat_ws(' ',l.first_name,l.last_name)) name_key
      from submitted s cross join lateral (
        select policy_number,dob,first_name,last_name from public.client_leads l
        where public.consumer_phone10(coalesce(l.phone_digits,l.phone_e164))=s.phone
          and (l.policy_number is not null or l.dob is not null)
        offset 0
      ) l
    ), policies as materialized (
      select candidate,source_policy as policy_key from identities where source_policy is not null
      union all select candidate,item_policy from identities where item_policy is not null
      union all select candidate,policy_key from linked where policy_key is not null
    ), people as materialized (
      select candidate,dob,name_key from identities where dob is not null and name_key is not null
      union all select candidate,dob,name_key from linked where dob is not null and name_key is not null
    ), holds as materialized (
      select h.phone10,h.policy_key,h.dob,h.name_key from public.policy_repost_holds h
    ), denied as (
      select s.candidate from submitted s join holds h on h.phone10=s.phone
      union select k.candidate from policies k join holds h on h.policy_key=k.policy_key
      union select p.candidate from people p join holds h on h.dob=p.dob and h.name_key=p.name_key
    )
    select coalesce(array_agg(d.candidate),'{}') into skipped from denied d;
    if cardinality(skipped)>0 then
      retry_items:=array(select x.item from unnest(p_items) with ordinality x(item,ord)
        where not (x.item->>'phone10'=any(skipped)) order by x.ord);
      select * into strict part from galaxy_operations.insert_refill_batch(p_bundle,retry_items,p_morning,true);
      added:=part.added;
      skipped:=skipped || part.skipped;
      return;
    end if;
  end if;

  -- A racing hold or a new guard rule can still reject the retry. Halve
  -- only failing batches until isolated. Successful halves stay inserted.
  half:=cardinality(p_items)/2;
  select * into strict part from galaxy_operations.insert_refill_batch(p_bundle,p_items[1:half],p_morning,true);
  added:=part.added;
  skipped:=part.skipped;
  select * into strict part from galaxy_operations.insert_refill_batch(p_bundle,p_items[half+1:],p_morning,true);
  added:=added+part.added;
  skipped:=skipped || part.skipped;
end $$;
revoke all on function galaxy_operations.insert_refill_batch(uuid,jsonb[],boolean,boolean)
  from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION galaxy_operations.fill_pack(p_bundle uuid, p_user uuid, p_need integer, p_stock boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  states text[];
  preferred text;
  license_only text[];
  proven boolean;
  area text[];
  book record;
  rejected text[];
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
         array(select distinct l.id from public.deals d cross join lateral (
           select id from public.client_leads where phone_digits=right(regexp_replace(coalesce(d.client_phone,''),'[^0-9]','','g'),10)
           offset 0
         ) l) sold,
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
      select b.added,b.skipped into strict n,rejected
      from galaxy_operations.insert_refill_batch(p_bundle,array(
        select to_jsonb(e) from galaxy_operations.refill_inventory(area,least(500,p_need-added),recipe,
          book.held,book.released,book.sold,book.book_snapshot) e
      ),false) b;
      -- Exclude rejected phones from every later pass, including deep
      -- selection. The rest of the pack can still reach its target.
      book.held:=book.held || rejected;
      added:=added+n;
      if added<p_need and n=0 then
        -- A fully refused page is progress too: the next page excludes it.
        exit when recipe->0->>'deep'='true' and cardinality(rejected)=0;
        recipe:=jsonb_set(recipe,'{0,deep}','true'::jsonb);
      end if;
    end loop;
  end loop;
  return added;
end $function$;

CREATE OR REPLACE FUNCTION public.fn_grant_morning_leads(p_dry_run boolean DEFAULT true, p_limit integer DEFAULT 10, p_only_agent uuid DEFAULT NULL::uuid)
 RETURNS TABLE(agent_id uuid, first_name text, license_states text[], leads_added integer, decision text, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c record;
  v_skipped int;
  v_granted integer := 0;
  v_cap integer := greatest(0, least(coalesce(p_limit, 10), 100));
  v_need integer;
  v_bundle uuid;
  v_n integer;
  v_mix jsonb;
  v_book record;
  v_book_loaded boolean := false;
  v_recipe jsonb := public.fn_lead_blend_recipe();
  v_day text := to_char(now() at time zone 'America/Phoenix', 'Mon DD');
begin
  if not p_dry_run then
    -- one live run at a time: two concurrent runs must not hand the same agent two batches
    perform pg_advisory_xact_lock(hashtextextended('fn_grant_morning_leads', 7));
    update public.lead_agent_holds h set lifted_at=now()
      where h.lifted_at is null and galaxy_operations.expired_lead_hold(h)
        and exists(select from public.agents a join auth.users u on u.id=a.user_id
            where a.user_id=h.user_id and (p_only_agent is null or a.id=p_only_agent)
              and u.last_sign_in_at>=now()-interval '7 days' and a.status::text='active'
              and galaxy_operations.lead_recipient_available(a.user_id)
              and not public.fn_agent_is_suspended(a.id) and not public.fn_user_login_blocked(a.user_id));
  end if;

  for c in
    select * from public.fn_morning_lead_candidates() k
     where p_only_agent is null or k.agent_id = p_only_agent
     order by k.eligible desc, (k.new_leads=0) desc, k.last_sign_in_at desc nulls last
  loop
    agent_id := c.agent_id;
    first_name := c.first_name;
    license_states := c.license_states;
    leads_added := 0;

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

    v_need := greatest(1, 25 - c.new_leads);
    if p_dry_run then
      decision := 'would_grant';
      leads_added := v_need;
      reason := 'up to ' || v_need || ' leads in ' || array_to_string(c.license_states, ', ')
             || ' (states from ' || c.state_source || '), mixed across pools';
      v_granted := v_granted + 1;
      return next;
      continue;
    end if;

    if not v_book_loaded and c.state_source is distinct from 'home_then_national' then
      select * into strict v_book from galaxy_operations.refill_book_protections();
      v_book_loaded := true;
    end if;

    insert into public.lead_bundles (name, format, criteria, note, created_by)
    values ('Morning leads · ' || c.first_name || ' · ' || v_day,
            'client_leads',
            jsonb_build_object('pool', 'morning_batch', 'morning_batch', true, 'agent_id', c.agent_id,
                               'states', to_jsonb(c.license_states), 'state_source', c.state_source,
                               'recipe', v_recipe, 'limit', v_need,
                               'granted_by', 'fn_grant_morning_leads'),
            null, null)
    returning id into v_bundle;

    if c.state_source='home_then_national' then
      v_n:=galaxy_operations.fill_standard_pack(v_bundle,c.user_id,v_need);
    else
      select b.added into strict v_n from galaxy_operations.insert_refill_batch(v_bundle,array(
        select to_jsonb(e) from galaxy_operations.refill_inventory(c.license_states,v_need,v_recipe,
          v_book.held,v_book.released,v_book.sold,v_book.book_snapshot) e
      ),true) b;
    end if;

    -- Keep even one clean match. Try the rest of marketing if the normal
    -- blend runs short. The grant guard replaces any premium picks too.
    if v_n<v_need and c.state_source is distinct from 'home_then_national' then
      v_n:=v_n+galaxy_operations.fill_standard_pack(v_bundle,c.user_id,v_need-v_n);
    end if;
    v_skipped:=0;
    if v_n>0 then
      insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note)
      values (v_bundle, c.user_id, null, 'morning leads (automatic)');
      select count(*)::int into v_n from public.lead_bundle_items i
        where i.bundle_id=v_bundle and i.removed_at is null;
      v_skipped:=(galaxy_operations.pack_receipt(v_bundle,c.user_id)->>'premium_skipped')::int;
    end if;
    if v_n=0 then
      update public.lead_bundles set archived_at=now() where id=v_bundle;
      insert into galaxy_operations.lead_refill_shortage(agent_id,states)
        values(c.agent_id,c.license_states)
        on conflict on constraint lead_refill_shortage_pkey
        do update set states=excluded.states,checked_at=now();
      decision := 'skip';
      reason := 'No clean matches in ' || array_to_string(c.license_states, ', ') || '. Premium skipped: ' || v_skipped;
      leads_added := 0;
      return next;
      continue;
    end if;
    update galaxy_operations.lead_refill_shortage f set checked_at='-infinity'::timestamptz where f.agent_id=c.agent_id;

    -- the realised mix, so the pack can be audited against the recipe
    select jsonb_object_agg(k, n) into v_mix
      from (select i.source_kind || ':' || coalesce(i.quality_tier, '?') as k, count(*)::int as n
              from public.lead_bundle_items i where i.bundle_id = v_bundle and i.removed_at is null group by 1) m;
    update public.lead_bundles set criteria = criteria || jsonb_build_object('blend', coalesce(v_mix, '{}'::jsonb))
     where id = v_bundle;

    insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
    values (v_bundle, null, null, 'created',
            jsonb_build_object('items', v_n, 'morning_batch', true, 'states', to_jsonb(c.license_states), 'blend', v_mix)),
           (v_bundle, c.user_id, null, 'granted',
            jsonb_build_object('agent_id', c.agent_id, 'items', v_n, 'morning_batch', true));

    v_granted := v_granted + 1;
    decision := 'granted';
    leads_added := v_n;
    reason := v_n || ' leads in ' || array_to_string(c.license_states, ', ') || '; mix ' || coalesce(v_mix::text, '{}')
           || '; premium skipped ' || v_skipped || '; bundle ' || v_bundle::text;
    return next;
  end loop;
end;
$function$;
