-- Applied live by hand 2026-12-09 and unchanged since (functions compared 2027-01-02); this puts it on record.
-- Every statement is safe to run again.
-- Sam, 2026-12-09: a joiner who says they need a carrier release gets the release packet automatically:
-- the Producer Release Request (prefilled: name, NPN, email, phone, date, carriers) for their current upline to
-- sign and send back, and when Ethos is one of the carriers, Ethos's reparenting form (MGN IMO) plus a row on
-- MGN's "Needs Reparenting" tab. The Mac sender (~/business-ops/release-forms/send.py) reads release_packets_due().
alter table galaxy_operations.contract_release_answers
  add column if not exists packet_sent_at timestamptz,
  add column if not exists packet_receipt text,
  add column if not exists reparent_row_at timestamptz,
  add column if not exists signed_back_at timestamptz;

insert into public.system_settings(key, value) values
  ('ethos_reparenting_form_url', 'https://docs.google.com/forms/d/e/1FAIpQLSeZBE5V-jr0EEwVAZYPMA0SxmNaWMalkYbdKF5GLN3KBy0ssw/viewform'),
  ('ethos_reparenting_org', 'MGN IMO'),
  ('release_form_template_url', 'https://xrzweoneiieddzxogewk.supabase.co/storage/v1/object/public/public/contracting/producer-release-request.pdf')
on conflict (key) do nothing;

create or replace function galaxy_operations.release_packets_due()
returns table(answer_id bigint, agent_id uuid, first_name text, last_name text, email text, phone text, npn text,
              carriers text[], has_ethos boolean, upline_npn text, comp_pct numeric, agency_name text,
              packet_sent boolean, reparent_row boolean)
language sql stable security definer set search_path = '' as $$
  with base as (
    select r.id, coalesce(r.agent_id, i.agent_id) as agent_id, r.carriers, r.packet_sent_at, r.reparent_row_at,
      coalesce(nullif(i.first_name,''), split_part(btrim(a.display_name),' ',1)) as first_name,
      coalesce(nullif(i.last_name,''), nullif(btrim(substr(btrim(a.display_name), length(split_part(btrim(a.display_name),' ',1))+1)),'')) as last_name,
      lower(btrim(coalesce(nullif(i.email,''), nullif(p.email,''), u.email))) as email,
      coalesce(nullif(i.phone_e164,''), nullif(p.phone,'')) as phone,
      nullif(regexp_replace(coalesce(nullif(i.npn,''), a.nipr_number::text, ''), '\D', '', 'g'), '') as npn,
      a.manager_id
    from galaxy_operations.contract_release_answers r
    left join public.contracting_intakes i on i.id = r.intake_id
    left join public.agents a on a.id = coalesce(r.agent_id, i.agent_id)
    left join public.profiles p on p.id = a.profile_id
    left join auth.users u on u.id = a.user_id
    where cardinality(r.carriers) > 0)
  select b.id, b.agent_id, b.first_name, b.last_name, b.email, b.phone, b.npn, b.carriers,
    exists(select 1 from unnest(b.carriers) c where c ilike '%ethos%'),
    coalesce(nullif(regexp_replace(coalesce(m.nipr_number::text,''), '\D', '', 'g'), ''), '21346366'),
    (select x.pct from public.fn_agent_contract_pct(b.agent_id) x limit 1),
    public.fn_contracting_sub_agency_label(coalesce(b.manager_id, b.agent_id)),
    b.packet_sent_at is not null, b.reparent_row_at is not null
  from base b left join public.agents m on m.id = b.manager_id
  where b.packet_sent_at is null
     or (b.reparent_row_at is null and exists(select 1 from unnest(b.carriers) c where c ilike '%ethos%'));
$$;
revoke all on function galaxy_operations.release_packets_due() from public, anon, authenticated;

create or replace function galaxy_operations.release_packet_mark(p_answer_id bigint, p_what text, p_receipt text default null)
returns void language sql security definer set search_path = '' as $$
  update galaxy_operations.contract_release_answers set
    packet_sent_at = case when p_what = 'packet' then now() else packet_sent_at end,
    packet_receipt = case when p_what = 'packet' then p_receipt else packet_receipt end,
    reparent_row_at = case when p_what = 'reparent' then now() else reparent_row_at end
  where id = p_answer_id;
$$;
revoke all on function galaxy_operations.release_packet_mark(bigint, text, text) from public, anon, authenticated;
