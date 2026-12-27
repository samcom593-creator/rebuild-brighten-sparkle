-- My Money, "Chargeback balance". The tile summed carrier_book_chargebacks rows marked Outstanding. Those rows come
-- from the owner's own Ethos login, so they are the OWNER's debt on an agent's policy, not the agent's, and they were
-- never cleared once Ethos stopped listing them. Four agents saw a balance that was not theirs, and agents who do owe
-- Ethos saw the wrong figure or "Clear".
-- It now reads what Ethos says each agent owes (hierarchical_metrics, saved daily in ethos_live_production), matched
-- on the license number in the agent's own Ethos policies, with the date it was read. Null means Ethos gave no figure.
-- "covered" counts only charges taken from that agent's own pay (status paid_to:<their name>).
-- Nothing else in the function changes; the rest of the body is the live definition.
alter table public.ethos_live_production add column if not exists chargeback_at_agent numeric;
comment on column public.ethos_live_production.chargeback_at_agent is
  'Ethos OutstandingChargebackAtAgent: owed by the agent now. outstanding_chargeback is what originated with the agent and can include debt already moved to an upline.';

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
    'chargebacks',(
      with me as (
        select distinct regexp_replace(p.agent_npn,'[^0-9]','','g') as npn
          from public.carrier_book_policies p
         where p.carrier='Ethos' and p.agent_id=any(ids) and p.agent_npn ~ '[0-9]'
      ), sheet as (
        select e.agent_name, e.snapshot_on, coalesce(e.chargeback_at_agent,e.outstanding_chargeback) as owed,
               row_number() over (partition by e.npn order by e.snapshot_on desc) as n
          from public.ethos_live_production e join me on me.npn=e.npn
      ), debt as (
        select round(sum(owed),2) as owed, min(snapshot_on) as read_on from sheet where n=1
      ), mine as (
        select c.amount, c.chargeback_on from public.carrier_book_chargebacks c
         where c.carrier='Ethos' and c.source='comp_ledger'
           and c.status in (select 'paid_to:'||s.agent_name from sheet s)
      ), taken as (
        select coalesce(sum(amount),0) as total, count(*) as n, max(chargeback_on) as last_on from mine
      )
      select jsonb_build_object(
        'outstanding',debt.owed,
        'outstanding_count',case when debt.owed>0 then taken.n else 0 end,
        'read_on',debt.read_on,
        'covered',round(greatest(taken.total-coalesce(debt.owed,0),0),2),
        'covered_count',taken.n,
        'last_on',taken.last_on)
      from debt cross join taken),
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
