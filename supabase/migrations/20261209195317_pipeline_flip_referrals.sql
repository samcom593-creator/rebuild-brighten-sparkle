-- Flips. Sam 2026-12-09: an agent without a contract (licensed or not) shares
-- a client from the Pipeline with a licensed agent who holds the client's state
-- ("who has California?"). The licensed agent writes the deal. The referrer's
-- portal shows the deal, its carrier status and a flat $100 referral bonus,
-- owed once the policy is issued and paid. The writer keeps the full commission.
--
-- 1. pipeline_selling_agents() also returns each agent's states, so the Share
--    picker can answer "who has California". States = the licence record, the
--    states the agent texted back, and the owner's usual Lead Manager states.
-- 2. A deal posted by a share recipient whose client matches the shared client
--    (date of birth plus name or phone) is linked to the sharer as a flip.
-- 3. my_flip_referrals() lists the caller's flips (owner: all) with the same
--    issued-and-paid rule as the IP production strip (carrier record lists the
--    policy in force). owner_mark_flip_paid() records the bonus payout.
begin;
set local lock_timeout = '2s';

drop function if exists public.pipeline_selling_agents();
create function public.pipeline_selling_agents() returns table(agent_id uuid, name text, agent_code text, states text[])
language sql stable security definer set search_path='' as $$
  with posted as materialized (
    select distinct coalesce(m.canonical_agent_id,p.agent_id) as agent_id
    from public.v_production_canonical p left join public.v_agent_canonical_map m on m.agent_id=p.agent_id
    where p.posted_date between (now() at time zone 'America/Phoenix')::date-29 and (now() at time zone 'America/Phoenix')::date
      and p.origin is distinct from 'external_daily_gap'
  )
  select a.id, r.display_name, r.agent_code,
    coalesce((select array_agg(distinct s.st order by s.st) from (
        select upper(btrim(x)) as st from unnest(a.license_states) x
        union all select upper(btrim(x)) from public.agent_state_replies sr cross join unnest(sr.states) x where sr.agent_id=a.id
        union all select upper(btrim(x)) from galaxy_operations.lead_drop_prefs lp cross join unnest(lp.states) x where lp.user_id=a.user_id
      ) s where s.st ~ '^[A-Z]{2}$'), '{}'::text[])
  from public.v_apex_roster r
  join posted p on p.agent_id=r.id join public.agents a on a.id=r.id
  where (exists(select public.pipeline_my_writer_ids()) or (select public.is_sam()))
    and a.user_id is not null and a.user_id<>(select auth.uid())
    and a.status::text='active' and r.license_status::text='licensed'
    and not public.fn_agent_is_suspended(a.id) and not public.fn_user_login_blocked(a.user_id)
    and not public.fn_user_is_suspended(a.user_id)
  order by r.display_name,a.id
$$;
revoke all on function public.pipeline_selling_agents() from public,anon;
grant execute on function public.pipeline_selling_agents() to authenticated;

create table if not exists public.pipeline_flip_referrals (
  deal_id uuid primary key references public.deals(id) on delete cascade,
  client_id uuid references public.agentlink_clients(id) on delete set null,
  referrer_agent_id uuid not null references public.agents(id),
  writer_agent_id uuid not null references public.agents(id),
  bonus_usd numeric(10,2) not null default 100,
  matched_on text not null,
  linked_at timestamptz not null default now(),
  paid_out_at timestamptz,
  paid_out_by uuid
);
create index if not exists pipeline_flip_referrals_referrer on public.pipeline_flip_referrals(referrer_agent_id);
create index if not exists pipeline_flip_referrals_writer on public.pipeline_flip_referrals(writer_agent_id);
alter table public.pipeline_flip_referrals enable row level security;
revoke all on public.pipeline_flip_referrals from public,anon,authenticated;

