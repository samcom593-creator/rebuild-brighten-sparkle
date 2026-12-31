-- Home only needs counts. Match the masked list's caller, live grants,
-- calling windows, book protections and policy classification. No client fields leave SQL.
create or replace function public.my_lead_waiting_counts()
returns jsonb language sql stable security definer set search_path='' set jit=off as $counts$
with assigned as materialized (
    select b.format,i.phone10,i.quality_tier,i.attrs,i.status,i.status_at,i.callback_at,
      case when i.source_kind='marketing' then i.lead_id end as marketing_id,
      coalesce(z.state, a.state, '') as region
    from public.lead_bundle_grants g
  join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
  join public.lead_bundle_items i on i.bundle_id = b.id and i.removed_at is null
    left join public.us_state_timezones z on z.state=upper(nullif(btrim(i.state),''))
    left join lateral (
      select tz.state from public.us_area_codes ac
      join public.us_state_timezones tz on tz.state=upper(ac.state)
      where z.state is null and ac.area_code=left(regexp_replace(coalesce(i.phone10,''),'[^0-9]','','g'),3)
      limit 1
    ) a on true
    where i.status in ('new','no_answer','callback','appointment') and g.user_id = auth.uid() and g.revoked_at is null and (select auth.uid() is not null and (public.galaxy_lead_access()->>'allowed')::boolean and auth.uid()::text not like '75b17131-%'
      and not galaxy_operations.lead_view_paused(auth.uid())
      and not public.fn_user_login_blocked(auth.uid()) and not public.fn_user_is_suspended(auth.uid()))
      and case when (select s.refreshed_at > now() - interval '15 minutes' from galaxy_operations.my_leads_book_snapshot s)
        then not exists (select 1 from galaxy_operations.my_leads_blocked_items held where held.item_id = i.id)
        else i.id not in (select item_id from public.policy_repost_blocked_items) end
  -- Set form of lead_calling_window. State first, area code second, otherwise
  -- use the intersection of Eastern and Pacific. Reuse the live hours and
  -- holiday functions. A reveal still checks the individual window again.
  ), loc as (
    select distinct nullif(region,'') as st from assigned
  ), z as (
    select loc.st, coalesce(t.tz_east, 'America/New_York') as e, coalesce(t.tz_west, 'America/Los_Angeles') as w
    from loc left join public.us_state_timezones t on t.state = loc.st
  ),
  t as materialized (
    select z.*, (now() at time zone z.e) as le, (now() at time zone z.w) as lw from z
  ),
  -- A state spanning two zones closes by its eastern clock and opens by its western clock.
  v as materialized (
    select t.*,
      case when t.st in ('AL', 'LA', 'PA', 'RI', 'UT') and public.lead_calling_holiday(t.le::date) then null
        else (select h.close_t from public.lead_calling_hours(t.st, extract(dow from t.le)::int) h) end as close_e,
      (select h.open_t from public.lead_calling_hours(t.st, extract(dow from t.lw)::int) h) as open_w
    from t
  ),
  windows as materialized (
  select coalesce(v.st, '') as region,
    coalesce(v.le::time < v.close_e and v.lw::time >= v.open_w, false) as callable
  from v
), classified as materialized (
  select r.status,w.callable,
    h.true_dnc or h.current_client or h.review or not coalesce(r.phone10 ~ '^[0-9]{10}$',false)
      or coalesce(r.attrs @> '{"invalid_number":true}',false) as held,
    case when r.status='no_answer' and r.status_at>=r.callback_at then null else r.callback_at end as due,
    r.attrs->>'source_type'='pos' or r.attrs->>'pos_inventory'='true'
      or r.attrs->>'pos_campaign'='true' or lower(r.quality_tier)='pos' or lower(r.format)='pos'
      or nullif(btrim(cl.policy_carrier),'') is not null or public.lead_has_policy_info(cl) as policy
  from assigned r join windows w using(region)
  left join public.client_leads cl on cl.id=r.marketing_id
 cross join lateral (
    select
      r.status='do_not_call'
        or exists(select 1 from public.lead_contact_dnc d where d.phone10=r.phone10)
        or exists(select 1 from public.lead_contact_dnc d where d.phone10=r.attrs->>'replaced_phone10')
        or coalesce(bool_or(m.flags @> '{"true_dnc":true}'),false) as true_dnc,
      coalesce(bool_or(m.flags @> '{"current_client":true}'),false) and case when (select s.refreshed_at > now() - interval '15 minutes' from galaxy_operations.my_leads_book_snapshot s)
        then not exists (select 1 from galaxy_operations.my_leads_released_phones freed where freed.phone10 = r.phone10)
        else r.phone10 not in (select release.phone10 from public.released_book_phones release) end as current_client,
      coalesce(bool_or((m.flags @> '{"import_review_required":true}' and galaxy_operations.import_review_active(m.source,m.lead_id,m.phone10,m.flags))),false) as review
    from public.mat_lead_pool m
    where m.phone10=r.phone10 and (m.dnc or m.flags @> '{"true_dnc":true}'
      or m.flags @> '{"current_client":true}' or (m.flags @> '{"import_review_required":true}' and galaxy_operations.import_review_active(m.source,m.lead_id,m.phone10,m.flags)))
  ) h

), counts as (
  select *,not held and callable and (due is null or due<=now()) as ready from classified
)
select jsonb_build_object(
  'open',count(*),
  'toCall',count(*) filter(where ready),
  'callbacks',count(*) filter(where ready and due<=now()),
  'neverCalled',count(*) filter(where ready and due is null and status='new'),
  'closedHours',count(*) filter(where not held and not callable and (due is null or due<=now())),
  'scheduled',count(*) filter(where not held and due>now()),
  'followupsWithoutTime',count(*) filter(where ready and due is null and status in ('appointment','callback')),
  'held',count(*) filter(where held),
  'posWaiting',count(*) filter(where ready and policy)
) from counts
$counts$;
revoke all on function public.my_lead_waiting_counts() from public,anon,authenticated,service_role;
grant execute on function public.my_lead_waiting_counts() to authenticated;
