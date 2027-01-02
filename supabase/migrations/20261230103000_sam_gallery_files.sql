-- Sam's footage gallery, as an index the Launch Board can read (Sam, 2026-12-26: "it's only for me").
-- One row per file in ~/Gallery/gallery.db on the MacBook: names, sizes and dates only. No video bytes, no thumbnails,
-- no public link. ~/business-ops/scripts/gallery-index-sync.py is the only writer; the site can only read.
-- Owner only in the database: is_sam() needs Sam's own login on a live session, so no other login reads a row,
-- a second admin login included.
create table if not exists public.sam_gallery_files (
  sha256       text primary key check (sha256 ~ '^[0-9a-f]{64}$'),
  path         text not null,                 -- "Reels/2026/2026-12-26 10.11.12.mp4", under ~/Gallery and in Dropbox
  kind         text not null check (kind in ('video', 'photo', 'audio')),
  ext          text,
  bytes        bigint,
  width        integer,
  height       integer,
  duration_s   numeric,
  bitrate      bigint,
  camera       text,
  shot_at      timestamp without time zone,   -- the camera's local clock, as card-intake.py stored it
  shoot_day    date generated always as (shot_at::date) stored,
  card_id      text,
  ingested_at  timestamp without time zone,
  dropbox_path text,
  dropbox_ok   boolean not null default false,  -- true once the Dropbox copy finished
  synced_at    timestamptz not null default now()
);
comment on table public.sam_gallery_files is 'Index of Sam''s footage gallery (metadata only). Owner only: is_sam().';

create index if not exists sam_gallery_files_shot_idx on public.sam_gallery_files (shot_at desc nulls last, sha256);

alter table public.sam_gallery_files enable row level security;
revoke all on public.sam_gallery_files from public, anon, authenticated;
grant select on public.sam_gallery_files to authenticated;
grant all on public.sam_gallery_files to service_role;

drop policy if exists sam_gallery_files_owner_read on public.sam_gallery_files;
create policy sam_gallery_files_owner_read on public.sam_gallery_files
  for select to authenticated using ((select public.is_sam()));

-- fn_private_surface_audit() checks every registered table each 15 minutes and pages if anyone but Sam gets a way in.
insert into public.private_surface_registry (kind, name, why) values
  ('private_table', 'sam_gallery_files', 'Sam''s footage gallery: file names, shoot days, cameras, Dropbox paths')
on conflict (kind, name) do update set why = excluded.why;
