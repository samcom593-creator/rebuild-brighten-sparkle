-- Inventory reads never deliver the dial number. Keep the existing worklist and pipeline rules as private helpers.
alter function public.my_lead_bundles() rename to my_lead_bundles_raw;
alter function public.my_lead_detail(uuid) rename to my_lead_detail_raw;
alter function public.my_lead_to_pipeline(uuid) rename to my_lead_to_pipeline_raw;
alter function public.my_lead_source_history(uuid) rename to my_lead_source_history_raw;
revoke all on function public.my_lead_bundles_raw(), public.my_lead_detail_raw(uuid), public.my_lead_to_pipeline_raw(uuid), public.my_lead_source_history_raw(uuid) from public, anon, authenticated;

drop policy lead_bundle_items_read on public.lead_bundle_items;
create policy lead_bundle_items_read on public.lead_bundle_items for select to authenticated
  using ((select public.can_view_sold_calls()));

create table public.lead_phone_reveals (
  id bigint generated always as identity primary key,
  item_id uuid not null references public.lead_bundle_items(id) on delete cascade,
  grant_id uuid not null references public.lead_bundle_grants(id) on delete cascade,
  actor uuid not null,
  phone10 text not null,
  revealed_at timestamptz not null default now()
);
alter table public.lead_phone_reveals enable row level security;
revoke all on table public.lead_phone_reveals from public, anon, authenticated;
create index lead_phone_reveals_item_actor_at on public.lead_phone_reveals(item_id, actor, revealed_at desc);
create index lead_phone_reveals_actor_phone_at on public.lead_phone_reveals(actor, phone10, revealed_at);

-- Keep ordinary free text useful without returning pasted phone numbers.
create function public.mask_lead_phone_text(p_text text) returns text
language sql immutable strict set search_path = ''
as $$
 select regexp_replace(p_text, '(?<![0-9])(?:\+?1[ .-]?)?\(?[0-9]{3}\)?[ .-]*[0-9]{3}[ .-]*[0-9]{4}(?![0-9])', '[phone hidden]', 'g');
$$;
revoke all on function public.mask_lead_phone_text(text) from public, anon, authenticated;

create function public.my_lead_bundles()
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
     'callback_at', r.attrs->'callback_at',
     'next_action', public.mask_lead_phone_text(r.attrs->>'next_action')
   ), r.attempts, r.last_dialed_at, public.mask_lead_phone_text(r.last_disposition), r.status,
   public.mask_lead_phone_text(r.status_note), r.status_at, r.granted_at, r.callable_now, r.callable_at
 from public.my_lead_bundles_raw() r;
$$;

create function public.my_lead_phone_grant(p_item uuid)
returns table(grant_id uuid, phone10 text)
language sql stable set search_path = ''
as $$
 select g.id, i.phone10
 from public.lead_bundle_items i
 join public.lead_bundles b on b.id = i.bundle_id and b.archived_at is null
 join public.lead_bundle_grants g on g.bundle_id = i.bundle_id and g.user_id = auth.uid() and g.revoked_at is null
 where i.id = p_item and i.removed_at is null
   and not exists (select 1 from public.agent_access_suspensions s where s.user_id = g.user_id and s.lifted_at is null)
 order by g.granted_at desc, g.id limit 1;
$$;
revoke all on function public.my_lead_phone_grant(uuid) from public, anon, authenticated;

