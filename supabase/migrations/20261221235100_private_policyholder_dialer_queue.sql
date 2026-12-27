-- POS is a deliberate owner worklist, never a shared predictive hopper.
set local lock_timeout='3s';
-- 2026-12-26: the constraint is already in place in production. Swap it only where 'policyholder' is still
-- missing, so a replay takes no lock on the table agents dial from.
do $guard$
begin
  if not exists (select 1 from pg_constraint where conname = 'dialer_call_first_kind_check'
      and conrelid = 'public.dialer_call_first'::regclass and pg_get_constraintdef(oid) like '%policyholder%') then
    alter table public.dialer_call_first drop constraint if exists dialer_call_first_kind_check;
    alter table public.dialer_call_first add constraint dialer_call_first_kind_check check(kind in ('callback','warm','policyholder'));
  end if;
end $guard$;

create or replace function galaxy_operations.private_pos_seat()
returns boolean language sql stable security definer set search_path='' as $$
  select coalesce(auth.uid() in ('71826bba-5577-4810-a226-1f6f2ad5288a'::uuid,'811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid)
    and public.is_owner() and public.is_active_agent_login()
    and not public.fn_user_login_blocked(auth.uid()) and not public.fn_user_is_suspended(auth.uid())
    and exists(select 1 from public.dialer_agent_logins l where l.user_id=auth.uid() and l.active and l.dialer_user='samtest'),false)
$$;
revoke all on function galaxy_operations.private_pos_seat() from public, anon, authenticated;

-- No phone is displayed to another agent, a closed calling window, a sold
-- client, a newly assigned lead, or a newly suppressed number. Normal callback
-- and warm rows are unchanged. The older call screen shows reason as-is.
create or replace function public.galaxy_my_call_first()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare login text; v_private boolean; result jsonb;
begin
  select l.dialer_user into login from public.dialer_agent_logins l where l.user_id=auth.uid() and l.active limit 1;
  v_private := galaxy_operations.private_pos_seat();
  if not v_private then
    select coalesce(jsonb_agg(jsonb_build_object('id',q.id::text,'kind',q.kind,'phone10',q.phone10,
      'first_name',q.first_name,'state',q.state,'reason',q.reason,'due_at',q.due_at)
      order by q.kind='warm',q.due_at),'[]'::jsonb) into result
    from (select f.* from public.dialer_call_first f where f.dialer_user=login and f.done_at is null
      and f.due_at<=now() and f.kind in ('callback','warm') order by f.kind='warm',f.due_at limit 8) q;
  else
    with eligible as materialized (
      select distinct c.lead_id,c.phone10
      from public.dialer_call_first f
      join public.mat_lead_pool c on c.source='marketing' and c.phone10=f.phone10 and c.lead_id::text=f.lead_id
      where f.dialer_user=login and f.kind='policyholder' and f.done_at is null
        and c.flags @> '{"pos_inventory":true}' and galaxy_operations.pos_has_policy_leverage(c.flags)
        and not coalesce(c.dnc,false)
        and not c.flags @> '{"true_dnc":true}' and not c.flags @> '{"current_client":true}'
        and not c.flags @> '{"import_review_required":true}'
        and not exists(select 1 from public.lead_contact_dnc d where d.phone10 in (c.phone10,c.flags->>'replaced_phone10'))
        and not exists(select 1 from public.lead_resale_ledger r where r.phone10=c.phone10)
        and not exists(select 1 from public.lead_bundle_items i where i.phone10=c.phone10 and i.removed_at is null)
        and exists(select 1 from galaxy_operations.lead_pool_hold_snapshot h where h.refreshed_at > now()-interval '15 minutes')
        and not exists(select 1 from galaxy_operations.lead_pool_held_phones h where h.phone10 in(c.phone10,c.flags->>'replaced_phone10'))
    ), picked as (
      select f.* from public.dialer_call_first f
      where f.dialer_user=login and f.done_at is null and f.due_at<=now()
      and (f.kind in ('callback','warm') or (f.kind='policyholder' and exists(
        select 1 from eligible e where e.phone10=f.phone10 and e.lead_id::text=f.lead_id)
        and exists(select 1 from public.lead_calling_window(f.state,f.phone10) w where w.callable)))
      order by case f.kind when 'callback' then 0 when 'policyholder' then 1 else 2 end, f.due_at,f.id limit 8
    )
    select coalesce(jsonb_agg(jsonb_build_object('id',q.id::text,'kind',q.kind,'phone10',q.phone10,
      'first_name',q.first_name,'state',q.state,'reason',q.reason,'due_at',q.due_at)
      order by case q.kind when 'callback' then 0 when 'policyholder' then 1 else 2 end,q.due_at,q.id),'[]'::jsonb)
      into result from picked q;
  end if;
  return coalesce(result,'[]'::jsonb);
end $$;
revoke all on function public.galaxy_my_call_first() from public, anon;
grant execute on function public.galaxy_my_call_first() to authenticated;

create or replace function public.galaxy_call_first_done(p_id bigint)
returns boolean language sql volatile security definer set search_path='' as $$
 with done as (
   update public.dialer_call_first f set done_at=now(),done_how='dialed'
   where f.id=p_id and f.done_at is null
   and f.dialer_user=(select l.dialer_user from public.dialer_agent_logins l where l.user_id=auth.uid() and l.active limit 1)
   and (f.kind<>'policyholder' or galaxy_operations.private_pos_seat())
   returning 1
 ) select exists(select 1 from done)
$$;
revoke all on function public.galaxy_call_first_done(bigint) from public,anon;
grant execute on function public.galaxy_call_first_done(bigint) to authenticated;

-- Only exact matching private queue rows may enrich an owner manual call.
do $$
declare d text; old text := $a$    where s.list_id='6001' and 'POL'=any(s.types_by_owner) and public.lead_has_policy_info(cl)$a$;
begin
 d:=pg_get_functiondef('galaxy_operations.dialer_assigned_policy_context(text)'::regprocedure);
 if strpos(d,'private_pos_seat()')=0 then
   if strpos(d,old)=0 then raise exception 'policy card context changed'; end if;
   execute replace(d,old,old||$a$
    union
    select cl.id,cl.policy_carrier,cl.policy_product,cl.policy_monthly_premium,cl.policy_annual_premium,
      cl.policy_face_amount,cl.policy_date,cl.policy_number,cl.original_agent
    from seat s join public.dialer_call_first f on f.dialer_user='samtest' and f.kind='policyholder' and f.phone10=p_phone
    join public.client_leads cl on cl.id::text=f.lead_id
    where galaxy_operations.private_pos_seat() and public.lead_has_policy_info(cl)$a$);
 end if;
end $$;

-- Reusable service-only fill for data that arrives later. No overwrites of
-- attempts and no duplicate phone across carriers. A source amount is not an
-- inferred premium or coverage figure.
create or replace function galaxy_operations.refresh_private_policyholder_queue()
returns integer language sql volatile security definer set search_path='' as $$
 with candidates as materialized (
   select distinct on (c.phone10) c.lead_id,c.phone10,c.first_name,c.state,c.flags
   from public.v_lead_pool_candidate_base c
   where c.source='marketing' and c.flags @> '{"pos_inventory":true}'
     and galaxy_operations.pos_has_policy_leverage(c.flags)
     and c.phone10 ~ '^[2-9][0-9]{9}$' and c.state ~ '^[A-Z]{2}$'
     and not(c.true_dnc or c.current_client or c.needs_review or c.already_sold or c.in_bundle)
   order by c.phone10,(c.flags->>'policy_face_amount' is not null) desc,c.lead_id
 ), added as (
   insert into public.dialer_call_first(dialer_user,kind,lead_id,phone10,first_name,state,reason)
   select 'samtest','policyholder',c.lead_id::text,c.phone10,c.first_name,c.state,
     concat_ws(' · ','Policyholder',c.flags->>'policy_carrier',
        case when c.flags->>'policy_monthly_premium' is not null then '$'||(c.flags->>'policy_monthly_premium')||'/mo' end,
        case when c.flags->>'policy_face_amount' is not null then '$'||(c.flags->>'policy_face_amount')||' face' else 'Face unknown' end)
   from candidates c where not exists(select 1 from public.dialer_call_first f
      where f.dialer_user='samtest' and f.kind='policyholder' and f.phone10=c.phone10)
   on conflict do nothing returning 1
 ) select count(*)::integer from added
$$;
revoke all on function galaxy_operations.refresh_private_policyholder_queue() from public,anon,authenticated;
grant execute on function galaxy_operations.refresh_private_policyholder_queue() to service_role;
