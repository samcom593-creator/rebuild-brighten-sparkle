-- Selective lead filters underestimate row counts and choose nested-loop anti joins.
-- Hash the non-null hold set once instead of rescanning it for every candidate.
-- Explicit null branches preserve NOT EXISTS semantics for absent phone aliases.
-- All current protection sources, import review evidence and privileges remain.
set local lock_timeout='2s';

create or replace view public.cached_book_lead_candidates with (security_invoker=true) as
with held as materialized (select h.phone10 from public.policy_repost_blocked_phones h where h.phone10 is not null),
base as (
  select m.source,m.lead_id,m.phone10,m.first_name,m.last_name,m.email,m.state,m.age,m.tier,m.tags,
         m.flags,m.lead_age_days,m.under_9mo,
         f.flag_true_dnc or d.phone10 is not null or old_dnc.phone10 is not null as true_dnc,
         f.current_client,
         case when f.needs_review and reviewed.lead_id is not null then exists(
           select 1 from public.mat_lead_pool other where other.phone10=m.phone10
             and other.flags @> '{"import_review_required":true}'
             and galaxy_operations.import_review_active(other.source,other.lead_id,other.phone10,other.flags)
         ) else f.needs_review end as needs_review,
         exists(select 1 from public.lead_resale_ledger r where r.phone10=m.phone10) as already_sold,
         exists(select 1 from public.lead_bundle_items i where i.phone10=m.phone10 and i.removed_at is null) as in_bundle
  from public.mat_lead_pool m
  join public.mat_lead_pool_slim f on f.rid=m.rid and f.source=m.source and f.phone10=m.phone10
  left join galaxy_operations.reviewed_lead_imports reviewed on reviewed.phone10=m.phone10
  left join public.lead_contact_dnc d on d.phone10=m.phone10
  left join public.lead_contact_dnc old_dnc on old_dnc.phone10=m.flags->>'replaced_phone10'
  where not exists(select 1 from public.v_recent_pending_policy_leads recent
                   where m.source='marketing' and recent.lead_id=m.lead_id)
  union all select * from public.v_recent_pending_policy_candidates
)
select b.* from base b
where (b.phone10 is null or b.phone10 not in (select phone10 from held))
  and (b.flags->>'replaced_phone10' is null
    or b.flags->>'replaced_phone10' not in (select phone10 from held));

