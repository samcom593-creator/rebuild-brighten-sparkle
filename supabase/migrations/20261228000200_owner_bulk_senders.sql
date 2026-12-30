-- OPDAY (2026-12-28): one-tap unsubscribe from bulk senders, owner only.
--
-- Sam (2026-12-25): a list of the bulk senders in his mailbox, pre-ticked with the ones he has not
-- opened in 30 days, and one "Unsubscribe ticked" button.
--
-- HOW IT WORKS
--   * The Studio mail job (business-ops/scripts/gmail-bulk-senders.py) scans the last 30 days of
--     his mailbox and writes one row per bulk sender here: counts only. The unsubscribe address
--     itself never leaves the Studio.
--   * The owner ticks senders and presses the button. owner_unsubscribe_request() marks them
--     'requested'. Nothing is sent from the website.
--   * The Studio job picks up 'requested' rows, makes the sender's own one-click request
--     (RFC 8058: List-Unsubscribe + List-Unsubscribe-Post, https only, never a link from the body),
--     logs it, and writes the result back.
--   * A sender without the one-click header has one_click = false. It can never be requested;
--     the page says "no safe unsubscribe" and it stays with the archive rules.
--
-- Owner only: the single read policy is is_sam(), and the request function refuses everyone else.

create table if not exists public.owner_bulk_senders (
  sender text primary key,
  sender_name text,
  messages_30d integer not null default 0,
  opened_30d integer not null default 0,
  last_received_at timestamptz,
  one_click boolean not null default false,
  status text not null default 'listed' check (status in ('listed', 'requested', 'unsubscribed', 'failed')),
  requested_at timestamptz,
  finished_at timestamptz,
  result text,
  scanned_at timestamptz not null default now()
);

comment on table public.owner_bulk_senders is
  'Bulk senders in the owner''s mailbox over the last 30 days, written by the Studio mail job. Owner-only (is_sam()). Holds counts and status, never the unsubscribe address.';

alter table public.owner_bulk_senders enable row level security;
revoke all on table public.owner_bulk_senders from public, anon, authenticated;
grant select on table public.owner_bulk_senders to authenticated;
grant all on table public.owner_bulk_senders to service_role;

drop policy if exists "owner reads bulk senders" on public.owner_bulk_senders;
create policy "owner reads bulk senders" on public.owner_bulk_senders
  for select to authenticated using (public.is_sam() is true);

create or replace function public.owner_unsubscribe_request(p_senders text[])
returns jsonb
language plpgsql
volatile
security definer
set search_path to ''
as $$
declare
  v_asked integer := coalesce(array_length(p_senders, 1), 0);
  v_requested integer;
begin
  if auth.uid() is null or public.is_sam() is not true then
    raise exception 'Access denied' using errcode = '42501';
  end if;
  if v_asked = 0 or v_asked > 500 then
    raise exception 'Pick between 1 and 500 senders' using errcode = '22023';
  end if;
  -- Only a sender with the one-click header can be requested, and only one that is not already
  -- waiting or done. Everything else is left exactly as it is.
  update public.owner_bulk_senders
     set status = 'requested', requested_at = now(), finished_at = null, result = null
   where sender = any(p_senders) and one_click and status in ('listed', 'failed');
  get diagnostics v_requested = row_count;
  return jsonb_build_object('requested', v_requested, 'skipped', v_asked - v_requested);
end;
$$;

revoke all on function public.owner_unsubscribe_request(text[]) from public, anon;
grant execute on function public.owner_unsubscribe_request(text[]) to authenticated, service_role;