-- Link one posted deal to the share it came from. Silent when nothing matches.
create or replace function galaxy_operations.link_flip_referral(p_deal uuid) returns void
language plpgsql security definer set search_path='' as $$
declare d record; hit record;
begin
  select x.id, coalesce(a.canonical_agent_id,a.id) as writer, x.client_dob,
    public.deal_coverage_name(x.client_first_name,x.client_last_name) as nm,
    public.deal_coverage_phone(x.client_phone) as ph
    into d
  from public.deals x join public.agents a on a.id=x.agent_id
  where x.id=p_deal and x.posted_at is not null and x.source::text='apex_native'
    and x.duplicate_of_deal_id is null and lower(coalesce(x.status,'')) not in ('draft','duplicate');
  if not found or d.client_dob is null then return; end if;

  select s.client_id, coalesce(o.canonical_agent_id,o.id) as referrer,
    concat_ws(', ','date of birth',case when m.nm then 'name' end,case when m.ph then 'phone' end) as matched
    into hit
  from public.pipeline_deal_shares s
  join public.agents r on r.id=s.recipient_agent_id
  join public.agentlink_clients c on c.id=s.client_id
  join public.agents o on o.id=c.agent_id
  cross join lateral (select
      coalesce(d.nm,'')<>'' and public.deal_coverage_name(c.first_name,c.last_name)=d.nm as nm,
      length(coalesce(d.ph,''))>=10 and public.deal_coverage_phone(c.phone)=d.ph as ph) m
  where s.revoked_at is null and coalesce(r.canonical_agent_id,r.id)=d.writer
    and coalesce(o.canonical_agent_id,o.id)<>d.writer
    and c.date_of_birth=d.client_dob and (m.nm or m.ph)
  order by (m.nm and m.ph) desc, s.updated_at desc
  limit 1;
  if not found then return; end if;

  insert into public.pipeline_flip_referrals(deal_id,client_id,referrer_agent_id,writer_agent_id,matched_on)
  values (p_deal,hit.client_id,hit.referrer,d.writer,hit.matched)
  on conflict (deal_id) do nothing;
end $$;
revoke all on function galaxy_operations.link_flip_referral(uuid) from public,anon,authenticated;

-- Posting must never fail because of the flip link.
create or replace function galaxy_operations.flip_referral_on_deal() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.posted_at is not null then
    begin
      perform galaxy_operations.link_flip_referral(new.id);
    exception when others then
      raise warning 'flip referral link skipped for deal %: %', new.id, sqlerrm;
    end;
  end if;
  return null;
end $$;
drop trigger if exists link_flip_referral on public.deals;
create trigger link_flip_referral after insert or update of posted_at, client_dob, client_phone, client_first_name, client_last_name
  on public.deals for each row execute function galaxy_operations.flip_referral_on_deal();

-- A share made after the licensed agent already posted still links (30 days back).
create or replace function galaxy_operations.flip_referral_on_share() returns trigger
language plpgsql security definer set search_path='' as $$
declare deal uuid;
begin
  if new.revoked_at is null then
    begin
      for deal in
        select x.id from public.deals x
        join public.agents a on a.id=x.agent_id
        join public.agents r on r.id=new.recipient_agent_id
        join public.agentlink_clients c on c.id=new.client_id
        where coalesce(a.canonical_agent_id,a.id)=coalesce(r.canonical_agent_id,r.id)
          and x.client_dob=c.date_of_birth and x.posted_at > now()-interval '30 days'
      loop
        perform galaxy_operations.link_flip_referral(deal);
      end loop;
    exception when others then
      raise warning 'flip referral share link skipped for client %: %', new.client_id, sqlerrm;
    end;
  end if;
  return null;
end $$;
drop trigger if exists link_flip_referral_share on public.pipeline_deal_shares;
create trigger link_flip_referral_share after insert or update of revoked_at, recipient_agent_id
  on public.pipeline_deal_shares for each row execute function galaxy_operations.flip_referral_on_share();

revoke all on function galaxy_operations.flip_referral_on_deal(), galaxy_operations.flip_referral_on_share() from public,anon,authenticated;

