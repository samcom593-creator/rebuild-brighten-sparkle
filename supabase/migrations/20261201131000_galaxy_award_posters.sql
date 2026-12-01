-- The studio and nightly sender share the same private, rendered editions.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('galaxy-award-posters', 'galaxy-award-posters', false, 1500000, array['image/png','application/json'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy galaxy_award_posters_workspace_read on storage.objects for select to authenticated
using (bucket_id = 'galaxy-award-posters' and
  (public.is_active_agent_login() or public.api_is_admin_role() or public.has_role(auth.uid(), 'manager')));

-- Keep the manual queue and its decisions. Stop the superseded 14-day sweep and phone alerts.
select cron.alter_job(jobid, active := false)
from cron.job where jobname = 'apex-win-post-detect' and active;

-- PostgreSQL checks relation privileges for every storage read policy before
-- evaluating bucket predicates. Keep private training rows behind the same
-- playback gate so authorized members can also read their award images.
create function galaxy_operations.can_play_published_recording(p_path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and (public.can_view_sold_calls() or public.is_active_agent_login())
    and exists (select 1 from public.training_recordings r where r.audio_path = p_path and r.published)
$$;
revoke all on function galaxy_operations.can_play_published_recording(text) from public, anon, authenticated;
grant execute on function galaxy_operations.can_play_published_recording(text) to authenticated;

alter policy training_recordings_play on storage.objects to authenticated
using (bucket_id = 'training-recordings' and galaxy_operations.can_play_published_recording(name));
