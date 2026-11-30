-- Show carrier standing for already posted or imported policies when we have
-- matching carrier evidence. Keep saved Galaxy/AgentLink state as a fallback.
do $migration$
declare v_book text := pg_get_viewdef('public.v_book_of_business'::regclass,true);
begin
  if strpos(v_book,'v_unlogged_carrier_book')=0 then
    raise exception 'The carrier book must be deployed before policy status';
  end if;
  execute format($view$
    create or replace view public.v_book_of_business
      with (security_barrier=true,security_invoker=true) as
    select b.row_key,b.origin,b.agent_id,b.agent_name,b.client_name,b.carrier,b.product,b.policy_number,
           b.annual_premium,b.posted_date,b.effective_date,
           coalesce(k.status_key,b.status) as status,b.synced_at,
           coalesce(k.status_key,b.status_key,'unknown') as status_key,
           case when k.status_key='active' then 'active'
                when k.status_key in ('submitted','started') then 'pending'
                when k.status_key in ('lapsed','lapse_pending') then 'lapsing'
                when k.status_key is not null then 'gone'
                else coalesce(b.standing,'unknown') end as standing,
           b.client_state,b.client_state_source
      from (%s) b
      left join lateral (
        select case p.status_bucket
                 when 'claim' then 'active' when 'active' then 'active'
                 when 'pending' then 'submitted' when 'started' then 'started'
                 when 'at_risk' then 'lapse_pending' when 'lapsed' then 'lapsed'
                 when 'declined' then 'declined' when 'abandoned' then 'abandoned'
                 when 'not_taken' then 'not_taken'
               end as status_key
        from public.carrier_book_policies p
        where p.carrier=case lower(btrim(b.carrier))
                   when 'ethos' then 'Ethos' when 'combined' then 'Chubb' when 'chubb' then 'Chubb' end
          and p.policy_key=public.fn_carrier_pn_key(b.policy_number)
        limit 1
      ) k on true
    $view$,regexp_replace(v_book,';[[:space:]]*$',''));
end;
$migration$;