-- Carrier status for one flip, same buckets as public.agent_ip_production.
create or replace function galaxy_operations.flip_policy_status(p_deal uuid, p_writer uuid) returns text
language sql stable security definer set search_path='' as $$
  select coalesce((
    select case
      when c.state='no_feed' then 'unreadable'
      when c.reason='too_new' then 'pending'
      when c.state not in ('on_file','other_code') then 'not_on_record'
      when coalesce(c.bucket,b.status_bucket) in ('active','claim') then 'issued_paid'
      when coalesce(c.bucket,b.status_bucket) in ('pending','started','quote') then 'pending'
      when coalesce(c.bucket,b.status_bucket)='at_risk' then 'at_risk'
      when coalesce(c.bucket,b.status_bucket) in ('not_taken','declined','lapsed','abandoned') then 'fell_off'
      else 'unclear' end
    from public.carrier_coverage_rows(400, p_writer) c
    left join lateral (
      select p.status_bucket from public.carrier_book_policies p
      where p.policy_number=c.carrier_number order by p.last_seen_on desc nulls last limit 1
    ) b on c.state in ('on_file','other_code')
    where c.deal_id=p_deal
    limit 1), 'not_on_record')
$$;
revoke all on function galaxy_operations.flip_policy_status(uuid,uuid) from public,anon,authenticated;

create or replace function public.my_flip_referrals()
returns table(deal_id uuid, role text, client text, referrer_name text, writer_name text, carrier text,
  posted_on date, policy_status text, bonus_usd numeric, bonus_state text, paid_out_at timestamptz)
language sql stable security definer set search_path='' as $$
  with me as (
    select coalesce(a.canonical_agent_id,a.id) as id from public.agents a where a.id in (select public.pipeline_my_writer_ids())
  ), mine as (
    select f.*,
      case when f.referrer_agent_id in (select id from me) then 'referrer'
           when f.writer_agent_id in (select id from me) then 'writer' else 'owner' end as role
    from public.pipeline_flip_referrals f
    where (select public.is_sam())
       or f.referrer_agent_id in (select id from me) or f.writer_agent_id in (select id from me)
  )
  select m.deal_id, m.role,
    nullif(btrim(coalesce(d.client_first_name,'')||' '||left(coalesce(d.client_last_name,''),1)),''),
    ra.display_name, wa.display_name, ca.name,
    (d.posted_at at time zone 'America/Phoenix')::date,
    st.s, m.bonus_usd,
    case when m.paid_out_at is not null then 'paid'
         when st.s='issued_paid' then 'owed'
         when st.s='fell_off' then 'none'
         else 'waiting' end,
    m.paid_out_at
  from mine m
  join public.deals d on d.id=m.deal_id
  join public.agents ra on ra.id=m.referrer_agent_id
  join public.agents wa on wa.id=m.writer_agent_id
  left join public.carriers ca on ca.id=d.carrier_id
  cross join lateral (select galaxy_operations.flip_policy_status(m.deal_id, m.writer_agent_id) as s) st
  order by d.posted_at desc
$$;
revoke all on function public.my_flip_referrals() from public,anon;
grant execute on function public.my_flip_referrals() to authenticated;

create or replace function public.owner_mark_flip_paid(p_deal_id uuid, p_paid boolean default true) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not coalesce(public.is_sam(),false) then raise insufficient_privilege; end if;
  update public.pipeline_flip_referrals
     set paid_out_at = case when p_paid then coalesce(paid_out_at, now()) end,
         paid_out_by = case when p_paid then coalesce(paid_out_by, auth.uid()) end
   where deal_id=p_deal_id;
  if not found then raise exception 'No flip on that deal.'; end if;
end $$;
revoke all on function public.owner_mark_flip_paid(uuid,boolean) from public,anon;
grant execute on function public.owner_mark_flip_paid(uuid,boolean) to authenticated;

-- Link deals already posted against live shares.
do $$
declare deal uuid;
begin
  for deal in
    select x.id from public.deals x
    join public.agents a on a.id=x.agent_id
    where x.posted_at > now()-interval '60 days'
      and exists (select 1 from public.pipeline_deal_shares s join public.agents r on r.id=s.recipient_agent_id
                  where s.revoked_at is null and coalesce(r.canonical_agent_id,r.id)=coalesce(a.canonical_agent_id,a.id))
  loop
    perform galaxy_operations.link_flip_referral(deal);
  end loop;
end $$;

commit;
