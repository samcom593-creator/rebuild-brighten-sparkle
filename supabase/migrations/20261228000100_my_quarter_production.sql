-- OPDAY (2026-12-28): the agent's own quarter card.
--
-- Sam (2026-12-25): a card for the quarter that shows their AP production, which they can hide and
-- unhide. This is the number behind it: the signed-in agent's own posted annual premium for the
-- current calendar quarter (America/Phoenix), counted by the same function the team board uses
-- (galaxy_operations.team_policy_totals_for), so the card and the board can never disagree.
--
-- It takes no arguments on purpose: nobody can ask for another agent's number. Hide and unhide is
-- stored per person in user_dashboard_prefs.hidden_cards (own-row RLS, already live).

create or replace function public.galaxy_my_quarter()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_start date := date_trunc('quarter', (now() at time zone 'America/Phoenix'))::date;
  v_end date := (date_trunc('quarter', (now() at time zone 'America/Phoenix')) + interval '3 months')::date;
  v_ids uuid[];
  totals record;
begin
  if auth.uid() is null then
    raise exception 'Access denied' using errcode = '42501';
  end if;
  v_ids := array(
    select a.id from public.agents a where a.user_id = auth.uid()
    union
    select public.fn_canonical_agent_id(a.id) from public.agents a
     where a.user_id = auth.uid() and public.fn_canonical_agent_id(a.id) is not null
  );
  select * into totals from galaxy_operations.team_policy_totals_for(v_start, v_end, v_ids);
  return jsonb_build_object(
    'amount', coalesce(totals.posted_ap, 0),
    'deals', coalesce(totals.team_deals, 0),
    'start', v_start,
    'end', v_end,
    'has_agent', coalesce(array_length(v_ids, 1), 0) > 0);
end;
$$;

revoke all on function public.galaxy_my_quarter() from public, anon;
grant execute on function public.galaxy_my_quarter() to authenticated, service_role;
