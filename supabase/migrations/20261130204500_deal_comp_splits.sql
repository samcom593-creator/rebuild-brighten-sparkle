-- One carrier application, one production credit for each participant. The
-- second agent's post links to the original deal under its own private receipt.
create table public.deal_comp_splits (
  deal_id uuid primary key references public.deals(id) on delete cascade,
  posting_agent_id uuid not null references public.agents(id),
  partner_agent_id uuid not null references public.agents(id),
  posting_share_percent numeric(5,2) check (posting_share_percent between 0.01 and 99.99),
  used_partner_portal boolean not null,
  partner_posted_at timestamptz,
  check (posting_agent_id <> partner_agent_id)
);
create index deal_comp_splits_partner_idx on public.deal_comp_splits(partner_agent_id, posting_agent_id);
alter table public.deal_comp_splits enable row level security;
alter publication supabase_realtime add table public.deal_comp_splits;
revoke all on public.deal_comp_splits from public, anon, authenticated;
grant select on public.deal_comp_splits to authenticated;
create policy deal_comp_splits_agent_read on public.deal_comp_splits for select to authenticated
  using (public.production_can_read_agent(posting_agent_id) or public.production_can_read_agent(partner_agent_id));

create function public.deal_split_partner_candidates(p_agent_id uuid, p_search text)
returns table (agent_id uuid, display_name text)
language sql stable security definer set search_path = ''
as $$
  select a.id, a.display_name
  from public.agents a
  where auth.uid() is not null
    and not public.fn_user_login_blocked(auth.uid())
    and not public.fn_user_is_suspended(auth.uid())
    and exists (select 1 from public.agents me where me.id = p_agent_id and
      (me.user_id = auth.uid() or public.apex_is_admin() or
        (public.apex_has_any_role(array['manager']) and public.apex_can_read_agent(me.id))))
    and a.user_id is not null
    and a.id <> coalesce(public.fn_canonical_agent_id(p_agent_id), p_agent_id)
    and a.user_id <> (select me.user_id from public.agents me where me.id = p_agent_id)
    and a.canonical_agent_id is null
    and a.license_status::text = 'licensed'
    and a.status::text = 'active'
    and not coalesce(a.is_deactivated, false) and not coalesce(a.is_inactive, false)
    and not public.fn_agent_is_roster_excluded(a.id)
    and public.fn_agent_subagency(a.id) is not distinct from public.fn_agent_subagency(p_agent_id)
    and length(btrim(p_search)) between 2 and 100
    and strpos(lower(a.display_name), lower(btrim(p_search))) > 0
  order by a.display_name, a.id
  limit 20;
$$;
revoke all on function public.deal_split_partner_candidates(uuid,text) from public, anon;
grant execute on function public.deal_split_partner_candidates(uuid,text) to authenticated;

-- Internal submit entry point retains coverage, evidence, pipeline and outbox handling.
alter function public.submit_apex_deal(uuid,jsonb,uuid) rename to submit_apex_deal_without_comp_split;
revoke all on function public.submit_apex_deal_without_comp_split(uuid,jsonb,uuid) from public, anon, authenticated, service_role;

