-- Match policy and client identities across the native book, carrier feeds and POS
-- imports. A lapse or an old sale is never evidence of a chargeback.
create function public.repost_policy_key(p_number text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select case when public.fn_policy_number_grade(p_number) in ('ok','short')
    then public.fn_carrier_pn_key(p_number) end
$$;
create function public.repost_carrier_key(p_carrier text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select case lower(btrim(p_carrier)) when 'chubb' then 'combined' else nullif(lower(btrim(p_carrier)),'') end
$$;

-- Imported sheets often have no trustworthy time for a status change. Start the
-- clock when the explicit mark is first observed. Re-reading a sheet cannot
-- restart it. A later transition back into chargeback starts a new clock.
create table public.repost_imported_marks (
  source_name text not null,
  row_key text not null,
  marked_at timestamptz not null default now(),
  primary key(source_name,row_key)
);
alter table public.repost_imported_marks enable row level security;
revoke all on public.repost_imported_marks from public, anon, authenticated;
grant select on public.repost_imported_marks to service_role;

create function public.track_imported_chargeback() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  k text := to_jsonb(new)->>tg_argv[0];
  marked boolean := public.fn_commissions_loss_kind(to_jsonb(new)->>tg_argv[1]) is not distinct from 'charged_back';
begin
  if tg_op='UPDATE' and k is not distinct from (to_jsonb(old)->>tg_argv[0])
     and (to_jsonb(new)->>tg_argv[1]) is not distinct from (to_jsonb(old)->>tg_argv[1]) then return new; end if;
  if marked then
    insert into public.repost_imported_marks(source_name,row_key) values(tg_table_name,k)
    on conflict do nothing;
  else
    delete from public.repost_imported_marks where source_name=tg_table_name and row_key=k;
  end if;
  return new;
end $$;
revoke all on function public.track_imported_chargeback() from public,anon,authenticated;
do $$
declare s record;
begin
  for s in select * from (values ('agentlink_book','deal_key','status'),
    ('agentlink_book_of_business','id','status'),('carrier_policies','id','policy_status'),('ethos_book_policies','id','raw_status'),
    ('production_external_deals','id','status'),('ayro_book','id','status')) t(rel,id_col,status_col)
  loop
    execute format('create trigger track_repost_chargeback after insert or update of %I on public.%I
      for each row execute function public.track_imported_chargeback(%L,%L)',s.status_col,s.rel,s.id_col,s.status_col);
    execute format('insert into public.repost_imported_marks(source_name,row_key) select %L,%I::text from public.%I
      where public.fn_commissions_loss_kind(%I)=''charged_back'' on conflict do nothing',s.rel,s.id_col,s.rel,s.status_col);
  end loop;
end $$;

insert into public.repost_imported_marks(source_name,row_key)
select 'deals',d.id::text from public.deals d
where 'charged_back' in (public.fn_commissions_loss_kind(d.status),public.fn_commissions_loss_kind(d.chargeback_status),
    public.fn_commissions_loss_kind(d.policy_status_standard))
  and d.chargeback_at is null and d.status_updated_at is null
  and not exists(select from public.deal_status_history h where h.deal_id=d.id and public.fn_commissions_loss_kind(h.to_status)='charged_back');

-- Only an actual change into chargeback sets a native mark. Preserve verified
-- historical timestamps. Never borrow the original sale date for this clock.
create function public.stamp_policy_repost_chargeback() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if 'charged_back' in (public.fn_commissions_loss_kind(new.status),public.fn_commissions_loss_kind(new.chargeback_status),
                       public.fn_commissions_loss_kind(new.policy_status_standard))
     and (tg_op='INSERT' or not coalesce('charged_back' in (public.fn_commissions_loss_kind(old.status),
          public.fn_commissions_loss_kind(old.chargeback_status),public.fn_commissions_loss_kind(old.policy_status_standard)),false))
  then new.chargeback_at := now(); end if;
  return new;
end $$;
revoke all on function public.stamp_policy_repost_chargeback() from public,anon,authenticated;
create trigger stamp_policy_repost_chargeback before insert or update of status,chargeback_status,policy_status_standard on public.deals
for each row execute function public.stamp_policy_repost_chargeback();

-- Small partial indexes keep identity lookups independent of total lead volume.
create index repost_pos_original_producer on public.client_leads(id)
  where original_agent_code is not null or original_agent is not null;
create index repost_pos_policy on public.client_leads(public.repost_policy_key(policy_number))
  where policy_number is not null;
create index repost_deal_phone on public.deals(public.consumer_phone10(client_phone));
create index repost_deal_birth on public.deals(client_dob) where client_dob is not null;
create index repost_attributed_phone on public.client_leads(public.consumer_phone10(coalesce(phone_digits,phone_e164)))
  where original_agent_code is not null or original_agent is not null;
create index repost_attributed_birth on public.client_leads(dob)
  where dob is not null and (original_agent_code is not null or original_agent is not null);
create index repost_deal_chargeback on public.deals(id)
  where 'charged_back' in (public.fn_commissions_loss_kind(status),public.fn_commissions_loss_kind(chargeback_status),public.fn_commissions_loss_kind(policy_status_standard));
create index repost_deal_number on public.deals(public.repost_policy_key(policy_number));
create index repost_book_contact_phone on public.agentlink_clients(public.consumer_phone10(phone));
create index repost_book_number on public.agentlink_book(public.repost_policy_key(policy_number));
create index repost_flip_work on public.book_flip_events(public.repost_policy_key(policy_number),created_at);
create view public.policy_repost_native_marks with (security_invoker=true) as
select d.id as deal_id, coalesce(a.canonical_agent_id,a.id) as owner_id,
  public.repost_carrier_key(c.name) as carrier_key,public.repost_policy_key(d.policy_number) as policy_key,
  coalesce(d.chargeback_at,
    (select max(h.created_at) from public.deal_status_history h where h.deal_id=d.id
      and public.fn_commissions_loss_kind(h.to_status)='charged_back'),d.status_updated_at,im.marked_at) as marked_at
from public.deals d
left join public.agents a on a.id=d.agent_id left join public.carriers c on c.id=d.carrier_id
left join public.repost_imported_marks im on im.source_name='deals' and im.row_key=d.id::text
where d.duplicate_of_deal_id is null and 'charged_back' in (public.fn_commissions_loss_kind(d.status),
      public.fn_commissions_loss_kind(d.chargeback_status),public.fn_commissions_loss_kind(d.policy_status_standard));
revoke all on public.policy_repost_native_marks from public,anon,authenticated;
grant select on public.policy_repost_native_marks to service_role;
create view public.policy_repost_entries with (security_invoker=true) as
with roster as materialized (
  select a.id, a.agent_code, a.display_name, c.id as canonical_id,
    c.status::text='active' and c.is_inactive is not true and c.is_deactivated is not true as active
  from public.agents a join public.agents c on c.id=coalesce(a.canonical_agent_id,a.id)
), names as (
  select public.fn_carrier_name_key(display_name) as name_key,min(canonical_id::text)::uuid as id from roster
  where btrim(display_name) ~ '[[:space:]]' group by 1 having count(distinct canonical_id)=1
), codes as (
  select upper(btrim(agent_code)) as code,min(canonical_id::text)::uuid as id from roster
  where nullif(btrim(agent_code),'') is not null group by 1 having count(distinct canonical_id)=1
), src as (
  select 'deals'::text as source_name,d.id::text as row_key,d.id as deal_id,d.agent_id,null::text as agent_name,
    c.name as carrier,d.policy_number,d.client_phone as phone,
    concat_ws(' ',d.client_first_name,d.client_last_name) as client_name,d.client_dob as dob, d.status as status,
    mark.marked_at as native_mark,
    (d.posted_at) as sale_at,
    p.pending_since is not null and p.resolved_at is null and public.repost_policy_key(d.policy_number) is null as pending,
    case when p.released_at is null then 'infinity'::timestamptz else p.release_at end as release_at,
    split.partner_agent_id as partner
  from public.deals d left join public.carriers c on c.id=d.carrier_id
  left join public.deal_pending_policies p on p.deal_id=d.id
  left join public.policy_repost_native_marks mark on mark.deal_id=d.id
  left join public.deal_comp_splits split on split.deal_id=d.id
  where d.duplicate_of_deal_id is null and lower(coalesce(d.status,''))<>'draft'
  union all
  select 'agentlink_book',b.deal_key,null,b.agent_id,b.agent_name,b.carrier,b.policy_number,cl.phone,
    coalesce(b.client_name,concat_ws(' ',b.client_first_name,b.client_last_name)),cl.date_of_birth,b.status,null,null,false,null,null
  from public.agentlink_book b left join public.agentlink_clients cl on cl.insuracloud_pipeline_client_id=b.pipeline_client_id
  union all
  select 'agentlink_book_of_business',b.id::text,null,b.agent_id,null,coalesce(b.carrier_name,c.name),b.policy_number,null,
    b.client_name,null,b.status,null,null,false,null,null from public.agentlink_book_of_business b
  left join public.carriers c on c.id=b.carrier_id
  union all
  select 'carrier_book_policies',p.policy_key,p.site_deal_id,p.agent_id,p.agent_name,p.carrier,p.policy_number,null,
    p.client_name,null,p.status_raw,null,null,false,null,null from public.carrier_book_policies p
  where p.status_bucket not in ('quote','started','abandoned')
  union all
  select 'carrier_policies',p.id::text,p.matched_deal_id,p.agent_id,p.agent_raw,p.carrier_name,p.policy_number,null,
    concat_ws(' ',p.client_first_name,p.client_last_name),null,p.policy_status,null,null,false,null,null from public.carrier_policies p
  where lower(btrim(coalesce(p.policy_status,''))) not in ('quote','started','draft')
  union all
  select 'ethos_book_policies',e.id::text,null,e.owner_agent_id,null,'Ethos',e.policy_number,e.client_phone,
    concat_ws(' ',e.client_first_name,e.client_last_name),e.client_dob,e.raw_status,null,null,false,null,null from public.ethos_book_policies e
  union all
  select 'production_external_deals',e.id::text,null,e.agent_id,e.agent_name,e.carrier,e.policy_number,null,null,null,e.status,null,null,false,null,null
  from public.production_external_deals e where e.policy_number is not null
  union all
  select 'ayro_book',y.id::text,null,y.agent_id,y.agent_name,y.carrier,y.policy_number,null,null,null,y.status,null,null,false,null,null
  from public.ayro_book y where not y.is_excluded and y.policy_number is not null
  union all
  -- Only POS rows attributed to a uniquely identified roster producer establish
  -- ownership. An unverified supplier policyholder flag by itself does not.
  select 'client_leads',l.id::text,null,coalesce(c.id,n.id),null,l.policy_carrier,l.policy_number,
    coalesce(l.phone_digits,l.phone_e164),concat_ws(' ',l.first_name,l.last_name),l.dob,null,null,null,false,null,n.id
  from public.client_leads l
  left join codes c on c.code=upper(btrim(l.original_agent_code))
  left join names n on n.name_key=public.fn_carrier_name_key(l.original_agent)
  where (l.original_agent_code is not null or l.original_agent is not null)
    and (c.id is not null or n.id is not null) and public.lead_has_policy_info(l)
    and (not coalesce(l.raw @> '{"pending_policy_pos":true}',false) or l.policy_number is not null
      or l.policy_date is not null or l.has_existing_policy or l.raw->>'source_type'='pos')
)
select s.deal_id,s.source_name,s.row_key,r.canonical_id as owner_id,
  (coalesce(r.active,false) or coalesce(partner.active,false)) as active,
  public.repost_carrier_key(s.carrier) as carrier_key,public.repost_policy_key(s.policy_number) as policy_key,
  public.consumer_phone10(s.phone) as phone10,public.fn_carrier_name_key(s.client_name) as name_key,s.dob,
  coalesce(s.native_mark,im.marked_at) as marked_at,s.sale_at,s.pending,s.release_at
from src s
left join names n on s.agent_id is null and n.name_key=public.fn_carrier_name_key(s.agent_name)
left join roster r on r.id=coalesce(s.agent_id,n.id)
left join roster partner on partner.id=s.partner
left join public.repost_imported_marks im on im.source_name=s.source_name and im.row_key=s.row_key
  and public.fn_commissions_loss_kind(s.status)='charged_back';

-- Resolve large inventories as a set. A single sale or phone reveal pushes its
-- identity filter into the underlying source tables before checking work.
create function public.policy_repost_decisions_for(p_phone text,p_policy text,p_name text,p_birth date,p_all boolean)
returns table(deal_id uuid,policy_key text,phone10 text,name_key text,dob date,owner_id uuid,source_name text,
              row_key text,chargeback_at timestamptz,held boolean)
language sql stable as $$
with entries as not materialized (select * from public.policy_repost_entries),
matched as materialized (
  select * from entries e where p_all or e.phone10=p_phone or e.policy_key=p_policy or (e.dob=p_birth and e.name_key=p_name)
),
marks as (
  select m.owner_id,m.carrier_key,m.policy_key,m.marked_at from public.policy_repost_native_marks m
  union all
  select e.owner_id,e.carrier_key,e.policy_key,e.marked_at from entries e
  where e.source_name<>'deals' and e.marked_at is not null
    and exists(select 1 from public.repost_imported_marks im where im.source_name<>'deals')
    and (p_all or e.policy_key in (select m.policy_key from matched m where m.policy_key is not null))
  union all
  select coalesce(a.canonical_agent_id,a.id),public.repost_carrier_key(cb.carrier),public.repost_policy_key(cb.policy_number),
    -- Date-only carrier evidence cannot establish an hour. Use the end of the
    -- Phoenix business date so no record is released before seven full days.
    ((max(coalesce(cb.chargeback_on,cb.first_seen_on))+1)::timestamp at time zone 'America/Phoenix')
  from public.carrier_book_chargebacks cb join public.agents a on a.id=cb.agent_id
  where cb.amount>0 and cb.policy_number is not null group by 1,2,3
), policy_marks as (
  select owner_id,carrier_key,policy_key,max(marked_at) marked_at from marks group by 1,2,3
), checked as (
  select e.*,greatest(e.marked_at,native.marked_at, case when m.marked_at>=coalesce(e.sale_at,'-infinity'::timestamptz)
                               then m.marked_at end) as chargeback_at
  from matched e left join policy_marks m using(owner_id,carrier_key,policy_key)
  left join public.policy_repost_native_marks native on native.deal_id=e.deal_id and native.owner_id=e.owner_id
  where e.active or e.pending
)
select e.deal_id,e.policy_key,e.phone10,e.name_key,e.dob,e.owner_id,e.source_name,e.row_key,e.chargeback_at,
case when e.pending and e.release_at>now() then true
  when e.pending and e.chargeback_at is null then false
  when e.chargeback_at is null or e.chargeback_at>now()-interval '168 hours' then true
  else
    exists (select 1 from public.deal_status_history h where h.deal_id=e.deal_id
      and lower(h.to_status) in ('in_force','active','issued','approved') and h.created_at>e.chargeback_at)
    or exists (select 1 from public.carrier_book_status_events s where s.policy_key=e.policy_key
      and public.repost_carrier_key(s.carrier)=e.carrier_key and s.to_bucket='active' and s.from_bucket is not null
      and s.created_at>e.chargeback_at)
    or exists (select 1 from public.client_service_cases s where s.deal_id=e.deal_id and s.evidence_at>now()-interval '168 hours')
    or exists (select 1 from public.book_flip_events f where public.repost_policy_key(f.policy_number)=e.policy_key
      and public.repost_carrier_key(f.carrier)=e.carrier_key and f.created_at>now()-interval '168 hours'
      and f.created_by is not null and (f.detail->>'attempt_counted'='true' or nullif(btrim(f.note),'') is not null
        or f.to_status is distinct from f.from_status))
    or exists (select 1 from public.readymode_dialer_calls r where r.lead_phone10=e.phone10
      and r.call_started_at>now()-interval '168 hours')
    or exists (select 1 from public.agentlink_clients c where
      (public.consumer_phone10(c.phone)=e.phone10 or c.id=(select pa.client_id from public.deal_pipeline_attribution pa where pa.deal_id=e.deal_id)) and
      (c.last_contact_date>now()-interval '168 hours'
       or exists (select 1 from public.client_pipeline_overrides o where o.client_id=c.id and o.last_contact_date>now()-interval '168 hours')
       or exists (select 1 from public.client_pipeline_activity a where a.client_id=c.id and a.created_by is not null
          and a.created_at>now()-interval '168 hours' and a.activity_type in
            ('contact_logged','no_answer','call_no_answer','call_voicemail','call_connected','call_wrong_number','call_transcript_saved','call_progress_saved'))))
    or exists (select 1 from public.lead_bundle_items i where i.phone10=e.phone10
      and i.status_by is not null and i.status in ('no_answer','callback','appointment','sold','not_interested','bad_number','do_not_call')
      and i.status_at>now()-interval '168 hours')
end as held
from checked e
$$;
revoke all on function public.policy_repost_decisions_for(text,text,text,date,boolean) from public,anon,authenticated;
grant execute on function public.policy_repost_decisions_for(text,text,text,date,boolean) to service_role;

create function public.policy_repost_holds_for(p_phone text,p_policy text,p_name text,p_birth date,p_all boolean)
returns table(deal_id uuid,policy_key text,phone10 text,name_key text,dob date,owner_id uuid,source_name text)
language sql stable as $$
  select d.deal_id,d.policy_key,d.phone10,d.name_key,d.dob,d.owner_id,d.source_name
  from public.policy_repost_decisions_for(p_phone,p_policy,p_name,p_birth,p_all) d where d.held
$$;
revoke all on function public.policy_repost_holds_for(text,text,text,date,boolean) from public,anon,authenticated;
grant execute on function public.policy_repost_holds_for(text,text,text,date,boolean) to service_role;
create view public.policy_repost_holds with (security_invoker=true) as
  select * from public.policy_repost_holds_for(null,null,null,null,true);

create view public.policy_repost_blocked_phones with (security_invoker=true) as
with h as materialized (select * from public.policy_repost_holds)
select phone10 from h where phone10 is not null
union
select public.consumer_phone10(coalesce(l.phone_digits,l.phone_e164))
from public.client_leads l where l.policy_number is not null
  and public.repost_policy_key(l.policy_number) in (select policy_key from h where policy_key is not null)
  and public.consumer_phone10(coalesce(l.phone_digits,l.phone_e164)) is not null
union
select public.consumer_phone10(coalesce(l.phone_digits,l.phone_e164))
from public.client_leads l
join (select distinct dob,name_key from h where dob is not null and name_key is not null) k
  on l.dob=k.dob and public.fn_carrier_name_key(concat_ws(' ',l.first_name,l.last_name))=k.name_key
where l.dob is not null and public.consumer_phone10(coalesce(l.phone_digits,l.phone_e164)) is not null;

revoke all on public.policy_repost_entries,public.policy_repost_holds,public.policy_repost_blocked_phones
  from public,anon,authenticated;
grant select on public.policy_repost_entries,public.policy_repost_holds,public.policy_repost_blocked_phones to service_role;

create function public.policy_repost_blocked(p_phone text,p_policy_number text default null,p_client_name text default null,
  p_dob date default null,p_exclude_deal uuid default null) returns boolean
language plpgsql stable security definer set search_path = '' set plan_cache_mode=force_custom_plan as $$
declare
  phone text := public.consumer_phone10(p_phone);
  policy text := public.repost_policy_key(p_policy_number);
  name text := public.fn_carrier_name_key(p_client_name);
begin
  return exists(select 1 from public.policy_repost_holds_for(phone,policy,name,p_dob,false) h
    where p_exclude_deal is null or h.deal_id is distinct from p_exclude_deal);
end $$;
revoke all on function public.policy_repost_blocked(text,text,text,date,uuid) from public,anon,authenticated;
grant execute on function public.policy_repost_blocked(text,text,text,date,uuid) to service_role;

create function public.guard_active_book_repost() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  phone text := public.consumer_phone10(new.client_phone);
  policy text := public.repost_policy_key(new.policy_number);
  full_name text := concat_ws(' ',new.client_first_name,new.client_last_name);
  birth_key text := case when new.client_dob is not null and nullif(btrim(new.client_first_name),'') is not null
                         and nullif(btrim(new.client_last_name),'') is not null
                         then public.fn_carrier_name_key(full_name)||':'||new.client_dob::text end;
  lock_key text;
begin
  -- The external feed's own durable ID authenticates a mirror insert at this
  -- layer. Normal website sales must pass the guard even if a source is omitted.
  if new.source='agent_link' and new.external_deal_id is not null and auth.uid() is null then return new; end if;
  if lower(coalesce(new.status,''))='draft' then return new; end if;
  if tg_op='UPDATE' and lower(coalesce(old.status,''))<>'draft' then
    -- Correcting or completing an existing deal does not repost it. A number
    -- already protected for a different producer cannot be attached to it.
    if policy is not null and policy is distinct from public.repost_policy_key(old.policy_number) then
      perform pg_advisory_xact_lock(hashtextextended('galaxy:policy-repost:policy:'||policy,0));
      if exists(select 1 from public.policy_repost_holds_for(null,policy,null,null,false) h
        where h.deal_id is distinct from old.id and h.owner_id is distinct from
          (select coalesce(a.canonical_agent_id,a.id) from public.agents a where a.id=new.agent_id)) then
        raise exception 'This policy number is protected for another active agent.' using errcode='P0001';
      end if;
    end if;
    return new;
  end if;
  if public.fn_normalize_policy_number(new.policy_number)<>'' and policy is null then
    raise exception 'Enter the carrier-issued number or select Pending policy number.' using errcode='22023';
  end if;
  if public.fn_normalize_policy_number(new.policy_number)='' and
     (phone is null or nullif(btrim(new.client_first_name),'') is null or nullif(btrim(new.client_last_name),'') is null) then
    raise exception 'A pending application needs the client''s full name and a valid phone for follow-up.' using errcode='22023';
  end if;
  -- Same phone, number, or insured must serialize even across carriers and writers.
  for lock_key in select distinct k from unnest(array['phone:'||phone,'policy:'||policy,'insured:'||birth_key]) t(k)
                  where k is not null order by k loop
    perform pg_advisory_xact_lock(hashtextextended('galaxy:policy-repost:'||lock_key,0));
  end loop;
  if public.policy_repost_blocked(phone,policy,full_name,new.client_dob,case when tg_op='UPDATE' then old.id end) then
    raise exception 'This client or policy belongs to an active agent. Reposting opens only after a recorded chargeback has gone seven full days without work.' using errcode='P0001';
  end if;
  return new;
end $$;
revoke all on function public.guard_active_book_repost() from public,anon,authenticated;
create trigger guard_active_book_repost before insert or update of status,policy_number on public.deals
  for each row execute function public.guard_active_book_repost();
