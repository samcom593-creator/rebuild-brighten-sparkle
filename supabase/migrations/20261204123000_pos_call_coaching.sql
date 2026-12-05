-- Match the current POS campaign by phone. Only the approved training projection
-- crosses the agent boundary. Raw recordings and lead identities stay private.
create or replace function public.pos_training_examples(p_kind text)
returns setof jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not coalesce(public.can_view_sold_calls() or public.is_active_agent_login(), false) then return; end if;
  return query
  with examples as materialized (
    select to_jsonb(r) as item, r.call_id, r.ordinality as position
      from public.call_training_library() with ordinality r where p_kind='calls'
    union all
    select to_jsonb(r), r.call_id, r.ordinality
      from public.call_training_objections() with ordinality r where p_kind='objections'
  )
  select e.item - 'ordinality' from examples e
  join public.readymode_dialer_calls c on c.id=e.call_id
  where exists (select 1 from public.readymode_leads l where l.campaign='POS'
    and length(l.phone10)=10 and l.phone10=right(regexp_replace(c.lead_phone,'[^0-9]','','g'),10))
  order by e.position;
end;
$$;

create or replace function public.pos_call_activity()
returns table (logged_calls bigint, recording_links bigint, graded_calls bigint, marked_sold bigint)
language plpgsql stable security definer set search_path=public as $$
begin
  if not coalesce(public.has_role(auth.uid(),'admin'), false) then return; end if;
  return query select count(*),count(nullif(c.recording_url,'')),
    count(*) filter(where exists(select 1 from public.readymode_call_analysis g where g.call_id=c.id and g.model='grade-v1')),
    count(*) filter(where lower(c.disposition)='completed sale')
  from public.readymode_dialer_calls c where exists (
    select 1 from public.readymode_leads l where l.campaign='POS' and length(l.phone10)=10
      and l.phone10=right(regexp_replace(c.lead_phone,'[^0-9]','','g'),10));
end;
$$;
revoke all on function public.pos_training_examples(text), public.pos_call_activity() from public, anon;
grant execute on function public.pos_training_examples(text), public.pos_call_activity() to authenticated;