create function public.submit_apex_deal(p_idempotency_key uuid, p_payload jsonb, p_agent_id uuid default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_explicit boolean := coalesce(p_payload->>'splitPartnerAgentId', '') <> '';
  v_own uuid;
  v_agent uuid;
  v_partner uuid;
  v_carrier uuid;
  v_dob date;
  v_sale date;
  v_pct numeric;
  v_using_partner boolean;
  v_policy text;
  v_name text;
  v_phone text;
  v_deal uuid;
  v_matches uuid[];
  v_receipt jsonb;
  v_draft public.deal_drafts;
begin
  if v_user is null or public.fn_user_login_blocked(v_user) or public.fn_user_is_suspended(v_user) then
    raise exception 'An eligible authenticated account is required' using errcode = '42501';
  end if;
  if p_idempotency_key is null or jsonb_typeof(p_payload) <> 'object' or octet_length(p_payload::text) > 100000 then
    raise exception 'A valid bounded deal payload and retry key are required' using errcode = '22023';
  end if;
  select a.id into v_own from public.agents a where a.user_id = v_user order by a.created_at limit 1;
  v_agent := coalesce(p_agent_id, v_own);
  if v_agent is null or (v_agent is distinct from v_own and not public.apex_is_admin()
     and not (public.apex_has_any_role(array['manager']) and public.apex_can_read_agent(v_agent))) then
    raise exception 'Deal agent selection is outside your posting scope' using errcode = '42501';
  end if;

  if not v_explicit and not exists (
    select 1 from public.deal_comp_splits s where s.partner_agent_id = v_agent
  ) then
    return public.submit_apex_deal_without_comp_split(p_idempotency_key, p_payload, p_agent_id);
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended(v_user::text || ':' || p_idempotency_key::text, 0)) then
    return jsonb_build_object('ok', false, 'status', 'in_progress');
  end if;
  select * into v_draft from public.deal_drafts k
   where k.owner_user_id = v_user and k.idempotency_key = p_idempotency_key;
  if v_draft.deal_id is not null and exists (
    select 1 from public.deal_comp_splits s where s.deal_id = v_draft.deal_id and s.partner_agent_id = v_agent
  ) then
    return jsonb_build_object('ok', true, 'status', 'shared_recorded', 'dealId', v_draft.deal_id,
      'replayed', true, 'downstreamState', 'shared_deal_linked');
  end if;
  if exists (select 1 from public.deals d where d.submitted_by_user_id = v_user and d.idempotency_key = p_idempotency_key) then
    return public.submit_apex_deal_without_comp_split(p_idempotency_key, p_payload, p_agent_id);
  end if;

  begin
    v_partner := nullif(p_payload->>'splitPartnerAgentId', '')::uuid;
    v_carrier := (p_payload->>'carrierId')::uuid;
    v_dob := (p_payload->>'clientDob')::date;
    v_sale := (p_payload->>'applicationDate')::date;
    v_pct := nullif(p_payload->>'splitSharePercent', '')::numeric;
    v_using_partner := coalesce((p_payload->>'splitUsePartnerPortal')::boolean, false);
  exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
    raise exception 'Complete the shared deal details' using errcode = '22023';
  end;
  if v_explicit and v_pct is not null and (v_pct not between 0.01 and 99.99 or round(v_pct, 2) <> v_pct) then
    raise exception 'Enter your agreed production share between 0.01 and 99.99 percent' using errcode = '22023';
  end if;
  if v_explicit and not exists (
    select 1 from public.agents a
    where a.id = v_partner and a.id <> coalesce(public.fn_canonical_agent_id(v_agent), v_agent)
      and a.user_id is not null and a.user_id <> (select b.user_id from public.agents b where b.id=v_agent)
      and a.canonical_agent_id is null and a.license_status::text = 'licensed' and a.status::text = 'active'
      and not coalesce(a.is_deactivated, false) and not coalesce(a.is_inactive, false)
      and not public.fn_agent_is_roster_excluded(a.id)
      and public.fn_agent_subagency(a.id) is not distinct from public.fn_agent_subagency(v_agent)
  ) then
    raise exception 'Select an eligible split partner' using errcode = '22023';
  end if;

  v_policy := public.fn_normalize_policy_number(p_payload->>'policyNumber');
  v_name := public.deal_coverage_name(p_payload->>'clientFirstName', p_payload->>'clientLastName');
  v_phone := public.deal_coverage_phone(p_payload->>'clientPhone');
  if v_carrier is null or v_dob is null or v_sale is null or v_name = '' or length(v_phone) < 10 then
    raise exception 'Complete the insured, carrier and sale date before posting a shared deal' using errcode = '22023';
  end if;

  -- The coverage writer uses the same lock. Post in either order, even at the same moment.
  perform pg_advisory_xact_lock(hashtextextended('deal-coverage:' || v_carrier::text || ':' || v_dob::text, 0));
  select array_agg(d.id) into v_matches
  from public.deal_comp_splits s join public.deals d on d.id = s.deal_id
  where s.partner_agent_id = v_agent and (not v_explicit or s.posting_agent_id = v_partner)
    and d.carrier_id = v_carrier and d.client_dob = v_dob
    and public.deal_coverage_name(d.client_first_name, d.client_last_name) = v_name
    and public.deal_coverage_phone(d.client_phone) = v_phone
    and (
      (v_policy <> '' and lower(btrim(d.policy_number)) = lower(v_policy))
      or ((v_policy = '' or nullif(btrim(d.policy_number), '') is null) and d.application_date = v_sale)
    );

  if cardinality(v_matches) > 1 then
    raise exception 'More than one shared deal matches. Enter the exact application or policy number.' using errcode = '22023';
  end if;
  if cardinality(v_matches) = 1 then
    v_deal := v_matches[1];
    insert into public.deal_drafts (owner_user_id, idempotency_key, current_section, payload, status, deal_id)
    values (v_user, p_idempotency_key, 'review', p_payload, 'submitted', v_deal)
    on conflict (owner_user_id, idempotency_key) do update
      set payload = excluded.payload, current_section = 'review', status = 'submitted', deal_id = v_deal, updated_at = now();
    update public.deal_comp_splits
      set partner_posted_at = coalesce(partner_posted_at, now()),
          posting_share_percent = coalesce(posting_share_percent, 100 - v_pct)
      where deal_id = v_deal
        and (partner_posted_at is null or (posting_share_percent is null and v_pct is not null));
    return jsonb_build_object('ok', true, 'status', 'shared_recorded', 'dealId', v_deal,
      'downstreamState', 'shared_deal_linked');
  end if;

  v_receipt := public.submit_apex_deal_without_comp_split(p_idempotency_key, p_payload, p_agent_id);
  if v_explicit and v_receipt->>'dealId' is not null and exists (
    select 1 from public.deals d where d.id::text = v_receipt->>'dealId'
      and d.source::text = 'apex_native' and d.agent_id = v_agent
      and d.carrier_id = v_carrier and d.client_dob = v_dob
      and public.deal_coverage_name(d.client_first_name, d.client_last_name) = v_name
      and public.deal_coverage_phone(d.client_phone) = v_phone
  ) then
    insert into public.deal_comp_splits (deal_id, posting_agent_id, partner_agent_id, posting_share_percent, used_partner_portal)
    values ((v_receipt->>'dealId')::uuid, v_agent, v_partner, v_pct, v_using_partner)
    on conflict (deal_id) do update
      set posting_share_percent = excluded.posting_share_percent
      where deal_comp_splits.posting_agent_id = excluded.posting_agent_id
        and deal_comp_splits.partner_agent_id = excluded.partner_agent_id
        and deal_comp_splits.posting_share_percent is null and excluded.posting_share_percent is not null;
    if exists (select 1 from public.deal_comp_splits s where s.deal_id::text = v_receipt->>'dealId'
      and s.posting_agent_id = v_agent and s.partner_agent_id = v_partner) then
      v_receipt := v_receipt || jsonb_build_object('compSplit', true);
    end if;
  end if;
  return v_receipt;
