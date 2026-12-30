-- Finances, "Protect your money" (Sam, 2026-12-08: "some of the finance numbers don't make sense").
-- The tile counted only policies filed under the agent's own writing code, so an agent whose sales are written
-- under an upline's code read "Policies in force 0" beside a policy book showing 21 in force. It now counts the
-- same policies the policy book lists (agent_carrier_book): the agent's own code, plus every carrier policy
-- linked to a deal the agent posted. Nothing else in the function changes; the body is the live definition.
CREATE OR REPLACE FUNCTION public.galaxy_my_money_extras()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  ids uuid[];
  licensed boolean := false;
  ethos boolean := false;
  r jsonb;
begin
  if uid is null then raise exception 'sign in required' using errcode='42501'; end if;
  select array_agg(distinct x) into ids from (
    select a.id from public.agents a where a.user_id=uid
    union select coalesce(public.fn_canonical_agent_id(a.id),a.id) from public.agents a where a.user_id=uid
    union select m.agent_id from public.v_agent_canonical_map m
      where m.canonical_agent_id in (select coalesce(public.fn_canonical_agent_id(a.id),a.id) from public.agents a where a.user_id=uid)
  ) s(x);
  if ids is null then return jsonb_build_object('ok',false,'reason','no_agent_record'); end if;
  select bool_or(a.license_status::text='licensed') into licensed from public.agents a where a.id=any(ids);
  select exists(select 1 from public.contract_review_marks m where m.agent_id=any(ids) and m.carrier_key ilike '%ethos%')
      or exists(select 1 from public.carrier_book_policies p where p.agent_id=any(ids) and p.carrier ilike '%ethos%') into ethos;

  select jsonb_build_object(
    'ok',true,
    'licensed',coalesce(licensed,false),'ethos_contract',ethos,
    'referral_lane',not (coalesce(licensed,false) and ethos),
    'chargebacks',(select jsonb_build_object(
        'outstanding',coalesce(round(sum(c.amount) filter (where c.status='Outstanding'),2),0),
        'outstanding_count',count(*) filter (where c.status='Outstanding'),
        'covered',coalesce(round(sum(c.amount) filter (where c.status like 'paid_to:%'),2),0),
        'covered_count',count(*) filter (where c.status like 'paid_to:%'),
        'last_on',max(c.chargeback_on))
      from public.carrier_book_chargebacks c where c.agent_id=any(ids)),
    'at_risk',(select jsonb_build_object(
        'lapse_pending',count(*) filter (where w.status='Lapse Pending'),
        'exposure',coalesce(round(sum(w.est_clawback_exposure) filter (where w.status='Lapse Pending'),2),0))
      from public.v_chargeback_watch w where w.agent_id=any(ids)),
    'deals',(select jsonb_build_object(
        'pending',count(*) filter (where p.status_bucket='pending'),
        'at_risk',count(*) filter (where p.status_bucket='at_risk'),
        'active',count(*) filter (where p.status_bucket='active'),
        'lapsed',count(*) filter (where p.status_bucket='lapsed'),
        'pending_ap',coalesce(round(sum(p.annual_premium) filter (where p.status_bucket in ('pending','at_risk')),2),0))
      from public.carrier_book_policies p
     where p.agent_id=any(ids)
        or p.site_deal_id in (select d.id from public.deals d
                               where d.agent_id=any(ids) and lower(coalesce(d.status,'')) not in ('draft','duplicate'))),
    'referral',(select jsonb_build_object(
        'deals',count(*),
        'ap',coalesce(round(sum(t.annual_premium),2),0),
        'earned',count(*)*100,
        'potential_advance',coalesce(round(sum(t.annual_premium)*0.70*0.5,2),0),
        'ytd_deals',count(*) filter (where t.posted_date>=date_trunc('year',(now() at time zone 'America/Phoenix'))::date))
      from public.v_production_comp_truth t where t.agent_id=any(ids)
        and lower(coalesce(t.status,'')) not in ('lapsed','cancelled','charged_back','withdrawn','not_taken','declined'))
  ) into r;
  return r;
end $function$;
revoke all on function public.galaxy_my_money_extras() from public, anon;
grant execute on function public.galaxy_my_money_extras() to authenticated;
