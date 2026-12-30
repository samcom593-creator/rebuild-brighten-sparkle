-- Sam, 2026-12-30: "Make anyone above 3k ALP for the month leads stay in their box unless I remove."
-- No automatic rule takes leads back from a seller over the line: not the no-deal sweep, the 48-hour rule, the
-- worked-with-no-sale sweep, the 5-day recycle, or a drop that is short on policyholders. The buttons in Lead Manager
-- still work. The month is the calendar month or the last 30 days, so nobody loses a box on the 1st.
-- Patches the live bodies in place and stops if one no longer matches. Safe to run twice.
insert into public.system_settings(key, value) values ('lead_box_keep_month_alp', '3000') on conflict (key) do nothing;

create or replace function galaxy_operations.lead_box_kept_users()
returns setof uuid language sql stable security definer set search_path = '' as $$
  with line as (
    select coalesce((select nullif(regexp_replace(s.value, '[^0-9.]', '', 'g'), '')::numeric
                       from public.system_settings s where s.key = 'lead_box_keep_month_alp'), 3000) as alp,
           (now() at time zone 'America/Phoenix')::date as today
  ), sold as (
    select coalesce(a.canonical_agent_id, a.id) as agent_id
      from public.deals d join public.agents a on a.id = d.agent_id cross join line
     where d.duplicate_of_deal_id is null and d.status is distinct from 'draft'
       and (coalesce(d.posted_at, d.submitted_at, d.created_at) at time zone 'America/Phoenix')::date
           >= least(date_trunc('month', line.today)::date, line.today - 30)
     group by 1, line.alp
    having sum(d.annual_premium) > line.alp
  )
  select distinct u.user_id from public.agents u join sold on sold.agent_id = coalesce(u.canonical_agent_id, u.id)
   where u.user_id is not null and u.status::text = 'active' and not coalesce(u.is_deactivated, false)
$$;

create or replace function galaxy_operations.lead_box_kept(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_user in (select k from galaxy_operations.lead_box_kept_users() k)
$$;
revoke all on function galaxy_operations.lead_box_kept_users() from public, anon, authenticated;
revoke all on function galaxy_operations.lead_box_kept(uuid) from public, anon, authenticated;

do $patch$
declare p record; v_def text; v_new text;
begin
  for p in select * from (values
    ('galaxy_operations.no_sale_sweep(boolean)',
     $a$and g.user_id <> '71826bba-5577-4810-a226-1f6f2ad5288a'::uuid$a$,
     $b$and g.user_id <> '71826bba-5577-4810-a226-1f6f2ad5288a'::uuid
         and g.user_id not in (select k from galaxy_operations.lead_box_kept_users() k)$b$),
    ('galaxy_operations.reclaim_inactive_website_leads()',
     $a$where reclaim_at<=now() order by user_id$a$,
     $b$where reclaim_at<=now()
    and user_id not in (select k from galaxy_operations.lead_box_kept_users() k) order by user_id$b$),
    ('galaxy_operations.lead_waste_sweep(boolean)',
     $a$and not galaxy_operations.lead_rule_exempt(k.user_id)$a$,
     $b$and not galaxy_operations.lead_rule_exempt(k.user_id)
       and not galaxy_operations.lead_box_kept(k.user_id)$b$),
    ('public.fn_morning_leads_recycle(boolean,integer)',
     $a$and b.created_at < now() - make_interval(days => v_days)$a$,
     $b$and b.created_at < now() - make_interval(days => v_days)
     and b.id not in (select kg.bundle_id from public.lead_bundle_grants kg where kg.revoked_at is null and kg.bundle_id is not null
                         and kg.user_id in (select k from galaxy_operations.lead_box_kept_users() k))$b$),
    ('galaxy_operations.pos_reclaimable_items(text,jsonb,uuid)',
     $a$and i.status not in ('sold','bad_number','not_interested','do_not_call')$a$,
     $b$and i.status not in ('sold','bad_number','not_interested','do_not_call')
    and i.bundle_id not in (select kg.bundle_id from public.lead_bundle_grants kg where kg.revoked_at is null and kg.bundle_id is not null
                         and kg.user_id in (select k from galaxy_operations.lead_box_kept_users() k))$b$)
  ) as t(fn, old_text, new_text) loop
    v_def := pg_get_functiondef(p.fn::regprocedure);
    continue when strpos(v_def, 'lead_box_kept') > 0;
    if (length(v_def) - length(replace(v_def, p.old_text, ''))) <> length(p.old_text) then
      raise exception 'lead box keep: % no longer has the line this patches', p.fn;
    end if;
    v_new := replace(v_def, p.old_text, p.new_text);
    execute v_new;
  end loop;
end $patch$;