end;
$$;
revoke all on function public.submit_apex_deal(uuid,jsonb,uuid) from public, anon, authenticated, service_role;
grant execute on function public.submit_apex_deal(uuid,jsonb,uuid) to authenticated, service_role;

-- This view exposes only production facts, never the original insured or policy
-- details to the second credited agent. The caller's agent scope still applies.
create view public.v_deal_comp_split_credit with (security_barrier = true) as
select 'shared-deal:' || d.id::text as row_key,
       'shared_deal'::text as origin,
       s.partner_agent_id as agent_id,
       coalesce(ag.display_name,'Agent') as agent_name,
       null::text as client_name,
       c_1.name as carrier,
       d.product_sold as product,
       null::text as policy_number,
       d.annual_premium - round(d.annual_premium * s.posting_share_percent / 100, 2) as annual_premium,
       (coalesce(d.posted_at,d.created_at) at time zone 'America/Phoenix')::date as posted_date,
       d.effective_date,
       d.status,
       greatest(d.updated_at, s.partner_posted_at) as synced_at
           FROM public.deal_comp_splits s join public.deals d on d.id = s.deal_id
             JOIN public.agents ag ON ag.id = s.partner_agent_id
             LEFT JOIN carriers c_1 ON c_1.id = d.carrier_id
          WHERE s.posting_agent_id = d.agent_id
            and not public.fn_agent_is_roster_excluded(s.partner_agent_id)
            and (current_user not in ('anon', 'authenticated') or public.production_can_read_agent(s.partner_agent_id))
            and d.agent_id IS NOT NULL AND d.annual_premium IS NOT NULL AND d.source::text = 'apex_native'::text AND (lower(COALESCE(d.status, ''::text)) <> ALL (ARRAY['lapsed'::text, 'cancelled'::text, 'charged_back'::text, 'withdrawn'::text, 'not_taken'::text, 'declined'::text])) AND NOT fn_agent_is_roster_excluded(d.agent_id) AND NOT (EXISTS ( SELECT 1 FROM v_carrier_dead_site_deals cdd WHERE cdd.deal_id = d.id)) AND NOT (EXISTS ( SELECT 1
                   FROM v_agentlink_book_scoped b
                  WHERE NULLIF(btrim(COALESCE(b.policy_number, ''::text)), ''::text) IS NOT NULL AND lower(btrim(b.policy_number)) = lower(btrim(COALESCE(d.policy_number, ''::text))))) AND NOT (EXISTS ( SELECT 1
                   FROM v_agentlink_book_scoped b2
                  WHERE b2.agent_id = d.agent_id AND b2.annual_premium = d.annual_premium AND b2.effective_date = d.effective_date AND lower(btrim(COALESCE(b2.client_name, ''::text))) = lower(btrim((COALESCE(d.client_first_name, ''::text) || ' '::text) || COALESCE(d.client_last_name, ''::text)))))
