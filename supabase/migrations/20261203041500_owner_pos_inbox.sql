-- Each item is private to the owner. A read, page visit or phone delivery never clears it.
create table public.owner_priority_items (
 id uuid primary key default gen_random_uuid(),
 kind text not null check(kind in ('pos','recruit')),
 source_key text not null unique, subject text not null, detail text,
 agent_id uuid, deal_id uuid, policy_number text, carrier text, phone text,
 happened_at timestamptz not null, updated_at timestamptz not null default now(),
 transcript_count integer not null default 0, evidence_checked_at timestamptz,
 resolved_at timestamptz, outcome text, note text
);
alter table public.owner_priority_items enable row level security;
revoke all on public.owner_priority_items from public, anon, authenticated;
grant select on public.owner_priority_items to authenticated;
grant all on public.owner_priority_items to service_role;
create policy owner_read_priority on public.owner_priority_items for select to authenticated using ((select public.is_sam()));
create index owner_priority_open on public.owner_priority_items(kind,happened_at desc) where resolved_at is null;

create function public.owner_priority_resolve(p_id uuid,p_outcome text,p_note text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if not public.is_sam() then raise insufficient_privilege; end if;
 if p_outcome is null or p_outcome not in ('follow_up_assigned','review_completed','contacted') or length(btrim(coalesce(p_note,''))) not between 4 and 1500 then
   raise exception 'Choose an outcome and record what you did.'; end if;
 update public.owner_priority_items set outcome=p_outcome,note=btrim(p_note),resolved_at=now(),updated_at=now()
 where id=p_id and resolved_at is null;
 return found;
end $$;
revoke all on function public.owner_priority_resolve(uuid,text,text) from public,anon;
grant execute on function public.owner_priority_resolve(uuid,text,text) to authenticated;

-- The canonical book deduplicates mirrored carrier rows against native submissions.
-- Keep recognition and review separate: a POS flag does not change production or authorize a call.
create function galaxy_operations.refresh_owner_pos() returns void language plpgsql security definer set search_path='' as $$
begin
 perform set_config('galaxy.pos_batch','batch',true);
 insert into public.owner_priority_items(kind,source_key,subject,detail,agent_id,deal_id,policy_number,carrier,phone,happened_at)
 select 'pos','deal:'||p.row_key,coalesce(nullif(p.agent_name,''),'Unassigned producer'),p.client_name,p.agent_id,d.id,p.policy_number,p.carrier,d.client_phone,
 coalesce(d.posted_at,p.synced_at,p.posted_date::timestamp at time zone 'America/Phoenix')
 from public.v_production_canonical p
 left join public.deals d on d.id::text=p.row_key and p.origin='apex_native'
 where p.posted_date >= (now() at time zone 'America/Phoenix')::date - 30
 and nullif(trim(p.carrier),'') is not null and lower(trim(p.carrier)) !~ '^ethos( life| insurance|$)'
 on conflict(source_key) do update set subject=excluded.subject, detail=excluded.detail,agent_id=excluded.agent_id,
 policy_number=excluded.policy_number,carrier=excluded.carrier,phone=excluded.phone
 where (owner_priority_items.subject,owner_priority_items.detail,owner_priority_items.agent_id,owner_priority_items.policy_number,owner_priority_items.carrier,owner_priority_items.phone)
 is distinct from (excluded.subject,excluded.detail,excluded.agent_id,excluded.policy_number,excluded.carrier,excluded.phone);
 if current_setting('galaxy.pos_batch',true)='notify' then
   insert into public.bot_alerts(source,event_type,severity,subject,body,channels,action_link)
   values('owner_priority','owner_priority_open','critical','Non-Ethos deals require POS review','Review new carrier submissions in your private Galaxy inbox.',array['ntfy'],'https://galaxyfinancial.org/dashboard/priority');
 end if;
 perform set_config('galaxy.pos_batch','',true);
end $$;
revoke all on function galaxy_operations.refresh_owner_pos() from public,anon,authenticated;
select cron.schedule('galaxy-owner-pos-reconcile','*/5 * * * *','select galaxy_operations.refresh_owner_pos()');

-- Keep the originating submit fast. The reconciliation also covers imported sales.
create function galaxy_operations.flag_native_pos() returns trigger language plpgsql security definer set search_path='' as $$
declare carrier_name text; writer text;
begin
 select name into carrier_name from public.carriers where id=new.carrier_id;
 if new.duplicate_of_deal_id is not null or new.posted_at is null or new.status::text not in ('submitted','needs_review','pending','approved','issued','in_force','active')
 or carrier_name is null or lower(trim(carrier_name)) ~ '^ethos( life| insurance|$)' then
  update public.owner_priority_items set resolved_at=now(),outcome='source_corrected',note='Source no longer qualifies.' where source_key='deal:'||new.id and resolved_at is null;
  return new;
 end if;
 select display_name into writer from public.agents where id=new.agent_id;
 insert into public.owner_priority_items(kind,source_key,subject,detail,agent_id,deal_id,policy_number,carrier,phone,happened_at)
 values('pos','deal:'||new.id,coalesce(writer,'Unassigned producer'),concat_ws(' ',new.client_first_name,new.client_last_name),new.agent_id,new.id,new.policy_number,carrier_name,new.client_phone,new.posted_at)
 on conflict(source_key) do update set carrier=excluded.carrier,phone=excluded.phone,policy_number=excluded.policy_number,agent_id=excluded.agent_id,subject=excluded.subject,
 resolved_at=case when owner_priority_items.outcome='source_corrected' then null else owner_priority_items.resolved_at end,
 outcome=case when owner_priority_items.outcome='source_corrected' then null else owner_priority_items.outcome end;
 return new;
end $$;
revoke all on function galaxy_operations.flag_native_pos() from public,anon,authenticated;
create trigger owner_pos_submitted after insert or update of posted_at,status,carrier_id,duplicate_of_deal_id,agent_id,policy_number,client_phone on public.deals for each row execute function galaxy_operations.flag_native_pos();

-- Resolve evidence on read, including transcripts that arrive after the submission.
create function galaxy_operations.pos_transcript_refs(p_id uuid) returns table(source text,call_at timestamptz,transcript_id uuid)
language plpgsql stable security definer set search_path='' as $$
declare i public.owner_priority_items; digits text;
begin
 select * into strict i from public.owner_priority_items where id=p_id and kind='pos';
 digits:=right(regexp_replace(i.phone,'[^0-9]','','g'),10);
 return query
 with matched as (
 select r.id,r.call_started_at from public.readymode_dialer_calls r
 where r.agent_id=i.agent_id and (
 exists(select 1 from public.readymode_booking_packets p where p.call_id=r.id and nullif(trim(i.policy_number),'') in (trim(p.policy_number),trim(p.booked_policy_number)) and lower(trim(p.carrier))=lower(trim(i.carrier)))
 or (digits ~ '^[2-9][0-9]{2}[2-9][0-9]{6}$' and r.lead_phone10=digits and r.disposition='Completed Sale'
 and r.call_started_at between i.happened_at-interval '3 days' and i.happened_at+interval '1 hour'
 and not exists(select 1 from public.deals d where d.agent_id=i.agent_id and d.id is distinct from i.deal_id
 and right(regexp_replace(d.client_phone,'[^0-9]','','g'),10)=digits and d.duplicate_of_deal_id is null and d.posted_at between r.call_started_at-interval '1 hour' and r.call_started_at+interval '3 days')))
 )
 select 'ReadyMode'::text,m.call_started_at,t.id from matched m cross join lateral
 (select x.id from public.readymode_call_transcripts x where x.call_id=m.id and nullif(trim(x.raw_text),'') is not null order by x.transcribed_at desc limit 1) t
 union all
 select 'Client sale transcript'::text,t.created_at,t.id from public.deals d join public.producer_client_call_links l on l.client_id=d.pipeline_client_id and l.category='sale'
 join public.call_transcripts t on t.id=l.transcript_id where d.id=i.deal_id and t.agent_id=i.agent_id and nullif(trim(t.transcript),'') is not null
 and t.created_at between i.happened_at-interval '3 days' and i.happened_at+interval '1 day';
end $$;
revoke all on function galaxy_operations.pos_transcript_refs(uuid) from public,anon,authenticated;
create table galaxy_operations.owner_pos_evidence(
 item_id uuid not null references public.owner_priority_items(id),source text not null, call_at timestamptz,transcript_id uuid not null,
 primary key(item_id,source,transcript_id)
);
revoke all on galaxy_operations.owner_pos_evidence from public,anon,authenticated;
create function galaxy_operations.pull_pos_transcripts() returns void language plpgsql security definer set search_path='' as $$
declare i uuid; n integer;
begin
 for i in select id from public.owner_priority_items where kind='pos' and resolved_at is null
 and (evidence_checked_at is null or evidence_checked_at<now()-interval '10 minutes')
 order by evidence_checked_at nulls first limit 100 for update skip locked loop
   delete from galaxy_operations.owner_pos_evidence where item_id=i;
   insert into galaxy_operations.owner_pos_evidence select i,r.* from galaxy_operations.pos_transcript_refs(i) r;
   get diagnostics n=row_count;
   update public.owner_priority_items set transcript_count=n,evidence_checked_at=now() where id=i;
 end loop;
end $$;
revoke all on function galaxy_operations.pull_pos_transcripts() from public,anon,authenticated;
select cron.schedule('galaxy-owner-pos-transcripts','2-59/5 * * * *','select galaxy_operations.pull_pos_transcripts()');
create function public.owner_pos_transcripts(p_id uuid) returns table(source text,call_at timestamptz,transcript text)
language plpgsql stable security definer set search_path='' as $$
begin
 if not public.is_sam() then raise insufficient_privilege; end if;
 return query select r.source,r.call_at,coalesce(t.raw_text,c.transcript)
 from galaxy_operations.pos_transcript_refs(p_id) r
 left join public.readymode_call_transcripts t on r.source='ReadyMode' and r.transcript_id=t.id
 left join public.call_transcripts c on r.source='Client sale transcript' and r.transcript_id=c.id order by r.call_at desc;
end $$;
revoke all on function public.owner_pos_transcripts(uuid) from public,anon;
grant execute on function public.owner_pos_transcripts(uuid) to authenticated;

create table public.owner_sms_outbox(
 item_id uuid primary key references public.owner_priority_items(id), available_at timestamptz not null default now(),
 attempt uuid, provider_id text, last_error text
);
alter table public.owner_sms_outbox enable row level security;
revoke all on public.owner_sms_outbox from public,anon,authenticated;
grant all on public.owner_sms_outbox to service_role;
create function galaxy_operations.page_owner_priority() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.owner_sms_outbox(item_id) values(new.id) on conflict(item_id) do update set available_at=now(),attempt=null,provider_id=null,last_error=null;
 if current_setting('galaxy.pos_batch',true) in ('batch','notify') then
   perform set_config('galaxy.pos_batch','notify',true);
   return new;
 end if;
 insert into public.bot_alerts(source,event_type,severity,subject,body,channels,action_link)
 values('owner_priority','owner_priority_open','critical',
 case when new.kind='pos' then 'Non-Ethos deal requires POS review' else 'Recruit needs a personal follow-up' end,
 'Open the private Galaxy inbox to review and record your next action.',array['ntfy'],'https://galaxyfinancial.org/dashboard/priority');
 return new;
end $$;
revoke all on function galaxy_operations.page_owner_priority() from public,anon,authenticated;
create trigger page_owner_priority after insert on public.owner_priority_items for each row execute function galaxy_operations.page_owner_priority();

create function public.claim_owner_sms() returns table(item_id uuid,attempt uuid,kind text,phone text) language sql security definer set search_path='' as $$
 with pick as (select q.item_id from public.owner_sms_outbox q join public.owner_priority_items i on i.id=q.item_id
 where q.provider_id is null and i.resolved_at is null and q.available_at<=now() order by q.available_at limit 25 for update of q skip locked),
 claimed as (update public.owner_sms_outbox q set available_at=now()+interval '10 minutes',attempt=gen_random_uuid()
 from pick p where p.item_id=q.item_id returning q.item_id,q.attempt)
 select c.item_id,c.attempt,i.kind,(select p.phone from public.profiles p where p.user_id='71826bba-5577-4810-a226-1f6f2ad5288a' limit 1)
 from claimed c join public.owner_priority_items i on i.id=c.item_id
$$;
revoke all on function public.claim_owner_sms() from public,anon,authenticated;
grant execute on function public.claim_owner_sms() to service_role;
select cron.schedule('galaxy-owner-priority-sms','* * * * *',$job$select public.run_automation_job('owner-priority-sms','owner-priority-sms','{}') where exists(select 1 from public.owner_sms_outbox o join public.owner_priority_items i on i.id=o.item_id where o.available_at<=now() and o.provider_id is null and i.resolved_at is null)$job$);

create function galaxy_operations.flag_recruit_handoff() returns trigger language plpgsql security definer set search_path='' as $$
declare k text; contact text;
begin
 if new.direction <> 'inbound' or coalesce(new.raw_payload->>'owner_handoff','false') <> 'true' then return new; end if;
 k:=concat_ws(':','recruit',new.source,coalesce(nullif(lower(new.sender_handle),''),nullif(new.external_id,''),new.id::text));
 contact:=substring(new.body from '[(]?[2-9][0-9]{2}[)]?[ .-]*[2-9][0-9]{2}[ .-]*[0-9]{4}');
 insert into public.owner_priority_items(kind,source_key,subject,detail,phone,happened_at)
 values('recruit',k,coalesce(nullif(new.sender_name,''),new.sender_handle,'Recruit')||' · '||new.source,new.body,contact,new.created_at)
 on conflict(source_key) do update set detail=excluded.detail,phone=coalesce(excluded.phone,owner_priority_items.phone),updated_at=now(),
 resolved_at=null,outcome=null,note=null where owner_priority_items.detail is distinct from excluded.detail;
 return new;
end $$;
revoke all on function galaxy_operations.flag_recruit_handoff() from public,anon,authenticated;
create trigger flag_recruit_handoff after insert on public.inbox_messages for each row execute function galaxy_operations.flag_recruit_handoff();

create trigger repage_owner_priority after update of resolved_at on public.owner_priority_items
 for each row when (old.resolved_at is not null and new.resolved_at is null) execute function galaxy_operations.page_owner_priority();
