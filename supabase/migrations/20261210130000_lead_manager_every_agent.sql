-- Sam 2026-12-10: "i should be able to search and add every agent ... in lead manager".
-- lead_assignable_agents can now list every agent (p_include_held), each held one with the reason it
-- cannot take a pack today; lead_agent_turn_on puts one back on so the pack can go to them.
-- Default calls (p_include_held = false) return exactly the old list in the old order.

drop function if exists public.lead_assignable_agents(text);

create function public.lead_assignable_agents(p_search text default null, p_include_held boolean default false)
returns table(user_id uuid, agent_id uuid, display_name text, subagency text, is_live boolean, held_reason text)
language sql
stable security definer
set search_path to 'public'
as $function$
  select * from (
    select distinct on (a.user_id)
      a.user_id, a.id as agent_id, a.display_name,
      public.fn_agent_subagency(a.id) as subagency,
      (a.onboarding_stage::text in ('live', 'in_field_training')
       or exists (select 1 from public.lead_bundle_grants g where g.user_id = a.user_id)) as is_live,
      case
        when galaxy_operations.lead_recipient_available(a.user_id) then null
        when a.status::text = 'terminated' then 'Terminated'
        when exists (select 1 from public.lead_agent_holds h
                     where h.user_id = a.user_id and h.lifted_at is null and h.departure_confirmed) then 'Marked as left'
        when a.status::text <> 'active' or coalesce(a.is_inactive, false) or coalesce(a.is_deactivated, false) then 'Inactive'
        when coalesce(a.canonical_agent_id, a.id) <> a.id then 'Merged profile'
        else 'Hiring record closed'
      end as held_reason
    from public.agents a
    where public.can_view_sold_calls()
      and a.user_id is not null
      and not public.fn_agent_is_roster_excluded(a.id)
      and (p_include_held or (
            galaxy_operations.lead_recipient_available(a.user_id)
            and a.status = 'active'
            and coalesce(a.is_deactivated, false) = false
            and coalesce(a.is_inactive, false) = false))
      and (nullif(btrim(p_search), '') is null
           or a.display_name ilike '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%')
    order by a.user_id, (a.canonical_agent_id is null) desc, a.created_at
  ) t
  order by (t.held_reason is not null), t.display_name
$function$;

revoke all on function public.lead_assignable_agents(text, boolean) from public, anon;
grant execute on function public.lead_assignable_agents(text, boolean) to authenticated, service_role;

-- Owner only: put an inactive, terminated or marked-as-left agent back on so Lead Manager can drop to them.
-- Same change as Activate on the roster (set_agent_active), plus it lifts a "left the team" lead hold.
create or replace function public.lead_agent_turn_on(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_agent public.agents%rowtype;
begin
  if not (public.can_view_sold_calls() and coalesce(public.has_role(auth.uid(), 'admin'::app_role), false)) then
    raise exception 'Only an owner can turn an agent back on.' using errcode = '42501';
  end if;
  select a.* into v_agent from public.agents a
   where a.user_id = p_user_id and coalesce(a.canonical_agent_id, a.id) = a.id
     and not public.fn_agent_is_roster_excluded(a.id)
   order by a.created_at
   limit 1
   for update;
  if v_agent.id is null then
    raise exception 'That agent has no main profile to turn on. Pick their main profile.' using errcode = '22023';
  end if;
  update public.agents a
     set status = 'active'::agent_status, is_inactive = false, is_deactivated = false, updated_at = now()
   where a.id = v_agent.id
     and (a.status::text <> 'active' or coalesce(a.is_inactive, false) or coalesce(a.is_deactivated, false));
  update public.lead_agent_holds h
     set lifted_at = now(), lifted_by = auth.uid()
   where h.user_id = p_user_id and h.lifted_at is null and h.departure_confirmed;
  if not galaxy_operations.lead_recipient_available(p_user_id) then
    raise exception '% is still held: their hiring record is closed.', v_agent.display_name using errcode = '22023';
  end if;
  return jsonb_build_object('agent', v_agent.display_name, 'was', v_agent.status::text, 'available', true);
end
$function$;

revoke all on function public.lead_agent_turn_on(uuid) from public, anon;
grant execute on function public.lead_agent_turn_on(uuid) to authenticated, service_role;
