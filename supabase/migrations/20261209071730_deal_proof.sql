-- Proof that a posted deal is real. Sam, 2026-12-09: "The goal is to make sure there's no fake deals. Agents putting
-- deals in because they want to look like they're selling, want to fake numbers ... Users are under different
-- carriers that no one goes and checks their own numbers."
-- The carrier's own record is the only proof. Short of that, a real conversation with the client on our dialer is
-- evidence. A client who is one of our leads is a trace, not proof: a name from a pack can be typed into a post.
-- Built on the carrier records tracker (carrier_coverage_rows) and the lead check (deal_lead_origin); it changes neither.

create or replace function galaxy_operations.deal_proof_rows(p_days integer default 30)
returns table (
  deal_id uuid, agent_id uuid, agent_name text, client text, carrier text, policy_number text, posted_on date,
  annual_premium numeric, proof text, why text, written_under text, lead_origin text, talk_seconds integer
)
language sql stable security definer set search_path = '' as $$
  select r.deal_id, r.agent_id, r.agent_name, r.client, r.carrier, r.policy_number, r.posted_on, r.annual_premium,
         case when r.state in ('on_file', 'other_code') then 'carrier'
              -- the carrier lists the same premium, week and first name under another number or code
              when r.reason in ('number_mistyped', 'match_other_code') then 'carrier'
              when r.reason = 'too_new' then 'waiting'
              when coalesce(t.talk_seconds, 0) >= 600 then 'call'
              else 'none' end as proof,
         case when r.state in ('on_file', 'other_code') or r.reason in ('number_mistyped', 'match_other_code')
              then null else r.reason end as why,
         r.written_under,
         coalesce(o.origin, 'unknown') as lead_origin,
         coalesce(t.talk_seconds, 0)::int as talk_seconds
    from public.carrier_coverage_rows(p_days, null) r
    join public.deals d on d.id = r.deal_id
    left join galaxy_operations.deal_lead_origin o on o.deal_id = r.deal_id
    left join lateral (
      select max(c.duration_seconds) as talk_seconds
        from public.readymode_dialer_calls c
       where c.lead_phone10 = nullif(right(regexp_replace(coalesce(d.client_phone, ''), '\D', '', 'g'), 10), '')
         and c.call_started_at between coalesce(d.posted_at, d.created_at) - interval '14 days'
                                   and coalesce(d.posted_at, d.created_at) + interval '2 days'
    ) t on true
   where d.duplicate_of_deal_id is null;
$$;

-- The owner's view: how much of what each agent posted is proven, and every deal that is not.
create or replace function public.owner_deal_proof(p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_days integer := greatest(7, least(coalesce(p_days, 30), 180));
  v jsonb;
begin
  if v_uid is null or not public.has_role(v_uid, 'admin'::public.app_role) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  with r as materialized (select * from galaxy_operations.deal_proof_rows(v_days)),
  per_agent as (
    select r.agent_id, max(r.agent_name) as name, count(*)::int as deals,
           count(*) filter (where r.proof = 'carrier')::int as on_record,
           count(*) filter (where r.proof = 'call')::int as talked,
           count(*) filter (where r.proof = 'none')::int as no_proof,
           count(*) filter (where r.proof = 'waiting')::int as waiting,
           coalesce(sum(r.annual_premium) filter (where r.proof = 'none'), 0) as no_proof_ap,
           coalesce(sum(r.annual_premium), 0) as posted_ap
      from r group by r.agent_id
  )
  select jsonb_build_object(
    'days', v_days,
    'totals', (select jsonb_build_object(
        'deals', count(*), 'on_record', count(*) filter (where r.proof = 'carrier'),
        'talked', count(*) filter (where r.proof = 'call'), 'no_proof', count(*) filter (where r.proof = 'none'),
        'waiting', count(*) filter (where r.proof = 'waiting'),
        'no_proof_ap', coalesce(sum(r.annual_premium) filter (where r.proof = 'none'), 0),
        'posted_ap', coalesce(sum(r.annual_premium), 0)) from r),
    'agents', coalesce((select jsonb_agg(to_jsonb(a) order by a.no_proof_ap desc, a.no_proof desc, a.deals desc, a.name)
                          from per_agent a), '[]'::jsonb),
    'deals', coalesce((select jsonb_agg(jsonb_build_object(
        'deal_id', r.deal_id, 'agent_id', r.agent_id, 'client', r.client, 'carrier', r.carrier,
        'policy_number', r.policy_number, 'posted_on', r.posted_on, 'annual_premium', r.annual_premium,
        'proof', r.proof, 'why', r.why, 'lead_origin', r.lead_origin, 'talk_seconds', r.talk_seconds)
        order by r.posted_on desc, r.annual_premium desc nulls last)
      from r where r.proof in ('none', 'call')), '[]'::jsonb)
  ) into v;
  return v;
end $$;

revoke all on function galaxy_operations.deal_proof_rows(integer) from public, anon, authenticated;
grant execute on function galaxy_operations.deal_proof_rows(integer) to service_role;
revoke all on function public.owner_deal_proof(integer) from public, anon;
grant execute on function public.owner_deal_proof(integer) to authenticated, service_role;
