-- Resolve holds once per assigned item and look up policy lifecycle only for assigned leads.
do $migration$
declare
  masked text := pg_get_functiondef('public.my_lead_bundles()'::regprocedure);
  raw text := pg_get_functiondef('public.my_lead_bundles_raw()'::regprocedure);
  raw_old text := $old$  cross join lateral (
    select i.status='do_not_call' or exists(select 1 from public.lead_contact_dnc d where d.phone10=i.phone10 or d.phone10=i.attrs->>'replaced_phone10')
      or exists(select 1 from public.mat_lead_pool m where m.phone10=i.phone10 and m.flags @> '{"true_dnc":true}') as true_dnc,
      exists(select 1 from public.mat_lead_pool m where m.phone10=i.phone10 and m.flags @> '{"current_client":true}') as current_client,
      exists(select 1 from public.mat_lead_pool m where m.phone10=i.phone10 and m.flags @> '{"import_review_required":true}') as review
  ) h$old$;
  masks_start text := ' select r.item_id, r.bundle_id';
  masks_join text := ' left join public.v_lead_policy_lifecycle life on life.lead_id=cl.id';
begin
  if strpos(raw,raw_old)=0 or strpos(masked,masks_start)=0 or strpos(masked,masks_join)=0 then
    raise exception 'Existing My Leads definition does not match the scoped lookup migration.';
  end if;

  raw := replace(raw,raw_old,$raw$  cross join lateral (
    select
      i.status='do_not_call'
        or exists(select 1 from public.lead_contact_dnc d where d.phone10=i.phone10)
        or exists(select 1 from public.lead_contact_dnc d where d.phone10=i.attrs->>'replaced_phone10')
        or coalesce(bool_or(m.flags @> '{"true_dnc":true}'),false) as true_dnc,
      coalesce(bool_or(m.flags @> '{"current_client":true}'),false) as current_client,
      coalesce(bool_or(m.flags @> '{"import_review_required":true}'),false) as review
    from public.mat_lead_pool m
    where m.phone10=i.phone10 and (m.dnc or m.flags @> '{"true_dnc":true}'
      or m.flags @> '{"current_client":true}' or m.flags @> '{"import_review_required":true}')
  ) h$raw$);

  masked := replace(masked,masks_start,$masked$ with roster as materialized (
   select a.id, nullif(upper(btrim(a.agent_code)), '') as code,
     case when btrim(a.display_name) ~ '[[:space:]]'
       then regexp_replace(lower(btrim(a.display_name)), '[^a-z0-9]+', '', 'g') end as name_key,
     a.status::text in ('terminated','inactive') or coalesce(a.is_deactivated,false) as departed
   from public.agents a
   where a.canonical_agent_id is null or a.canonical_agent_id=a.id
 ), by_code as (
   select code,min(id::text)::uuid as id,bool_or(departed) as departed
   from roster where code is not null group by code having count(*)=1
 ), by_name as (
   select name_key,min(id::text)::uuid as id,bool_or(departed) as departed
   from roster where nullif(name_key,'') is not null group by name_key having count(*)=1
 )
 select r.item_id, r.bundle_id$masked$);
  masked := replace(masked,masks_join,$masked$ left join by_code c on c.code=nullif(upper(btrim(cl.original_agent_code)), '')
 left join by_name n on btrim(cl.original_agent) ~ '[[:space:]]'
   and n.name_key=regexp_replace(lower(btrim(cl.original_agent)), '[^a-z0-9]+', '', 'g')
 left join lateral (
   select case
     when cl.policy_date is null or cl.policy_date > (now() at time zone 'America/Phoenix')::date then 'unknown'
     when cl.policy_date + interval '9 months' <= (now() at time zone 'America/Phoenix')::date then '9mo_plus'
     else 'under_9mo' end as policy_age,
     case when c.id is not null and n.id is not null and c.id<>n.id then false
       else coalesce(c.departed,n.departed,false) end as producer_departed
   where public.lead_has_policy_info(cl)
 ) life on true$masked$);

  execute raw;
  execute masked;
end;
$migration$;
