create table if not exists public.combined_policy_archive (
  policy_number text primary key,
  insured text not null,
  product text,
  writing_agent text,
  status text not null,
  effective_date text,
  observed_on date not null,
  source text not null check (source in ('carrier', 'galaxy')),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object')
);

create table if not exists public.combined_contract_archive (
  contract_id text primary key,
  agent_name text not null,
  writing_code text,
  upline text,
  status text,
  observed_on date not null
);

alter table public.combined_policy_archive enable row level security;
alter table public.combined_contract_archive enable row level security;

revoke all on public.combined_policy_archive, public.combined_contract_archive from public, anon, authenticated;
grant select on public.combined_policy_archive, public.combined_contract_archive to authenticated;

drop policy if exists combined_policy_archive_owner_read on public.combined_policy_archive;
create policy combined_policy_archive_owner_read on public.combined_policy_archive
  for select to authenticated using ((select public.is_sam()));

drop policy if exists combined_contract_archive_owner_read on public.combined_contract_archive;
create policy combined_contract_archive_owner_read on public.combined_contract_archive
  for select to authenticated using ((select public.is_sam()));