;
revoke all on public.v_deal_comp_split_credit from public, anon, authenticated;
grant select on public.v_deal_comp_split_credit to authenticated;

create or replace view public.v_production_canonical with (security_invoker = on) as
SELECT row_key,
    origin,
    agent_id,
    agent_name,
    client_name,
    carrier,
    product,
    policy_number,
    annual_premium,
    posted_date,
    effective_date,
    status,
    synced_at
   FROM ( WITH external_ranked AS (
                 SELECT e.id,
                    e.source,
                    e.external_ref,
                    e.agency_name,
                    e.agent_id,
                    e.agent_name,
                    e.carrier,
                    e.product,
                    e.policy_number,
                    e.monthly_premium,
                    e.annual_premium,
                    e.face_amount,
                    e.occurred_at,
                    e.posted_date,
                    e.status,
                    e.metadata,
                    e.created_at,
                    e.updated_at,
                    COALESCE(m.canonical_agent_id, e.agent_id) AS canonical_agent_id,
                    row_number() OVER (PARTITION BY (COALESCE(m.canonical_agent_id, e.agent_id)), e.posted_date, e.annual_premium, (COALESCE(e.face_amount, 0::numeric)), (lower(btrim(COALESCE(e.carrier, ''::text)))) ORDER BY e.occurred_at, e.external_ref)::integer AS match_rank
                   FROM production_external_deals e
                     LEFT JOIN v_agent_canonical_map m ON m.agent_id = e.agent_id
                  WHERE (lower(COALESCE(e.status, ''::text)) <> ALL (ARRAY['duplicate'::text, 'lapsed'::text, 'cancelled'::text, 'charged_back'::text, 'withdrawn'::text, 'not_taken'::text, 'declined'::text])) AND NOT fn_agent_is_roster_excluded(e.agent_id)
                ), agentlink_match_counts AS (
                 SELECT COALESCE(m.canonical_agent_id, b.agent_id) AS canonical_agent_id,
                    b.posted_date,
                    b.annual_premium,
                    COALESCE(b.face_amount, 0::numeric) AS face_amount,
                    lower(btrim(COALESCE(b.carrier, ''::text))) AS carrier_key,
                    count(*)::integer AS matched_rows
                   FROM v_agentlink_book_scoped b
                     LEFT JOIN v_agent_canonical_map m ON m.agent_id = b.agent_id
                  WHERE b.is_dead IS NOT TRUE
                  GROUP BY (COALESCE(m.canonical_agent_id, b.agent_id)), b.posted_date, b.annual_premium, (COALESCE(b.face_amount, 0::numeric)), (lower(btrim(COALESCE(b.carrier, ''::text))))
                )
         SELECT b.deal_key AS row_key,
            'agentlink'::text AS origin,
            b.agent_id,
            b.agent_name,
            b.client_name,
            b.carrier,
            b.product,
            b.policy_number,
            b.annual_premium,
            b.posted_date,
            b.effective_date,
            b.status,
            b.imported_at AS synced_at
           FROM v_agentlink_book_scoped b
          WHERE b.is_dead IS NOT TRUE
        UNION ALL
         SELECT d.id::text AS row_key,
            'apex_native'::text AS origin,
            d.agent_id,
            COALESCE(ag.display_name, 'Agent'::text) AS agent_name,
            btrim((COALESCE(d.client_first_name, ''::text) || ' '::text) || COALESCE(d.client_last_name, ''::text)) AS client_name,
            c_1.name AS carrier,
            d.product_sold AS product,
            d.policy_number,
            case when s.posting_share_percent is null then d.annual_premium
                 else round(d.annual_premium * s.posting_share_percent / 100, 2) end as annual_premium,
            (COALESCE(d.posted_at, d.created_at) AT TIME ZONE 'America/Phoenix'::text)::date AS posted_date,
            d.effective_date,
            d.status,
            d.created_at AS synced_at
           FROM deals d
             LEFT JOIN public.deal_comp_splits s ON s.deal_id = d.id AND s.posting_agent_id = d.agent_id
             LEFT JOIN agents ag ON ag.id = d.agent_id
             LEFT JOIN carriers c_1 ON c_1.id = d.carrier_id
          WHERE d.agent_id IS NOT NULL AND d.annual_premium IS NOT NULL AND d.source::text = 'apex_native'::text AND (lower(COALESCE(d.status, ''::text)) <> ALL (ARRAY['lapsed'::text, 'cancelled'::text, 'charged_back'::text, 'withdrawn'::text, 'not_taken'::text, 'declined'::text])) AND NOT fn_agent_is_roster_excluded(d.agent_id) AND NOT (EXISTS ( SELECT 1 FROM v_carrier_dead_site_deals cdd WHERE cdd.deal_id = d.id)) AND NOT (EXISTS ( SELECT 1
                   FROM v_agentlink_book_scoped b
                  WHERE NULLIF(btrim(COALESCE(b.policy_number, ''::text)), ''::text) IS NOT NULL AND lower(btrim(b.policy_number)) = lower(btrim(COALESCE(d.policy_number, ''::text))))) AND NOT (EXISTS ( SELECT 1
                   FROM v_agentlink_book_scoped b2
                  WHERE b2.agent_id = d.agent_id AND b2.annual_premium = d.annual_premium AND b2.effective_date = d.effective_date AND lower(btrim(COALESCE(b2.client_name, ''::text))) = lower(btrim((COALESCE(d.client_first_name, ''::text) || ' '::text) || COALESCE(d.client_last_name, ''::text)))))
        UNION ALL
         SELECT (('external-deal:'::text || e.source) || ':'::text) || e.external_ref AS row_key,
            'discord_external'::text AS origin,
            e.agent_id,
            e.agent_name,
            NULL::text AS client_name,
            e.carrier,
            e.product,
            e.policy_number,
            e.annual_premium,
            e.posted_date,
            NULL::date AS effective_date,
            e.status,
            e.updated_at AS synced_at
           FROM external_ranked e
             LEFT JOIN agentlink_match_counts c_1 ON c_1.canonical_agent_id = e.canonical_agent_id AND c_1.posted_date = e.posted_date AND c_1.annual_premium = e.annual_premium AND c_1.face_amount = COALESCE(e.face_amount, 0::numeric) AND c_1.carrier_key = lower(btrim(COALESCE(e.carrier, ''::text)))
          WHERE e.match_rank > COALESCE(c_1.matched_rows, 0) AND NOT (EXISTS ( SELECT 1
                   FROM v_agentlink_book_scoped b
                  WHERE NULLIF(btrim(COALESCE(e.policy_number, ''::text)), ''::text) IS NOT NULL AND lower(btrim(b.policy_number)) = lower(btrim(e.policy_number))))
        UNION ALL
         SELECT sc.row_key, sc.origin, sc.agent_id, sc.agent_name, sc.client_name, sc.carrier,
                sc.product, sc.policy_number, sc.annual_premium, sc.posted_date, sc.effective_date,
                sc.status, sc.synced_at
           FROM public.v_deal_comp_split_credit sc) c
  WHERE
        CASE
            WHEN origin = 'agentlink'::text AND agent_id IS NULL THEN fn_book_agent_name_known(agent_name)
            ELSE true
        END;

