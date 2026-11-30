-- Explicit POS campaign membership and recorded sales are separate evidence.
-- Keep all existing lead holds and the number-reveal policy in effect.
create or replace view public.v_pool_dialer with (security_invoker = true) as
 WITH rl AS (
         SELECT DISTINCT ON (l.phone10) l.phone10, l.first_name, l.last_name, l.email, l.state, l.age, l.campaign, l.batch_name
           FROM readymode_leads l
          WHERE (l.phone10 IS NOT NULL)
          ORDER BY l.phone10, l.rm_lead_id DESC
        ), agg AS (
         SELECT l.phone10, max(l.times_called) AS times_called, min(l.first_seen_at) AS first_seen_at,
            to_jsonb(array_agg(DISTINCT l.campaign) FILTER (WHERE (l.campaign IS NOT NULL))) AS campaigns,
            bool_or(lower(btrim(l.campaign)) = 'pos') AS in_pos_campaign,
            max(l.batch_name) FILTER (WHERE lower(btrim(l.campaign)) = 'pos') AS pos_source_file
           FROM readymode_leads l
          WHERE (l.phone10 IS NOT NULL)
          GROUP BY l.phone10
        ), sup AS (
         SELECT s.phone10 FROM v_dialer_client_suppression s WHERE (s.verdict = 'suppress'::text)
        ), valid_state AS (
         SELECT DISTINCT a.state FROM us_area_codes a
        )
 SELECT NULL::uuid AS lead_id,
    COALESCE(q.phone10, rl.phone10) AS phone10,
    COALESCE(rl.first_name, q.first_name) AS first_name,
    COALESCE(rl.last_name, q.last_name) AS last_name,
    COALESCE(rl.email, q.email) AS email,
    COALESCE(
        CASE WHEN upper(rl.state) IN (SELECT v.state FROM valid_state v) THEN upper(rl.state) END,
        ( SELECT upper(a.state) FROM us_area_codes a WHERE (a.area_code = "left"(COALESCE(q.phone10, rl.phone10), 3)) LIMIT 1)) AS state,
    rl.age,
    CASE
      WHEN q.quality_tier = 'blocked' THEN 'blocked'
      WHEN agg.in_pos_campaign THEN 'pos'
      ELSE COALESCE(q.quality_tier,
        CASE WHEN COALESCE(agg.times_called, 0) = 0 THEN 'F'
          WHEN agg.times_called <= 3 THEN 'C' ELSE 'D' END)
    END AS tier,
    concat_ws(' · '::text, COALESCE(q.quality_reason,
        CASE
            WHEN (COALESCE(agg.times_called, 0) = 0) THEN 'Fresh: loaded in the dialer, never called'::text
            ELSE (((('Dialed '::text || agg.times_called) || ' time'::text) ||
            CASE WHEN (agg.times_called = 1) THEN ''::text ELSE 's'::text END) || ' before April, no call detail on file'::text)
        END), rl.campaign) AS tags,
    jsonb_strip_nulls(jsonb_build_object(
        'dnc', (COALESCE((q.quality_tier = 'blocked'::text), false) OR (lower(COALESCE(q.last_disposition, ''::text)) = 'do not call'::text)),
        'true_dnc', (COALESCE((q.quality_tier = 'blocked'::text), false) OR (lower(COALESCE(q.last_disposition, ''::text)) = 'do not call'::text)),
        'last_caller', q.last_agent,
        'last_outcome', lead_outcome_key(q.last_disposition),
        'last_touched_at', q.last_dialed_at,
        'policy_standing', CASE WHEN (sup.phone10 IS NOT NULL) THEN 'current_client'::text ELSE 'unverified'::text END,
        'policy_ownership_claim', CASE WHEN (q.quality_tier = 'pos'::text) THEN 'dialer_sale_reported'::text ELSE NULL::text END,
        'source_type', 'readymode',
        'campaign', rl.campaign,
        'campaigns', agg.campaigns,
        'source_file', rl.batch_name,
        'pos_source_file', agg.pos_source_file,
        'pos_campaign', CASE WHEN agg.in_pos_campaign THEN true END,
        'times_called', GREATEST(COALESCE(q.attempts, 0), COALESCE(agg.times_called, 0)),
        'current_client', CASE WHEN (sup.phone10 IS NOT NULL) THEN true ELSE NULL::boolean END,
        'state_from_area_code', CASE WHEN (rl.state IS NULL OR upper(rl.state) NOT IN (SELECT v.state FROM valid_state v)) THEN true ELSE NULL::boolean END)) AS flags,
    COALESCE(q.days_since_dialed, ((now())::date - (agg.first_seen_at)::date)) AS lead_age_days,
    false AS under_9mo
   FROM (((rl
     JOIN agg ON ((agg.phone10 = rl.phone10)))
     FULL JOIN v_readymode_lead_quality q ON ((q.phone10 = rl.phone10)))
     LEFT JOIN sup ON ((sup.phone10 = COALESCE(q.phone10, rl.phone10))));

