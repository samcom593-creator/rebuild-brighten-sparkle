-- Correct the source carrier for one previously posted policy. The carrier
-- book matches its number, insured name and annual premium. Policy status
-- and writing credit require their own evidence.
begin;
set local lock_timeout = '5s';

do $reconcile$
declare
  v_deal_id constant uuid := '8311ae37-f9b6-47ca-9373-b8160a28a1a6';
  v_deal public.deals%rowtype;
  v_old_carrier uuid;
  v_target_carrier uuid;
  v_actor uuid;
begin
  select * into v_deal from public.deals where id = v_deal_id for update;
  if not found then
    return;
  end if;

  select id into strict v_old_carrier from public.carriers where name = 'Combined';
  select id into strict v_target_carrier from public.carriers where name = 'Ethos';
  if v_deal.carrier_id = v_target_carrier then
    return;
  end if;

  if v_deal.carrier_id is distinct from v_old_carrier or v_deal.status is distinct from 'submitted'
    or (select count(*) from public.carrier_book_policies c
        where c.carrier = 'Ethos'
          and public.fn_carrier_pn_key(c.policy_number) = public.fn_carrier_pn_key(v_deal.policy_number)
          and regexp_replace(lower(c.client_name), '[^a-z0-9]', '', 'g') =
              regexp_replace(lower(concat(v_deal.client_first_name, v_deal.client_last_name)), '[^a-z0-9]', '', 'g')
          and abs(c.annual_premium - v_deal.annual_premium) < 0.01) <> 1 then
    raise exception 'Carrier label correction requires a unique exact carrier record';
  end if;

  v_actor := public.fn_recruit_sam_user_id();
  if v_actor is null then
    raise exception 'Missing authorized owner actor';
  end if;
  perform set_config('request.jwt.claim.sub', v_actor::text, true);
  if not public.apex_is_admin() then
    raise exception 'Carrier label correction requires an administrator';
  end if;

  update public.deals set carrier_id = v_target_carrier where id = v_deal_id;
  if not found then
    raise exception 'Carrier label correction did not update the target';
  end if;
  insert into public.audit_log(action, actor_role, actor_user_id, entity_type, entity_id, before_data, after_data)
  values ('carrier_label_corrected', 'admin', v_actor, 'deal', v_deal_id::text,
    jsonb_build_object('carrier_id', v_old_carrier),
    jsonb_build_object('carrier_id', v_target_carrier, 'evidence', 'Exact Ethos policy number, insured name and posted annual premium'));
end
$reconcile$;

commit;