create or replace function public.fn_stamp_contracted_at_from_deal()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare v_agent uuid; v_at timestamptz;
begin
  if new.agent_id is null then return null; end if;
  if tg_table_name = 'deals' and exists (
    select 1 from public.deal_drafts k
    where k.owner_user_id = (to_jsonb(new)->>'submitted_by_user_id')::uuid
      and k.idempotency_key = (to_jsonb(new)->>'idempotency_key')::uuid
      and nullif(k.payload->>'splitPartnerAgentId', '') is not null
      and k.payload->>'splitUsePartnerPortal' = 'true'
  ) then
    return null;
  end if;
  select coalesce(nullif(a.canonical_agent_id, a.id), a.id) into v_agent from public.agents a where a.id = new.agent_id;
  if v_agent is null then return null; end if;
  -- Almost every deal belongs to someone already stamped: issue no UPDATE then (a no-op UPDATE still fires agents'
  -- statement-level trg_truth_dirty on every deal write).
  if not exists (select 1 from public.agents a where a.id = v_agent and a.contracted_at is null) then
    return null;
  end if;
  if tg_table_name = 'deals' then
    -- deals.posted_at is the canonical deal date
    v_at := coalesce((to_jsonb(new) ->> 'posted_at')::timestamptz, (to_jsonb(new) ->> 'created_at')::timestamptz, now());
  else
    -- production_external_deals: when the deal happened, else the day it posted, else when we learned of it
    v_at := coalesce((to_jsonb(new) ->> 'occurred_at')::timestamptz, (to_jsonb(new) ->> 'posted_date')::date::timestamptz,
                     (to_jsonb(new) ->> 'created_at')::timestamptz, now());
  end if;
  -- junk deal dates exist (one production row reads 1906-01-03); an implausible date stamps the time we learned of it
  if v_at < '2015-01-01'::timestamptz or v_at > now() + interval '1 day' then
    v_at := now();
  end if;
  -- A written deal proves at least one carrier appointment (N7). Forward-only; never overwrites.
  update public.agents set contracted_at = v_at where id = v_agent and contracted_at is null;
  return null;
