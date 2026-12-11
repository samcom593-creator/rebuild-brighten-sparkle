-- Count one person once across agency lead reveals, Galaxy calls and ReadyMode.
-- Keep attributed contacts, submitted business, transcript evidence and reconciled money distinct.
begin;
set local lock_timeout='2s';
create table galaxy_operations.lead_review_settings (
  singleton boolean primary key default true check(singleton), enabled_at timestamptz not null default now(),
  call_records int, attributed_records int, reviewable_transcripts int, checked_at timestamptz
);
insert into galaxy_operations.lead_review_settings default values;
create table galaxy_operations.lead_use_metrics (
  user_id uuid primary key, hand int not null, dialer int not null, unique_leads int not null,
  mature_since_return int not null, new_since_rollout int not null, confirmed_returns int not null,
  graded int not null, off_script int not null, stale_unworked int not null, inventory int not null,
  last_return timestamptz, calculated_at timestamptz not null,
  mature int not null, mature_converted int not null, budget_mature int not null, budget_converted int not null
);
create table galaxy_operations.lead_review_cases(
  user_id uuid not null, reason text not null, evidence_key text not null, observed_at timestamptz not null,
  details jsonb not null, first_seen_at timestamptz not null default now(), checked_at timestamptz not null,
  resolved_at timestamptz, reviewed_at timestamptz, reviewed_by uuid, primary key(user_id,reason,evidence_key)
);
create table galaxy_operations.lead_review_limits(
  id bigint generated always as identity primary key, user_id uuid not null, started_at timestamptz not null default now(),
  reason text not null, set_by uuid, released_at timestamptz, released_by uuid,
  seat_paused boolean not null default false
);
create unique index lead_review_one_limit on galaxy_operations.lead_review_limits(user_id) where released_at is null;
create table galaxy_operations.lead_review_economics(
  user_id uuid not null, period_start date not null check(extract(day from period_start)=1),
  spend numeric(14,2) not null check(spend>0), net_receipts numeric(14,2) not null,
  evidence text not null check(length(btrim(evidence)) between 3 and 300), recorded_by uuid not null,
  recorded_at timestamptz not null default now(), primary key(user_id,period_start)
);
alter table galaxy_operations.lead_review_settings enable row level security;
alter table galaxy_operations.lead_use_metrics enable row level security;
alter table galaxy_operations.lead_review_cases enable row level security;
alter table galaxy_operations.lead_review_limits enable row level security;
alter table galaxy_operations.lead_review_economics enable row level security;
revoke all on galaxy_operations.lead_review_settings,galaxy_operations.lead_use_metrics,
  galaxy_operations.lead_review_cases,galaxy_operations.lead_review_limits,galaxy_operations.lead_review_economics from public,anon,authenticated;

create function galaxy_operations.lead_under_review(p_user uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select from galaxy_operations.lead_review_limits where user_id=p_user and released_at is null)
$$;
revoke all on function galaxy_operations.lead_under_review(uuid) from public,anon,authenticated;

-- Snapshot the authenticated seat owner while the call is ingested. Reassigned or shared vendor
-- usernames cannot move new calls to a different agent on a later scan.
alter table public.dialer_call_log add column review_user_id uuid;
create function galaxy_operations.capture_call_owner() returns trigger language plpgsql security definer set search_path='' as $$
begin
  select case when count(distinct d.user_id)=1 then min(d.user_id::text)::uuid end into new.review_user_id
    from public.dialer_agent_logins d where d.dialer_user=new.dialer_user and d.active;
  return new;
end $$;
revoke all on function galaxy_operations.capture_call_owner() from public,anon,authenticated;
create trigger capture_lead_review_actor before insert on public.dialer_call_log for each row execute function galaxy_operations.capture_call_owner();

