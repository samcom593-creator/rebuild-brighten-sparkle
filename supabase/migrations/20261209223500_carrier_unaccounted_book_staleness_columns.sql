-- The owner's "written at the carrier, not on Galaxy" list also says how old each carrier's book is.
-- This change went onto production by hand on 2026-12-09 (recorded as 20261209211206 with no file here, which
-- stopped every database deploy until that record was cleared). This file is the same statement, so the
-- repo matches production. Safe to run again: it replaces the view with the definition already live.
CREATE OR REPLACE VIEW public.v_carrier_unaccounted AS
SELECT COALESCE(p.policy_number, p.policy_key) AS policy_number,
       CASE WHEN p.carrier = 'Chubb'::text THEN 'Combined'::text ELSE p.carrier END AS carrier,
       p.underwriter AS region,
       COALESCE(a.display_name, p.agent_name) AS agent,
       COALESCE(p.sold_on, p.effective_on) AS ref_date,
       p.annual_premium AS comp_amount,
       public.fn_carrier_status_label(p.status_bucket) AS status,
       f.last_ok_at AS book_last_ok_at,
       f.hours_stale AS book_hours_stale,
       (f.hours_stale > 72.0) AS book_is_stale
FROM public.carrier_book_policies p
  LEFT JOIN public.agents a ON a.id = p.agent_id
  LEFT JOIN public.v_carrier_book_freshness f ON f.carrier = p.carrier
WHERE p.site_match IS NULL AND public.fn_carrier_bucket_written(p.status_bucket);

revoke all on public.v_carrier_unaccounted from anon, public, authenticated;
