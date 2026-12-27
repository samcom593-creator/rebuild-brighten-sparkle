-- Owner-only POS distribution should never promote a bare ownership claim into
-- a policy-information lead. Retain partial source facts; never invent coverage.
set local lock_timeout = '3s';

create or replace function galaxy_operations.pos_has_policy_leverage(p_flags jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select nullif(btrim(p_flags->>'policy_carrier'),'') is not null
    and (case when p_flags->>'policy_monthly_premium' ~ '^\d+(\.\d+)?$'
              then (p_flags->>'policy_monthly_premium')::numeric > 0 else false end
         or case when p_flags->>'policy_face_amount' ~ '^\d+(\.\d+)?$'
                 then (p_flags->>'policy_face_amount')::numeric > 0 else false end)
$$;
revoke all on function galaxy_operations.pos_has_policy_leverage(jsonb) from public, anon, authenticated;

-- Preserve every existing access and contact-opening gate. These are policy
-- facts from the exact marketing lead already granted to the caller.
do $$
declare d text; old text := $a$     'pos_policy_age', life.policy_age,$a$;
begin
  d := pg_get_functiondef('public.my_lead_bundles()'::regprocedure);
  if strpos(d,'''policy_face_amount'', cl.policy_face_amount')=0 then
    if strpos(d,old)=0 then raise exception 'my_lead_bundles changed; review before applying'; end if;
    execute replace(d,old,$a$     'policy_carrier', public.mask_lead_phone_text(cl.policy_carrier),
     'policy_product', public.mask_lead_phone_text(cl.policy_product),
     'policy_monthly_premium', cl.policy_monthly_premium,
     'policy_annual_premium', cl.policy_annual_premium,
     'policy_face_amount', cl.policy_face_amount,
     'policy_date', cl.policy_date,
     'policy_number', case when opened.item_id is not null then public.mask_lead_phone_text(cl.policy_number) end,
     'policy_original_agent', case when opened.item_id is not null then public.mask_lead_phone_text(cl.original_agent) end,
     'pos_policy_age', life.policy_age,$a$);
  end if;
end $$;

-- Keep preview and final assignment on the same eligibility rule. This guards
-- explicit policy-information POS drops, not ordinary prospects or service cases.
do $$
declare d text; old text := $a$where s.source='marketing' and s.flags @> '{"pos_inventory":true}'$a$;
begin
  d := pg_get_functiondef('public.lead_pool_preview_candidates(text,jsonb)'::regprocedure);
  if strpos(d,'galaxy_operations.pos_has_policy_leverage(s.flags)')=0 then
    if strpos(d,old)=0 then raise exception 'POS preview changed; review before applying'; end if;
    execute replace(d,old,old||' and galaxy_operations.pos_has_policy_leverage(s.flags)');
  end if;
  d := pg_get_functiondef('public.lead_pool_candidates_for_phones(text,jsonb,text[])'::regprocedure);
  old := $a$where public.lead_pool_filter_matches(c.state, c.age, c.tier, c.lead_age_days, c.merged, coalesce(p_filters, '{}'))$a$;
  if strpos(d,'galaxy_operations.pos_has_policy_leverage(c.merged)')=0 then
    if strpos(d,old)=0 then raise exception 'POS assignment changed; review before applying'; end if;
    execute replace(d,old,old||$a$
      and (not coalesce((p_filters->'require_flags') ? 'pos_inventory',false)
           or not coalesce(c.merged @> '{"pos_inventory":true}',false)
           or galaxy_operations.pos_has_policy_leverage(c.merged))$a$);
  end if;
end $$;

-- The existing in-call RPC already scopes the phone to the active caller. Add
-- policy data only from that caller's currently granted exact lead, or the
-- explicitly selected private POS list. Never fetch policy data by arbitrary input.
-- 2026-12-26: this file reaches main after 20261222152500 and 20261222164500, which carry newer bodies of
-- this function. It was applied by hand on 12-21 and is not recorded, so the deploy runs it again. Create the
-- 12-21 body only where the function does not exist yet. Never put it back over a newer one.
do $guard$
begin
  if to_regprocedure('galaxy_operations.dialer_assigned_policy_context(text)') is null then
    execute $ctx$
create or replace function galaxy_operations.dialer_assigned_policy_context(p_phone text)
returns jsonb language sql stable security definer set search_path = '' as $$
  with seat as (
    select l.user_id, l.types_by_owner, s.lead->>'list_id' as list_id
    from public.dialer_agent_logins l join public.dialer_agent_state s using(dialer_user)
    where l.user_id=auth.uid() and l.active and s.status in ('incall','dead','dispo')
      and p_phone = right(regexp_replace(coalesce(nullif(s.lead->>'phone_number',''),s.lead->>'vendor_lead_code',''),'\D','','g'),10)
      and public.is_active_agent_login() and not public.fn_user_login_blocked(l.user_id)
      and not public.fn_user_is_suspended(l.user_id)
  ), candidates as (
    select distinct cl.id, cl.policy_carrier, cl.policy_product, cl.policy_monthly_premium,
      cl.policy_annual_premium, cl.policy_face_amount, cl.policy_date, cl.policy_number, cl.original_agent
    from seat s
    join public.lead_bundle_grants g on g.user_id=s.user_id and g.revoked_at is null
    join public.lead_bundle_items i on i.bundle_id=g.bundle_id and i.removed_at is null and i.phone10=p_phone
      and i.source_kind='marketing'
    join public.client_leads cl on cl.id=i.lead_id
    where public.lead_has_policy_info(cl)
    union
    select cl.id, cl.policy_carrier, cl.policy_product, cl.policy_monthly_premium,
      cl.policy_annual_premium, cl.policy_face_amount, cl.policy_date, cl.policy_number, cl.original_agent
    from seat s join public.client_leads cl on cl.phone_digits=p_phone
    where s.list_id='6001' and 'POL'=any(s.types_by_owner) and public.lead_has_policy_info(cl)
  )
  select jsonb_build_object('carrier',policy_carrier,'product',policy_product,
    'monthly_premium',policy_monthly_premium,'annual_premium',policy_annual_premium,
    'face_amount',policy_face_amount,'policy_date',policy_date,'policy_number',policy_number,'original_agent',original_agent,'standing','Supplier-reported; verify with client')
  from candidates where (select count(*) from candidates)=1
$$
$ctx$;
  end if;
end $guard$;
revoke all on function galaxy_operations.dialer_assigned_policy_context(text) from public, anon, authenticated;

-- Keep the exact installed card implementation, including DOB fixes, call history,
-- and all its original access checks. Also return a compatibility note for clients
-- already open on the old frontend.
do $$
begin
  if to_regprocedure('public.galaxy_my_dialer_lead_card_base_20261221()') is null then
    alter function public.galaxy_my_dialer_lead_card() rename to galaxy_my_dialer_lead_card_base_20261221;
    revoke all on function public.galaxy_my_dialer_lead_card_base_20261221() from public, anon, authenticated;
  end if;
end $$;
-- 2026-12-26: same reason. The fourth file of this change already patched the live wrapper. Create it only
-- where the card is not yet the wrapper, so a replay leaves production as it is.
do $guard$
begin
  if to_regprocedure('public.galaxy_my_dialer_lead_card()') is null
     or strpos(pg_get_functiondef(to_regprocedure('public.galaxy_my_dialer_lead_card()')),
               'galaxy_my_dialer_lead_card_base_20261221()') = 0 then
    execute $card$
create or replace function public.galaxy_my_dialer_lead_card()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare card jsonb; policy jsonb; line text; profile jsonb;
begin
  card := public.galaxy_my_dialer_lead_card_base_20261221();
  if card is null then return null; end if;
  policy := galaxy_operations.dialer_assigned_policy_context(card->>'phone10');
  if policy is null then return card; end if;
  line := concat_ws(' · ', 'Reported policy', nullif(policy->>'carrier',''),nullif(policy->>'product',''),
     case when (policy->>'monthly_premium')::numeric > 0 then 'Monthly premium $'||(policy->>'monthly_premium') else 'Monthly premium not on file' end,
     case when (policy->>'face_amount')::numeric > 0 then 'Face amount $'||(policy->>'face_amount') else 'Face amount not on file' end,
     case when (policy->>'annual_premium')::numeric > 0 then 'Annual premium $'||(policy->>'annual_premium') end,
     case when policy->>'policy_date' is not null then 'Policy date '||(policy->>'policy_date') end,
     case when policy->>'policy_number' is not null then 'Policy #'||(policy->>'policy_number') end,
     case when policy->>'original_agent' is not null then 'Original agent '||(policy->>'original_agent') end,
     'Verify policy with client');
  profile := case when jsonb_typeof(card->'profile')='object' then card->'profile' else '{}'::jsonb end;
  profile := jsonb_set(profile,'{notes}',jsonb_build_array(jsonb_build_object('kind','lead_context','text',line))
    || coalesce(profile->'notes','[]'::jsonb),true);
  return card || jsonb_build_object('policy',policy,'profile',profile);
end $$
$card$;
  end if;
end $guard$;
revoke all on function public.galaxy_my_dialer_lead_card() from public, anon;
grant execute on function public.galaxy_my_dialer_lead_card() to authenticated;
