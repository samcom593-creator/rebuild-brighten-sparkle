-- Receive only IDs credited on this edition. Prefer the verified Galaxy login;
-- imported producers can instead match an active carrier-directory identity,
-- then the current Ethos call sheet (linked to the agent AND same license number).
with recipients as (
 select a.id, a.user_id, a.is_deactivated,a.email_bounced_at,a.status,
    case when u.id is not null then case when u.email_confirmed_at is not null and u.deleted_at is null
       and (u.banned_until is null or u.banned_until <= now()) then lower(btrim(u.email)) end
    else coalesce(d.email,e.email) end as email
 from public.agents a
 left join auth.users u on u.id=a.user_id
 left join lateral (
   select case when count(distinct lower(btrim(coalesce(nullif(trim(x.contact_email),''),x.email))))=1
     then min(lower(btrim(coalesce(nullif(trim(x.contact_email),''),x.email)))) end as email
   from public.agentlink_agents x
   where lower(x.account_status::text)='active'
     and (x.local_agent_id=a.id or
       (nullif(btrim(a.nipr_number::text),'')=btrim(x.npn_number::text)
        and lower(btrim(concat_ws(' ',x.first_name,x.last_name)))=lower(btrim(a.display_name))))
 ) d on u.id is null
 left join lateral (
   select case when count(distinct lower(btrim(p.email)))=1 then min(lower(btrim(p.email))) end as email
   from public.ethos_callsheet_people p
   where p.agent_id=a.id and p.in_latest_snapshot
     and nullif(btrim(p.email),'') is not null
     and nullif(btrim(a.nipr_number::text),'')=btrim(p.npn)
 ) e on u.id is null
 where a.id = any(array[$IDS]::uuid[])
), checked as (
 select r.id,r.email,case
   when r.is_deactivated or r.email_bounced_at is not null or r.status::text='terminated' or
     exists(select 1 from public.agent_access_suspensions s where s.user_id=r.user_id and s.lifted_at is null) then 'inactive'
   when r.email is null then 'missing'
   when count(*) over (partition by r.email)>1 then 'ambiguous'
   when exists(select 1 from public.email_unsubscribes s where lower(btrim(s.email))=r.email)
     or exists(select 1 from public.email_suppressions s where lower(btrim(s.email))=r.email) then 'suppressed'
   else 'eligible' end as status
 from recipients r
)
select coalesce(jsonb_agg(to_jsonb(checked)),'[]'::jsonb) as recipients from checked;
