-- Ethos keeps the carrier observation. Each post reads that same policy, including
-- shared deals and numbers added after posting. Agent reports have separate provenance.
create table public.ethos_deal_review_notes (
  id uuid primary key,
  deal_id uuid not null references public.deals(id) on delete cascade,
  policy_key text not null,
  actor_id uuid not null,
  source text not null check (source in ('WhatsApp','Carrier portal','Phone','Other')),
  reported_status text not null check (reported_status in ('Application started', 'Submitted', 'In review', 'Underwriting', 'Needs information', 'Pending', 'Approved', 'Awaiting issue', 'Awaiting initial premium', 'Active', 'Premium paying', 'At risk', 'Lapsed', 'Cancelled', 'Declined', 'Not taken', 'Withdrawn', 'Postponed', 'Other status')),
  note text not null check (length(note)<=1000),
  created_at timestamptz not null default now()
);
create index ethos_deal_review_notes_deal_idx on public.ethos_deal_review_notes(deal_id, policy_key, created_at desc);
alter table public.ethos_deal_review_notes enable row level security;
revoke all on public.ethos_deal_review_notes from public, anon, authenticated;

create table public.ethos_policy_status_observations (
  id bigint generated always as identity primary key,
  policy_key text not null,
  observed_on date not null,
  bucket text not null,
  raw_status text,
  pre_status text
);
create index ethos_status_observations_policy_idx on public.ethos_policy_status_observations(policy_key,id desc);
alter table public.ethos_policy_status_observations enable row level security;
revoke all on public.ethos_policy_status_observations from public,anon,authenticated;

create function public.log_ethos_policy_observation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.carrier='Ethos' and (tg_op='INSERT' or
      (new.status_bucket,new.status_raw,new.status_pre) is distinct from
      (old.status_bucket,old.status_raw,old.status_pre)) then
    insert into public.ethos_policy_status_observations(policy_key,observed_on,bucket,raw_status,pre_status)
      values(new.policy_key,new.last_seen_on,new.status_bucket,new.status_raw,new.status_pre);
  end if;
  return null;
end $$;
revoke all on function public.log_ethos_policy_observation() from public,anon,authenticated;
create trigger record_ethos_policy_observation after insert or update of status_bucket,status_raw,status_pre
  on public.carrier_book_policies for each row execute function public.log_ethos_policy_observation();

-- Preserve the earlier carrier events and start detailed tracking at the last real observation.
insert into public.ethos_policy_status_observations(policy_key,observed_on,bucket,raw_status)
  select policy_key,observed_on,to_bucket,nullif(to_raw,'') from public.carrier_book_status_events
   where carrier='Ethos' order by id;
insert into public.ethos_policy_status_observations(policy_key,observed_on,bucket,raw_status,pre_status)
  select policy_key,last_seen_on,status_bucket,status_raw,status_pre from public.carrier_book_policies p
   where carrier='Ethos' and not exists (select 1 from public.ethos_policy_status_observations e
     where e.policy_key=p.policy_key and e.observed_on=p.last_seen_on and
       (e.bucket,e.raw_status,e.pre_status) is not distinct from (p.status_bucket,p.status_raw,p.status_pre));

-- Keep access attached to an existing deal. Possession of a number alone doesn't grant access.
create function public.posted_ethos_review_scope(p_deal_id uuid)
returns table (deal_id uuid, policy_key text, writer_id uuid, partner_id uuid, insured_key text, masked_insured text, annual_premium numeric, effective_date date, posted_status text, read_writer boolean, can_write boolean)
language sql stable security definer set search_path = '' as $$
  select d.id,public.fn_carrier_pn_key(d.policy_number),d.agent_id,s.partner_agent_id,
    public.fn_carrier_name_key(concat_ws(' ',d.client_first_name,d.client_last_name)),
    lower(btrim(d.client_first_name) || ' ' || left(btrim(d.client_last_name),1)),d.annual_premium,d.effective_date,d.policy_status_standard,
    public.production_can_read_agent(d.agent_id),
    public.can_complete_pending_policy(d.agent_id) or
    (s.partner_agent_id is not null and public.can_complete_pending_policy(s.partner_agent_id))
  from public.deals d join public.carriers c on c.id=d.carrier_id
  left join public.deal_comp_splits s on s.deal_id=d.id
  where d.id=p_deal_id and lower(btrim(c.name))='ethos' and d.duplicate_of_deal_id is null
    and auth.uid() is not null and not public.fn_user_login_blocked(auth.uid())
    and not public.fn_user_is_suspended(auth.uid()) and
    (public.production_can_read_agent(d.agent_id) or
      (s.partner_agent_id is not null and public.production_can_read_agent(s.partner_agent_id)))