-- A historical phone reveal remains available for follow-up. A new phone always produces a reveal row.
create function galaxy_operations.limit_new_reveal() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if galaxy_operations.lead_under_review(new.actor) and not exists(select from public.lead_phone_reveals r
     where r.actor=new.actor and r.phone10=new.phone10) then
    raise exception 'New leads are paused for review. Previously opened leads remain available for follow-up.' using errcode='42501';
  end if;
  return new;
end $$;
revoke all on function galaxy_operations.limit_new_reveal() from public,anon,authenticated;
create trigger enforce_new_lead_limit before insert on public.lead_phone_reveals
  for each row execute function galaxy_operations.limit_new_reveal();
create index if not exists lead_review_reveal_history on public.lead_phone_reveals(actor,phone10);

-- A low conversion flag compares similar channel mixes. Require at least 50 observed leads, 200 peer
-- leads and five conversions. A 95% Wilson upper bound below the peer rate is a review signal only.
create function galaxy_operations.low_lead_conversion(n int,k int,peer_n bigint,peer_k bigint)
returns boolean language sql immutable set search_path='' as $$
 select case when n>=50 and k between 0 and n and peer_n>=200 and peer_k between 5 and peer_n then
   (k+1.9208+1.96*sqrt(k*(1-k::numeric/n)+0.9604))/(n+3.8416) < peer_k::numeric/peer_n else false end
$$;
revoke all on function galaxy_operations.low_lead_conversion(int,int,bigint,bigint) from public,anon,authenticated;

create function galaxy_operations.lead_channel_mix(hand int,dialer int,n int)
returns text language sql immutable set search_path='' as $$
 select case when hand*5>=n*4 then 'hand' when dialer*5>=n*4 then 'dialer' else 'mixed' end
$$;
revoke all on function galaxy_operations.lead_channel_mix(int,int,int) from public,anon,authenticated;

create function galaxy_operations.refresh_lead_review()
returns void language plpgsql security definer set search_path='' as $$
declare
  stamp timestamptz:=statement_timestamp();
  since_at timestamptz:=stamp-interval '30 days';
  cutoff timestamptz:=stamp-galaxy_operations.lead_waste_grace();
