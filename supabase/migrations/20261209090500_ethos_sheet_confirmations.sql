-- Ethos sheet confirmations (Sam, 2026-12-09): "Send confirmation emails whenever things have been sent out ...
-- to the upline and to the agent, like a comp upgrade ... hierarchy change ... ethos contract has been submitted.
-- Never announce ... lowering comp."
--
-- The Mac reader (~/business-ops/ethos-contract-check/sync.py, every 30 min) compares each read of MGN's Ethos
-- workbook with the last one kept here, writes one notice per change, and emails the agent and their upline.
--   ethos_sheet_person_state   last known per NPN: comp, upline, sent to Ethos, tabs, in Sam's Ethos hierarchy
--   ethos_sheet_notices        one row per change; unique (npn, kind, new_value) so a change is announced once.
--                              kind comp_lowered is recorded and never emailed.
-- Service role only. Idempotent.

create table if not exists public.ethos_sheet_person_state (
  npn text primary key,
  name text,
  email text,
  comp_pct numeric,
  upline_npn text,
  sent_to_ethos boolean not null default false,
  on_new_agents boolean not null default false,
  on_reparenting boolean not null default false,
  in_hierarchy boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.ethos_sheet_notices (
  id bigserial primary key,
  npn text not null,
  name text,
  kind text not null check (kind in ('contract_submitted', 'comp_upgrade', 'comp_lowered', 'hierarchy_change', 'transfer_complete')),
  old_value text,
  new_value text not null default '',
  detected_at timestamptz not null default now(),
  agent_email text,
  upline_name text,
  upline_email text,
  agent_resend_id text,
  upline_resend_id text,
  sent_at timestamptz,
  skipped_reason text,
  unique (npn, kind, new_value)
);
create index if not exists ethos_sheet_notices_unsent on public.ethos_sheet_notices (detected_at) where sent_at is null and skipped_reason is null;

alter table public.ethos_sheet_person_state enable row level security;
alter table public.ethos_sheet_notices enable row level security;
revoke all on public.ethos_sheet_person_state, public.ethos_sheet_notices from anon, authenticated;
