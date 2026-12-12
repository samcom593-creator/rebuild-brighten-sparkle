-- Align the legacy current-client classification with the same per-policy
-- chargeback and follow-up evidence used by the posting guard.
create view public.dialer_policy_suppression_rows with (security_invoker=true) as
  select right(regexp_replace(coalesce(e.client_phone,''),'[^0-9]','','g'),10) phone10,
    false as dead,coalesce(e.effective_date::timestamptz,e.imported_at) started,'ethos'::text src,
    coalesce(e.raw_status,'?') st,lower(trim(coalesce(e.client_first_name,'')||' '||coalesce(e.client_last_name,''))) nm,
    'ethos_book_policies'::text source_name,e.id::text row_key
  from public.ethos_book_policies e
  union all
  select right(regexp_replace(coalesce(nullif(d.client_phone,'UNKNOWN'),''),'[^0-9]','','g'),10),
    d.status in ('lapsed','cancelled') or coalesce(d.policy_status_standard,'') in ('Lapsed','Declined','Withdrawn','Not Taken','Cancelled'),
    coalesce(d.effective_date::timestamptz,d.created_at),'deals',coalesce(d.policy_status_standard,d.status,'?'),
    lower(trim(coalesce(d.client_first_name,'')||' '||coalesce(d.client_last_name,''))),'deals',d.id::text
  from public.deals d
  where not exists(select 1 from public.deal_pending_policies p where p.deal_id=d.id
    and p.released_at is not null and p.resolved_at is null)
  union all
  select right(regexp_replace(coalesce(c.phone,''),'[^0-9]','','g'),10),b.is_dead,
    coalesce(b.effective_date::timestamptz,b.posted_date::timestamptz,b.imported_at),'agentlink',
    coalesce(b.status,'?'),lower(trim(coalesce(b.client_name,''))),'agentlink_book',b.deal_key
  from public.agentlink_book b left join public.agentlink_clients c on c.insuracloud_pipeline_client_id=b.pipeline_client_id;

create view public.idle_chargeback_entries with (security_invoker=true) as
  select distinct h.source_name,h.row_key,h.phone10
  from public.policy_repost_decisions_for(null,null,null,null,true) h
  where h.chargeback_at is not null and h.held=false;

create or replace view public.v_dialer_client_suppression as
with idle as materialized (select source_name,row_key from public.idle_chargeback_entries),
book as (
  select b.*, (b.dead or i.row_key is not null) as no_longer_current
  from public.dialer_policy_suppression_rows b left join idle i using(source_name,row_key)
  where b.phone10 ~ '^[2-9][0-9]{2}[2-9][0-9]{6}$'
)
select phone10, case when bool_or(not no_longer_current) then 'suppress'
                     when bool_or(no_longer_current) then 'fallout' else 'unknown' end as verdict,
  count(*) filter(where not no_longer_current) as live_policies,
  count(*) filter(where no_longer_current) as dead_policies,
  min(started) filter(where not no_longer_current) as live_from,
  array_agg(distinct st) filter(where not no_longer_current) as live_statuses,
  array_agg(distinct src) as sources,max(nm) as client_name
from book group by phone10;

-- The lead manager has a separate historic-sale suppression path. Skip only a
-- specific adjudicated native sale, retaining unrelated sales and client holds.
create or replace view public.v_leads_sold_already as
with idle as materialized (select row_key from public.idle_chargeback_entries where source_name='deals')
select l.id as lead_id,l.phone_digits,l.first_name,l.last_name,
       d.client_first_name||' '||d.client_last_name as matched_deal_client,d.policy_number as apex_policy,d.status as deal_status
from public.client_leads l join public.deals d
  on right(regexp_replace(coalesce(d.client_phone,''),'[^0-9]','','g'),10)=l.phone_digits
where l.phone_digits is not null and not exists(select 1 from idle i where i.row_key=d.id::text)
  and not exists(select 1 from public.deal_pending_policies p where p.deal_id=d.id
    and p.released_at is not null and p.resolved_at is null);