exception when others then
  -- never block a deal write over a derived timestamp
  raise warning 'fn_stamp_contracted_at_from_deal soft-failed for %: %', new.agent_id, sqlerrm;
  return null;
end;
$$;

-- Split attribution can be added to an existing post, so it dirties the shared
-- production cache independently from the underlying deals table.
create trigger trg_truth_dirty
after insert or update or delete on public.deal_comp_splits
for each statement execute function public.trg_mark_truth_dirty('production');

-- Both credits show the carrier status from the same application.
create or replace function public.dashboard_deal_status(p_start date, p_end date)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare v_admin boolean := public.apex_is_admin(); v_ids uuid[]; v jsonb;
begin
  if auth.uid() is null then raise exception 'sign in required' using errcode = '42501'; end if;
  if not v_admin then v_ids := public.fn_carrier_visible_agent_ids(); end if;

  with base as (
    select c.row_key, c.origin, c.agent_id, c.agent_name, c.client_name, c.carrier, c.product,
           c.policy_number, c.annual_premium, c.posted_date, true as counted
      from public.v_production_canonical c
     where c.posted_date >= p_start and c.posted_date < p_end
    union all
    select d.id::text, 'apex_native', d.agent_id, coalesce(a.display_name, 'Agent'),
           btrim(coalesce(d.client_first_name,'') || ' ' || coalesce(d.client_last_name,'')),
           cr.name, d.product_sold, d.policy_number, d.annual_premium,
           (coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date, false
      from public.deals d
      join public.v_carrier_dead_site_deals x on x.deal_id = d.id
      left join public.agents a on a.id = d.agent_id
      left join public.carriers cr on cr.id = d.carrier_id
     where (coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date >= p_start
       and (coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date < p_end
  ), scoped as (
    select b.*, coalesce(m.canonical_agent_id, b.agent_id) as canon
      from base b left join public.v_agent_canonical_map m on m.agent_id = b.agent_id
     where v_admin or coalesce(m.canonical_agent_id, b.agent_id) = any(v_ids) or b.agent_id = any(v_ids)
  ), joined as (
    select s.*, split.deal_id is not null as comp_split,
           (split.deal_id is not null and split.posting_share_percent is null) as split_share_pending,
           case when split.used_partner_portal then portal_partner.display_name
             else portal_poster.display_name end as portal_agent, cb.carrier as book_carrier, cb.underwriter, cb.status_bucket, cb.status_raw, cb.status_changed_on, cb.close_reason
      from scoped s
      left join public.deal_comp_splits split on split.deal_id::text =
        case when s.origin = 'shared_deal' then substr(s.row_key,length('shared-deal:')+1)
             when s.origin = 'apex_native' then s.row_key end
      left join public.agents portal_partner on portal_partner.id = split.partner_agent_id
      left join public.agents portal_poster on portal_poster.id = split.posting_agent_id
      left join lateral (
        select p.* from public.carrier_book_policies p
         where (p.site_deal_id is not null and p.site_deal_id = split.deal_id)
            or p.site_deal_id::text = s.row_key
            or (public.fn_carrier_pn_key(s.policy_number) is not null and p.policy_key = public.fn_carrier_pn_key(s.policy_number))
            or s.row_key like '%:' || p.carrier || ':' || p.policy_key
         order by (p.site_deal_id::text = s.row_key) desc limit 1
      ) cb on true
  )
  select jsonb_build_object(
    'as_of', (select max(run_at) from public.carrier_book_runs where ok),
    'deals', coalesce(jsonb_agg(jsonb_build_object(
       'key', j.row_key, 'agent_id', j.canon, 'agent', j.agent_name, 'client', nullif(j.client_name, ''),
       'carrier', coalesce(case when j.book_carrier = 'Chubb' then 'Combined' else j.book_carrier end, j.carrier),
       'underwriter', j.underwriter, 'product', j.product, 'policy_number', j.policy_number,
       'annual_premium', j.annual_premium, 'posted_date', j.posted_date, 'counted', j.counted, 'comp_split', j.comp_split, 'split_share_pending', j.split_share_pending, 'portal_agent', j.portal_agent,
       'from_portal', j.row_key like 'external-deal:carrier\_%',
       'bucket', coalesce(j.status_bucket,
                  case when lower(coalesce(j.carrier,'')) not in ('ethos','combined','chubb') then 'no_feed'
                       when j.posted_date <= (now() at time zone 'America/Phoenix')::date - 14 then 'missing'
                       else 'not_found' end),
       'label', coalesce(case when j.status_bucket is not null then public.fn_carrier_status_label(j.status_bucket) end,
                  case when lower(coalesce(j.carrier,'')) in ('ethos','combined','chubb') and j.posted_date <= (now() at time zone 'America/Phoenix')::date - 14
                         then 'Not found in carrier portal · check'
                       when lower(coalesce(j.carrier,'')) in ('ethos','combined','chubb') then 'Not in carrier portal yet'
                       else 'No carrier feed for ' || coalesce(j.carrier, 'this carrier') end),
       'status_raw', j.status_raw, 'changed_on', j.status_changed_on, 'close_reason', j.close_reason
     ) order by j.posted_date desc, j.annual_premium desc nulls last), '[]'::jsonb)
  ) into v from joined j;
  return v;
end $$;

-- Read today's synced dialer activity even while carrier access is pending.
create function public.my_dialer_activity_today()
returns jsonb language sql stable security definer set search_path = ''
as $$
  with day as (
    select (now() at time zone 'America/Phoenix')::date as date
  ), scoped as (
    select distinct a.id
    from public.agents a
    where a.user_id = auth.uid() and not public.fn_user_login_blocked(auth.uid())
      and not public.fn_user_is_suspended(auth.uid())
  )
  select jsonb_build_object(
    'calls', count(*),
    'dialer_calls', count(*) filter (where nullif(btrim(r.campaign_name), '') is not null
      and lower(btrim(r.campaign_name)) <> 'manual'),
    'last_call_at', max(r.call_started_at)
  )
  from day cross join scoped a
  join public.readymode_dialer_calls r on r.agent_id=a.id
    and r.call_started_at >= (day.date::timestamp at time zone 'America/Phoenix')
    and r.call_started_at < ((day.date+1)::timestamp at time zone 'America/Phoenix');
$$;
revoke all on function public.my_dialer_activity_today() from public, anon;
grant execute on function public.my_dialer_activity_today() to authenticated;
