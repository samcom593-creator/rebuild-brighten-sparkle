-- Read-only production proof for migration
-- 20261203032700_keep_supplied_chargeback_date_and_name_license_alerts.sql
--
-- Three SELECT statements. Run them ONE AT A TIME, before the migration is
-- applied and again after. Nothing here writes, sends, or calls either function
-- that the migration replaces. Statements 1 and 2 read two or three catalog rows.
-- Statement 3 reads the license alerts already queued for the owner (the audit
-- counted 13 on 2026-12-02), filtered on kind, the leading column of
-- hire_lane_email_outbox_recipient_idx, and looks up each person by primary key
-- or by the unique profiles.user_id.
--
-- scripts/test-chargeback-date-and-license-name.mjs runs these same statements
-- against the isolated fixture, before and after the migration, so a statement
-- that no longer parses or a verdict that no longer matches fails CI.

-- 1. Which body is live, and are owner, grants, definer setting and search_path
--    untouched?
--    Before: body = 'original' on both rows.  After: body = 'fixed' on both rows.
--    Both times: owner postgres, acl {postgres=X/postgres,service_role=X/postgres},
--    security_definer true, settings {"search_path=\"\""} for the stamp (an empty
--    search_path) and {search_path=public} for the handoff.
--    The handoff hashes include current main's Galaxy booking URL from PR #207.
--    'OTHER' means the function was edited by hand since 2026-12-02: stop and
--    compare pg_get_functiondef with the migration before trusting anything else.
select p.pronamespace::regnamespace::text || '.' || p.proname as fn,
       case md5(p.prosrc)
         when '59564e24e8a0ec2da94a6f51a7067f6c' then 'original'
         when 'b2f8cdd7453dd3937cee05073d2a10a3' then 'original'
         when 'f52e877e71c9d64c83a4d9b23d0120e3' then 'original'
         when '10beb8a04592cfae3ade89756eee2e5f' then 'fixed'
         when 'd0f19d57b0111be1d354326be4cfd628' then 'fixed'
         else 'OTHER'
       end as body,
       p.proowner::regrole::text as owner,
       p.proacl::text as acl,
       p.prosecdef as security_definer,
       p.proconfig::text as settings
from pg_proc p
where p.oid in ('public.stamp_policy_repost_chargeback()'::regprocedure,
                'public.fn_recruit_license_handoff(uuid,uuid,boolean)'::regprocedure)
order by 1;

-- 2. The triggers that call them are the same three, all enabled ('O'), with the
--    same definitions before and after. The migration does not touch a trigger.
select (select c.relname from pg_class c where c.oid = t.tgrelid) as on_table,
       t.tgname as trigger_name,
       t.tgenabled as enabled,
       pg_get_triggerdef(t.oid) as definition
from pg_trigger t
where not t.tgisinternal
  and ((t.tgrelid = 'public.deals'::regclass and t.tgname = 'stamp_policy_repost_chargeback')
    or (t.tgrelid = 'public.agents'::regclass and t.tgname = 'trg_recruit_license_hire')
    or (t.tgrelid = 'public.applications'::regclass and t.tgname = 'trg_recruit_license_application'))
order by 1, 2;

-- 3. Every license alert already queued for the owner, with the name the new
--    rule resolves for that person today. The rule is the migration's, in the
--    same order: application name, profile linked to the agent row, profile
--    linked to the agent's login, name on the agent row, then the generic label.
--    Expect: every row whose subject_sent ends in 'Galaxy hire' shows a real
--    name under name_under_new_rule. A row that still says 'Galaxy hire' there is
--    a person with no name on file anywhere, which this migration cannot fix.
--    The result is the same before and after the migration: it is a replay of
--    the rule over existing rows, not a call to the function.
select o.created_at,
       o.subject as subject_sent,
       o.meta->>'license_state' as license_state,
       o.meta->>'agent_id' as agent_id,
       o.meta->>'application_id' as application_id,
       coalesce(
         nullif(btrim(concat_ws(' ', ap.first_name, ap.last_name)), ''),
         nullif(btrim(pp.full_name), ''),
         nullif(btrim(pu.full_name), ''),
         nullif(btrim(a.display_name), ''),
         'Galaxy hire') as name_under_new_rule
from public.hire_lane_email_outbox o
left join public.applications ap on ap.id = nullif(o.meta->>'application_id', '')::uuid
left join public.agents a on a.id = nullif(o.meta->>'agent_id', '')::uuid
left join public.profiles pp on pp.id = a.profile_id
left join public.profiles pu on pu.user_id = a.user_id
where o.kind = 'recruit_license_owner'
order by o.created_at;
