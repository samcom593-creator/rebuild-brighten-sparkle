-- A paid referral requires the recorded bonus payment. Policy status and projected overrides are not payment receipts.
begin;
set local lock_timeout='2s';
CREATE OR REPLACE FUNCTION public.galaxy_money_board(p_agent_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  v_today date := (now() at time zone 'America/Phoenix')::date;
  own_ids uuid[];
  ids uuid[];
  lane record;
  v_rows jsonb;
  v_people jsonb;
  v_recent jsonb;
  v_first date;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;

  select coalesce(array_agg(distinct coalesce(t.canonical_id, a.id)), '{}'::uuid[]) into own_ids
    from public.agents a left join public.mv_agent_truth t on t.agent_id = a.id
   where a.user_id = uid;

  if p_agent_id is null then
    ids := own_ids;
  else
    select array[coalesce((select t.canonical_id from public.mv_agent_truth t where t.agent_id = p_agent_id), p_agent_id)]
      into ids;
    if not (ids <@ own_ids) and not public.apex_can_read_agent(p_agent_id) then
      raise exception 'not allowed to read this agent' using errcode = '42501';
    end if;
  end if;
  if coalesce(array_length(ids, 1), 0) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'no_agent_record');
  end if;

  select max(l.name) as name, bool_or(l.licensed) as licensed, bool_or(l.ethos) as ethos,
         max(l.pct) as pct, max(l.provenance) filter (where l.pct is not null) as provenance,
         max(l.sheet_level) as sheet_level
    into lane
    from public.galaxy_money_lanes(ids) l;

  with e as materialized (
    select * from public.galaxy_money_ledger(ids)
  ), flips as materialized (
    select (d.posted_at at time zone 'America/Phoenix')::date as d, f.referrer_agent_id as seller,
           d.annual_premium as ap, c.name as carrier, d.client_first_name as client,
           f.bonus_usd, f.paid_out_at,
           case when f.paid_out_at is not null then 'paid'
                when galaxy_operations.flip_policy_status(d.id,f.writer_agent_id)='fell_off' then 'lost'
                else 'pending' end as state
    from public.pipeline_flip_referrals f join public.deals d on d.id=f.deal_id
    left join public.carriers c on c.id=d.carrier_id
    where f.referrer_agent_id=any(ids) and not (coalesce(lane.licensed,false) and coalesce(lane.ethos,false))
    union all
    -- Keep personally submitted legacy deals visible while awaiting a recorded referral payment.
    -- A carrier becoming active never establishes that the referring agent received a bonus.
    select x.d,x.seller,x.ap,x.carrier,x.client_name,100::numeric,null::timestamptz,
           case when x.lost then 'lost' else 'pending' end
      from e x join public.deals d on d.id::text=x.row_key
      join public.agents a on a.id=d.agent_id and a.user_id=d.submitted_by_user_id
      where x.kind='direct' and x.origin='apex_native' and x.seller=any(ids)
        and not (coalesce(lane.licensed,false) and coalesce(lane.ethos,false))
        and not exists (select from public.pipeline_flip_referrals f where f.deal_id=d.id)
  ), referral as (
    select x.d, case when x.paid_out_at is null then 'referral_pending' else 'referral' end as kind,
           x.seller,null::uuid as via,count(*)::int as n,sum(x.ap) as ap,x.bonus_usd as rate,sum(x.bonus_usd) as amount
      from flips x where x.state<>'lost' group by 1,2,3,x.bonus_usd
    union all
    -- What the same deals would have paid licensed with an Ethos contract: 70% comp, 6-month advance.
    select x.d, 'would_pay', x.seller, null::uuid, count(*)::int, sum(x.ap), 70::numeric, sum(x.ap) * 0.70 * 0.5
      from e x
     where x.kind = 'direct' and not x.lost
     group by 1, 3
  ), earned as (
    select x.d, x.kind, x.seller, x.via, count(*)::int as n, sum(x.ap) as ap, x.rate, sum(x.amount) as amount
      from e x
     group by x.d, x.kind, x.seller, x.via, x.rate
    union all
    select least(x.lost_on, v_today), 'cb_' || x.kind, x.seller, x.via, count(*)::int, sum(x.ap), x.rate, sum(x.clawback)
      from e x
     where x.lost and x.kind in ('direct', 'override')
     group by least(x.lost_on, v_today), x.kind, x.seller, x.via, x.rate
  ), picked as materialized (
    select * from referral where not (coalesce(lane.licensed, false) and coalesce(lane.ethos, false))
    union all
    select * from earned where coalesce(lane.licensed, false) and coalesce(lane.ethos, false)
  ), recent as (
    select * from (
      select to_char(x.d,'YYYY-MM-DD') as d,x.kind,x.seller,x.via,x.client_name as client,x.carrier,
             round(x.ap,2) as ap,x.rate,round(x.amount,2) as amount,
             case when x.lost then 'lost' when exists (
               select from public.commission_ledger l join public.deals d on d.id=l.deal_id
               join public.agents a on a.id=d.agent_id and a.user_id=d.submitted_by_user_id
               where x.kind='direct' and x.origin='apex_native' and d.id::text=x.row_key
                 and not exists (select from public.deal_comp_splits s where s.deal_id=d.id and s.used_partner_portal)
                 and a.user_id=uid and l.agent_id=a.id and coalesce(d.contract_writer_agent_id,a.id)=a.id
                 and d.carrier_id is not null and galaxy_operations.verified_carrier_contract(a.id,d.carrier_id)
                 and l.status='paid' and l.actual_paid_date<=current_date and l.amount>0
             ) then 'paid' else 'pending' end as state
        from e x where coalesce(lane.licensed,false) and coalesce(lane.ethos,false)
          and x.kind in ('direct','override')
      union all
      select to_char(f.d,'YYYY-MM-DD'),'direct'::text,f.seller,null::uuid,f.client,f.carrier,
             round(f.ap,2),f.bonus_usd,f.bonus_usd,f.state from flips f
    ) lines order by lines.d desc,lines.amount desc limit 60
  ), needed as (
    select p.seller as id from picked p where p.seller is not null
    union select p.via from picked p where p.via is not null
    union select r.seller from recent r where r.seller is not null
    union select r.via from recent r where r.via is not null
  ), names as (
    select coalesce(t.canonical_id, a.id) as canon, max(coalesce(pr.full_name, a.display_name)) as name
      from public.agents a
      left join public.mv_agent_truth t on t.agent_id = a.id
      left join public.profiles pr on pr.id = a.user_id
     where coalesce(t.canonical_id, a.id) in (select n.id from needed n)
     group by 1
  )
  select (select coalesce(jsonb_agg(jsonb_build_array(to_char(p.d, 'YYYY-MM-DD'), p.kind, p.seller, p.via, p.n,
                                                     round(p.ap, 2), p.rate, round(p.amount, 2))
                                    order by p.d, p.kind), '[]'::jsonb) from picked p),
         (select min(p.d) from picked p),
         (select coalesce(jsonb_object_agg(n.canon::text, n.name), '{}'::jsonb) from names n),
         (select coalesce(jsonb_agg(to_jsonb(r) order by r.d desc, r.amount desc), '[]'::jsonb) from recent r)
    into v_rows, v_first, v_people, v_recent;

  return jsonb_build_object(
    'ok', true,
    'as_of', to_char(v_today, 'YYYY-MM-DD'),
    'first_day', to_char(v_first, 'YYYY-MM-DD'),
    'viewing_other', p_agent_id is not null and not (ids <@ own_ids),
    'agent', jsonb_build_object(
      'id', ids[1], 'name', lane.name,
      'pct', lane.pct, 'pct_used', coalesce(lane.pct, 60), 'provenance', coalesce(lane.provenance, 'unknown'),
      'ethos_level', public.fn_ethos_level_for_pct(coalesce(lane.pct, 60)),
      'sheet_level', lane.sheet_level,
      'licensed', coalesce(lane.licensed, false), 'ethos_contract', coalesce(lane.ethos, false),
      'referral_lane', not (coalesce(lane.licensed, false) and coalesce(lane.ethos, false)),
      'downline', (select count(*)::int from public.mv_hierarchy_hops h where h.root = any(ids) and h.member <> h.root))
      -- The advance length goes to the owner's screens only. Agents are never sent it.
      || case when public.apex_is_admin()
              then jsonb_build_object('advance_months', galaxy_operations.advance_months(ids[1])) else '{}'::jsonb end,
    -- Owner's screens only: later months already due on policies with no carrier status either way.
    'unbacked', case when public.apex_is_admin() then galaxy_operations.money_unbacked(ids) else null end,
    'rows', v_rows,
    'people', v_people,
    'recent', v_recent
  );
end;
$function$;
commit;
