-- One pass of every AgentLink deal with no working client phone through keep_client_phone
-- (20261229234500). Its own migration, so it runs after the trigger is committed and holds only
-- the row locks of those deals (about 200), never the table lock. Rehearsed on production
-- 2026-12-29 (rolled back): 59 deals take the writing agent's own AgentLink client number, the
-- rest have none on file and come out unchanged (zz_suppress_noop_update skips them).
-- Running it again changes nothing: a filled deal now has a working number.

update public.deals d
   set client_phone = d.client_phone
 where d.source = 'agent_link'
   and galaxy_operations.working_us_phone10(d.client_phone) is null;