-- Clear a cached current-client bit only with affirmative release evidence and
-- no remaining live source for that phone or its pre-correction counterpart.
-- DNC, import review, prior resale and active assignments remain independent.
create view public.released_book_phones with (security_invoker=true) as
with idle as materialized (select * from public.idle_chargeback_entries),
evidence as materialized (
  select phone10 from idle where phone10 is not null
  union select l.phone_digits from public.deal_pending_policies h join public.client_leads l on l.id=h.lead_id
        where h.released_at is not null and h.resolved_at is null
), candidates as (
  select phone10 from evidence
  union select f.to_phone10 from evidence e join public.mat_lead_phone_fix f on f.from_phone10=e.phone10
), linked as materialized (
  select phone10,phone10 as linked_phone from candidates
  union select c.phone10,m.flags->>'replaced_phone10' from candidates c join public.mat_lead_pool m on m.phone10=c.phone10
        where nullif(m.flags->>'replaced_phone10','') is not null
), remaining as (
  select distinct b.phone10 from public.dialer_policy_suppression_rows b where b.dead=false
    and not exists(select 1 from idle i where i.source_name=b.source_name and i.row_key=b.row_key)
)
select c.phone10 from candidates c where c.phone10 is not null and not exists(
  select 1 from linked l join remaining r on r.phone10=l.linked_phone where l.phone10=c.phone10);

revoke all on public.dialer_policy_suppression_rows,public.idle_chargeback_entries,public.released_book_phones from public,anon,authenticated;
grant select on public.dialer_policy_suppression_rows,public.idle_chargeback_entries,public.released_book_phones to service_role;

-- Both count paths and the allocator consume the effective current-client flag.
do $migration$
declare
  original text := rtrim(pg_get_viewdef('public.v_lead_pool_candidate_base'::regclass,true),E'; \n');
  edit record;
  body text;
begin
  execute 'create view public.cached_book_lead_candidates with (security_invoker=true) as '||original;
  revoke all on public.cached_book_lead_candidates from public,anon,authenticated;
  grant select on public.cached_book_lead_candidates to service_role;
  execute $view$create or replace view public.v_lead_pool_candidate_base with (security_invoker=true) as
    with released as materialized (select release.phone10 from public.released_book_phones release)
    select c.source,c.lead_id,c.phone10,c.first_name,c.last_name,c.email,c.state,c.age,c.tier,c.tags,
      case when r.phone10 is null then c.flags else c.flags || '{"current_client":false,"policy_standing":"unverified"}'::jsonb end as flags,
      c.lead_age_days,c.under_9mo,c.true_dnc,(c.current_client and r.phone10 is null) as current_client,
      c.needs_review,c.already_sold,c.in_bundle
    from public.cached_book_lead_candidates c left join released r on c.current_client and r.phone10=c.phone10$view$;

  for edit in select * from (values
    ('lead_pool_preview_candidates(text,jsonb)',
      '      s.current_client,s.needs_review,'||chr(10)||'      exists',
      '      s.current_client and s.phone10 not in (select release.phone10 from public.released_book_phones release),s.needs_review,'||chr(10)||'      exists'),
    ('fn_lead_assignment_hold()','or coalesce((s.flags->>''current_client'')::boolean, false)',
      'or (coalesce((s.flags->>''current_client'')::boolean, false) and s.phone10 not in (select release.phone10 from public.released_book_phones release))'),
    ('my_lead_bundles_raw()','coalesce(bool_or(m.flags @> ''{"current_client":true}''),false) as current_client',
       'coalesce(bool_or(m.flags @> ''{"current_client":true}''),false) and i.phone10 not in (select release.phone10 from public.released_book_phones release) as current_client'),
    ('my_lead_to_pipeline_raw(uuid)','or m.flags @> ''{"current_client":true}''',
       'or (m.flags @> ''{"current_client":true}'' and m.phone10 not in (select release.phone10 from public.released_book_phones release))'),
    ('lead_bundle_followup_set(uuid,timestamptz,text)','and (m.flags @> ''{"current_client":true}'' or',
       'and ((m.flags @> ''{"current_client":true}'' and m.phone10 not in (select release.phone10 from public.released_book_phones release)) or'),
    ('lead_bundle_export_detail(uuid)','and m.flags @> ''{"current_client":true}'') then ''Existing client''',
       'and m.flags @> ''{"current_client":true}'' and m.phone10 not in (select release.phone10 from public.released_book_phones release)) then ''Existing client'''),
    ('fn_lead_blend_inventory(text[],integer,jsonb)','and not coalesce((p.flags->>''current_client'')::boolean, false)',
       'and (not coalesce((p.flags->>''current_client'')::boolean, false) or p.phone10 in (select release.phone10 from public.released_book_phones release))')
  ) t(sig,anchor,replacement)
  loop
    body := pg_get_functiondef(('public.'||edit.sig)::regprocedure);
    if length(body)-length(replace(body,edit.anchor,''))<>length(edit.anchor) then
      raise exception 'Unexpected current-client gate in %',edit.sig;
    end if;
    execute replace(body,edit.anchor,edit.replacement);
  end loop;
end;
$migration$;
