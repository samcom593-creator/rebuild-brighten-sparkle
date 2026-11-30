-- The canonical owner can oversee overdue deals tied to their recorded submission or manager role.
-- Writing producers retain their existing case ownership and write permissions.
create or replace function public.client_service_list(p_user uuid) returns jsonb
language sql stable set search_path = public as $$
  with owner as (
    select id from public.agents
    where user_id=p_user and p_user=public.fn_recruit_sam_user_id()
  ), oversight as (
    select d.id, d.client_first_name, d.client_last_name, d.policy_status_standard, d.posted_at,
      c.name carrier, nullif(btrim(a.display_name),'') agent_name, a.user_id is not null has_owner,
      s.id is not null has_case, s.status case_status, s.due_at
    from public.deals d
    left join public.agents a on a.id=d.agent_id
    left join public.carriers c on c.id=d.carrier_id
    left join public.client_service_cases s on s.deal_id=d.id
    where p_user=public.fn_recruit_sam_user_id() and a.user_id is distinct from p_user
      and d.duplicate_of_deal_id is null
      and (d.submitted_by_user_id=p_user or d.manager_id in (select id from owner))
      and d.policy_status_standard in ('Lapse Pending','Issued, Not Paid','Approved','Pending','In Review')
      and (
        (s.id is null and (d.policy_status_standard='Lapse Pending' or d.posted_at<=now()-interval '7 days'))
        or (s.status in ('open','waiting_client','waiting_carrier') and s.due_at<=now())
      )
      and not exists (
        select 1 from public.client_service_bookings b where b.case_id=s.id
          and b.scheduled_at>now() and b.canceled_at is null and not b.no_show
      )
  )
  select jsonb_build_object(
    'oversight', case when p_user=public.fn_recruit_sam_user_id() then jsonb_build_object(
      'total', (select count(*) from oversight),
      'deals', coalesce((select jsonb_agg(to_jsonb(o) order by o.lapse_first desc,o.sort_due,o.id)
        from (select oversight.*, policy_status_standard='Lapse Pending' lapse_first,
          coalesce(due_at,posted_at) sort_due
          from oversight order by lapse_first desc, sort_due, id limit 150) o), '[]'::jsonb)
    ) else null end,
    'cases', coalesce((
      select jsonb_agg(to_jsonb(c) || jsonb_build_object('booking',(
        select jsonb_build_object('scheduled_at', b.scheduled_at, 'canceled_at', b.canceled_at, 'no_show', b.no_show)
        from public.client_service_bookings b where b.case_id=c.id
        order by (b.canceled_at is null and not b.no_show) desc,b.scheduled_at desc limit 1
      )) order by c.due_at)
      from (
        select id,intent,source,deal_id,first_name,email,phone,state,reason,status,evidence,evidence_at,due_at
        from public.client_service_cases
        where owner_user_id=p_user and status in ('open','waiting_client','waiting_carrier')
        order by due_at limit 150
      ) c
    ), '[]'::jsonb),
    'outcomes', coalesce((
      select jsonb_object_agg(status, n) from (
        select status, count(*) n from public.client_service_cases
        where owner_user_id=p_user and updated_at>=now()-interval '90 days'
        group by status
      ) counts
    ), '{}'::jsonb),
    'deals', coalesce((
      select jsonb_agg(to_jsonb(d) order by (d.policy_status_standard='Lapse Pending') desc,d.posted_at desc)
      from (
        select d.id,d.client_first_name,d.client_last_name,d.policy_status_standard,d.posted_at,c.name carrier
        from public.deals d
        join public.agents a on a.id=d.agent_id and a.user_id=p_user
        left join public.carriers c on c.id=d.carrier_id
        where d.duplicate_of_deal_id is null
          and (d.policy_status_standard='Lapse Pending' or (
            d.posted_at>=now()-interval '90 days' and d.policy_status_standard in ('Issued, Not Paid','Approved','Pending','In Review')
          ))
          and not exists(select 1 from public.client_service_cases s where s.deal_id=d.id)
        order by (d.policy_status_standard='Lapse Pending') desc,d.posted_at desc limit 150
      ) d
    ), '[]'::jsonb)
  )
$$;

-- Seed a one-time carrier verification queue for the current backlog. The deal label
-- and aging cutoff only prioritize review. They do not assert current carrier standing.
with owner as (
  select public.fn_recruit_sam_user_id() user_id
)
insert into public.client_service_cases (owner_user_id,intent,source,deal_id,first_name,phone,due_at)
select a.user_id,case when d.policy_status_standard='Lapse Pending' then 'policy' else 'application' end,
  'deal',d.id,concat_ws(' ',d.client_first_name,d.client_last_name),d.client_phone,now()
from public.deals d
join public.agents a on a.id=d.agent_id and a.user_id is not null
join auth.users u on u.id=a.user_id
cross join owner o
where o.user_id is not null and a.user_id<>o.user_id and d.duplicate_of_deal_id is null
  and (d.submitted_by_user_id=o.user_id or exists(
    select 1 from public.agents m where m.id=d.manager_id and m.user_id=o.user_id
  ))
  and (d.policy_status_standard='Lapse Pending' or (
    d.policy_status_standard in ('Issued, Not Paid','Approved','Pending','In Review')
    and d.posted_at<=now()-interval '7 days'
  ))
on conflict (deal_id) do nothing;
