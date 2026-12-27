-- TikTok posts now sync into content_posts from the public page (business-ops sync-content-posts.py).
-- Already applied to production on 2026-12-25; safe to run again.
alter table public.content_posts drop constraint if exists content_posts_source_check_v2;
alter table public.content_posts add constraint content_posts_source_check_v2
  check (source = any (array['manual'::text, 'youtube_sync'::text, 'board'::text, 'vidiq'::text, 'instagram_graph'::text, 'tiktok_public'::text]));
