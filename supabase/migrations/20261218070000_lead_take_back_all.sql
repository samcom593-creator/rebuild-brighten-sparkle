-- Take back all untouched leads, every agent, one tap (Sam 2026-12-07, PL-LEAD-DISCIPLINE-001 part 2).
--
-- On 2026-12-18 six people held 1,931 leads they had never touched, 1,145 of them with one agent.
-- The 48-hour auto-reclaim never fires for them because they still log a little work, and Lead Manager
-- only had a per-agent Take back. This runs that same per-agent take-back (lead_pull_back) for everyone
-- in one transaction, so the rules stay identical: untouched leads go back to the pool, worked leads,
-- callbacks and sold leads stay with the agent, and a pack shared with someone who worked it is only
-- revoked from the person who did not.
--
-- Two passes: a shared pack becomes one person's own only after the other person's access is revoked,
-- and the first pass may reach that person before the revoke. The second pass takes those leads.
--
-- Sam only (is_sam: his account with a live session). Aisha keeps her per-agent Take back, but a
-- reset across the whole floor, her own leads included, is the owner's call.
-- Sam's own leads are left alone. Automatic leads are paused only when he asks (p_pause), because the
-- point of a floor reset is a clean 25 from the hourly top-up, not a floor with nobody getting leads.
-- One summary row per run in lead_bundle_events records how many each agent had and how many came back.

create or replace function public.lead_pull_back_all(p_pause boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_me uuid := auth.uid();
  v_before jsonb;
  v_taken jsonb := '{}'::jsonb;
  v_shared jsonb := '{}'::jsonb;
  v_res jsonb;
  v_rows jsonb;
  v_total int;
  v_user uuid;
  v_pass int;
begin
  if not public.is_sam() then
    raise exception 'Only Sam can take back every agent''s leads at once.' using errcode = '42501';
  end if;
  -- a double tap waits for the first run instead of racing it
  perform pg_advisory_xact_lock(hashtext('public.lead_pull_back_all'));

  -- untouched = the Lead Manager holder board's count: status new, in a live pack, on a live grant
  select coalesce(jsonb_object_agg(x.user_id::text, x.untouched), '{}'::jsonb) into v_before
    from (select g.user_id, count(i.id)::int as untouched
            from public.lead_bundle_grants g
            join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
            join public.lead_bundle_items i on i.bundle_id = b.id and i.removed_at is null and i.status = 'new'
           where g.revoked_at is null and g.user_id is distinct from v_me
           group by g.user_id) x;

  for v_pass in 1..2 loop
    for v_user in
      select g.user_id
        from public.lead_bundle_grants g
        join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
        join public.lead_bundle_items i on i.bundle_id = b.id and i.removed_at is null and i.status = 'new'
       where g.revoked_at is null and g.user_id is distinct from v_me
         and v_before ? g.user_id::text
       group by g.user_id
       order by count(i.id) desc, g.user_id
    loop
      v_res := public.lead_pull_back(v_user, p_pause);
      v_taken := v_taken || jsonb_build_object(v_user::text,
        coalesce((v_taken->>v_user::text)::int, 0) + coalesce((v_res->>'pulled')::int, 0));
      v_shared := v_shared || jsonb_build_object(v_user::text,
        coalesce((v_shared->>v_user::text)::int, 0) + coalesce((v_res->>'shared_packs_revoked')::int, 0));
    end loop;
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', k.key::uuid,
           'name', coalesce((select a.display_name from public.agents a where a.user_id = k.key::uuid
                              order by (a.canonical_agent_id is null) desc, a.created_at limit 1), 'Agent'),
           'untouched_before', (k.value)::int,
           'taken', coalesce((v_taken->>k.key)::int, 0),
           'shared_packs_revoked', coalesce((v_shared->>k.key)::int, 0))
         order by (k.value)::int desc, k.key), '[]'::jsonb),
         coalesce(sum(coalesce((v_taken->>k.key)::int, 0)), 0)::int
    into v_rows, v_total
    from jsonb_each_text(v_before) k;

  if jsonb_array_length(v_rows) > 0 then
    insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
    values (null, null, v_me, 'pulled_back_all',
            jsonb_build_object('taken', v_total, 'agents', v_rows, 'paused', p_pause));
  end if;

  return jsonb_build_object('taken', v_total, 'agents', v_rows, 'paused', p_pause);
end $$;

revoke all on function public.lead_pull_back_all(boolean) from public, anon;
grant execute on function public.lead_pull_back_all(boolean) to authenticated, service_role;