$$;
revoke all on function public.posted_ethos_review_scope(uuid) from public,anon,authenticated;

create function public.posted_ethos_policy_review(p_deal_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'state',case when s.policy_key is null then 'number_pending'
                 when p.policy_key is null then 'awaiting_match'
                 when not coalesce(identity_ok.confirmed,false) then 'check_identity' else 'matched' end,
    'posted_status',s.posted_status,
    'can_write',s.can_write and s.policy_key is not null,
    'policy_revision',md5(s.deal_id::text || ':' || s.policy_key),
    'last_import',(select max(run_at) from public.carrier_book_runs where carrier='Ethos' and ok),
    'observation',case when identity_ok.confirmed then jsonb_build_object(
      'bucket',p.status_bucket,'raw',p.status_raw,'pre',p.status_pre,'last_seen',p.last_seen_on,
      'history',coalesce((select jsonb_agg(jsonb_build_object('id',e.id::text,'day',e.observed_on,'bucket',e.bucket,'raw',e.raw_status,'pre',e.pre_status)
        order by e.observed_on desc,e.id desc) from public.ethos_policy_status_observations e
        where e.policy_key=p.policy_key),'[]'::jsonb)) end,
    'notes',coalesce((select jsonb_agg(jsonb_build_object('id',n.id,'source',n.source,'status',n.reported_status,
       'note',case when s.read_writer or n.actor_id=auth.uid() then n.note end,'created_at',n.created_at) order by n.created_at desc,n.id)
      from public.ethos_deal_review_notes n where n.deal_id=s.deal_id and n.policy_key=s.policy_key),'[]'::jsonb))
  from public.posted_ethos_review_scope(p_deal_id) s
  left join lateral (
    select cb.* from public.carrier_book_policies cb
    where cb.carrier='Ethos' and (
      (cb.policy_key=s.policy_key and public.fn_carrier_pn_key(cb.policy_number)=s.policy_key)
      or (cb.external_id=s.policy_key and not exists (
        select 1 from public.carrier_book_policies other where other.carrier='Ethos'
          and other.external_id=cb.external_id and other.policy_key<>cb.policy_key)))
    order by (cb.policy_key=s.policy_key) desc limit 1
  ) p on true
  cross join lateral (select p.agent_id in (s.writer_id,s.partner_id) or
    public.fn_carrier_name_key(p.client_name)=s.insured_key or (
       rtrim(lower(btrim(p.client_name)),'.')=s.masked_insured
       and ((p.annual_premium>0 and abs(p.annual_premium-s.annual_premium)<=0.01)
         or p.effective_on=s.effective_date)) as confirmed) identity_ok
$$;
revoke all on function public.posted_ethos_policy_review(uuid) from public,anon;
grant execute on function public.posted_ethos_policy_review(uuid) to authenticated;

create function public.record_ethos_deal_review(p_deal_id uuid,p_request_id uuid,p_policy_revision text,
  p_source text,p_status text,p_note text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare scope record; saved public.ethos_deal_review_notes;
begin
  -- Serialize against a policy-number correction while recording its evidence.
  perform 1 from public.deals d where d.id=p_deal_id and exists
    (select from public.posted_ethos_review_scope(d.id) s where s.can_write) for share;
  select * into scope from public.posted_ethos_review_scope(p_deal_id);
  if not found or scope.can_write is not true then raise exception 'This deal is outside your writing scope.' using errcode='42501'; end if;
  if scope.policy_key is null or md5(scope.deal_id::text || ':' || scope.policy_key) is distinct from p_policy_revision then
    raise exception 'The policy number has changed. Reopen the deal.' using errcode='22023'; end if;
  insert into public.ethos_deal_review_notes(id,deal_id,policy_key,actor_id,source,reported_status,note)
    values(p_request_id,p_deal_id,scope.policy_key,auth.uid(),p_source,btrim(p_status),btrim(coalesce(p_note,'')))
    on conflict(id) do nothing;
  select * into strict saved from public.ethos_deal_review_notes where id=p_request_id;
  if (saved.deal_id,saved.policy_key,saved.actor_id,saved.source,saved.reported_status,saved.note)
     is distinct from (p_deal_id,scope.policy_key,auth.uid(),p_source,btrim(p_status),btrim(coalesce(p_note,''))) then
    raise exception 'Review request changed. Start a new review.' using errcode='22023'; end if;
  return saved.id;
end $$;
revoke all on function public.record_ethos_deal_review(uuid,uuid,text,text,text,text) from public,anon;
grant execute on function public.record_ethos_deal_review(uuid,uuid,text,text,text,text) to authenticated;
