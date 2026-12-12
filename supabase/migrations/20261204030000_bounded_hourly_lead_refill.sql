set local lock_timeout = '2s';

-- A refill needs at most 25 leads. Read just the head of each licensed
-- state/tier from the inventory snapshot before fetching names and flags.
-- Both indexes are narrow and contain only rows eligible for consideration.
create index if not exists mat_lead_pool_refill_newest
on public.mat_lead_pool (source, tier, upper(btrim(state)), lead_age_days asc nulls last, phone10)
where phone10 ~ '^[0-9]{10}$'
  and not coalesce(dnc, false)
  and not coalesce((flags->>'dnc')::boolean, false)
  and not coalesce((flags->>'true_dnc')::boolean, false)
  and not coalesce((flags->>'import_review_required')::boolean, false);

create index if not exists mat_lead_pool_refill_oldest
on public.mat_lead_pool (source, tier, upper(btrim(state)), lead_age_days desc nulls last, phone10)
where phone10 ~ '^[0-9]{10}$'
  and not coalesce(dnc, false)
  and not coalesce((flags->>'dnc')::boolean, false)
  and not coalesce((flags->>'true_dnc')::boolean, false)
  and not coalesce((flags->>'import_review_required')::boolean, false);


-- The existence check below is restricted to candidate client identities. Its
-- expression mirrors the historical sold view, including noncanonical numbers.
create index if not exists refill_native_sale_phone on public.deals
  (right(regexp_replace(coalesce(client_phone,''),'[^0-9]','','g'),10));

-- These arrays are private local variables for the current grant statement.
-- They are built only when an eligible recipient needs leads. The independent
-- live assignment trigger still adjudicates every insert. No client controls
-- the inputs and nothing persists beyond this run.
create or replace function galaxy_operations.refill_book_protections()
returns table(held text[], released text[], sold uuid[], book_snapshot pg_snapshot)
language sql stable security invoker set search_path='public' set jit=off as $$
  select array(select distinct h.phone10 from public.policy_repost_blocked_phones h where h.phone10 is not null),
         array(select distinct r.phone10 from public.released_book_phones r where r.phone10 is not null),
         array(select distinct s.lead_id from public.v_leads_sold_already s where s.lead_id is not null),
         pg_current_snapshot()
$$;
revoke all on function galaxy_operations.refill_book_protections() from public,anon,authenticated,service_role;

-- The current DNC view scans the full lead table to count book-name
-- collisions. Every matching name is suppressed regardless of that count.
-- For membership alone, limiting its source leads to the requested IDs
-- preserves each match, including multiple candidates with the same name.
-- The fingerprint covers the complete canonical definition. On a changed
-- definition the ordinary live view remains authoritative.
create or replace function galaxy_operations.refill_dnc_ids(p_ids uuid[])
returns setof uuid language plpgsql stable security invoker set search_path='public' set jit=off as $$
declare
  view_sql text;
begin
  if coalesce(cardinality(p_ids),0)=0 then return; end if;
  view_sql := rtrim(pg_get_viewdef('public.v_leads_do_not_dial'::regclass,true), E'; \n\r\t');
  if md5(regexp_replace(view_sql,'[[:space:]]+','','g'))='a03c46c63a410ab901e959e2e5398bcc' then
    return query execute 'select v.lead_id from ('||
      replace(view_sql,'FROM client_leads','FROM client_leads WHERE client_leads.id=ANY($1)')||') v' using p_ids;
  else
    return query select d.lead_id from public.v_leads_do_not_dial d where d.lead_id=any(p_ids);
  end if;
end $$;
revoke all on function galaxy_operations.refill_dnc_ids(uuid[]) from public,anon,authenticated,service_role;

create or replace function galaxy_operations.refill_inventory(
  p_states text[], p_limit integer, p_recipe jsonb, p_held text[], p_released text[], p_sold uuid[], p_book_snapshot pg_snapshot
)
 RETURNS TABLE(source text, lead_id uuid, phone10 text, first_name text, last_name text, email text, state text, age integer, tier text, tags text, flags jsonb, lead_age_days integer, under_9mo boolean, slice integer)
 LANGUAGE plpgsql
 STABLE SECURITY INVOKER
 SET search_path TO 'public'
 SET jit TO 'off'
