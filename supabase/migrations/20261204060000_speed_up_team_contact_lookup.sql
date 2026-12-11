-- Reuse normalized application contacts within one roster read.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.crm_agent_contacts()
 RETURNS TABLE(agent_id uuid, full_name text, email text, phone text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
with base as (
  select
    a.id,
    a.source_application_id,
    a.display_name,
    nullif(btrim(coalesce(pu.full_name, pp.full_name)), '') as profile_name,
    nullif(btrim(coalesce(pu.email, pp.email)), '') as profile_email,
    nullif(btrim(coalesce(pu.phone, pp.phone)), '') as profile_phone,
    nullif(btrim(au.email::text), '') as auth_email,
    nullif(btrim(au.phone::text), '') as auth_phone,
    nullif(btrim(au.raw_user_meta_data ->> 'phone'), '') as auth_meta_phone,
    lower(regexp_replace(btrim(coalesce(pu.full_name, pp.full_name, a.display_name)), '\s+', ' ', 'g')) as name_key
  from public.agents a
  left join public.profiles pu on pu.user_id = a.user_id
  left join public.profiles pp on pp.id = a.profile_id
  left join auth.users au on au.id = a.user_id
  where public.crm_can_read_roster()
    and public.crm_can_read_agent_scope(a.id)
    and coalesce(a.is_inactive, false) = false
    and coalesce(a.is_deactivated, false) = false
    and not public.fn_agent_is_roster_excluded(a.id)
), applications_by_name as materialized (
  -- Normalize once per application. Only a unique full name can supply missing contact details.
  select keys.*, count(*) over (partition by keys.name_key) as name_count
  from (
    select x.id, x.first_name, x.last_name, x.email, x.phone, x.updated_at,
           lower(btrim(x.email)) as email_key,
           lower(regexp_replace(btrim(concat_ws(' ', x.first_name, x.last_name)), '\s+', ' ', 'g')) as name_key
    from public.applications x
  ) keys
)
select
  b.id,
  coalesce(
    b.profile_name,
    nullif(btrim(concat_ws(' ', ap.first_name, ap.last_name)), ''),
    nullif(btrim(b.display_name), ''),
    'Name not on file'
  ),
  coalesce(b.profile_email, b.auth_email, nullif(btrim(ap.email), '')),
  coalesce(b.profile_phone, b.auth_phone, b.auth_meta_phone, nullif(btrim(ap.phone), ''))
from base b
left join lateral (
  select x.first_name, x.last_name, x.email, x.phone
  from applications_by_name x
  where (b.profile_name is null or coalesce(b.profile_email, b.auth_email) is null
         or coalesce(b.profile_phone, b.auth_phone, b.auth_meta_phone) is null)
    and (
      x.id = b.source_application_id
      or x.email_key = lower(coalesce(b.profile_email, b.auth_email))
      or (b.name_key <> '' and b.name_key = x.name_key and x.name_count = 1
          and (coalesce(b.profile_email, b.auth_email) is null
               or coalesce(b.profile_phone, b.auth_phone, b.auth_meta_phone) is null))
    )
  order by
    (x.id = b.source_application_id) desc,
    (coalesce(b.profile_email, b.auth_email) is not null and x.email_key = lower(coalesce(b.profile_email, b.auth_email))) desc,
    (nullif(btrim(x.phone), '') is not null) desc,
    x.updated_at desc nulls last
  limit 1
) ap on true;
$function$;

revoke all on function public.crm_agent_contacts() from public, anon;
grant execute on function public.crm_agent_contacts() to authenticated;

commit;
