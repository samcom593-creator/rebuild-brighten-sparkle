-- Owner pause on an agent's leads (Sam, 2026-12-08): "when I go to drops I can easily pause their leads so they
-- can't see the leads ... if they're not sitting there [on camera] I don't even want them to have leads."
-- One row = that person's leads are hidden from them. Nothing is taken back or moved: resume restores everything.
-- Enforced in four places so it holds for an already-open tab too: the lead gate (My Leads unmounts, table RLS
-- through galaxy_leads_admitted), the lead list, and the phone reveal. Automatic drops stop while paused.
-- Idempotent: safe to run on a database where it was already applied by hand.

create table if not exists galaxy_operations.lead_view_pauses (
  user_id uuid primary key,
  paused_at timestamptz not null default now(),
  paused_by uuid,
  made_hold boolean not null default false
);
alter table galaxy_operations.lead_view_pauses enable row level security;
revoke all on galaxy_operations.lead_view_pauses from public, anon, authenticated;

create or replace function galaxy_operations.lead_view_paused(p_user uuid)
returns boolean language sql stable security definer set search_path to '' as $fn$
  select p_user is not null and exists (select 1 from galaxy_operations.lead_view_pauses v where v.user_id = p_user);
$fn$;
revoke all on function galaxy_operations.lead_view_paused(uuid) from public, anon, authenticated;

create or replace function public.lead_view_pause_set(p_user uuid, p_on boolean)
returns jsonb language plpgsql security definer set search_path to 'public' as $fn$
declare v_made boolean := false; v_rows integer := 0;
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can pause an agent''s leads.' using errcode = '42501';
  end if;
  if p_user is null then raise exception 'Pick an agent.' using errcode = '22023'; end if;
  if p_on then
    if not exists (select 1 from galaxy_operations.lead_view_pauses v where v.user_id = p_user) then
      -- no new automatic leads while they cannot see any; remembered so resume lifts only this hold
      insert into public.lead_agent_holds (user_id, held_by, reason) values (p_user, auth.uid(), 'Leads paused by owner')
      on conflict (user_id) where lifted_at is null do nothing;
      get diagnostics v_rows = row_count;
      insert into galaxy_operations.lead_view_pauses (user_id, paused_by, made_hold) values (p_user, auth.uid(), v_rows > 0)
      on conflict (user_id) do nothing;
    end if;
  else
    delete from galaxy_operations.lead_view_pauses v where v.user_id = p_user returning v.made_hold into v_made;
    if coalesce(v_made, false) then
      update public.lead_agent_holds set lifted_at = now(), lifted_by = auth.uid()
       where user_id = p_user and lifted_at is null and reason = 'Leads paused by owner';
    end if;
  end if;
  return jsonb_build_object('view_paused', p_on);
end $fn$;
revoke all on function public.lead_view_pause_set(uuid, boolean) from public, anon;
grant execute on function public.lead_view_pause_set(uuid, boolean) to authenticated, service_role;

-- The gate: a paused person is not allowed, and the page is told why.
do $do$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'galaxy_lead_access';
  if d is null then raise exception 'galaxy_lead_access is missing'; end if;
  if position('lead_view_paused' in d) = 0 then
    d := replace(d, E'  course_needed boolean := true;\nbegin', E'  course_needed boolean := true;\n  paused boolean := false;\nbegin');
    d := replace(d, E'    assigned := galaxy_operations.has_assigned_leads(learner);\n', E'    assigned := galaxy_operations.has_assigned_leads(learner);\n    paused := not owner_exempt and galaxy_operations.lead_view_paused(learner);\n');
    d := replace(d, $a$'allowed',approved and (owner_exempt$a$, $b$'paused_by_owner',paused,
    'allowed',approved and not paused and (owner_exempt$b$);
    if position('paused boolean := false' in d) = 0 or position('lead_view_paused(learner)' in d) = 0 or position('approved and not paused and' in d) = 0 then
      raise exception 'galaxy_lead_access no longer matches the text this patch expects';
    end if;
    execute d;
  end if;
end $do$;

-- The list an open tab keeps reading, and the tap that shows a phone number.
do $do$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'my_lead_bundles_raw';
  if d is not null and position('lead_view_paused' in d) = 0 then
    d := replace(d, 'where g.user_id = auth.uid() and g.revoked_at is null and ', 'where g.user_id = auth.uid() and g.revoked_at is null and not galaxy_operations.lead_view_paused(auth.uid()) and ');
    if position('lead_view_paused' in d) > 0 then execute d; else raise notice 'my_lead_bundles_raw: anchor not found, list not patched'; end if;
  end if;
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'my_lead_reveal_phone';
  if d is not null and position('lead_view_paused' in d) = 0 then
    d := replace(d, E'begin\n  -- PL-LEAD-DISCIPLINE-001', E'begin\n  if galaxy_operations.lead_view_paused(v_user) then\n    raise exception ''Your leads are paused. Get on camera in the Discord room and message Sam.'' using errcode=''P0001'';\n  end if;\n  -- PL-LEAD-DISCIPLINE-001');
    if position('lead_view_paused' in d) > 0 then execute d; else raise notice 'my_lead_reveal_phone: anchor not found, reveal not patched'; end if;
  end if;
  -- the owner board says who is paused, and lists a paused person even when they hold nothing untouched
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'lead_holder_board';
  if d is not null and position('lead_view_pauses' in d) = 0 then
    d := replace(d, 'select h.user_id from public.lead_agent_holds h where h.lifted_at is null', E'select h.user_id from public.lead_agent_holds h where h.lifted_at is null\n    union\n    select v.user_id from galaxy_operations.lead_view_pauses v');
    d := replace(d, 'exists (select 1 from public.lead_agent_holds x where x.user_id = w.user_id and x.lifted_at is null) as paused', E'exists (select 1 from public.lead_agent_holds x where x.user_id = w.user_id and x.lifted_at is null) as paused,\n           exists (select 1 from galaxy_operations.lead_view_pauses vp where vp.user_id = w.user_id) as view_paused');
    if position('as view_paused' in d) > 0 then execute d; else raise notice 'lead_holder_board: anchor not found, board not patched'; end if;
  end if;
end $do$;
