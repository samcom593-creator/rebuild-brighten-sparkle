-- Command Center: one row per command center (the white-label unit).
-- Tables are locked. The two functions below are the only way in.
create table if not exists public.command_centers (
  slug text primary key check (slug ~ '^[a-z0-9-]{2,40}$'),
  owner_user_id uuid not null references auth.users(id),
  brand jsonb not null default '{}'::jsonb,
  modules text[] not null default array['decisions','agents','shipped']::text[],
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create unique index if not exists command_centers_owner_key on public.command_centers(owner_user_id);

create table if not exists public.command_center_answers (
  slug text not null references public.command_centers(slug) on delete cascade,
  card_id text not null check (length(card_id) between 1 and 80),
  answer text not null check (length(answer) between 1 and 200),
  answered_by uuid not null,
  answered_at timestamptz not null default now(),
  primary key (slug, card_id)
);

alter table public.command_centers enable row level security;
alter table public.command_center_answers enable row level security;
revoke all on table public.command_centers, public.command_center_answers from anon, authenticated;

create or replace function public.command_center_get(p_slug text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  r public.command_centers;
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if p_slug is null then
    select * into r from public.command_centers where owner_user_id = uid;
  else
    select * into r from public.command_centers where slug = p_slug;
  end if;
  if not found or (r.owner_user_id <> uid and not public.is_sam()) then
    return null;
  end if;
  return jsonb_build_object(
    'slug', r.slug, 'brand', r.brand, 'modules', to_jsonb(r.modules),
    'payload', r.payload, 'updated_at', r.updated_at,
    'can_answer', r.owner_user_id = uid,
    'answers', coalesce((select jsonb_object_agg(a.card_id, a.answer)
                         from public.command_center_answers a where a.slug = r.slug), '{}'::jsonb));
end $$;

create or replace function public.command_center_answer(p_slug text, p_card_id text, p_answer text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  owner uuid;
begin
  if uid is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select c.owner_user_id into owner from public.command_centers c where c.slug = p_slug;
  if owner is null or owner <> uid then
    raise exception 'Only the owner of this command center can answer its cards.' using errcode = '42501';
  end if;
  insert into public.command_center_answers (slug, card_id, answer, answered_by)
  values (p_slug, p_card_id, p_answer, uid)
  on conflict (slug, card_id) do update
    set answer = excluded.answer, answered_by = excluded.answered_by, answered_at = now();
end $$;

revoke all on function public.command_center_get(text) from public, anon;
revoke all on function public.command_center_answer(text, text, text) from public, anon;
grant execute on function public.command_center_get(text) to authenticated;
grant execute on function public.command_center_answer(text, text, text) to authenticated;
