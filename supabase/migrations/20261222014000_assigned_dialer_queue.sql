-- A private queue in the caller's browser uses the existing reveal/result gates.
-- No caller gets bulk phone numbers or permission to insert into a shared campaign.
create table if not exists galaxy_operations.assigned_dialer_receipts (
 call_log_id bigint primary key,
 item_id uuid not null,
 user_id uuid not null,
 recorded_at timestamptz not null default now()
);
alter table galaxy_operations.assigned_dialer_receipts enable row level security;
revoke all on galaxy_operations.assigned_dialer_receipts from public,anon,authenticated;

create or replace function public.galaxy_assigned_dial_prepare(p_item uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_user uuid:=auth.uid(); v_phone text; result jsonb;
begin
 if v_user is null or not public.galaxy_leads_admitted() or not public.is_active_agent_login() or public.fn_user_login_blocked(v_user) or public.fn_user_is_suspended(v_user)
 or not exists (select from public.dialer_agent_logins l where l.user_id=v_user and l.active)
 then raise exception 'Your dialer seat is not enabled.' using errcode='42501'; end if;
 select i.phone10 into v_phone from public.lead_bundle_items i
 join public.lead_bundles b on b.id=i.bundle_id and b.archived_at is null
 join public.lead_bundle_grants g on g.bundle_id=b.id and g.user_id=v_user and g.revoked_at is null
 where i.id=p_item and i.removed_at is null and i.status in ('new','no_answer','callback','appointment')
 and (i.callback_at is null or i.callback_at<=now());
 if v_phone is null then raise exception 'Lead is no longer callable or assigned.' using errcode='42501'; end if;
 if not coalesce((public.galaxy_my_dialer_dial_check(v_phone)->>'ok')::boolean,false)
 then raise exception 'Calling is unavailable for this number.' using errcode='23514'; end if;
 -- Retain the contact reveal, calling window, current-client hold, suspension,
 -- import review and required prior-disposition checks.
 result:=public.my_lead_reveal_phone(p_item);
 if not exists(select from public.lead_bundle_items where id=p_item and removed_at is null and status in ('new','no_answer','callback','appointment') and (callback_at is null or callback_at<=now())) then raise exception 'This lead is no longer callable.' using errcode='42501'; end if;
 if result->>'phone' is distinct from v_phone then raise exception 'The assigned number changed. Refresh your leads.' using errcode='23514'; end if;
 return result;
end $$;

create or replace function public.galaxy_assigned_dial_finish(
 p_item uuid,p_revealed_at timestamptz,p_lead_id text,p_outcome text,p_callback_at timestamptz,p_note text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_user uuid:=auth.uid(); v_phone text; v_login text; v_log bigint; v_status text; result jsonb;
begin
 select case p_outcome when 'SALE' then 'sold' when 'CALLBK' then 'callback'
 when 'NI' then 'not_interested' when 'DNC' then 'do_not_call' when 'DC' then 'bad_number'
 when 'N' then 'no_answer' when 'A' then 'no_answer' when 'DAIR' then 'no_answer' end into v_status;
 if v_user is null or v_status is null or p_lead_id is null or p_revealed_at is null then
   raise exception 'No verified result.' using errcode='22023';
 end if;
 select l.dialer_user into v_login from public.dialer_agent_logins l where l.user_id=v_user and l.active;
 if v_login is null then raise exception 'Dialer seat is unavailable.' using errcode='42501'; end if;
 select i.phone10 into v_phone from public.lead_bundle_items i
 join public.lead_bundles b on b.id=i.bundle_id and b.archived_at is null
 join public.lead_bundle_grants g on g.bundle_id=b.id and g.user_id=v_user and g.revoked_at is null
 join public.lead_phone_reveals r on r.item_id=i.id and r.grant_id=g.id and r.actor=v_user and r.phone10=i.phone10
 where i.id=p_item and i.removed_at is null and r.revealed_at=p_revealed_at
 and not exists(select from public.agent_access_suspensions s where s.user_id=v_user and s.lifted_at is null)
 limit 1;
 if v_phone is null then raise exception 'Lead assignment changed.' using errcode='42501'; end if;
 -- A requested disposition is not evidence of a completed call. Wait for the
 -- vendor's own log, on this seat, same lead and phone, after the audited reveal.
 select l.id into v_log from public.dialer_call_log l
 where l.dialer_user=v_login and l.lead_id=p_lead_id and l.created_at>=p_revealed_at
 and l.created_at<=now() and public.consumer_phone10(l.phone)=v_phone and l.status=p_outcome
 order by l.created_at,l.id limit 1;
 if v_log is null then return jsonb_build_object('ok',false,'waiting',true); end if;
 perform pg_advisory_xact_lock(v_log);
 if exists(select from galaxy_operations.assigned_dialer_receipts r where r.call_log_id=v_log) then
   return jsonb_build_object('ok',exists(select from galaxy_operations.assigned_dialer_receipts r
      where r.call_log_id=v_log and r.item_id=p_item and r.user_id=v_user));
 end if;
 if v_status='callback' then
   result:=public.my_lead_schedule_outcome(p_item,v_status,p_callback_at,left(p_note,500),null);
 else
   result:=public.lead_bundle_item_log(p_item,v_status,left(p_note,500),null);
 end if;
 if not coalesce((result->>'ok')::boolean,false) then raise exception 'Result not confirmed.'; end if;
 insert into galaxy_operations.assigned_dialer_receipts(call_log_id,item_id,user_id) values(v_log,p_item,v_user);
 return jsonb_build_object('ok',true);
end $$;

revoke all on function public.galaxy_assigned_dial_prepare(uuid),public.galaxy_assigned_dial_finish(uuid,timestamptz,text,text,timestamptz,text) from public,anon;
grant execute on function public.galaxy_assigned_dial_prepare(uuid),public.galaxy_assigned_dial_finish(uuid,timestamptz,text,text,timestamptz,text) to authenticated;
