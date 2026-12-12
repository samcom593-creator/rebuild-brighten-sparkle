-- Synthetic curriculum and legacy reporting tables for the required-course tests.
-- Auth, agent identity, roles and the workspace gate belong to the calling fixture.
create table public.onboarding_modules(
  id uuid primary key, order_index integer, title text, description text, video_url text,
  poster_url text, video_parts jsonb default '[]', duration_seconds integer,media_has_audio boolean,
  transcript_kind text,transcript_segments jsonb default '[]', learning_objectives jsonb default '[]',
  pass_threshold integer default 80,phase_key text,is_active boolean default true
);
create table public.onboarding_questions(id uuid primary key,module_id uuid references public.onboarding_modules(id),
  question text,options jsonb,correct_answer integer,order_index integer,explanation text);
create table public.onboarding_progress(
  id uuid primary key default gen_random_uuid(),agent_id uuid not null,module_id uuid not null references public.onboarding_modules(id),
  video_watched_percent integer default 0,started_at timestamptz default now(),completed_at timestamptz,
  score integer,attempts integer default 0,answers jsonb,passed boolean default false,unique(agent_id,module_id));
create function public.course_max_attempts() returns int language sql immutable as $$select 4$$;
alter table public.onboarding_modules enable row level security;
alter table public.onboarding_questions enable row level security;
alter table public.onboarding_progress enable row level security;
grant select on public.onboarding_modules,public.onboarding_questions to authenticated,anon;
grant select,insert,update,delete on public.onboarding_progress to authenticated;
create policy shared_questions on public.onboarding_questions for select using(true);
create policy legacy_progress on public.onboarding_progress for all to authenticated using(true) with check(true);
insert into public.onboarding_modules(id,order_index,title,video_url,duration_seconds)
select id,ord-1,'Lesson '||ord,'https://example.invalid/'||ord||'.mp4',20
from unnest(array[
  '262a15a3-463b-48d7-965f-9ec18b5a8567','fe1ebd29-c76c-4bf3-a5d4-fb80f39960e1',
  'a8e10000-0000-4000-8000-000000000001','a8e10000-0000-4000-8000-000000000002',
  'a8e10000-0000-4000-8000-000000000003','a8e10000-0000-4000-8000-000000000004'
]::uuid[]) with ordinality f(id,ord);
insert into public.onboarding_questions
select md5(m.id::text||i)::uuid,m.id,'Question '||i,'["A","B","C"]',i-1,i,'Staff key explanation'
from public.onboarding_modules m cross join generate_series(1,2)i;
