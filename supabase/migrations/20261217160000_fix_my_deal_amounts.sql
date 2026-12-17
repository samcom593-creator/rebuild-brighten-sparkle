-- Sam 2026-12-17: let the agent who posted a deal fix a mistyped amount (a $20,000 face amount was
-- also typed as the monthly premium, so one policy counted as $240,000 for the year).
-- The premium is copied to two other places when a deal posts (daily_production.aop and
-- culture_events.annual_premium), so the fix moves all three together and keeps the old numbers on record.
-- Only the amounts change: status, source and posted_at stay, so nothing is announced again.
create or replace function public.fix_my_deal_amounts(
  p_deal_id uuid, p_payment numeric, p_face numeric, p_expected_version integer
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_user uuid := auth.uid();
  v_deal public.deals;
  v_admin boolean := public.apex_is_admin();
  v_factor numeric;
  v_paid numeric;
  v_alp numeric;
  v_role text;
  v_correlation uuid := gen_random_uuid();
  v_before jsonb;
  v_after jsonb;
begin
  if v_user is null or public.fn_user_login_blocked(v_user) or public.fn_user_is_suspended(v_user) then
    raise exception 'Sign in to fix a deal.' using errcode = '42501';
  end if;
  select * into v_deal from public.deals where id = p_deal_id for update;
  if not found or (not v_admin and not exists (
    select 1 from public.agents a where a.id = v_deal.agent_id and a.user_id = v_user)) then
    raise exception 'You can only fix a deal you posted.' using errcode = '42501';
  end if;
  if coalesce(v_deal.source, '') <> 'apex_native' or v_deal.duplicate_of_deal_id is not null
     or (not v_admin and v_deal.status <> 'submitted') then
    raise exception 'This deal cannot be changed here. Ask Sam to fix it.' using errcode = '22023';
  end if;
  if not v_admin and (lower(coalesce(v_deal.policy_status_standard, '')) = 'active'
     or exists (select 1 from public.commission_ledger c where c.deal_id = v_deal.id)) then
    raise exception 'The carrier already confirmed this policy. Ask Sam to fix it.' using errcode = '22023';
  end if;
  if v_deal.version is distinct from p_expected_version then
    raise exception 'This deal changed since you opened it. Close it and try again.' using errcode = '40001';
  end if;
  v_factor := case v_deal.premium_mode when 'annual' then 1 when 'semiannual' then 2 when 'quarterly' then 4 when 'monthly' then 12 end;
  if v_factor is null then
    raise exception 'This payment type has to be fixed by Sam.' using errcode = '22023';
  end if;
  if p_payment is null or p_payment <= 0 or p_payment > 1000000000 or round(p_payment, 2) <> p_payment then
    raise exception 'Enter the premium in dollars and cents.' using errcode = '22023';
  end if;
  if p_face is null or p_face <= 0 or p_face > 1000000000 then
    raise exception 'Enter the face amount.' using errcode = '22023';
  end if;
  v_paid := round(p_payment * v_factor, 2);
  if round(v_paid / 12, 2) >= p_face then
    raise exception 'The monthly premium is as big as the face amount. Check both numbers.' using errcode = '22023';
  end if;
  -- Commissionable premium follows the paid premium in the proportion the deal was posted with.
  v_alp := case when coalesce(v_deal.annualized_paid_premium, 0) > 0 and v_deal.annualized_commissionable_premium is not null
    then round(v_paid * v_deal.annualized_commissionable_premium / v_deal.annualized_paid_premium, 2) else v_paid end;
  if v_deal.modal_premium is not distinct from p_payment and v_deal.face_amount is not distinct from p_face
     and v_deal.annual_premium is not distinct from v_paid then
    raise exception 'Those are the numbers already on this deal.' using errcode = '22023';
  end if;
  v_before := jsonb_build_object('payment', v_deal.modal_premium, 'monthly_premium', v_deal.monthly_premium,
    'annual_premium', v_deal.annual_premium, 'face_amount', v_deal.face_amount, 'version', v_deal.version);
  v_after := jsonb_build_object('payment', p_payment, 'monthly_premium', round(v_paid / 12, 2),
    'annual_premium', v_paid, 'face_amount', p_face, 'version', v_deal.version + 1, 'correlation_id', v_correlation);

  update public.deals set modal_premium = p_payment, monthly_premium = round(v_paid / 12, 2), annual_premium = v_paid,
    annualized_paid_premium = v_paid, annualized_commissionable_premium = v_alp, face_amount = p_face,
    version = v_deal.version + 1
  where id = v_deal.id;

  -- The same day deals_rollup_to_daily_production chose when the deal posted (the database clock is UTC).
  if v_paid is distinct from v_deal.annual_premium then
    update public.daily_production set aop = greatest(0, aop + v_paid - coalesce(v_deal.annual_premium, 0))
    where agent_id = v_deal.agent_id
      and production_date = least(v_deal.effective_date, (v_deal.posted_at at time zone 'UTC')::date);
    update public.culture_events set annual_premium = v_paid where deal_id = v_deal.id;
  end if;

  select string_agg(r.role::text, ',' order by r.role::text) into v_role from public.user_roles r where r.user_id = v_user;
  insert into public.deal_status_history(deal_id, from_status, to_status, reason, actor_id, actor_role, correlation_id, deal_version)
  values (v_deal.id, v_deal.status, v_deal.status,
    format('Amounts fixed: premium %s to %s, face amount %s to %s', v_deal.modal_premium, p_payment, v_deal.face_amount, p_face),
    v_user, v_role, v_correlation, v_deal.version + 1);
  insert into public.audit_log(action, actor_role, actor_user_id, before_data, after_data, entity_id, entity_type, request_id)
  values ('deal.amounts_fixed', v_role, v_user, v_before, v_after, v_deal.id::text, 'deal', v_correlation::text);
  return jsonb_build_object('ok', true, 'dealId', v_deal.id, 'monthlyPremium', round(v_paid / 12, 2), 'annualPremium', v_paid,
    'faceAmount', p_face, 'version', v_deal.version + 1);
end;
$function$;
revoke all on function public.fix_my_deal_amounts(uuid, numeric, numeric, integer) from public, anon;
grant execute on function public.fix_my_deal_amounts(uuid, numeric, numeric, integer) to authenticated;

-- Stop the same typo at posting time. A deal posts as a draft and is promoted to apex_native in the same
-- transaction, so this runs on that promotion and on any later change to the amounts, not on other edits.
create or replace function public.guard_deal_premium_vs_face() returns trigger
language plpgsql set search_path = ''
as $function$
begin
  if tg_op = 'UPDATE' and new.source is not distinct from old.source
     and new.monthly_premium is not distinct from old.monthly_premium
     and new.face_amount is not distinct from old.face_amount then
    return new;
  end if;
  if new.monthly_premium >= new.face_amount then
    raise exception 'The monthly premium is as big as the face amount. Check both numbers.' using errcode = '22023';
  end if;
  return new;
end;
$function$;
revoke all on function public.guard_deal_premium_vs_face() from public, anon, authenticated;
drop trigger if exists guard_deal_premium_vs_face on public.deals;
create trigger guard_deal_premium_vs_face before insert or update of source, monthly_premium, face_amount on public.deals
for each row when (new.source = 'apex_native' and new.premium_mode is distinct from 'single_pay')
execute function public.guard_deal_premium_vs_face();

-- A day that already counted toward the streak must not announce the 7-day streak again when its total changes.
drop trigger if exists trg_streak_7day_discord on public.daily_production;
create trigger trg_streak_7day_discord after insert on public.daily_production
for each row execute function public.trg_fn_streak_7day_discord();
drop trigger if exists trg_streak_7day_discord_first_ap on public.daily_production;
create trigger trg_streak_7day_discord_first_ap after update on public.daily_production
for each row when (coalesce(old.aop, 0) <= 0 and new.aop > 0)
execute function public.trg_fn_streak_7day_discord();
