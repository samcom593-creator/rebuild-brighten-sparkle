-- Lead Manager drop: pick past held leads instead of coming up short.
-- lead_pool_assign chose exactly p_limit phones from the 10-minute preview snapshot, then dropped the ones the
-- live check still found free. Any held/blocked phone in that first slice made the pack short, and a slice that was
-- all held raised "No assignable leads remain" while hundreds more were assignable further down (Sam, 2026-12-09
-- 09:47: a 300 pack for Myles failed, the same filters delivered 300 seventeen seconds later).
-- Now it reads up to twice the pack (+100) from the snapshot; the final `limit p_limit` still caps the pack.
DO $patch$
DECLARE d text; before text;
BEGIN
  SELECT pg_get_functiondef('public.lead_pool_assign(text,jsonb,integer,uuid,text,text)'::regprocedure) INTO d;
  before := d;
  d := replace(d, E'        limit p_limit\n      )\n      select m.* from public.lead_pool_candidates_for_phones(',
                  E'        limit least(p_limit * 2 + 100, 10100)\n      )\n      select m.* from public.lead_pool_candidates_for_phones(');
  IF d = before THEN RAISE EXCEPTION 'lead_pool_assign: selected_phones limit not found; definition changed'; END IF;
  EXECUTE d;
END
$patch$;