begin
  if not pg_try_advisory_xact_lock(hashtextextended('galaxy:cross-channel-lead-review',0)) then return; end if;

  perform galaxy_operations.deal_lead_origin_refresh();

  -- A login shared by multiple people cannot support a finding against one individual.
  create temporary table lr_touch on commit drop as
  with seats as (
    select dialer_user,min(user_id::text)::uuid as uid from public.dialer_agent_logins
    group by dialer_user having count(distinct user_id)=1
  ), events as (
    select r.actor as uid,r.phone10 as phone,r.revealed_at as at,'hand' as channel,
      case when btrim(i.first_name)<>'' and btrim(i.last_name)<>'' then public.fn_carrier_name_key(i.first_name||' '||i.last_name) end as person
      from public.lead_phone_reveals r join public.lead_bundle_items i on i.id=r.item_id
      where r.revealed_at between since_at and stamp
    union all
    select coalesce(c.review_user_id,s.uid),public.consumer_phone10(c.phone),c.created_at,'dialer',
      case when btrim(c.first_name)<>'' and btrim(c.last_name)<>'' then public.fn_carrier_name_key(c.first_name||' '||c.last_name) end
    from public.dialer_call_log c left join seats s on s.dialer_user=c.dialer_user
      and c.created_at<(select enabled_at from galaxy_operations.lead_review_settings where singleton)
    where c.created_at between since_at and stamp
    union all
    select a.user_id,c.lead_phone10,c.call_started_at,'dialer',
      case when btrim(c.lead_first_name)<>'' and btrim(c.lead_last_name)<>'' then public.fn_carrier_name_key(c.lead_first_name||' '||c.lead_last_name) end
    from public.readymode_dialer_calls c join public.agents a on a.id=c.agent_id
    where c.call_started_at between since_at and stamp and a.user_id is not null
  )
  select uid,phone,min(at) as first_at,max(at) as last_at,bool_or(channel='hand') as hand,bool_or(channel='dialer') as dialer,
    array_agg(distinct person) filter(where length(person)>=5) as people
  from events where uid is not null and phone ~ '^[0-9]{10}$' group by uid,phone;
  create unique index on lr_touch(uid,phone);
  create index on lr_touch(phone);
  analyze pg_temp.lr_touch;

  -- Match a real contact to a posted policy or its documented referral. Drafts, self-reported dispositions and unrelated production cannot reset the count.
  create temporary table lr_return on commit drop as
  select distinct t.uid,t.phone,d.id,d.posted_at
  from pg_temp.lr_touch t join public.deals d on public.consumer_phone10(d.client_phone)=t.phone
  join public.agents a on a.id=d.agent_id
  left join public.pipeline_flip_referrals f on f.deal_id=d.id
  left join public.agents referrer on referrer.id=f.referrer_agent_id
  where d.posted_at between t.first_at-interval '2 hours' and stamp
    and d.duplicate_of_deal_id is null and lower(coalesce(d.status,'')) not in ('draft','duplicate','void','withdrawn')
    and (a.user_id=t.uid or referrer.user_id=t.uid)
    and (d.contract_writer_agent_id is not null or (d.carrier_id is not null and
       galaxy_operations.verified_carrier_contract(a.id,d.carrier_id)));
  create index on lr_return(uid,phone);
  analyze pg_temp.lr_return;

  -- Keep only evidence references. No transcript text, phone, policy number or applicant identity leaves this scan.
  create temporary table lr_evidence(uid uuid,reason text,evidence_key text,at timestamptz,details jsonb) on commit drop;
  insert into pg_temp.lr_evidence
  select a.user_id,'application_language',c.id::text,c.call_started_at,
    jsonb_build_object('call_id',c.id,'channel',case when coalesce(c.raw->>'source','')='galaxy_dialer' then 'Galaxy Dialer' else 'Recorded call' end)
  from public.readymode_dialer_calls c join public.agents a on a.id=c.agent_id
  where a.user_id is not null and c.call_started_at between since_at and stamp-interval '1 day'
    and exists(select from public.readymode_call_transcripts t cross join lateral (
      select coalesce(nullif(btrim(t.raw_text),''),(select string_agg(segment->>'text',' ' order by ord)
        from jsonb_array_elements(case when jsonb_typeof(t.segments)='array' then t.segments else '[]'::jsonb end)
        with ordinality e(segment,ord))) as words
    ) transcript where t.call_id=c.id and t.word_count>=60
      and lower(transcript.words) !~ '(if|when|once) your application (has been|was|is) submitted'
      and transcript.words ~* '\m(your application (has been|was|is) submitted|we (have |just )?submitted your application|your (new )?policy number is|your coverage (has been|was) approved)\M')
    and not exists(select from pg_temp.lr_return r where r.uid=a.user_id and r.phone=c.lead_phone10
      and r.posted_at between c.call_started_at-interval '1 day' and c.call_started_at+interval '14 days');
  -- Exact policy identity supplies a second contact key where a carrier feed has no phone.
  insert into pg_temp.lr_evidence
  select distinct t.uid,case when matched.id is null then 'carrier_without_post' else 'undisclosed_writer' end,
    md5(jsonb_build_array(p.carrier,p.policy_key)::text),p.sold_on::timestamp at time zone 'America/Phoenix',
    jsonb_build_object('carrier',p.carrier,'match','policy number, contact phone and insured name',
      'writer_matches',case when writer.user_id is null then null else writer.user_id=t.uid end)
  from public.carrier_book_policies p join (
    select 'ethos' as carrier,public.repost_policy_key(b.policy_number) as policy,public.consumer_phone10(b.client_phone) as phone
    from public.ethos_book_policies b
    union
    select public.repost_carrier_key(b.carrier),public.repost_policy_key(b.policy_number),public.consumer_phone10(ac.phone)
    from public.agentlink_book b join public.agentlink_clients ac on ac.insuracloud_pipeline_client_id=b.pipeline_client_id
  ) keys on keys.carrier=public.repost_carrier_key(p.carrier) and keys.policy=public.repost_policy_key(p.policy_number)
  join pg_temp.lr_touch t on t.phone=keys.phone and public.fn_carrier_name_key(p.client_name)=any(t.people)
  left join public.agents writer on writer.id=p.agent_id
  left join lateral (
    select d.id,d.agent_id,d.posted_at from public.deals d join public.carriers c on c.id=d.carrier_id
    where (p.site_deal_id=d.id or (public.repost_carrier_key(c.name)=public.repost_carrier_key(p.carrier)
      and public.repost_policy_key(d.policy_number)=public.repost_policy_key(p.policy_number)))
      and d.posted_at is not null and d.duplicate_of_deal_id is null and lower(coalesce(d.status,''))<>'draft'
    order by (p.site_deal_id=d.id) desc nulls last,d.id limit 1
  ) matched on true
  where p.sold_on between since_at::date and cutoff::date
    and p.sold_on between (t.first_at at time zone 'America/Phoenix')::date and (t.last_at at time zone 'America/Phoenix')::date+14
    and p.status_bucket not in ('quote','started','abandoned')
    and (matched.id is null or (
      writer.user_id is not null and writer.user_id<>t.uid
      and not exists(select from public.pipeline_flip_referrals f join public.agents ref on ref.id=f.referrer_agent_id
        where f.deal_id=matched.id and ref.user_id=t.uid and f.writer_agent_id=writer.id)
      and not exists(select from public.deal_comp_splits sp join public.agents a
        on a.id in (sp.partner_agent_id,sp.posting_agent_id) where sp.deal_id=matched.id and a.user_id=t.uid
          and writer.id in (sp.partner_agent_id,sp.posting_agent_id))
      and not exists(select from public.pipeline_deal_shares sh join public.agentlink_clients cl on cl.id=sh.client_id
        where sh.shared_by=t.uid and sh.recipient_id=writer.user_id and sh.revoked_at is null
          and public.consumer_phone10(cl.phone)=t.phone and sh.updated_at<=matched.posted_at)));
  -- Sample the first three substantial recorded conversations observed during the agent's first month.
  insert into pg_temp.lr_evidence
  select uid,'new_agent_sample',id::text,call_started_at,jsonb_build_object('call_id',id) from (
    select a.user_id as uid,c.id,c.call_started_at,
      row_number() over(partition by a.user_id order by c.call_started_at,c.id) as sample
    from public.readymode_dialer_calls c join public.agents a on a.id=c.agent_id
    where a.user_id is not null and a.created_at between since_at and stamp
      and c.call_started_at between a.created_at and stamp and c.duration_seconds>=90
      and exists(select from public.readymode_call_transcripts tr where tr.call_id=c.id and tr.word_count>=60)
  ) calls where sample<=3;
  -- Uploaded hand calls use their own authenticated recording receipt. Recognition only creates a human review item.
  with hand as (
    select r.id,r.user_id,r.phone10,r.created_at,r.summary,
      exists(select from public.agents a where a.user_id=r.user_id and a.created_at between since_at and r.created_at) as newcomer
    from public.lead_item_recordings r where r.created_at between since_at and stamp
      and exists(select from storage.objects o where o.bucket_id='call-recordings' and o.name=r.recording_path and o.owner_id=r.user_id::text)
      and exists(select from public.lead_phone_reveals e where e.item_id=r.item_id and e.actor=r.user_id and e.phone10=r.phone10 and e.revealed_at<=r.created_at)
  ), samples as (
    select h.*,row_number() over(partition by user_id order by created_at,id) as sample from hand h where newcomer
  )
  insert into pg_temp.lr_evidence
  select h.user_id,'new_agent_sample',h.id::text,h.created_at,jsonb_build_object('hand_recording_id',h.id) from samples h where h.sample<=3
  union all
  select h.user_id,'application_language',h.id::text,h.created_at,jsonb_build_object('hand_recording_id',h.id,'channel','hand-dialed')
  from hand h where h.summary @> '{"application_language_observed":true}'::jsonb and h.created_at<=stamp-interval '1 day'
    and not exists(select from pg_temp.lr_return r where r.uid=h.user_id and r.phone=h.phone10
      and r.posted_at between h.created_at-interval '1 day' and h.created_at+interval '14 days');
  insert into galaxy_operations.lead_review_cases(user_id,reason,evidence_key,observed_at,details,checked_at)
  select distinct on(uid,reason,evidence_key) uid,reason,evidence_key,at,details,stamp from pg_temp.lr_evidence
  order by uid,reason,evidence_key,at desc
  on conflict(user_id,reason,evidence_key) do update set checked_at=excluded.checked_at,details=excluded.details,resolved_at=null;
  update galaxy_operations.lead_review_cases set resolved_at=stamp where checked_at<stamp and resolved_at is null;

  with grades as (
    select distinct on (c.id) c.id,a.user_id,g.script_score,g.off_script
    from public.readymode_dialer_calls c join public.agents a on a.id=c.agent_id
    join public.readymode_call_analysis g on g.call_id=c.id
    join public.readymode_call_transcripts tr on tr.id=g.transcript_id and tr.call_id=c.id
    where c.call_started_at between since_at and stamp and c.duration_seconds>=90 and tr.word_count>=60
      and g.script_score between 0 and 100 and coalesce(g.stage_reached,'')<>'no_contact'
    order by c.id,g.analyzed_at desc,g.id
  ), quality as (select user_id,count(*) as graded,count(*) filter(where script_score<50 or off_script is true) as off_script from grades group by user_id),
  returns as (select uid,max(posted_at) as last_return,count(distinct phone) as n from pg_temp.lr_return group by uid),
  stock as (select user_id,stale_unworked,live from galaxy_operations.lead_scorecard()),
  last_review as (select user_id,max(released_at) as released from galaxy_operations.lead_review_limits group by user_id),
  actors as (select uid from pg_temp.lr_touch union select uid from pg_temp.lr_evidence union select user_id from stock union select user_id from quality where user_id is not null)
  insert into galaxy_operations.lead_use_metrics
  select a.uid,count(*) filter(where t.hand),count(*) filter(where t.dialer),count(t.phone),
    count(*) filter(where t.first_at between greatest(since_at,r.last_return,l.released) and cutoff),
    count(*) filter(where t.first_at between greatest(since_at,r.last_return,l.released,config.enabled_at) and cutoff),
    coalesce(r.n,0),coalesce(q.graded,0),coalesce(q.off_script,0),coalesce(s.stale_unworked,0),coalesce(s.live,0),
    r.last_return,stamp,count(*) filter(where t.first_at<=cutoff),
    count(*) filter(where t.first_at<=cutoff and converted.phone is not null),
    count(*) filter(where t.first_at between greatest(config.enabled_at,l.released) and cutoff),
    count(*) filter(where t.first_at between greatest(config.enabled_at,l.released) and cutoff and converted.phone is not null)
  from actors a cross join galaxy_operations.lead_review_settings config left join pg_temp.lr_touch t on t.uid=a.uid
    left join (select distinct uid,phone from pg_temp.lr_return) converted on converted.uid=t.uid and converted.phone=t.phone
    left join returns r on r.uid=a.uid left join quality q on q.user_id=a.uid left join stock s on s.user_id=a.uid
    left join last_review l on l.user_id=a.uid
  where a.uid is not null group by a.uid,r.n,r.last_return,l.released,q.graded,q.off_script,s.stale_unworked,s.live,config.enabled_at
  on conflict(user_id) do update set hand=excluded.hand,dialer=excluded.dialer,unique_leads=excluded.unique_leads,
    mature_since_return=excluded.mature_since_return,new_since_rollout=excluded.new_since_rollout,confirmed_returns=excluded.confirmed_returns,
    graded=excluded.graded,off_script=excluded.off_script,stale_unworked=excluded.stale_unworked,inventory=excluded.inventory,
    last_return=excluded.last_return,calculated_at=excluded.calculated_at,mature=excluded.mature,
    mature_converted=excluded.mature_converted,budget_mature=excluded.budget_mature,budget_converted=excluded.budget_converted;
  delete from galaxy_operations.lead_use_metrics where calculated_at<stamp;
  insert into galaxy_operations.lead_review_limits(user_id,reason)
    select m.user_id,'200 distinct contacts without a posted sale or completed referral'
    from galaxy_operations.lead_use_metrics m where m.new_since_rollout>=galaxy_operations.lead_waste_limit()
      and not galaxy_operations.lead_rule_exempt(m.user_id)
    on conflict(user_id) where released_at is null do nothing;
  -- An occasional sale cannot indefinitely reset the budget. Compare only mature leads to other agents.
  with base as (
    select m.*,galaxy_operations.lead_channel_mix(hand,dialer,unique_leads) as mix from galaxy_operations.lead_use_metrics m
  ), peers as (
    select mix,sum(mature) as n,sum(mature_converted) as k from base group by mix
  )
  insert into galaxy_operations.lead_review_limits(user_id,reason)
    select b.user_id,'High lead use with conversion below comparable agents' from base b join peers p using(mix)
    where b.budget_mature>=galaxy_operations.lead_waste_limit() and not galaxy_operations.lead_rule_exempt(b.user_id)
      and galaxy_operations.low_lead_conversion(b.budget_mature,b.budget_converted,p.n-b.mature,p.k-b.mature_converted)
    on conflict(user_id) where released_at is null do nothing;
  -- Keep incomplete source coverage visible even on a scan that produces zero cases.
  with calls as (
    select c.id,a.user_id,exists(select from public.readymode_call_transcripts tr where tr.call_id=c.id and tr.word_count>=60) as reviewable
    from public.readymode_dialer_calls c left join public.agents a on a.id=c.agent_id where c.call_started_at between since_at and stamp
  )
  update galaxy_operations.lead_review_settings set (call_records,attributed_records,reviewable_transcripts,checked_at)=
    (select count(*),count(user_id),count(*) filter(where user_id is not null and reviewable),stamp from calls) where singleton;

  -- The existing provider sync applies the physical seat switch. Keep an ongoing customer call intact.
  with paused as (
    update public.dialer_agent_logins d set active=false,off_reason='lead_review',updated_at=now()
    from galaxy_operations.lead_review_limits l where l.user_id=d.user_id and l.released_at is null and d.active
      and not galaxy_operations.galaxy_seat_on_call(d.user_id) returning d.user_id
  )
  update galaxy_operations.lead_review_limits l set seat_paused=true from paused p where p.user_id=l.user_id and l.released_at is null;
  update galaxy_operations.dialer_access d set allowed=false,note='Lead performance review',changed_at=now(),off_with_leads=false
    where d.allowed and not d.is_system and exists (select from galaxy_operations.readymode_personal_logins p
      join public.agents a on a.id=p.agent_id where p.rm_user_id=d.rm_user_id and galaxy_operations.lead_under_review(a.user_id));
