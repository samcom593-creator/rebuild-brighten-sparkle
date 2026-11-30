-- Carrier records can establish a policy count even when premium or writer is
-- unavailable. Keep the carrier's identity and use the same exact policy key
-- before and after an agent posts it manually.
create view public.v_unlogged_carrier_book with (security_barrier = true) as
with feed as (
  select 'external-deal:carrier_' || lower(p.carrier) || ':' || p.carrier || ':' || p.policy_key as row_key,
    p.site_deal_id, p.policy_key, case when p.carrier = 'Chubb' then 'Combined' else p.carrier end as carrier,
    p.agent_id, p.agent_name, p.client_name, p.product, p.policy_number,
    p.annual_premium, coalesce(p.sold_on,p.effective_on) as posted_date,
    p.effective_on as effective_date, p.status_bucket, p.updated_at as synced_at, 0 as priority
  from public.carrier_book_policies p
  where p.status_bucket not in ('started','quote')
  union all
  select 'external-deal:carrier_legacy:' || p.id::text, p.matched_deal_id,
    public.fn_carrier_pn_key(p.policy_number), p.carrier_name, p.agent_id, p.agent_raw,
    nullif(btrim(concat_ws(' ',p.client_first_name,p.client_last_name)),''),
    null::text, p.policy_number, p.annual_premium, p.effective_date, p.effective_date,
    case lower(btrim(p.policy_status))
      when 'active' then 'active' when 'approved' then 'active'
      when 'issued' then 'active' when 'in force' then 'active' when 'in-force' then 'active'
      when 'in review' then 'pending' when 'submitted' then 'pending' when 'pending' then 'pending'
      when 'underwriting' then 'pending' when 'issued not paid' then 'pending'
      when 'lapse pending' then 'at_risk' when 'lapsed' then 'lapsed'
      when 'declined' then 'declined' when 'not taken' then 'not_taken'
      when 'withdrawn' then 'withdrawn' when 'cancelled' then 'withdrawn'
      else 'unknown'
    end,
    p.updated_at, 1
  from public.carrier_policies p
  where public.fn_carrier_pn_key(p.policy_number) is not null
    and nullif(btrim(p.carrier_name),'') is not null
    and lower(btrim(coalesce(p.policy_status,''))) not in ('started','quote','draft')
), normalized as (
  select f.*, case lower(btrim(f.carrier)) when 'chubb' then 'combined'
    else lower(btrim(f.carrier)) end as carrier_key
  from feed f
), policy as (
  select distinct on (f.carrier_key,f.policy_key) f.*
  from normalized f
  order by f.carrier_key,f.policy_key,f.priority,f.synced_at desc,f.row_key
)
select p.row_key, 'carrier_book'::text as origin, p.agent_id,
  coalesce(a.display_name,nullif(btrim(p.agent_name),''),'Unassigned') as agent_name,
  p.client_name, p.carrier, p.product, p.policy_number,
  case when p.annual_premium > 0 then p.annual_premium end as annual_premium,
  p.posted_date, p.effective_date,
  case p.status_bucket when 'claim' then 'active' when 'pending' then 'submitted'
    when 'at_risk' then 'lapse_pending' else p.status_bucket end as status,
  p.synced_at, p.status_bucket,
  coalesce(public.fn_carrier_bucket_written(p.status_bucket) and p.posted_date is not null,false) as counts_as_written
from policy p
left join public.agents a on a.id=p.agent_id
where (current_user not in ('anon','authenticated')
       or (select public.api_is_full_reader())
       or (p.agent_id is not null and public.production_can_read_agent(p.agent_id)))
  and (p.agent_id is null or not public.fn_agent_is_roster_excluded(p.agent_id))
  and not exists (
    select 1 from public.deals d
    join public.carriers c on c.id=d.carrier_id
    where d.source::text='apex_native' and d.agent_id is not null and d.annual_premium is not null
      and not public.fn_agent_is_roster_excluded(d.agent_id)
      and (case lower(btrim(c.name)) when 'chubb' then 'combined' else lower(btrim(c.name)) end)=p.carrier_key
      and (d.id=p.site_deal_id or public.fn_carrier_pn_key(d.policy_number)=p.policy_key)
      and lower(coalesce(d.status,'')) <> 'draft'
      and (
        (coalesce(public.fn_carrier_bucket_written(p.status_bucket),false)
          and lower(coalesce(d.status,'')) not in ('lapsed','cancelled','charged_back','withdrawn','not_taken','declined')
          and not exists (select 1 from public.v_carrier_dead_site_deals dead where dead.deal_id=d.id))
        or (not coalesce(public.fn_carrier_bucket_written(p.status_bucket),false)
          and lower(coalesce(d.status,'')) in ('lapsed','cancelled','charged_back','withdrawn','not_taken','declined'))
      )
  )
  and not exists (
    select 1 from public.v_agentlink_book_scoped b
    where (case lower(btrim(b.carrier)) when 'chubb' then 'combined' else lower(btrim(b.carrier)) end)=p.carrier_key
      and public.fn_carrier_pn_key(b.policy_number)=p.policy_key
      and (b.agent_id is not null or public.fn_book_agent_name_known(b.agent_name))
      and (b.is_dead is not true or not coalesce(public.fn_carrier_bucket_written(p.status_bucket),false))
  )
  and not exists (
    select 1 from public.production_external_deals e
    where e.source not in ('carrier_ethos','carrier_chubb')
      and (case lower(btrim(e.carrier)) when 'chubb' then 'combined' else lower(btrim(e.carrier)) end)=p.carrier_key
      and public.fn_carrier_pn_key(e.policy_number)=p.policy_key
      and lower(coalesce(e.status,'')) not in ('duplicate','lapsed','cancelled','charged_back','withdrawn','not_taken','declined')
      and not public.fn_agent_is_roster_excluded(e.agent_id)
  );
