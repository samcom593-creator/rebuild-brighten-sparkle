-- Sam 2026-12-12: "my numbers aren't in the leaderboard". Paul Small (re-post of a premium-failed Ethos
-- number, PR #426) took the carrier link, and v_carrier_dead_site_deals then called it dead from the old
-- failure, so it left v_production_canonical (leaderboard, Slack daily boards, team totals). The old
-- Not Taken post lost the link and counted again. This keeps the failure on the old post.
-- Applied live 2026-12-12 13:00 Phoenix (not recorded). Rehearsed: exactly e930db12 +$3,300 in, d8268cfc -$3,294 out.

-- Sam 2026-12-12 (Paul Small): a premium-failed (Not Taken) number written again is a new sale.
-- The failure an earlier post of the number already carries does not make the re-post dead; the next
-- carrier change does, and so does the same failure still standing 30 days after the re-post.
-- Same rule as carrier-harvester/ethos_status_sync.sql (status sync).
create or replace function public.carrier_failure_predates_repost(p_deal_id uuid, p_bucket text, p_status_on date)
returns boolean language sql stable set search_path to '' as $$
  select coalesce(p_bucket = 'not_taken' and exists (
    select 1 from public.deals d
    where d.id = p_deal_id
      and coalesce(p_status_on, date '1900-01-01') <= (coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date
      and coalesce(d.posted_at, d.created_at) > now() - interval '30 days'
      and exists (select 1 from public.deals o where o.id <> d.id and o.created_at < d.created_at
                  and o.policy_status_standard = 'Not Taken'
                  and public.fn_carrier_pn_key(o.policy_number) = public.fn_carrier_pn_key(d.policy_number))), false)
$$;

create or replace view public.v_carrier_dead_site_deals as
SELECT DISTINCT p.site_deal_id AS deal_id
   FROM public.carrier_book_policies p
  WHERE p.site_deal_id IS NOT NULL AND (p.status_bucket = ANY (ARRAY['not_taken'::text, 'declined'::text, 'abandoned'::text]))
    AND NOT public.carrier_failure_predates_repost(p.site_deal_id, p.status_bucket, coalesce(p.lost_on, p.status_changed_on))
UNION
-- The earlier Not Taken post that a re-post replaced stays dead: the carrier's failure is its own.
SELECT d.id AS deal_id
   FROM public.deals d
   JOIN public.carrier_book_policies p ON p.site_match = 'policy_number' AND p.site_deal_id IS NOT NULL AND p.site_deal_id <> d.id
        AND public.fn_carrier_pn_key(p.policy_number) = public.fn_carrier_pn_key(d.policy_number)
  WHERE d.policy_status_standard = 'Not Taken'
    AND (p.status_bucket = ANY (ARRAY['not_taken'::text, 'declined'::text, 'abandoned'::text]));