end $$;
revoke all on function galaxy_operations.refresh_lead_review() from public,anon,authenticated;
grant execute on function galaxy_operations.refresh_lead_review() to service_role;

-- Guard the provider switches as well as disclosure in the web app.
create function galaxy_operations.enforce_review_seat() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_table_schema='public' then
    if new.active and galaxy_operations.lead_under_review(new.user_id) then
      new.active:=false; new.off_reason:='lead_review';
      update galaxy_operations.lead_review_limits set seat_paused=true
        where user_id=new.user_id and released_at is null and not seat_paused;
    end if;
  else
    if new.allowed and not new.is_system and exists (select from galaxy_operations.readymode_personal_logins p
      join public.agents a on a.id=p.agent_id where p.rm_user_id=new.rm_user_id and galaxy_operations.lead_under_review(a.user_id)) then
      new.allowed:=false; new.note:='Lead performance review';
    end if;
  end if;
  return new;
end $$;
revoke all on function galaxy_operations.enforce_review_seat() from public,anon,authenticated;
create trigger enforce_review_seat before insert or update of active,user_id on public.dialer_agent_logins
  for each row execute function galaxy_operations.enforce_review_seat();
create trigger enforce_review_login before insert or update of allowed on galaxy_operations.dialer_access
  for each row execute function galaxy_operations.enforce_review_seat();

