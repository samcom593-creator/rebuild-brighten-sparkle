-- Recruit alerts open the person's Call now card (2026-12-09).
--
-- fn_recruit_sla_pager() pages the owner when a recruit has waited 15 business minutes with no
-- human contact. Its link went to the top of the call list, so the owner still had to find the
-- person. It now opens /dashboard/recruiting/call-now?person=<application id>: that person's card,
-- with the Call button and one-tap outcomes. The batch page opens Call now itself.
--
-- The live function is patched in place (pg_get_functiondef + replace) so nothing else in it can
-- drift from what runs today. Safe to run twice: a second run finds the new text and does nothing.
-- If the live text holds neither the old nor the new wording, the migration stops instead of
-- pretending it applied.
do $$
declare
  v_def text := pg_get_functiondef('public.fn_recruit_sla_pager()'::regprocedure);
  v_new text := v_def;
  r record;
begin
  for r in
    select * from (values
      ($o$' min ago. No human contact yet. Open the recruiting queue: ' || c_link;$o$,
       $n$' min ago. No human contact yet. Tap to call: ' || c_link || '/call-now?person=' || r.id;$n$),
      ($o$' has not logged contact. Open: ' || c_link;$o$,
       $n$' has not logged contact. Tap to call: ' || c_link || '/call-now?person=' || r.id;$n$),
      ($o$'/dashboard/recruiting', 'high', jsonb_build_object('application_id', r.id));$o$,
       $n$'/dashboard/recruiting/call-now?person=' || r.id, 'high', jsonb_build_object('application_id', r.id));$n$),
      ($o$' recruits applied with no human contact yet. Open the recruiting queue: ' || c_link,$o$,
       $n$' recruits applied with no human contact yet. Start calling: ' || c_link || '/call-now',$n$)
    ) as t(old_text, new_text)
  loop
    if position(r.old_text in v_new) > 0 then
      v_new := replace(v_new, r.old_text, r.new_text);
    elsif position(r.new_text in v_new) = 0 then
      raise exception 'fn_recruit_sla_pager: expected text not found: %', r.old_text;
    end if;
  end loop;

  if v_new is distinct from v_def then
    execute v_new;
  end if;
end
$$;
