-- Mirrored from production schema_migrations (applied directly on 20261208, version 20261208170456).
-- Sam directive 2026-12-08 ("just turn off their dialers"): a ReadyMode login whose person holds no
-- insurance license is locked by the seat keeper, the same way a terminated or banned person's login is.
-- Switch: system_settings.dialer_seat_lock_unlicensed ('true' = on; anything else = off).
-- Exceptions: system_settings.dialer_unlicensed_allow = comma-separated agent ids that may keep a login
-- while unlicensed (the owner's override, e.g. someone cleared to dial this week).
-- Never applies to a manager or admin, to a login that resolves to nobody, or to a person with any licensed row.
insert into public.system_settings (key, value)
select v.key, v.value from (values ('dialer_seat_lock_unlicensed', 'true'), ('dialer_unlicensed_allow', '')) v(key, value)
where not exists (select 1 from public.system_settings s where s.key = v.key);

CREATE OR REPLACE FUNCTION public.fn_readymode_accounts_to_lock(p_accounts jsonb)
 RETURNS TABLE(rm_user_id integer, rm_name text, agent_id uuid, reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with acc as (
    select distinct on ((x->>'uid')::integer) (x->>'uid')::integer as uid, btrim(x->>'name') as name
    from jsonb_array_elements(coalesce(p_accounts, '[]'::jsonb)) x
    where x->>'uid' ~ '^[0-9]+$' and btrim(coalesce(x->>'name', '')) <> ''
    order by (x->>'uid')::integer
  ),
  cfg as (
    select coalesce((select s.value = 'true' from public.system_settings s where s.key = 'dialer_seat_lock_unlicensed'), false) as lock_unlicensed,
           coalesce((select string_to_array(replace(coalesce(s.value, ''), ' ', ''), ',') from public.system_settings s where s.key = 'dialer_unlicensed_allow'), '{}'::text[]) as allow_ids
  ),
  person as (
    select acc.uid, acc.name, a.id as agent_id,
           a.status::text = 'terminated' as terminated,
           coalesce(a.is_deactivated, false) as deactivated,
           coalesce(u.banned_until > now(), false) as banned,
           exists (select 1 from public.agent_access_suspensions s where s.user_id = a.user_id and s.lifted_at is null) as suspended,
           cfg.lock_unlicensed
             and a.license_status::text = 'unlicensed'
             and not exists (select 1 from public.agents l
                             where l.license_status::text = 'licensed'
                               and (l.id = coalesce(a.canonical_agent_id, a.id)
                                    or l.canonical_agent_id = coalesce(a.canonical_agent_id, a.id)
                                    or (a.user_id is not null and l.user_id = a.user_id)))
             and not exists (select 1 from public.user_roles r where r.user_id = a.user_id and r.role::text in ('admin', 'manager'))
             and not (a.id::text = any (cfg.allow_ids)) as unlicensed
    from acc
    join public.readymode_agent_aliases al on al.agent_raw = lower(acc.name) and al.person_type = 'agent' and al.agent_id is not null
    join public.agents a on a.id = al.agent_id
    left join auth.users u on u.id = a.user_id
    cross join cfg
  )
  select p.uid, p.name, p.agent_id,
         concat_ws(', ', case when p.terminated then 'terminated' end, case when p.deactivated then 'deactivated' end,
                         case when p.banned then 'login banned' end, case when p.suspended then 'open suspension' end,
                         case when p.unlicensed then 'no insurance license' end)
  from person p
  where p.terminated or p.deactivated or p.banned or p.suspended or p.unlicensed
$function$;
