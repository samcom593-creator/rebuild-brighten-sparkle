-- Aggregate the purchased leads and first calls in one pass. The original
-- privileges, caller check, canonical book and Phoenix posting-day rule apply.
create or replace function public.lead_state_yield()
returns table(
  state text,
  leads_bought integer,
  never_called integer,
  leads_dialed integer,
  dialed_sales integer,
  area_checked integer,
  area_matched integer,
  calls_since date,
  lists_loaded date
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
#variable_conflict use_column
begin
  if not coalesce(public.api_is_full_reader(), false) then
    raise exception 'Only the full-book readers can read the lead lists.' using errcode = '42501';
  end if;

  return query
  with first_calls as materialized (
    select c.lead_phone10 as phone10, min(c.call_started_at) as first_call
    from public.readymode_dialer_calls c
    where c.lead_phone10 is not null
    group by c.lead_phone10
  ), dial as (
    select phone10, first_call from first_calls where phone10 ~ '^[2-9][0-9]{2}[2-9][0-9]{6}$'
  ), lists as (
    select l.phone_digits as phone10, l.state, l.created_at, true as bought
    from public.client_leads l
    where l.source_file is distinct from 'ethos_customers'
  ), phones as materialized (
    select coalesce(l.phone10, d.phone10) as phone10, l.state as raw_state, ac.state as area_state,
           l.bought is true as bought, d.phone10 is not null as dialed, d.first_call, l.created_at
    from lists l
    full join dial d on d.phone10 = l.phone10
    left join public.us_area_codes ac on ac.area_code = case
      when d.phone10 is not null then left(d.phone10, 3)
      when l.phone10 ~ '^[2-9][0-9]{2}[2-9][0-9]{6}$' then left(l.phone10, 3) end
  ), grouped as materialized (
    -- State spelling, area and call status determine all inventory totals.
    -- All leads in a group share the same normalized state.
    select public.us_state_code(raw_state) as list_state, area_state, bought, dialed,
           count(*) as n, min(first_call) as first_call, max(created_at) as created_at
    from phones
    group by raw_state, area_state, bought, dialed
  ),
  book_phone as materialized (
    select book.row_key, book.posted_date,
           -- book-row-phone: begin
           coalesce(
             nullif(right(regexp_replace(coalesce(nd2.client_phone, ''), '\D', '', 'g'), 10), ''),
             nullif(right(regexp_replace(coalesce(rec.phone, ''), '\D', '', 'g'), 10), ''),
             dp.phone10
           ) as phone10,
           -- book-row-phone: end
           book.origin
      from public.v_book_of_business book
      -- book-row-joins: begin
      left join public.deals nd2
        on nd2.id = case when book.origin = 'apex_native' then book.row_key::uuid end
      left join public.agentlink_book rab
        on rab.deal_key = case when book.origin = 'agentlink' then book.row_key end
      left join public.agentlink_clients rec
        on rec.insuracloud_pipeline_client_id = rab.pipeline_client_id
      left join (
        -- The posted deal with the same policy number and client, for an AgentLink row: 72 policy numbers are
        -- shared by more than one client, so the client must match too.
        select distinct on (btrim(d.policy_number), public.book_flip_client_key(concat_ws(' ', d.client_first_name, d.client_last_name), null::integer, null::text))
               btrim(d.policy_number) as policy_number,
               public.book_flip_client_key(concat_ws(' ', d.client_first_name, d.client_last_name), null::integer, null::text) as client_key,
               nullif(right(regexp_replace(d.client_phone, '\D', '', 'g'), 10), '') as phone10
          from public.deals d
         where nullif(btrim(d.policy_number), '') is not null
           and nullif(btrim(d.client_phone), '') is not null
         order by btrim(d.policy_number),
                  public.book_flip_client_key(concat_ws(' ', d.client_first_name, d.client_last_name), null::integer, null::text),
                  d.updated_at desc nulls last, d.id
      ) dp
        on book.origin = 'agentlink'
       and dp.policy_number = btrim(book.policy_number)
       and dp.client_key = public.book_flip_client_key(book.client_name, null::integer, null::text)
      -- book-row-joins: end
      -- These are the only origins with a client phone in the lookup above.
      where book.origin in ('apex_native', 'agentlink')
  ),
  sales as (
    select coalesce(public.us_state_code(p.raw_state), p.area_state) as state, count(distinct b.row_key)::integer as n
    from book_phone b
    join phones p on p.phone10 = b.phone10 and p.dialed
    where b.posted_date >= (p.first_call at time zone 'America/Phoenix')::date
    group by 1
  ), dialed_by_state as (
    select coalesce(list_state, area_state) as state, sum(n)::integer as n
    from grouped where dialed group by 1
  ), lists_by_state as (
    select list_state as state, sum(n)::integer as bought,
           (sum(n) filter (where not dialed))::integer as never_called,
           (sum(n) filter (where area_state is not null))::integer as area_checked,
           (sum(n) filter (where area_state = list_state))::integer as area_matched
    from grouped where bought group by 1
  ), states as (
    select state from lists_by_state union select state from dialed_by_state union select state from sales
  ), span as (
    select (min(first_call) at time zone 'America/Phoenix')::date as calls_since,
           (max(created_at) at time zone 'America/Phoenix')::date as lists_loaded
    from grouped
  )
  select st.state,
         coalesce(lb.bought, 0),
         coalesce(lb.never_called, 0),
         coalesce(ds.n, 0),
         coalesce(s.n, 0),
         coalesce(lb.area_checked, 0),
         coalesce(lb.area_matched, 0),
         sp.calls_since,
         sp.lists_loaded
    from states st
   cross join span sp
    left join lists_by_state lb on lb.state is not distinct from st.state
    left join dialed_by_state ds on ds.state is not distinct from st.state
    left join sales s on s.state is not distinct from st.state
   order by st.state nulls last;
end;
$function$;
