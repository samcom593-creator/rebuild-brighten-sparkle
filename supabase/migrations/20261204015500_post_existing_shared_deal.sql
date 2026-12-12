-- A writer who omitted a split can attach it to the original posted application.
-- The named partner acknowledges that row without copying the insured or resubmitting the policy.
create function public.attach_posted_deal_partner(
  p_deal_id uuid, p_partner_id uuid, p_writer_share numeric, p_used_partner_portal boolean
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  writer uuid;
  partner_name text;
  saved public.deal_comp_splits;
begin
  select d.agent_id into writer from public.deals d
  where d.id = p_deal_id and d.agent_id in (select public.pipeline_my_writer_ids())
    and d.source::text = 'apex_native' and d.posted_at is not null and d.duplicate_of_deal_id is null
  for update;
  if writer is null then raise exception 'Only the writing agent can add a partner to this posted deal.' using errcode = '42501'; end if;
  if p_used_partner_portal is null or p_writer_share is not null and
      (p_writer_share not between 0.01 and 99.99 or p_writer_share <> round(p_writer_share,2)) then
    raise exception 'Use the agreed writer share, or leave it pending.' using errcode = '22023';
  end if;

  select a.display_name into partner_name from public.agents a where a.id = p_partner_id
    and not public.fn_user_login_blocked(a.user_id) and not public.fn_user_is_suspended(a.user_id)
    and not public.fn_agent_is_suspended(a.id);
  if partner_name is null or not exists (select 1 from public.deal_split_partner_candidates(writer,partner_name) candidate
                                         where candidate.agent_id = p_partner_id) then
    raise exception 'Choose an eligible split partner.' using errcode = '22023';
  end if;

  insert into public.deal_comp_splits(deal_id,posting_agent_id,partner_agent_id,posting_share_percent,used_partner_portal)
  values (p_deal_id,writer,p_partner_id,p_writer_share,p_used_partner_portal)
  on conflict (deal_id) do nothing;
  select * into strict saved from public.deal_comp_splits where deal_id=p_deal_id;
  if saved.posting_agent_id <> writer or saved.partner_agent_id <> p_partner_id
      or saved.posting_share_percent is distinct from p_writer_share or saved.used_partner_portal <> p_used_partner_portal then
    raise exception 'A split is already recorded for this application. Refresh to see it.' using errcode = '22023';
  end if;
  return p_deal_id;
end $$;

create function public.my_pending_shared_deals() returns table (
  deal_id uuid, writer_name text, carrier_name text, product text, sale_date date, partner_percent numeric
) language sql stable security definer set search_path = '' as $$
  select d.id,a.display_name,c.name,d.product_sold,d.application_date,100-s.posting_share_percent
  from public.deal_comp_splits s join public.deals d on d.id=s.deal_id and d.agent_id=s.posting_agent_id
  join public.agents a on a.id=s.posting_agent_id left join public.carriers c on c.id=d.carrier_id
  where s.partner_agent_id in (select public.pipeline_my_writer_ids()) and s.partner_posted_at is null
    and d.source::text='apex_native' and d.posted_at is not null and d.duplicate_of_deal_id is null
  order by d.posted_at desc,d.id
$$;

create function public.post_my_shared_deal(p_deal_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare posted timestamptz;
begin
  -- Both the original form and this shortcut acknowledge this same split row.
  select s.partner_posted_at into posted from public.deal_comp_splits s
  join public.deals d on d.id=s.deal_id and d.agent_id=s.posting_agent_id
  where s.deal_id=p_deal_id and s.partner_agent_id in (select public.pipeline_my_writer_ids())
    and d.source::text='apex_native' and d.posted_at is not null and d.duplicate_of_deal_id is null
  for update of s;
  if not found then raise exception 'Only the named split partner can post this share.' using errcode = '42501'; end if;
  if posted is null then
    update public.deal_comp_splits set partner_posted_at=now() where deal_id=p_deal_id;
  end if;
  return p_deal_id;
end $$;

revoke all on function public.attach_posted_deal_partner(uuid,uuid,numeric,boolean),public.my_pending_shared_deals(),public.post_my_shared_deal(uuid) from public, anon;
grant execute on function public.attach_posted_deal_partner(uuid,uuid,numeric,boolean),public.my_pending_shared_deals(),public.post_my_shared_deal(uuid) to authenticated;
notify pgrst,'reload schema';