create or replace function public.dashboard_deal_status(p_start date, p_end date)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare v_admin boolean := public.api_is_full_reader(); v_ids uuid[]; v jsonb;
begin
  if auth.uid() is null then raise exception 'sign in required' using errcode = '42501'; end if;
  if not v_admin then v_ids := public.fn_carrier_visible_agent_ids(); end if;

  with base as (
    select c.row_key, c.origin, c.agent_id, c.agent_name, c.client_name, c.carrier, c.product,
           c.policy_number, c.annual_premium, c.posted_date, true as counted,
           case when c.origin='carrier_book' then
             case c.status when 'submitted' then 'pending' when 'lapse_pending' then 'at_risk' else c.status end
           end as portal_bucket, c.status as recorded_status
      from public.v_production_canonical c
     where c.posted_date >= p_start and c.posted_date < p_end
    union all
    select d.id::text, 'apex_native', d.agent_id, coalesce(a.display_name, 'Agent'),
           btrim(coalesce(d.client_first_name,'') || ' ' || coalesce(d.client_last_name,'')),
           cr.name, d.product_sold, d.policy_number, d.annual_premium,
           (coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date, false, null::text, d.status
      from public.deals d
      join public.v_carrier_dead_site_deals x on x.deal_id = d.id
      left join public.agents a on a.id = d.agent_id
      left join public.carriers cr on cr.id = d.carrier_id
     where (coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date >= p_start
       and (coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date < p_end
    union all
    select p.row_key,p.origin,p.agent_id,p.agent_name,p.client_name,p.carrier,p.product,
           p.policy_number,p.annual_premium,p.posted_date,false,p.status_bucket,p.status
    from public.v_unlogged_carrier_book p
    where not p.counts_as_written and p.posted_date >= p_start and p.posted_date < p_end
      and not exists (
        select 1 from public.carrier_book_policies cb
        join public.v_carrier_dead_site_deals x on x.deal_id=cb.site_deal_id
        join public.deals d on d.id=x.deal_id
        where p.row_key='external-deal:carrier_' || lower(cb.carrier) || ':' || cb.carrier || ':' || cb.policy_key
          and (coalesce(d.posted_at,d.created_at) at time zone 'America/Phoenix')::date >= p_start
          and (coalesce(d.posted_at,d.created_at) at time zone 'America/Phoenix')::date < p_end
      )
  ), scoped as (
    select b.*, coalesce(m.canonical_agent_id, b.agent_id) as canon
      from base b left join public.v_agent_canonical_map m on m.agent_id = b.agent_id
     where v_admin or coalesce(m.canonical_agent_id, b.agent_id) = any(v_ids) or b.agent_id = any(v_ids)
  ), joined as (
    select s.*, split.deal_id is not null as comp_split,
           (split.deal_id is not null and split.posting_share_percent is null) as split_share_pending,
           case when split.used_partner_portal then portal_partner.display_name
             else portal_poster.display_name end as portal_agent, cb.carrier as book_carrier, cb.underwriter, coalesce(cb.status_bucket,s.portal_bucket) as status_bucket, cb.status_raw, cb.status_changed_on, cb.close_reason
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
            or (p.carrier=case lower(s.carrier) when 'ethos' then 'Ethos'
                   when 'combined' then 'Chubb' when 'chubb' then 'Chubb' end
                and p.policy_key=public.fn_carrier_pn_key(s.policy_number))
         order by (p.site_deal_id::text = s.row_key) desc nulls last, p.updated_at desc limit 1
      ) cb on true
  )
  select jsonb_build_object(
    'as_of', (select max(run_at) from public.carrier_book_runs where ok),
    'feeds', (select coalesce(jsonb_agg(jsonb_build_object('carrier', case carrier when 'Chubb' then 'Combined' else carrier end,
      'last_success', last_success, 'latest_failed', latest_attempt is distinct from last_success) order by carrier), '[]'::jsonb)
      from (select carrier,max(run_at) filter (where ok) as last_success,max(run_at) as latest_attempt
            from public.carrier_book_runs group by carrier) feeds),
    'deals', coalesce(jsonb_agg(jsonb_build_object(
       'key', j.row_key, 'agent_id', j.canon, 'agent', j.agent_name, 'client', nullif(j.client_name, ''),
       'carrier', coalesce(case when j.book_carrier = 'Chubb' then 'Combined' else j.book_carrier end, j.carrier),
       'underwriter', j.underwriter, 'product', j.product, 'policy_number', j.policy_number,
       'annual_premium', j.annual_premium, 'posted_date', j.posted_date, 'counted', j.counted, 'comp_split', j.comp_split, 'split_share_pending', j.split_share_pending, 'portal_agent', j.portal_agent,
       'recorded_status', case when j.status_bucket is null then j.recorded_status end,
       'from_portal', j.row_key like 'external-deal:carrier\_%',
       'bucket', coalesce(j.status_bucket,
                  case when lower(coalesce(j.carrier,'')) not in ('ethos','combined','chubb') then 'no_feed'
                       when j.posted_date <= (now() at time zone 'America/Phoenix')::date - 14 then 'missing'
                       else 'not_found' end),
       'label', coalesce(case j.status_bucket when 'withdrawn' then 'Withdrawn' else
           case when j.status_bucket is not null then public.fn_carrier_status_label(j.status_bucket) end end,
                  case when lower(coalesce(j.carrier,'')) in ('ethos','combined','chubb') and j.posted_date <= (now() at time zone 'America/Phoenix')::date - 14
                         then 'Not found in carrier portal · check'
                       when lower(coalesce(j.carrier,'')) in ('ethos','combined','chubb') then 'Not in carrier portal yet'
                       else 'No carrier feed for ' || coalesce(j.carrier, 'this carrier') end),
       'status_raw', j.status_raw, 'changed_on', j.status_changed_on, 'close_reason', j.close_reason
     ) order by j.posted_date desc, j.annual_premium desc nulls last), '[]'::jsonb)
  ) into v from joined j;
  return v;
end $$;
