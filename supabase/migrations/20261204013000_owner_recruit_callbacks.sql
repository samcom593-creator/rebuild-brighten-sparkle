begin;
set local lock_timeout='2s';
-- Attach callback evidence to the existing owner-only inbox and phone outbox.
alter table public.owner_priority_items
  add column callback_source text check (callback_source in ('Application','Instagram','TikTok','YouTube','Snapchat')),
  add column callback_url text,
  add column callback_application_id uuid references public.applications(id) on delete set null,
  add column callback_verified boolean not null default false,
  add column callback_appointment_at timestamptz;

create function galaxy_operations.keep_callback_until_called() returns trigger
language plpgsql set search_path='' as $$
begin
  if old.callback_source is not null then
    if old.outcome='called' and new.resolved_at is null then
      new.resolved_at:=old.resolved_at; new.outcome:=old.outcome; new.note:=old.note;
    elsif old.resolved_at is null and new.resolved_at is not null and new.outcome is distinct from 'called' and new.outcome is distinct from 'source_corrected' then
      raise exception 'Record the call to clear this licensed callback.';
    end if;
  end if;
  return new;
end $$;
create trigger keep_licensed_callback before update on public.owner_priority_items
  for each row when(old.callback_source is not null) execute function galaxy_operations.keep_callback_until_called();

create function public.record_owner_recruit_call(p_id uuid) returns timestamptz
language plpgsql security definer set search_path='' as $$
declare task public.owner_priority_items%rowtype;
begin
  if not public.is_sam() then raise insufficient_privilege; end if;
  select * into strict task from public.owner_priority_items where id=p_id and callback_source is not null for update;
  if task.resolved_at is not null then
    if task.outcome='called' then return task.resolved_at; end if;
    raise exception 'This callback is no longer active.';
  end if;
  if task.callback_application_id is not null then perform public.record_apex_licensed_disposition('application',task.callback_application_id,'called'); end if;
  update public.owner_priority_items set resolved_at=clock_timestamp(),outcome='called',note='Owner recorded the callback.',updated_at=now()
    where id=task.id returning resolved_at into task.resolved_at;
  return task.resolved_at;
end $$;
revoke all on function public.record_owner_recruit_call(uuid) from public,anon;
grant execute on function public.record_owner_recruit_call(uuid) to authenticated;

create function public.sync_owner_recruit_callbacks(p_checked_at timestamptz,p_rows jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare n integer; x record; target text; last_checked timestamptz; keep_keys text[] := array[]::text[];
begin
  if p_checked_at is null or p_checked_at>clock_timestamp()+interval '1 minute' or p_rows is null or jsonb_typeof(p_rows)<>'array' then raise exception 'Invalid callback snapshot'; end if;
  perform pg_advisory_xact_lock(hashtext('owner_recruit_callbacks_sync'));
  select nullif(value,'')::timestamptz into last_checked from public.system_settings where key='owner_recruit_callback_checked_at';
  if last_checked>=p_checked_at then return false; end if;
  -- The installed priority trigger queues SMS by item. Batch its private phone push into a single notification.
  perform set_config('galaxy.pos_batch','batch',true);
  for x in select * from jsonb_to_recordset(p_rows) as v(source_key text,person text,source text,source_url text,phone text,registry_verified boolean,reported_at timestamptz,appointment_at timestamptz,application_id uuid,called_at timestamptz) loop
    if x.source_key is null or (x.source='Application' and x.source_key is distinct from 'application:'||x.application_id::text)
      or (x.source<>'Application' and x.source_key !~ '^(licensed-social:|recruit:)')
      or exists(select 1 from public.owner_priority_items i where i.source_key=x.source_key and i.kind<>'recruit') then
      raise exception 'Invalid recruiting callback identity';
    end if;
    target:=x.source_key;
    if x.application_id is not null or x.phone is not null then
      select i.source_key into target from public.owner_priority_items i where i.kind='recruit' and (i.source_key=x.source_key or i.callback_application_id=x.application_id or (x.phone is not null and right(regexp_replace(i.phone,'[^0-9]','','g'),10)=right(regexp_replace(x.phone,'[^0-9]','','g'),10)))
        order by (i.outcome='called') desc nulls last,(i.source_key=x.source_key) desc,i.happened_at,i.id limit 1;
      target:=coalesce(target,x.source_key);
    end if;
    keep_keys:=array_append(keep_keys,target);
    -- A call already recorded upstream needs no fresh notification or new open review.
    if x.called_at is not null and not exists(select from public.owner_priority_items i where i.source_key=target) then continue;end if;
    insert into public.owner_priority_items as i(kind,source_key,subject,phone,happened_at,callback_source,callback_url,callback_application_id,callback_verified,callback_appointment_at)
    values('recruit',target,x.person,x.phone,coalesce(x.reported_at,p_checked_at),x.source,x.source_url,x.application_id,x.registry_verified,x.appointment_at)
    on conflict(source_key) do update set subject=excluded.subject,phone=coalesce(excluded.phone,i.phone),callback_source=excluded.callback_source,
      callback_url=excluded.callback_url,callback_application_id=excluded.callback_application_id,callback_verified=excluded.callback_verified,callback_appointment_at=excluded.callback_appointment_at,
      resolved_at=case when x.called_at is not null then coalesce(i.resolved_at,x.called_at) when i.outcome in ('source_corrected','review_completed','follow_up_assigned','contacted') then null else i.resolved_at end,
      outcome=case when x.called_at is not null then 'called' when i.outcome in ('source_corrected','review_completed','follow_up_assigned','contacted') then null else i.outcome end,updated_at=now()
    where (i.subject,i.phone,i.callback_source,i.callback_url,i.callback_application_id,i.callback_verified,i.callback_appointment_at) is distinct from
      (excluded.subject,coalesce(excluded.phone,i.phone),excluded.callback_source,excluded.callback_url,excluded.callback_application_id,excluded.callback_verified,excluded.callback_appointment_at)
      or (x.called_at is not null and i.resolved_at is null) or i.outcome='source_corrected';
  end loop;
  update public.owner_priority_items i set resolved_at=now(),outcome='source_corrected',note='Recruiting eligibility changed.',updated_at=now()
    where i.callback_source is not null and i.resolved_at is null and i.source_key <> all(keep_keys);
  if current_setting('galaxy.pos_batch',true)='notify' then
    -- The Studio can confirm an iMessage during this window. The existing SMS sender picks up any unconfirmed delivery.
    update public.owner_sms_outbox q set available_at=now()+interval '5 minutes'
      from public.owner_priority_items i where i.id=q.item_id and i.callback_source is not null and i.resolved_at is null
      and q.provider_id is null and q.attempt is null and q.available_at=now();
    select count(*) into n from public.owner_priority_items where callback_source is not null and resolved_at is null;
    insert into public.bot_alerts(source,event_type,severity,subject,body,channels,action_link)
    values('owner_priority','owner_priority_open','critical','Licensed recruit callbacks',n||' licensed recruits are waiting on your private dashboard.',array['ntfy'],'https://galaxyfinancial.org/dashboard/priority');
  end if;
  perform set_config('galaxy.pos_batch','',true);
  insert into public.system_settings(key,value,updated_at) values('owner_recruit_callback_checked_at',p_checked_at::text,now()) on conflict(key) do update set value=excluded.value,updated_at=excluded.updated_at;
  return true;
end $$;
revoke all on function public.sync_owner_recruit_callbacks(timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.sync_owner_recruit_callbacks(timestamptz,jsonb) to service_role;
commit;