create function public.my_lead_reveal_phone(p_item uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
 v_user uuid := auth.uid();
 v_grant uuid;
 v_phone text;
 v_at timestamptz;
begin
 select g.grant_id, g.phone10 into v_grant, v_phone from public.my_lead_phone_grant(p_item) g;
 if v_grant is null then raise exception 'This lead is no longer assigned to you.' using errcode = '42501'; end if;
 if v_phone is null or v_phone !~ '^[0-9]{10}$' then raise exception 'Phone unavailable.' using errcode = '22023'; end if;
 -- Serialize with suppression and assignment changes, and check the shared server verdict after taking the lock.
 perform pg_advisory_xact_lock(hashtextextended(v_phone, 951));
 perform 1 from public.lead_bundle_grants g
 join public.lead_bundles b on b.id=g.bundle_id
 join public.lead_bundle_items i on i.bundle_id=b.id
 where g.id=v_grant and i.id=p_item
 for share of g,b,i;
 if not exists (
   select 1 from public.my_lead_phone_grant(p_item) g where g.grant_id=v_grant and g.phone10=v_phone
 ) or not exists (
   select 1 from public.my_lead_bundles_raw() r
   where r.item_id=p_item and r.phone10=v_phone and r.status <> 'do_not_call'
     and r.callable_now is true and r.attrs->'invalid_number' is distinct from 'true'::jsonb
 ) then
   raise exception 'Calling is unavailable for this lead right now. Refresh My Leads.' using errcode = '23514';
 end if;

 select e.revealed_at into v_at from public.lead_phone_reveals e
 where e.item_id=p_item and e.actor=v_user and e.grant_id=v_grant and e.phone10=v_phone
   and e.revealed_at > now()-interval '30 seconds'
 order by e.revealed_at desc limit 1;
 if v_at is null then
   insert into public.lead_phone_reveals(item_id,grant_id,actor,phone10) values(p_item,v_grant,v_user,v_phone)
   returning revealed_at into v_at;
 end if;
 return jsonb_build_object('phone',v_phone,'revealed_at',v_at);
end;
$$;

create function public.my_lead_detail(p_item uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$
 select jsonb_build_object('source', payload->'source','detail',coalesce((
   select jsonb_object_agg(e.key, case when jsonb_typeof(e.value)='string'
     then to_jsonb(public.mask_lead_phone_text(e.value #>> '{}')) else e.value end)
   from jsonb_each(coalesce(payload->'detail','{}'::jsonb)) e
   where jsonb_typeof(e.value) in ('string','number','boolean') and e.key in (
     'date_of_birth','street_address','city','state','zip','timezone','email','alt_email','tobacco',
     'beneficiary','burial_type','existing_policy_number','existing_policy_carrier','existing_policy_date',
     'existing_policy_product','existing_policy_face_amount','existing_policy_annual_premium','existing_policy_monthly_premium',
     'original_agent','loan_amount','loan_type','interest_rate','lien_balance','estimated_property_value',
     'estimated_equity','lender_name','last_sale_date','last_sale_amount','military_status','veteran_status',
     'lead_type','lead_pack','notes','times_dialed','last_disposition','carrier_discussed','product_discussed',
     'face_amount','monthly_premium','draft_day','payment_method','call_date','original_call_agent',
     'call_duration_seconds','carrier','product','policy_number','annual_premium','effective_date','policy_status',
     'lead_source','dialer_campaign','source_file','last_call_type','last_call_at','last_call_seconds','last_call_agent','times_called'
   )), '{}'::jsonb))
 from (select public.my_lead_detail_raw(p_item) as payload) detail;
$$;

create function public.my_lead_source_history(p_item uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$
 select coalesce(jsonb_agg((
   select jsonb_object_agg(f.key, case when jsonb_typeof(f.value)='string'
     then to_jsonb(public.mask_lead_phone_text(f.value #>> '{}')) else f.value end)
   from jsonb_each(r.value) f
 ) order by r.position), '[]'::jsonb)
 from jsonb_array_elements(public.my_lead_source_history_raw(p_item)) with ordinality r(value,position);
$$;

create function public.my_lead_to_pipeline(p_item uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
 if not exists (
   select 1 from public.my_lead_phone_grant(p_item) g
   join public.lead_phone_reveals r on r.grant_id=g.grant_id and r.phone10=g.phone10
   where r.item_id=p_item and r.actor=auth.uid()
 ) then
   raise exception 'Reveal the assigned number before adding this lead to your pipeline.' using errcode = '42501';
 end if;
 return public.my_lead_to_pipeline_raw(p_item);
end;
$$;

-- Keep the evidence matcher private. An app tap and a correlated Readymode log are independent events.
create function public.lead_phone_touchpoints(p_item uuid, p_from timestamptz, p_team boolean)
returns table(item_id uuid, actor uuid, grant_id uuid, phone10 text, revealed_at timestamptz, dial_opened_at timestamptz, readymode_match_at timestamptz)
language sql stable set search_path = ''
as $$
 select r.item_id, r.actor, r.grant_id, r.phone10, r.revealed_at,
   (select max(e.at) from public.lead_bundle_events e where e.item_id=r.item_id and e.actor=r.actor and e.action='dial_tap'
     and e.at>=r.revealed_at and e.at<r.revealed_at+interval '15 minutes'),
   (select max(c.call_started_at) from public.readymode_dialer_calls c
     join public.agents a on a.id=c.agent_id
     left join public.agents canonical on canonical.id=a.canonical_agent_id
     where c.lead_phone10=r.phone10 and c.call_started_at>=r.revealed_at and c.call_started_at<r.revealed_at+interval '15 minutes'
       and coalesce(canonical.user_id,a.user_id)=r.actor and not exists (
         select 1 from public.lead_phone_reveals other
         where other.actor=r.actor and other.phone10=r.phone10 and other.item_id<>r.item_id
           and other.revealed_at<=c.call_started_at and other.revealed_at>c.call_started_at-interval '15 minutes'
       ))
 from public.lead_phone_reveals r
 where r.revealed_at>=p_from and (p_item is null or r.item_id=p_item) and (p_team is true or r.actor=auth.uid());
$$;
revoke all on function public.lead_phone_touchpoints(uuid,timestamptz,boolean) from public, anon, authenticated;

create function public.my_lead_call_evidence(p_item uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$
 select jsonb_build_object('revealed_at',max(t.revealed_at),'dial_opened_at',max(t.dial_opened_at),
   'readymode_match_at',max(t.readymode_match_at))
 from public.lead_phone_touchpoints(p_item,now()-interval '7 days',false) t
 join public.my_lead_phone_grant(p_item) g on g.grant_id=t.grant_id and g.phone10=t.phone10;
$$;

create function public.lead_call_evidence_audit(p_days integer default 30, p_team boolean default false)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
 v_from timestamptz;
 v_result jsonb;
begin
 if auth.uid() is null or (p_team is true and public.can_view_sold_calls() is not true) then
   raise exception 'Call audit access denied' using errcode = '42501';
 end if;
 if p_days is null or p_days not in (7,30) then
   raise exception 'Report period must be 7 or 30 days' using errcode = '22023';
 end if;
 v_from := (((now() at time zone 'America/Phoenix')::date-(p_days-1))::timestamp at time zone 'America/Phoenix');
 with leads as (
   select t.item_id,t.actor,count(*) as reveals, bool_or(t.dial_opened_at is not null) as opened,
     bool_or(t.readymode_match_at is not null) as matched
   from public.lead_phone_touchpoints(null,v_from,p_team) t group by t.item_id,t.actor
 ), category as (
   select coalesce(i.source_kind, 'unknown') as category, count(*) as revealed_leads, sum(l.reveals) as reveals,
     count(*) filter(where l.opened) as opened_leads, count(*) filter(where l.matched) as matched_leads
   from leads l join public.lead_bundle_items i on i.id=l.item_id group by 1
 )
 select coalesce(jsonb_agg(to_jsonb(c) order by c.category),'[]'::jsonb) into v_result from category c;
 return v_result;
end;
$$;

revoke all on function public.my_lead_bundles(), public.my_lead_detail(uuid), public.my_lead_to_pipeline(uuid),
  public.my_lead_reveal_phone(uuid), public.my_lead_call_evidence(uuid), public.my_lead_source_history(uuid), public.lead_call_evidence_audit(integer,boolean) from public, anon, authenticated;
grant execute on function public.my_lead_bundles(), public.my_lead_detail(uuid), public.my_lead_to_pipeline(uuid),
  public.my_lead_reveal_phone(uuid), public.my_lead_call_evidence(uuid), public.my_lead_source_history(uuid), public.lead_call_evidence_audit(integer,boolean) to authenticated;
grant execute on function public.my_lead_bundles() to service_role;
