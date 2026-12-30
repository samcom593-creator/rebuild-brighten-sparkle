-- Every read of v_production_canonical costs about 230ms, and it sits under the dashboards, the
-- leaderboard and the momentum card. About 90ms of that is v_agentlink_book_scoped, which the
-- production view rebuilds 5 times; each rebuild called fn_agent_is_roster_excluded once per book row
-- (1,384 calls, ~29ms). Ask once for the distinct agents in the book instead (~9ms). Same rows: on prod
-- the old and new filters return the same 1,300 deals with the same hash, 8 of them with no agent.
--
-- The view is security_invoker and signed-in users cannot read mv_agent_truth, so a plain join would
-- break for them. fn_roster_excluded_among answers only for the ids it is given, the same answer
-- fn_agent_is_roster_excluded already gives anyone one id at a time, so nothing new is disclosed.
create or replace function public.fn_roster_excluded_among(p_agent_ids uuid[])
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select u.id
  from (select distinct id from unnest(p_agent_ids) as id where id is not null) u
  left join public.mv_agent_truth t on t.agent_id = u.id
  where coalesce(t.roster_excluded, public.fn_agent_is_roster_excluded_live(u.id));
$$;

revoke all on function public.fn_roster_excluded_among(uuid[]) from public, anon;
grant execute on function public.fn_roster_excluded_among(uuid[]) to authenticated, service_role;

-- Same columns in the same order; deals with no agent stay in, as before (nobody excludes a null id).
create or replace view public.v_agentlink_book_scoped
with (security_invoker = true)
as
select distinct on (b.agent_name, (lower(btrim(coalesce(b.client_name, ''::text)))), b.annual_premium, b.effective_date, (coalesce(b.carrier, ''::text)))
  b.deal_key,
  b.agent_name,
  b.agent_id,
  b.client_name,
  b.carrier,
  b.product,
  b.policy_number,
  b.status,
  b.is_dead,
  b.monthly_premium,
  b.annual_premium,
  b.effective_date,
  b.posted_date,
  b.source,
  b.imported_at,
  b.user_id,
  b.carrier_id,
  b.pipeline_client_id,
  b.face_amount,
  b.client_first_name,
  b.client_last_name,
  b.policy_expiration_date
from public.agentlink_book b
where b.agent_id is null
   or b.agent_id not in (
        select x.id
        from public.fn_roster_excluded_among(array(select distinct a.agent_id from public.agentlink_book a where a.agent_id is not null)) as x(id))
order by b.agent_name, (lower(btrim(coalesce(b.client_name, ''::text)))), b.annual_premium, b.effective_date, (coalesce(b.carrier, ''::text)), b.posted_date desc, b.deal_key;
