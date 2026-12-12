alter table public.client_service_cases add column book_invitation boolean not null default false, add column preferred_callback text;

create function public.book_review_summary(p_user uuid) returns jsonb
language sql stable set search_path = public as $$
  select case when public.has_role(p_user, 'admin'::public.app_role) then (
    select jsonb_build_object(
      'invitations', (select count(*) from public.outreach_queue
        where source_run='galaxy-book-policy-review' and sent_at is not null),
      'requests', count(*),
      'open', count(*) filter(where status in ('open','waiting_client','waiting_carrier')),
      'overdue', count(*) filter(where status in ('open','waiting_client','waiting_carrier') and due_at < now()),
      'resolved', count(*) filter(where status in ('resolved','paid_active')))
    from public.client_service_cases where book_invitation and intent='policy'
    and owner_user_id=p_user
  ) end;
$$;
revoke all on function public.book_review_summary(uuid) from public, anon, authenticated;
grant execute on function public.book_review_summary(uuid) to service_role;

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
    'book_summary', public.book_review_summary(p_user),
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
        select id,intent,source,deal_id,first_name,email,phone,state,book_invitation,preferred_callback,reason,status,evidence,evidence_at,due_at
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

create function public.queue_policy_review_owner_alert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.outreach_queue
    (channel, source_run, to_email, subject, template_key, html_body, status, scheduled_for, idempotency_key)
  select 'email', 'client-policy-review', u.email, 'New Galaxy policy review callback',
    'policy-review-owner-alert', '<p>A policyholder requested a callback. Open the <a href="https://galaxyfinancial.org/dashboard/client-service?intent=policy">Galaxy policy review queue</a> to see their number and preferred time.</p>',
    'pending', now(), 'policy-review-owner-' || new.id::text
  from auth.users u where u.id=new.owner_user_id and u.email is not null
  on conflict (idempotency_key) do nothing;
  return new;
end;
$$;
revoke all on function public.queue_policy_review_owner_alert() from public, anon, authenticated;
create trigger client_policy_review_owner_alert after insert on public.client_service_cases
for each row when (new.intent='policy' and new.source='callback')
execute function public.queue_policy_review_owner_alert();