-- Policy evidence is a classification for worklists, regardless of the historic import label.
create function public.lead_has_policy_info(p_lead public.client_leads) returns boolean
language sql immutable strict set search_path = '' as $$
  select coalesce(p_lead.has_existing_policy, false) or p_lead.raw->>'source_type' is not distinct from 'pos'
    or nullif(btrim(p_lead.policy_number), '') is not null or nullif(btrim(p_lead.policy_carrier), '') is not null
    or nullif(btrim(p_lead.policy_product), '') is not null or p_lead.policy_date is not null
    or coalesce(p_lead.policy_face_amount > 0, false) or coalesce(p_lead.policy_annual_premium > 0, false)
    or coalesce(p_lead.policy_monthly_premium > 0, false);
$$;
revoke all on function public.lead_has_policy_info(public.client_leads) from public, anon, authenticated;
grant execute on function public.lead_has_policy_info(public.client_leads) to service_role;

create or replace view public.v_pool_marketing with (security_invoker = true) as
 SELECT s.lead_id,
    COALESCE(f.to_phone10, s.phone10) AS phone10,
    s.first_name,
    s.last_name,
    s.email,
    COALESCE(
        CASE WHEN s.state IN (SELECT DISTINCT a.state FROM us_area_codes a) THEN s.state END,
        ( SELECT upper(a.state) FROM us_area_codes a WHERE (a.area_code = "left"(COALESCE(f.to_phone10, s.phone10), 3)) LIMIT 1)) AS state,
    s.age,
    s.grade AS tier,
    NULLIF(concat_ws(', '::text,
        CASE WHEN s.wants_mortgage THEN 'mortgage'::text ELSE NULL::text END,
        CASE WHEN s.is_veteran THEN 'veteran'::text ELSE NULL::text END,
        CASE WHEN s.is_homeowner THEN 'homeowner'::text ELSE NULL::text END,
        CASE WHEN s.is_policyholder THEN 'supplier-reported policy owner'::text ELSE NULL::text END), ''::text) AS tags,
    jsonb_strip_nulls(jsonb_build_object(
        'mortgage', s.wants_mortgage, 'veteran', s.is_veteran, 'homeowner', s.is_homeowner, 'policyholder', s.is_policyholder,
        'dnc', (s.dnc OR (d_old.phone10 IS NOT NULL) OR COALESCE((q.quality_tier = 'blocked'::text), false)),
        'true_dnc', (s.dnc OR (d_old.phone10 IS NOT NULL) OR COALESCE((q.quality_tier = 'blocked'::text), false)),
        'current_client', ((cs.phone10 IS NOT NULL) OR (cs_old.phone10 IS NOT NULL)),
        'import_review_required', (COALESCE((l.raw ->> 'import_review_required'::text), 'false'::text) = 'true'::text),
        'readymode_number', (f.to_phone10 IS NOT NULL),
        'replaced_phone10', f.from_phone10,
        'original_producer', l.original_agent,
        'source_file', l.source_file,
        'source_batch_id', (l.raw ->> 'source_batch_id'::text),
        'source_type', (l.raw ->> 'source_type'::text),
        'policy_ownership_claim', (l.raw ->> 'policy_ownership_claim'::text),
        'policy_standing', CASE WHEN ((cs.phone10 IS NOT NULL) OR (cs_old.phone10 IS NOT NULL)) THEN 'current_client'::text ELSE 'unverified'::text END,
        'policy_carrier', l.policy_carrier, 'policy_product', l.policy_product,
        'pos_inventory', CASE WHEN public.lead_has_policy_info(l) THEN true END,
        'policy_monthly_premium', l.policy_monthly_premium, 'policy_face_amount', l.policy_face_amount,
        'last_caller', CASE WHEN (q.last_dialed_at > COALESCE(s.last_dialed_at, '-infinity'::timestamp with time zone)) THEN q.last_agent ELSE NULL::text END,
        'last_outcome', lead_outcome_key(CASE WHEN (q.last_dialed_at > COALESCE(s.last_dialed_at, '-infinity'::timestamp with time zone)) THEN q.last_disposition ELSE s.last_disposition END),
        'last_touched_at', GREATEST(q.last_dialed_at, s.last_dialed_at),
        'times_called', GREATEST(COALESCE(q.attempts, 0), COALESCE(s.dial_count, 0)),
        'callback_at', l.next_touch_by,
        'next_action', (l.raw ->> 'next_action'::text),
        'state_from_area_code', CASE WHEN (s.state IS NULL OR s.state NOT IN (SELECT DISTINCT a.state FROM us_area_codes a)) THEN true ELSE NULL::boolean END))
    || case when nullif(btrim(l.policy_carrier), '') is not null
         then jsonb_build_object('pos_carrier:' || lower(btrim(l.policy_carrier)), true) else '{}'::jsonb end AS flags,
    s.lead_age_days,
    (s.lead_age_days < 274) AS under_9mo
   FROM ((((((v_sellable_client_leads s
     JOIN client_leads l ON ((l.id = s.lead_id)))
     LEFT JOIN mat_lead_phone_fix f ON (((f.source = 'marketing'::text) AND (f.from_phone10 = s.phone10) AND (f.name_key = regexp_replace(lower((COALESCE(s.first_name, ''::text) || COALESCE(s.last_name, ''::text))), '[^a-z0-9]'::text, ''::text, 'g'::text)))))
     LEFT JOIN lead_contact_dnc d_old ON ((d_old.phone10 = s.phone10)))
     LEFT JOIN v_readymode_lead_quality q ON ((q.phone10 = COALESCE(f.to_phone10, s.phone10))))
     LEFT JOIN ( SELECT DISTINCT v_dialer_client_suppression.phone10 FROM v_dialer_client_suppression WHERE (v_dialer_client_suppression.verdict = 'suppress'::text)) cs ON ((cs.phone10 = COALESCE(f.to_phone10, s.phone10))))
     LEFT JOIN ( SELECT DISTINCT v_dialer_client_suppression.phone10 FROM v_dialer_client_suppression WHERE (v_dialer_client_suppression.verdict = 'suppress'::text)) cs_old ON ((cs_old.phone10 = s.phone10)));

