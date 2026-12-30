-- OPDAY (2026-12-28): the invite link asks one more question.
--
-- Sam (2026-12-25), about every link he sends: "whenever I send a link ... I should have a box. This
-- is for people who run a team or have active downline. Does this person have a team or have active
-- downline?" The box is required, has no default, and the answer is saved with the invitation.
--
-- WHAT THIS DOES (additive; no row is deleted or rewritten):
--   1. public.agents gains has_team_or_downline (boolean, nullable): the answer recorded for the
--      person the link brought in. Null means it was never asked (every row made before this).
--   2. create_invitation gains p_has_team_or_downline (boolean default null) at the END of the
--      argument list. The old 12-argument signature is dropped so PostgREST has exactly one
--      candidate; callers that never pass it behave exactly as before, because a null answer is
--      stripped from prefill_json and the row is byte-identical to the one they always made.
--   3. invitation_apply_terms carries the saved answer onto the agent row when the link is
--      accepted, beside where the offered comp already lands. Same signature, same grants.
--
-- The comp question the form asks ("Offered comp") already flows p_offered_comp_pct ->
-- agents.comp_percentage through this same path; nothing here changes that.

-- ─── 1. The answer, stored on the agent row ────────────────────────────────
alter table public.agents add column if not exists has_team_or_downline boolean;

comment on column public.agents.has_team_or_downline is
  'Does the person run a team or have an active downline, as answered on their invitation link (Sam, 2026-12-25). Null: never asked.';

-- ─── 2. create_invitation(..., p_has_team_or_downline) ─────────────────────
drop function if exists public.create_invitation(text, text, uuid, text, text, text, text, numeric, jsonb, integer, text, boolean);

create or replace function public.create_invitation(
  p_kind text default 'hire',
  p_target_role text default 'hired_unlicensed',
  p_target_manager_id uuid default null,
  p_recipient_email text default null,
  p_recipient_name text default null,
  p_recipient_phone text default null,
  p_license_status text default null,
  p_offered_comp_pct numeric default null,
  p_carrier_exceptions jsonb default '[]'::jsonb,
  p_expires_hours integer default 168,
  p_notes text default null,
  p_permanent boolean default false,
  p_has_team_or_downline boolean default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public'
as $$
declare
  v_auth jsonb;
  v_row public.invite_tokens%rowtype;
  v_email text := nullif(lower(btrim(coalesce(p_recipient_email, ''))), '');
  v_license text := case when p_license_status in ('licensed', 'unlicensed') then p_license_status end;
  v_prefill jsonb;
begin
  if v_email is not null and v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'recipient email is not a valid address' using errcode = '22023';
  end if;

  v_auth := public.fn_invite_authorize(p_kind, p_target_role, p_target_manager_id,
                                       p_offered_comp_pct, coalesce(p_carrier_exceptions, '[]'::jsonb));

  -- A null answer strips itself out, so a caller that does not ask the question (join links,
  -- everything minted before this) writes exactly the prefill it always wrote.
  v_prefill := jsonb_strip_nulls(jsonb_build_object(
    'full_name', nullif(btrim(coalesce(p_recipient_name, '')), ''),
    'email', v_email,
    'phone', nullif(regexp_replace(coalesce(p_recipient_phone, ''), '\D', '', 'g'), ''),
    'license_status', v_license,
    'license_status_locked', case when v_license is not null then true end,
    'has_team_or_downline', p_has_team_or_downline
  ));

  v_row := public.fn_invite_insert(p_kind, v_auth, p_expires_hours, v_email, p_recipient_name, v_prefill, p_notes);

  -- Permanent: the row never reaches its expiry. Everything else about it (single use,
  -- recipient lock, revoke, replace) is exactly what a temporary invitation has.
  if coalesce(p_permanent, false) then
    update public.invite_tokens
       set expires_at = 'infinity'::timestamptz
     where id = v_row.id
    returning * into v_row;
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'kind', v_row.kind,
    'token', v_row.token,
    'path', '/' || v_row.kind || '/' || v_row.token,
    'expires_at', case when isfinite(v_row.expires_at) then v_row.expires_at end,
    'permanent', not isfinite(v_row.expires_at),
    'status', public.fn_invitation_status(v_row.used_at, v_row.superseded_by, v_row.is_active, v_row.revoked_at, v_row.expires_at),
    'offered_comp_pct', v_row.offered_comp_pct,
    'carrier_exceptions', v_row.carrier_exceptions,
    'agency_key', v_row.agency_key,
    'target_role', v_row.target_role,
    'target_manager_id', v_row.target_manager_id
  );
end;
$$;

revoke all on function public.create_invitation(text, text, uuid, text, text, text, text, numeric, jsonb, integer, text, boolean, boolean) from public, anon;
grant execute on function public.create_invitation(text, text, uuid, text, text, text, text, numeric, jsonb, integer, text, boolean, boolean) to authenticated, service_role;

-- ─── 3. The answer lands on the agent row when the link is accepted ────────
create or replace function public.invitation_apply_terms(p_invitation_id uuid, p_claim_id uuid, p_agent_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public'
as $$
declare
  t public.invite_tokens%rowtype;
  v_canon uuid := coalesce(public.fn_canonical_agent_id(p_agent_id), p_agent_id);
  v_prior numeric;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  select * into t from public.invite_tokens
   where id = p_invitation_id and claim_id = p_claim_id and used_at is null
   for update;
  if t.id is null then
    return jsonb_build_object('ok', false, 'error', 'claim_lost');
  end if;
  select a.comp_percentage into v_prior from public.agents a where a.id = v_canon;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'agent_not_found');
  end if;

  if t.offered_comp_pct is not null then
    -- OFFERED comp: the approved number contracting will request from carriers.
    -- agent_contract_levels (carrier-confirmed / resolved) is deliberately not
    -- touched — an offer never overwrites what a carrier confirmed.
    update public.agents
       set comp_percentage = t.offered_comp_pct,
           comp_approval_status = 'approved',
           comp_approved_at = now(),
           comp_approved_by = t.created_by_user_id
     where id = v_canon;
  end if;

  if t.prefill_json ? 'has_team_or_downline' then
    -- The invite asked "does this person run a team or have an active downline?" and the answer
    -- was saved with the link; record it on the agent row, the way the offered comp is recorded.
    update public.agents
       set has_team_or_downline = (t.prefill_json #>> '{has_team_or_downline}')::boolean
     where id = v_canon;
  end if;

  return jsonb_build_object('ok', true, 'agent_id', v_canon,
    'offered_comp_pct', t.offered_comp_pct, 'prior_comp_pct', v_prior,
    'has_team_or_downline', case when t.prefill_json ? 'has_team_or_downline'
                                 then (t.prefill_json #>> '{has_team_or_downline}')::boolean end,
    'applied', t.offered_comp_pct is not null);
end;
$$;
