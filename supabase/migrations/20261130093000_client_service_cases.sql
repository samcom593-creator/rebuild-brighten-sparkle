create table public.client_service_cases (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id),
  intent text not null check (intent in ('policy','application','coverage')),
  source text not null check (source in ('callback','calendly','deal')),
  deal_id uuid unique references public.deals(id),
  request_key uuid unique,
  callback_requested_at timestamptz,
  first_name text,
  email text,
  phone text,
  state text,
  reason text,
  status text not null default 'open' check (status in ('open','waiting_client','waiting_carrier','resolved','paid_active','closed')),
  evidence text check (length(evidence) between 4 and 500),
  evidence_at timestamptz,
  due_at timestamptz not null default (now() + interval '1 day'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.client_service_bookings (
  invitee_uri text primary key,
  event_uri text not null,
  event_type_uri text not null,
  case_id uuid not null references public.client_service_cases(id),
  scheduled_at timestamptz not null,
  canceled_at timestamptz,
  no_show boolean not null default false,
  old_invitee_uri text,
  updated_at timestamptz not null default now()
);

create index client_service_case_owner_due_idx on public.client_service_cases(owner_user_id, due_at);
create index client_service_booking_case_idx on public.client_service_bookings(case_id);
alter table public.client_service_cases enable row level security;
alter table public.client_service_bookings enable row level security;
revoke all on public.client_service_cases, public.client_service_bookings from public, anon, authenticated;
grant all on public.client_service_cases, public.client_service_bookings to service_role;

-- Webhook and reconciliation share the same writer. Advisory locks serialize
-- creations for a reschedule chain and prevent duplicate cases on retries.
create function public.client_service_record_booking(
  p_event_type_uri text, p_intent text, p_event_uri text, p_invitee_uri text,
  p_scheduled_at timestamptz, p_canceled_at timestamptz, p_no_show boolean,
  p_old_invitee_uri text, p_request_key uuid, p_first_name text, p_email text, p_phone text
) returns uuid
language plpgsql set search_path = public as $$
declare
  v_case uuid;
  v_owner uuid := public.fn_recruit_sam_user_id();
  v_email text := nullif(lower(btrim(p_email)), '');
  v_phone text := nullif(p_phone, '');
begin
  if p_old_invitee_uri is not null then
    perform pg_advisory_xact_lock(hashtextextended(least(p_old_invitee_uri, p_invitee_uri), 0));
    perform pg_advisory_xact_lock(hashtextextended(greatest(p_old_invitee_uri, p_invitee_uri), 0));
  else
    perform pg_advisory_xact_lock(hashtextextended(p_invitee_uri, 0));
  end if;
  select b.case_id into v_case from public.client_service_bookings b where b.invitee_uri=p_invitee_uri;
  if v_case is null and p_old_invitee_uri is not null then
    select b.case_id into v_case from public.client_service_bookings b where b.invitee_uri=p_old_invitee_uri;
  end if;
  if v_case is null then
    select b.case_id into v_case from public.client_service_bookings b
    where b.old_invitee_uri=p_invitee_uri order by b.updated_at desc limit 1;
  end if;
  if v_case is null and p_request_key is not null and p_email is not null then
    select c.id into v_case from public.client_service_cases c
    where c.request_key=p_request_key and c.email=v_email and c.intent=p_intent and c.owner_user_id=v_owner
      and c.status in ('open','waiting_client','waiting_carrier');
  end if;
  if v_case is null then
    insert into public.client_service_cases (owner_user_id,intent,source,first_name,email,phone,due_at)
    values (v_owner,p_intent,'calendly',left(p_first_name,80),left(v_email,254),left(v_phone,32),p_scheduled_at)
    returning id into v_case;
  end if;
  insert into public.client_service_bookings
    (invitee_uri,event_uri,event_type_uri,case_id,scheduled_at,canceled_at,no_show,old_invitee_uri)
  values
    (p_invitee_uri,p_event_uri,p_event_type_uri,v_case,p_scheduled_at,p_canceled_at,coalesce(p_no_show,false),p_old_invitee_uri)
  on conflict (invitee_uri) do update set
    canceled_at=coalesce(client_service_bookings.canceled_at,excluded.canceled_at),
    no_show=client_service_bookings.no_show or excluded.no_show,
    old_invitee_uri=coalesce(client_service_bookings.old_invitee_uri,excluded.old_invitee_uri),
    updated_at=now();
  update public.client_service_cases c
  set due_at=coalesce((
    select min(b.scheduled_at) from public.client_service_bookings b
    where b.case_id=v_case and b.canceled_at is null and not b.no_show and b.scheduled_at>=now()
  ),now()),updated_at=now()
  where c.id=v_case and c.source='calendly' and c.evidence_at is null;
  return v_case;
end $$;
revoke all on function public.client_service_record_booking(text,text,text,text,timestamptz,timestamptz,boolean,text,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.client_service_record_booking(text,text,text,text,timestamptz,timestamptz,boolean,text,uuid,text,text,text) to service_role;

-- Each producer sees only their own callback, booking and unfinished deal rows.
-- Deal labels identify the queue, and remain separate from carrier evidence.
create function public.client_service_list(p_user uuid) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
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

create function public.client_service_claim_deal(p_user uuid,p_deal uuid) returns uuid
language plpgsql set search_path = public as $$
declare v_case uuid;
begin
  insert into public.client_service_cases (owner_user_id,intent,source,deal_id,first_name,phone)
  select p_user,case when d.policy_status_standard='Lapse Pending' then 'policy' else 'application' end,
    'deal',d.id,concat_ws(' ',d.client_first_name,d.client_last_name),d.client_phone
  from public.deals d join public.agents a on a.id=d.agent_id and a.user_id=p_user
  where d.id=p_deal and d.duplicate_of_deal_id is null
    and (d.policy_status_standard='Lapse Pending' or (
      d.posted_at>=now()-interval '90 days' and d.policy_status_standard in ('Issued, Not Paid','Approved','Pending','In Review')
    ))
  on conflict (deal_id) do nothing
  returning id into v_case;
  if v_case is null then
    select id into v_case from public.client_service_cases where deal_id=p_deal and owner_user_id=p_user;
  end if;
  return v_case;
end $$;

revoke all on function public.client_service_list(uuid), public.client_service_claim_deal(uuid,uuid) from public, anon, authenticated;
grant execute on function public.client_service_list(uuid), public.client_service_claim_deal(uuid,uuid) to service_role;
