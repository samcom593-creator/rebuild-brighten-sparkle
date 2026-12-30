-- Return only the agent names already visible through the posted split reader.
create function public.book_deal_partner_names(p_deal_ids uuid[])
returns table (deal_id uuid, writer_name text, partner_name text)
language sql stable security invoker set search_path = '' as $$
  select split.deal_id, split.writer_name, split.partner_name
  from (
    select distinct ids.id
    from unnest(p_deal_ids) as ids(id)
    limit 100
  ) requested
  cross join lateral public.posted_deal_split(requested.id) split;
$$;

revoke all on function public.book_deal_partner_names(uuid[]) from public, anon;
grant execute on function public.book_deal_partner_names(uuid[]) to authenticated;