create function galaxy_operations.fresh_lead_allocation_paused(p_user uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select galaxy_operations.lead_under_review(p_user) or exists (
    select from galaxy_operations.lead_use_metrics m where m.user_id=p_user
      and m.calculated_at>now()-interval '1 hour' and m.stale_unworked>=25 and m.stale_unworked*5>=m.inventory*4
      and not galaxy_operations.lead_rule_exempt(p_user))
$$;
revoke all on function galaxy_operations.fresh_lead_allocation_paused(uuid) from public,anon,authenticated;
create or replace function galaxy_operations.lead_recipient_available(p_user uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select not galaxy_operations.fresh_lead_allocation_paused(p_user) and exists (
    select 1 from public.agents a
    left join public.applications ap on ap.id=a.source_application_id
    where a.user_id=p_user and a.status::text='active' and not coalesce(a.is_inactive,false)
      and not coalesce(a.is_deactivated,false) and coalesce(a.canonical_agent_id,a.id)=a.id
      and ap.terminated_at is null
      and not exists (select 1 from public.roster_exclusions x where x.agent_id=a.id)
  ) and not exists (
    select 1 from public.lead_agent_holds h where h.user_id=p_user and h.lifted_at is null and h.departure_confirmed
  );
$$;

-- Preserve the scheduler's distinction between an active agent under review and a departed agent.
do $migration$
declare signature text; body text; anchor text; replacement text;
begin
  foreach signature in array array['public.fn_morning_lead_candidates()','public.fn_starter_pack_candidates()','public.lead_assignable_agents(text,boolean)'] loop
    if signature='public.lead_assignable_agents(text,boolean)' then
      anchor:='when galaxy_operations.lead_recipient_available(a.user_id) then null';
      replacement:='when galaxy_operations.fresh_lead_allocation_paused(a.user_id) then ''Lead use review'' ';
    else
      anchor:='when not galaxy_operations.lead_recipient_available(p.user_id) then ''departed''';
      replacement:='when galaxy_operations.fresh_lead_allocation_paused(p.user_id) then ''lead_review'' ';
    end if;
    body:=pg_get_functiondef(signature::regprocedure);
    if length(body)-length(replace(body,anchor,''))<>length(anchor) then raise exception 'Unexpected lead recipient rule in %',signature; end if;
    execute replace(body,anchor,replacement||anchor);
  end loop;
end $migration$;

-- One budget across channels. Keep historical reclaim receipts and manual recovery functions.
select cron.unschedule(jobid) from cron.job where jobname='galaxy-lead-waste-sweep';
select cron.schedule('galaxy-cross-channel-lead-review','7,22,37,52 * * * *',
  $$set lock_timeout='2s'; set statement_timeout='90s'; select galaxy_operations.refresh_lead_review();$$);
commit;