AS $function$
declare
  r jsonb := coalesce(p_recipe, public.fn_lead_blend_recipe());
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 25));
begin
  return query
  with recipe as (
    select (t.ord - 1)::integer as slice, t.e->>'source' as source,
           array(select jsonb_array_elements_text(t.e->'tiers')) as tiers,
           (t.e->>'share')::numeric as share,
           coalesce(t.e->>'order', 'newest') as ord
      from jsonb_array_elements(r) with ordinality t(e, ord)
  ), floors as (
    select rc.slice, floor(rc.share * v_limit)::integer as q from recipe rc
  ), quota as (
    -- floors by share; the rounding remainder goes to the first slice
    select f.slice, f.q + case when f.slice = 0 then v_limit - (select sum(q) from floors) else 0 end as q from floors f
  ), released as materialized (
    select unnest(p_released) as phone10
  ), windows as (
    select rc.*, greatest(40, 4 * q.q) as win
    from recipe rc join quota q using (slice)
  ), shortlist as materialized (
    select rc.slice, rc.ord, h.rid, h.tier_rank
    from windows rc
    cross join lateral (
      -- The global first N must occur in the first N of its own state
      -- and tier. Preserve recipe priority when merging these sorted heads.
      select b.rid, tr.tier_rank, b.lead_age_days, b.phone10
      from (select distinct s.state from unnest(p_states) s(state)) st
      cross join lateral (
        select t.tier, min(t.ord) as tier_rank
        from unnest(rc.tiers) with ordinality t(tier, ord) group by t.tier
      ) tr
      cross join lateral (
        with available as not materialized (
          select p.rid, p.phone10, p.lead_age_days
          from public.mat_lead_pool p
          where p.source = rc.source and p.tier = tr.tier and upper(btrim(p.state)) = st.state
            and p.phone10 ~ '^[0-9]{10}$'
            and not coalesce(p.dnc, false)
            and not coalesce((p.flags->>'dnc')::boolean, false)
            and not coalesce((p.flags->>'true_dnc')::boolean, false)
            and not coalesce((p.flags->>'import_review_required')::boolean, false)
            and (not coalesce((p.flags->>'current_client')::boolean, false)
                 or p.phone10 in (select r.phone10 from released r))
            and not exists (select 1 from public.lead_bundle_items i where i.phone10 = p.phone10 and i.removed_at is null)
        )
        (select a.* from available a where rc.ord = 'oldest'
         order by a.lead_age_days desc nulls last, a.phone10 limit rc.win)
        union all
        (select a.* from available a where rc.ord <> 'oldest'
         order by a.lead_age_days asc nulls last, a.phone10 limit rc.win)
      ) b
      order by tr.tier_rank, case when rc.ord = 'oldest' then -b.lead_age_days else b.lead_age_days end asc nulls last, b.phone10
      limit rc.win
    ) h
  ), window_pick as materialized (
    select p.source, p.lead_id, p.phone10, p.first_name, p.last_name, p.email,
           p.state, p.age, p.tier, p.tags, p.flags, p.lead_age_days, p.under_9mo,
           s.slice, s.ord, s.tier_rank
    from shortlist s join public.mat_lead_pool p using (rid)
  ), ids as (
    select array(select distinct w.lead_id from window_pick w where w.lead_id is not null) as wanted
  ), known_sales as materialized (
    select unnest(p_sold) as lead_id
  ), possible_new_sales as materialized (
    -- An unrelated concurrent transaction must not make every recipient
    -- read the book again. Only native sales can back v_leads_sold_already.
    -- Use its exact phone normalization, then let the live view adjudicate
    -- releases and pending policies for any newly matching identity.
    select distinct l.id as lead_id
    from window_pick w join public.client_leads l on l.id=w.lead_id
    where p_book_snapshot::text is distinct from pg_current_snapshot()::text
      and not exists(select 1 from known_sales s where s.lead_id=l.id)
      and exists(select 1 from public.deals d
                 where right(regexp_replace(coalesce(d.client_phone,''),'[^0-9]','','g'),10)=l.phone_digits)
  ), sup as materialized (
    select d.lead_id from ids cross join lateral galaxy_operations.refill_dnc_ids(ids.wanted) d(lead_id)
    union all select s.lead_id from known_sales s
    union all
    select s.lead_id from public.v_leads_sold_already s
    where exists(select 1 from possible_new_sales)
      and s.lead_id = any(array(select n.lead_id from possible_new_sales n))
  ), held_phones as materialized (
    select unnest(p_held) as phone10
  ), cand as (
    select w.* from window_pick w
     where (not coalesce((w.flags->>'current_client')::boolean,false)
            or p_book_snapshot::text = pg_current_snapshot()::text
            or w.phone10 in (select live.phone10 from public.released_book_phones live))
       and w.phone10 not in (select h.phone10 from held_phones h)
       and (w.flags->>'replaced_phone10' is null or w.flags->>'replaced_phone10' not in (select h.phone10 from held_phones h))
       and not exists (select 1 from public.lead_bundle_items i where i.phone10 = w.phone10 and i.status = 'do_not_call')
       and not exists (select 1 from public.lead_contact_dnc d where d.phone10 = w.phone10)
       and not exists (select 1 from public.readymode_dialer_calls c
                        where c.lead_phone10 = w.phone10 and lower(coalesce(c.disposition, '')) = 'do not call')
       and not exists (select 1 from public.lead_resale_ledger rl where rl.phone10 = w.phone10)
       and (w.lead_id is null or not exists (select 1 from sup s where s.lead_id = w.lead_id))
  ), one as (
    -- one row per phone: the earliest slice that holds it wins, then the best tier in that slice
    select c.*, row_number() over (partition by c.phone10 order by c.slice, c.tier_rank, c.lead_age_days asc nulls last) as pr
      from cand c
  ), ranked as (
    select o.*, row_number() over (
             partition by o.slice
             order by o.tier_rank,
                      case when o.ord = 'oldest' then -o.lead_age_days else o.lead_age_days end asc nulls last,
                      o.phone10) as rn
      from one o where o.pr = 1
  ), primary_pick as (
    select k.* from ranked k join quota q on q.slice = k.slice where k.rn <= q.q
  ), short as (
    select v_limit - count(*) as n from primary_pick
  ), spill as (
    select k.* from ranked k
     where not exists (select 1 from primary_pick pp where pp.phone10 = k.phone10)
     order by k.slice, k.rn
     limit (select greatest(0, n) from short)
  )
  select x.source, x.lead_id, x.phone10, x.first_name, x.last_name, x.email, x.state, x.age, x.tier, x.tags,
         x.flags, x.lead_age_days, x.under_9mo, x.slice
    from (select * from primary_pick union all select * from spill) x
   order by x.slice, x.rn;
