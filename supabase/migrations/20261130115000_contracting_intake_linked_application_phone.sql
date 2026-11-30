-- A linked recruit application can supply the phone missing on the agent's profile.
-- Require the login email to confirm the application identity. Keep the agent's
-- existing profile phone as the primary source and require separate NPN evidence.
begin;

create or replace function public.fn_contracting_intake_draft(p_agent_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  with a as (
    select g.id, g.license_states, g.nipr_number, g.display_name,
           pr.full_name, pr.email as profile_email, pr.phone as profile_phone,
           u.email as auth_email, ap.phone as linked_application_phone
      from public.agents g
      left join public.profiles pr on pr.id = g.profile_id
      left join auth.users u on u.id = g.user_id
      left join public.applications ap on ap.id = g.source_application_id
        and nullif(lower(btrim(u.email)), '') = lower(btrim(ap.email))
     where g.id = p_agent_id
  ), n as (
    select a.*,
           btrim(coalesce(case when coalesce(a.full_name, '') !~ '@' then nullif(btrim(a.full_name), '') end, a.display_name, '')) as nm
      from a
  ), f as (
    select n.*,
           nullif(split_part(n.nm, ' ', 1), '') as first_name,
           nullif(btrim(regexp_replace(n.nm, '^\S+\s*', '')), '') as last_name,
           public.fn_normalize_contracting_email(coalesce(n.profile_email, n.auth_email)) as email,
           coalesce(nullif(public.fn_normalize_contracting_phone(n.profile_phone), ''),
                    nullif(public.fn_normalize_contracting_phone(n.linked_application_phone), '')) as phone_e164,
           public.fn_normalize_contracting_npn(n.nipr_number) as npn
      from n
  )
  select jsonb_build_object(
    'first_name', left(f.first_name, 100),
    'last_name', left(f.last_name, 100),
    -- contracting_intakes_email_check: lower-case, LIKE '%_@_%.__%', at most 254 characters
    'email', case when f.email like '%_@_%.__%' and length(f.email) <= 254 then f.email end,
    'phone_e164', f.phone_e164,
    'npn', case when f.npn ~ '^[0-9]{5,10}$' then f.npn end,
    -- ALWAYS a JSON array: to_jsonb(NULL::text[]) is a JSON null, and jsonb_array_elements_text on a JSON null raises
    -- 22023. 46 of 54 active licensed agents have no license_states on file (measured 2026-11-11).
    'license_states', coalesce(to_jsonb(f.license_states), '[]'::jsonb),
    'missing', to_jsonb(array_remove(array[
        case when f.first_name is null then 'first name' end,
        case when f.last_name is null then 'last name' end,
        case when f.email is null or f.email not like '%_@_%.__%' or length(f.email) > 254 then 'email' end,
        case when f.phone_e164 is null then 'phone' end,
        case when f.npn is null or f.npn !~ '^[0-9]{5,10}$' then 'NPN' end], null)))
    from f
$$;

revoke all on function public.fn_contracting_intake_draft(uuid) from public, anon, authenticated;
grant execute on function public.fn_contracting_intake_draft(uuid) to service_role;

commit;
