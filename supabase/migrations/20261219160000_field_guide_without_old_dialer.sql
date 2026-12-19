-- The licensed orientation film "Your first Galaxy shift" was re-cut on 2026-12-19 without the
-- old dialer's walkthrough (public/media/agent-training/2026-12-19/field-guide.mp4, 122.6 s).
-- The player sends ceil(duration) at the end, so the film is complete at 123 seconds.
-- Anyone already past 123 seconds stays complete; nobody's saved position is changed.
begin;
set local lock_timeout = '2s';

create or replace function galaxy_operations.orientation_films(p_track text)
returns table (sequence_number integer, film text, seconds integer)
language sql immutable set search_path = '' as $$
  select v.n, v.film, v.seconds from (values
    ('licensed',1,'licensed-handoff',56), ('licensed',2,'field-guide',123),
    ('unlicensed',1,'licensing-roadmap',115), ('unlicensed',2,'new-agent-welcome',29)
  ) as v(track,n,film,seconds) where v.track = p_track
$$;
revoke all on function galaxy_operations.orientation_films(text) from public, anon, authenticated;

commit;