revoke all on public.v_unlogged_carrier_book from public,anon,authenticated;
grant select on public.v_unlogged_carrier_book to authenticated;

-- Preserve the canonical view OID and its dependents. Replace only the two
-- lossy carrier mirror sources, and append the live book projection.
do $migration$
declare
  v_production text := pg_get_viewdef('public.v_production_canonical'::regclass,true);
  v_book text := pg_get_viewdef('public.v_book_of_business'::regclass,true);
  v_external_source text := 'FROM production_external_deals e';
  v_columns text := 'row_key,origin,agent_id,agent_name,client_name,carrier,product,policy_number,annual_premium,posted_date,effective_date,status,synced_at';
begin
  if strpos(v_production,v_external_source)=0
     or strpos(v_production,'v_deal_comp_split_credit')=0 then
    raise exception 'Unexpected canonical production definition';
  end if;
  v_production := replace(v_production, v_external_source,
    'FROM (SELECT * FROM public.production_external_deals WHERE source NOT IN (''carrier_ethos'',''carrier_chubb'')) e');
  execute format(
    'create or replace view public.v_production_canonical with (security_invoker=true) as (%s) union all select %s from public.v_unlogged_carrier_book where counts_as_written',
    regexp_replace(v_production,';[[:space:]]*$',''),v_columns
  );

  -- The detailed book retains carrier lifecycle records even when they don't
  -- earn production credit. A carrier-confirmed loss is never a new sale.
  execute format(
    'create or replace view public.v_book_of_business with (security_barrier=true,security_invoker=true) as (%s) union all
     select %s, status as status_key,
       case when status in (''declined'',''withdrawn'',''not_taken'',''abandoned'') then ''gone''
            when status = ''submitted'' then ''pending'' when status = ''active'' then ''active''
            when status in (''lapsed'',''lapse_pending'') then ''lapsing'' else ''unknown'' end as standing,
       null::text as client_state,null::text as client_state_source
     from public.v_unlogged_carrier_book where not counts_as_written',
    regexp_replace(v_book,';[[:space:]]*$',''),v_columns
  );
end;
$migration$;

-- New carrier ingestions can affect production without the old premium-gated
-- mirror making any write. Mark the scoreboard dirty from its actual source.
create trigger trg_truth_dirty_carrier_book
after insert or update or delete on public.carrier_book_policies
for each statement execute function public.trg_mark_truth_dirty('production');

create trigger trg_truth_dirty_carrier_legacy
after insert or update or delete on public.carrier_policies
for each statement execute function public.trg_mark_truth_dirty('production');

update public.truth_refresh_state set dirty=true,updated_at=now() where name='production';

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
           end as portal_bucket
      from public.v_production_canonical c
     where c.posted_date >= p_start and c.posted_date < p_end
    union all
    select d.id::text, 'apex_native', d.agent_id, coalesce(a.display_name, 'Agent'),
           btrim(coalesce(d.client_first_name,'') || ' ' || coalesce(d.client_last_name,'')),
           cr.name, d.product_sold, d.policy_number, d.annual_premium,
           (coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date, false, null::text
      from public.deals d
      join public.v_carrier_dead_site_deals x on x.deal_id = d.id
      left join public.agents a on a.id = d.agent_id
      left join public.carriers cr on cr.id = d.carrier_id
     where (coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date >= p_start
       and (coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date < p_end
    union all
    select p.row_key,p.origin,p.agent_id,p.agent_name,p.client_name,p.carrier,p.product,
           p.policy_number,p.annual_premium,p.posted_date,false,p.status_bucket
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
