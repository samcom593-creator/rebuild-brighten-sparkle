-- Keep Pipeline attribution separate from legacy numeric InsuraCloud IDs and deal status.
create table public.pipeline_lead_origins (
  client_id uuid not null references public.agentlink_clients(id) on delete cascade,
  lead_item_id uuid not null references public.lead_bundle_items(id) on delete cascade,
  category text not null,
  campaign text,
  lead_file text,
  linked_at timestamptz not null default now(),
  primary key (client_id, lead_item_id)
);

create table public.deal_pipeline_attribution (
  deal_id uuid primary key references public.deals(id) on delete cascade,
  client_id uuid references public.agentlink_clients(id) on delete set null,
  lead_item_id uuid references public.lead_bundle_items(id) on delete set null,
  category text,
  campaign text,
  lead_file text,
  linked_at timestamptz not null default now()
);
alter table public.pipeline_lead_origins enable row level security;
alter table public.deal_pipeline_attribution enable row level security;
revoke all on public.pipeline_lead_origins, public.deal_pipeline_attribution from public, anon, authenticated;

create or replace function public.my_lead_to_pipeline(p_item uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not exists (
    select 1 from public.my_lead_phone_grant(p_item) g
    join public.lead_phone_reveals r on r.grant_id=g.grant_id and r.phone10=g.phone10
    where r.item_id=p_item and r.actor=auth.uid()
  ) then
    raise exception 'Reveal the assigned number before adding this lead to your pipeline.' using errcode = '42501';
  end if;

  v_result := public.my_lead_to_pipeline_raw(p_item);
  insert into public.pipeline_lead_origins (client_id, lead_item_id, category, campaign, lead_file)
  select c.id, i.id, coalesce(i.source_kind, 'unknown'),
    case when i.source_kind='dialer' and (jsonb_typeof(i.attrs->'campaigns') is distinct from 'array'
      or (select count(distinct x) from jsonb_array_elements_text(
        case when jsonb_typeof(i.attrs->'campaigns')='array' then i.attrs->'campaigns' else '[]'::jsonb end) x) <= 1)
      then nullif(btrim(i.attrs->>'campaign'), '') end,
    case when i.source_kind='dialer' then nullif(btrim(i.attrs->>'source_file'), '') end
  from public.lead_bundle_items i
  join public.agentlink_clients c on c.id = (v_result->>'client_id')::uuid
  where i.id=p_item
  on conflict (client_id, lead_item_id) do nothing;
  return v_result;
end;
$$;

-- Record the link on the same transaction and resume path as the existing receipt.
alter function public.submit_apex_deal(uuid,jsonb,uuid) rename to submit_apex_deal_without_pipeline_attribution;
revoke all on function public.submit_apex_deal_without_pipeline_attribution(uuid,jsonb,uuid)
  from public, anon, authenticated, service_role;

create function public.submit_apex_deal(
  p_idempotency_key uuid, p_payload jsonb, p_agent_id uuid default null
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_client uuid;
begin
  v_receipt := public.submit_apex_deal_without_pipeline_attribution(p_idempotency_key,p_payload,p_agent_id);
  if coalesce(p_payload->>'pipelineClientId','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    or coalesce(v_receipt->>'dealId','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    or coalesce(v_receipt->>'status','')='already_recorded' then
    return v_receipt;
  end if;
  v_client := (p_payload->>'pipelineClientId')::uuid;
  if public.fn_can_access_pipeline_client(v_client) is not true then
    return v_receipt;
  end if;

  insert into public.deal_pipeline_attribution(deal_id,client_id,lead_item_id,category,campaign,lead_file)
  select d.id,c.id,o.lead_item_id,o.category,o.campaign,o.lead_file
  from public.deals d
  join public.agentlink_clients c on c.id=v_client and c.agent_id=d.agent_id
  left join lateral (
    select r.lead_item_id,r.category,r.campaign,r.lead_file
    from public.pipeline_lead_origins r
    where r.client_id=c.id and r.linked_at <= d.created_at
      and 1=(select count(*) from public.pipeline_lead_origins x
        where x.client_id=c.id and x.linked_at <= d.created_at)
  ) o on true
  where d.id=(v_receipt->>'dealId')::uuid
    and d.submitted_by_user_id=auth.uid() and d.idempotency_key=p_idempotency_key
    and exists (select 1 from public.deal_drafts k where k.owner_user_id=d.submitted_by_user_id
      and k.idempotency_key=d.idempotency_key and k.payload->>'pipelineClientId'=v_client::text)
    and public.deal_coverage_name(d.client_first_name,d.client_last_name) =
      public.deal_coverage_name(c.first_name,c.last_name)
    and length(public.deal_coverage_phone(d.client_phone))>=10
    and public.deal_coverage_phone(d.client_phone)=public.deal_coverage_phone(c.phone)
    and (c.date_of_birth is null or c.date_of_birth=d.client_dob)
  on conflict (deal_id) do nothing;
  return v_receipt || jsonb_build_object('pipelineLinked', exists (
    select 1 from public.deal_pipeline_attribution x
    where x.deal_id=(v_receipt->>'dealId')::uuid and x.client_id=v_client
  ));
end;
$$;
revoke all on function public.submit_apex_deal(uuid,jsonb,uuid) from public, anon, authenticated, service_role;
grant execute on function public.submit_apex_deal(uuid,jsonb,uuid) to authenticated, service_role;
