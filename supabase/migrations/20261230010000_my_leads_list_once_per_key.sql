-- My Leads opens faster: my_lead_bundles() averaged 625 ms over 1,824 calls, the slowest read behind that screen.
-- Two pieces of work were repeated per lead when their answer does not change:
--   1. my_lead_bundles_raw ran lead_calling_window for every lead; it depends only on state and area code.
--   2. my_lead_bundles cleaned up the lead's original-agent name again for every agent on the roster.
-- Checked on production in rolled-back transactions, all 39 agents who hold leads: same rows and values, about half
-- the time in total, 2 to 4 times faster on most longer lists. Leads that tie on every sort key now keep one fixed order.
-- Edits the live bodies in place (like #576, which adds a line to my_lead_bundles) so neither change can undo the other.
do $migration$
declare
  edit record;
  body text;
  hits integer;
begin
  for edit in select * from (values
    ('my_lead_bundles_raw()',
      $a$AS $function$
  select i.id,$a$,
      $b$AS $function$
  -- Calling hours depend only on the state and the area code, so work them out once per pair, not once per lead.
  with calling as materialized (
    select k.state, k.area, cw.callable, cw.opens_at
    from (select distinct i.state, left(regexp_replace(coalesce(i.phone10, ''), '[^0-9]', '', 'g'), 3) as area
          from public.lead_bundle_grants g
          join public.lead_bundle_items i on i.bundle_id = g.bundle_id and i.removed_at is null
          where g.user_id = auth.uid() and g.revoked_at is null) k
    cross join lateral public.lead_calling_window(k.state, k.area) cw
  )
  select i.id,$b$),
    ('my_lead_bundles_raw()',
      $a$cross join lateral public.lead_calling_window(i.state, i.phone10) w$a$,
      $b$join calling w on w.area = left(regexp_replace(coalesce(i.phone10, ''), '[^0-9]', '', 'g'), 3) and w.state is not distinct from i.state$b$),
    ('my_lead_bundles_raw()',
      $a$i.last_dialed_at desc nulls last
$a$,
      $b$i.last_dialed_at desc nulls last, i.id
$b$),
    ('my_lead_bundles()',
      $a$from public.my_lead_bundles_raw() r
$a$,
      $b$from public.my_lead_bundles_raw() with ordinality r
$b$),
    ('my_lead_bundles()',
      $a$ left join by_name n on btrim(cl.original_agent) ~ '[[:space:]]'
   and n.name_key=regexp_replace(lower(btrim(cl.original_agent)), '[^a-z0-9]+', '', 'g')$a$,
      $b$ -- One clean-up of the name per lead (offset 0 keeps it from being repeated for every agent on the roster).
 left join lateral (
   select case when btrim(cl.original_agent) ~ '[[:space:]]'
     then regexp_replace(lower(btrim(cl.original_agent)), '[^a-z0-9]+', '', 'g') end as name_key
   offset 0
 ) lead_agent on true
 left join by_name n on n.name_key=lead_agent.name_key$b$),
    ('my_lead_bundles()',
      $a$ ) life on true;$a$,
      $b$ ) life on true
 order by r.ordinality;$b$)
  ) as e(sig, anchor, replacement)
  loop
    body := pg_get_functiondef(('public.' || edit.sig)::regprocedure);
    if position(edit.replacement in body) > 0 then continue; end if;
    hits := (length(body) - length(replace(body, edit.anchor, ''))) / length(edit.anchor);
    if hits <> 1 then
      raise exception 'My Leads list: expected 1 place to edit in %, found %. Text: %', edit.sig, hits, edit.anchor;
    end if;
    execute replace(body, edit.anchor, edit.replacement);
  end loop;
end
$migration$;