end;
$function$;

revoke all on function galaxy_operations.refill_inventory(text[],integer,jsonb,text[],text[],uuid[],pg_snapshot)
  from public,anon,authenticated,service_role;

-- Other service callers keep the same signature, return columns and grants.
CREATE OR REPLACE FUNCTION public.fn_lead_blend_inventory(p_states text[], p_limit integer DEFAULT 25, p_recipe jsonb DEFAULT NULL::jsonb)
 RETURNS TABLE(source text, lead_id uuid, phone10 text, first_name text, last_name text, email text, state text, age integer, tier text, tags text, flags jsonb, lead_age_days integer, under_9mo boolean, slice integer)
 language plpgsql stable security definer set search_path='' set jit=off as $$
begin
  if coalesce(cardinality(array_remove(p_states,null::text)),0)=0 then return; end if;
  return query select i.* from galaxy_operations.refill_book_protections() b
    cross join lateral galaxy_operations.refill_inventory(p_states,p_limit,p_recipe,b.held,b.released,b.sold,b.book_snapshot) i;
end $$;

-- Keep installed eligibility, recency, caps, receipts and other concurrent
-- rollout changes intact. Refuse unfamiliar code instead of dropping guards.
do $migration$
declare
  body text:=pg_get_functiondef('public.fn_grant_morning_leads(boolean,integer,uuid)'::regprocedure);
  edit record;
begin
  for edit in select * from (values
    ('  v_mix jsonb;', E'  v_mix jsonb;\n  v_book record;\n  v_book_loaded boolean := false;'),
    ('    insert into public.lead_bundles (name, format, criteria, note, created_by)',
     E'    if not v_book_loaded then\n      select * into strict v_book from galaxy_operations.refill_book_protections();\n      v_book_loaded := true;\n    end if;\n\n    insert into public.lead_bundles (name, format, criteria, note, created_by)'),
    ('public.fn_lead_blend_inventory(c.license_states, v_need, v_recipe)',
     'galaxy_operations.refill_inventory(c.license_states, v_need, v_recipe, v_book.held, v_book.released, v_book.sold, v_book.book_snapshot)')
  ) e(anchor,replacement) loop
    continue when position(edit.replacement in body)>0;
    if length(body)-length(replace(body,edit.anchor,''))<>length(edit.anchor) then
      raise exception 'Unrecognized morning grant definition near %',edit.anchor;
    end if;
    body:=replace(body,edit.anchor,edit.replacement);
  end loop;
  execute body;
end $migration$;