create or replace function public.my_lead_bundles()
returns table(item_id uuid, bundle_id uuid, bundle_name text, bundle_note text, format text, phone10 text,
  first_name text, last_name text, email text, state text, age integer, quality_tier text,
  quality_reason text, attrs jsonb, attempts integer, last_dialed_at timestamptz,
  last_disposition text, status text, status_note text, status_at timestamptz,
  granted_at timestamptz, callable_now boolean, callable_at timestamptz)
language sql stable security definer set search_path = ''
as $$
 select r.item_id, r.bundle_id, public.mask_lead_phone_text(r.bundle_name), public.mask_lead_phone_text(r.bundle_note),
   r.format, null::text, public.mask_lead_phone_text(r.first_name), public.mask_lead_phone_text(r.last_name),
   public.mask_lead_phone_text(r.email), r.state, r.age, r.quality_tier, public.mask_lead_phone_text(r.quality_reason),
   coalesce((
     select jsonb_object_agg(f.key, f.value)
     from jsonb_each(coalesce(r.attrs, '{}'::jsonb)) f
     where f.value = 'true'::jsonb and f.key in ('mortgage','veteran','homeowner','policyholder','cc',
       'direct_express','bank_on_file','no_bank','ssn_collected','bank_collected','hung_up','spouse',
       'lapsed','vantage','readymode_number','under_9mo','true_dnc','dnc','current_client',
       'import_review_required','invalid_number','blocked')
   ), '{}'::jsonb) || jsonb_build_object(
     'has_phone', coalesce(r.phone10 ~ '^[0-9]{10}$', false),
     'pool', case when r.attrs->>'pool' in ('marketing','dialer','rewrite','winback') then r.attrs->>'pool' end,
     'pos_source', case
       when r.attrs->>'source_type' = 'pos' or r.attrs->>'pos_inventory' = 'true' or public.lead_has_policy_info(cl) then coalesce(
         public.mask_lead_phone_text(nullif(btrim(coalesce(cl.policy_carrier, r.attrs->>'policy_carrier')), '')),
         public.mask_lead_phone_text(nullif(btrim(coalesce(cl.source_file, r.attrs->>'source_file')), '')), 'Policy info on file')
       when r.attrs->>'pos_campaign' = 'true' then coalesce(
         public.mask_lead_phone_text(nullif(btrim(r.attrs->>'pos_source_file'), '')), 'Readymode POS campaign')
       when lower(r.quality_tier) = 'pos' then 'Readymode reported sale'
       when lower(r.format) = 'pos' then 'POS pack'
     end,
     'callback_at', r.attrs->'callback_at',
     'next_action', public.mask_lead_phone_text(r.attrs->>'next_action')
   ), r.attempts, r.last_dialed_at, public.mask_lead_phone_text(r.last_disposition), r.status,
   public.mask_lead_phone_text(r.status_note), r.status_at, r.granted_at, r.callable_now, r.callable_at
 from public.my_lead_bundles_raw() r
 left join public.lead_bundle_items item on item.id=r.item_id and item.source_kind='marketing'
 left join public.client_leads cl on cl.id=item.lead_id;
