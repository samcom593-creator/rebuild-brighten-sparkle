-- A client file exposes other ways to contact the lead. The same assigned, logged
-- reveal that unlocks the phone must precede personal contact details and source policy history.
begin;
set local lock_timeout='2s';
create or replace function galaxy_operations.lead_contact_opened(p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select from public.my_lead_phone_grant(p_item) g
    join public.lead_phone_reveals r on r.grant_id=g.grant_id and r.phone10=g.phone10
    where r.item_id=p_item and r.actor=auth.uid())
$$;
revoke all on function galaxy_operations.lead_contact_opened(uuid) from public,anon,authenticated;

do $migration$
declare body text; edit record;
begin
  body:=pg_get_functiondef('public.my_lead_bundles()'::regprocedure);
  if strpos(body,'opened.item_id is null')=0 then
    for edit in select * from (values
      ('public.mask_lead_phone_text(r.first_name), public.mask_lead_phone_text(r.last_name)',
        $sql$case when opened.item_id is not null then public.mask_lead_phone_text(r.first_name)
             else split_part(btrim(public.mask_lead_phone_text(r.first_name)),' ',1) end,
           case when opened.item_id is not null then public.mask_lead_phone_text(r.last_name)
             else left(nullif(btrim(public.mask_lead_phone_text(r.last_name)),''),1)||'.' end$sql$),
      ('public.mask_lead_phone_text(r.email)','case when opened.item_id is not null then public.mask_lead_phone_text(r.email) end'),
      ($sql$'has_phone', coalesce(r.phone10$sql$,$sql$'contact_locked', opened.item_id is null, 'has_phone', coalesce(r.phone10$sql$),
      ('from public.my_lead_bundles_raw() r',$sql$from public.my_lead_bundles_raw() r
       left join (select distinct e.item_id,e.phone10 from public.lead_phone_reveals e
         join public.lead_bundle_grants g on g.id=e.grant_id and g.user_id=e.actor and g.revoked_at is null
         where e.actor=(select auth.uid())) opened on opened.item_id=r.item_id and opened.phone10=r.phone10$sql$)
    ) e(anchor,replacement) loop
      if length(body)-length(replace(body,edit.anchor,''))<>length(edit.anchor) then raise exception 'Unexpected lead list contract'; end if;
      body:=replace(body,edit.anchor,edit.replacement);
    end loop;
    execute body;
  end if;

  body:=pg_get_functiondef('public.my_lead_detail(uuid)'::regprocedure);
  if strpos(body,'galaxy_operations.lead_contact_opened(p_item)')=0 then
    if strpos(body,'select public.my_lead_detail_raw(p_item) as payload')=0 then raise exception 'Unexpected lead detail reader'; end if;
    execute replace(body,'select public.my_lead_detail_raw(p_item) as payload',
      $sql$select case when galaxy_operations.lead_contact_opened(p_item) then public.my_lead_detail_raw(p_item)
        else '{"detail":{}}'::jsonb end as payload$sql$);
  end if;
  body:=pg_get_functiondef('public.my_lead_source_history(uuid)'::regprocedure);
  if strpos(body,'galaxy_operations.lead_contact_opened(p_item)')=0 then
    if strpos(body,'jsonb_array_elements(public.my_lead_source_history_raw(p_item))')=0 then raise exception 'Unexpected lead history reader'; end if;
    execute replace(body,'jsonb_array_elements(public.my_lead_source_history_raw(p_item))',
      $sql$jsonb_array_elements(case when galaxy_operations.lead_contact_opened(p_item) then public.my_lead_source_history_raw(p_item) else '[]'::jsonb end)$sql$);
  end if;
  body:=pg_get_functiondef('public.lead_item_add_recording(uuid,text,jsonb)'::regprocedure);
  if strpos(body,'The recording belongs to another uploader.')=0 then
    if strpos(body,'insert into public.lead_item_recordings')=0 or strpos(body,'coalesce(excluded.summary, public.lead_item_recordings.summary);')=0
      then raise exception 'Unexpected lead recording receipt'; end if;
    body:=replace(body,'insert into public.lead_item_recordings',$sql$
      if not exists(select from storage.objects o where o.bucket_id='call-recordings' and o.name=v_path and o.owner_id=auth.uid()::text)
        then raise exception 'The recording must belong to the signed-in uploader.' using errcode='42501'; end if;
      insert into public.lead_item_recordings$sql$);
    execute replace(body,'coalesce(excluded.summary, public.lead_item_recordings.summary);',
      $sql$coalesce(excluded.summary, public.lead_item_recordings.summary) where public.lead_item_recordings.user_id=excluded.user_id;
      if not found then raise exception 'The recording belongs to another uploader.' using errcode='42501'; end if;$sql$);
  end if;
end $migration$;
commit;