$$;

-- POS is a narrow slice. Select it before inspecting work history and use the same live hold view.
create index if not exists mat_lead_pool_pos_inventory on public.mat_lead_pool (phone10)
  where source='marketing' and flags @> '{"pos_inventory":true}';

do $migration$
declare
  original text := pg_get_functiondef('public.lead_pool_preview_candidates(text,jsonb)'::regprocedure);
  marker text := E'begin\n  -- Preserve the generic legacy flag contract';
  replacement text := $body$begin
  if p_source='marketing' and coalesce((f->'require_flags') ? 'pos_inventory',false)
    and f - array['exclude_dnc','exclude_resold','sort','tiers','states','min_age','max_age','max_lead_age_days','require_flags','source_file'] = '{}'::jsonb
    and not exists (select 1 from jsonb_array_elements_text(f->'require_flags') as flag(k)
      where flag.k <> 'pos_inventory' and flag.k not like 'pos_carrier:%') then
    return query select s.phone10,s.tier,s.lead_age_days,s.under_9mo,
      s.true_dnc,s.current_client,s.needs_review,s.already_sold,s.in_bundle
    from public.v_lead_pool_candidate_base s
    where s.source='marketing' and s.flags @> '{"pos_inventory":true}'
      and public.lead_pool_static_filter_matches(s.state,s.age,s.tier,s.lead_age_days,f)
      and (nullif(f->>'source_file','') is null or position(lower(f->>'source_file') in lower(coalesce(s.flags->>'source_file',''))) > 0)
      and not exists (select 1 from jsonb_array_elements_text(f->'require_flags') as flag(k)
        where coalesce(s.flags->>flag.k,'false') <> 'true');
    return;
  end if;

  -- Preserve the generic legacy flag contract$body$;
begin
  if (length(original)-length(replace(original,marker,'')))/length(marker) <> 1 then
    raise exception 'Unexpected lead preview function; POS fast path was not installed.';
  end if;
  execute replace(original,marker,replacement);
end;
$migration$;

-- Only the existing lead managers may enumerate the carrier filter values.
create function public.lead_pos_carriers()
returns table(value text, label text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.can_view_sold_calls(), false) then
    raise exception 'Only lead administrators can browse POS carriers.' using errcode = '42501';
  end if;
  return query
  select lower(btrim(m.flags->>'policy_carrier')),
    public.mask_lead_phone_text(min(btrim(m.flags->>'policy_carrier')))
  from public.mat_lead_pool m
  where m.source='marketing' and m.flags @> '{"pos_inventory":true}'
    and nullif(btrim(m.flags->>'policy_carrier'), '') is not null
  group by 1 order by 2;
end;
$$;
revoke all on function public.lead_pos_carriers() from public, anon, authenticated;
grant execute on function public.lead_pos_carriers() to authenticated;
