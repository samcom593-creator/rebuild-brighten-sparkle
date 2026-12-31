-- Only fields absent from the pipeline belong here. A quote is not a sold product.
alter table public.agentlink_clients
  add column if not exists second_phone text,
  add column if not exists beneficiary_relationship text,
  add column if not exists desired_coverage numeric,
  add column if not exists monthly_budget numeric,
  add column if not exists pitch_product text,
  add column if not exists draft_day smallint;

-- The shared pipeline view includes medical_notes. Never put private application
-- data there, in lead attrs, or in a status note.
create table if not exists galaxy_operations.lead_application_private (
  item_id uuid not null references public.lead_bundle_items(id) on delete cascade,
  grant_id uuid not null references public.lead_bundle_grants(id) on delete cascade,
  client_id uuid references public.agentlink_clients(id) on delete set null,
  health_notes text,
  routing_cipher bytea, routing_last text,
  account_cipher bytea, account_last text,
  closed_at timestamptz,
  primary key (item_id, grant_id)
);
create table if not exists galaxy_operations.lead_number_views (
  actor uuid not null, item_id uuid not null, field text not null,
  viewed_at timestamptz not null default clock_timestamp()
);
alter table galaxy_operations.lead_application_private enable row level security;
alter table galaxy_operations.lead_number_views enable row level security;
revoke all on galaxy_operations.lead_application_private, galaxy_operations.lead_number_views
  from public, anon, authenticated;

do $$
begin
  if not exists (select from vault.secrets where name='lead_draft_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'), 'lead_draft_v1');
  end if;
end $$;

-- Require the exact live assignment and the normal contact reveal. A new
-- grant to another agent cannot inherit the previous holder's private notes.
create or replace function galaxy_operations.capture_grant(p_item uuid, p_write boolean)
returns uuid language plpgsql stable security definer set search_path='' as $$
declare
  who uuid := auth.uid();
  g uuid;
begin
  if who is null or who::text like '75b17131-%' or public.fn_user_login_blocked(who)
     or public.fn_user_is_suspended(who) or galaxy_operations.lead_view_paused(who) then
    raise exception 'Lead unavailable' using errcode='42501';
  end if;
  if not p_write and (public.is_sam() or
    (who='811fc5f4-05f4-446e-a916-445ce7fd051f' and exists (
      select from auth.sessions s where s.id=nullif(auth.jwt()->>'session_id','')::uuid and s.user_id=who))) then
    select a.grant_id into g from galaxy_operations.lead_application_private a
      join public.lead_bundle_grants b on b.id=a.grant_id
      where a.item_id=p_item order by (b.revoked_at is null) desc, b.granted_at desc limit 1;
    if g is not null then return g; end if;
  end if;
  select grant_id into g from public.my_lead_phone_grant(p_item);
  if g is null or not galaxy_operations.lead_contact_opened(p_item) then
    raise exception 'Open this lead first' using errcode='42501';
  end if;
  return g;
end $$;
revoke all on function galaxy_operations.capture_grant(uuid,boolean) from public, anon, authenticated;

create or replace function public.my_lead_capture(p_item uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  g uuid := galaxy_operations.capture_grant(p_item,false);
  a galaxy_operations.lead_application_private%rowtype;
  c public.agentlink_clients%rowtype;
  i public.lead_bundle_items%rowtype;
begin
  select * into i from public.lead_bundle_items where id=p_item;
  select * into a from galaxy_operations.lead_application_private where item_id=p_item and grant_id=g;
  select x.* into c from public.agentlink_clients x where x.id=coalesce(a.client_id,(
    select o.client_id from public.pipeline_lead_origins o join public.agentlink_clients t on t.id=o.client_id
      where o.lead_item_id=p_item and t.agent_id=public.get_agent_id(auth.uid()) order by o.linked_at desc limit 1));
  return jsonb_strip_nulls(jsonb_build_object(
    'client_id',c.id,'first_name',i.first_name,'last_name',i.last_name,'state',i.state,
    'email',coalesce(i.email,c.email),'second_phone',c.second_phone,'date_of_birth',c.date_of_birth,
    'street_address',c.street_address,'city',c.city,'zip_code',c.zip_code,
    'beneficiary_first_name',c.beneficiary_first_name,'beneficiary_last_name',c.beneficiary_last_name,
    'beneficiary_relationship',c.beneficiary_relationship,'desired_coverage',c.desired_coverage,
    'monthly_budget',c.monthly_budget,'pitch_carrier',c.pitch_carrier,'pitch_product',c.pitch_product,
    'pitch_price',c.pitch_price,'best_time_to_call',c.best_time_to_call,'communication_notes',c.communication_notes,
    'bank_name',c.bank_name,'bank_account_type',c.bank_account_type,'draft_day',c.draft_day,
    'health_notes',a.health_notes,'routing',a.routing_last,'account',a.account_last));
end $$;

create or replace function public.my_lead_capture_save(p_item uuid, p_actor uuid, p_field text, p_value text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  g uuid;
  client uuid;
  i public.lead_bundle_items%rowtype;
  val text := nullif(btrim(p_value),'');
  key_text text;
  encrypted bytea;
  close_time timestamptz;
begin
  if auth.uid() is distinct from p_actor or p_actor is null then
    raise exception 'Sign in again' using errcode='42501';
  end if;
  select * into i from public.lead_bundle_items where id=p_item for update;
  g := galaxy_operations.capture_grant(p_item,true);
  if i.status='do_not_call' or exists(select from public.lead_contact_dnc where phone10=i.phone10) then
    raise exception 'Lead held' using errcode='42501';
  end if;
  if p_field is null or p_field not in ('email','second_phone','date_of_birth','street_address','city','zip_code',
      'beneficiary_first_name','beneficiary_last_name','beneficiary_relationship','desired_coverage','monthly_budget',
      'pitch_carrier','pitch_product','pitch_price','best_time_to_call','communication_notes','bank_name',
      'bank_account_type','draft_day','health_notes','routing','account')
    or length(val)>(case when p_field in ('health_notes','communication_notes') then 3000 else 254 end)
    or (p_field='draft_day' and val !~ '^([1-9]|1[0-9]|2[0-8])$')
    or (p_field='bank_account_type' and val not in ('Checking','Savings'))
    or (p_field in ('desired_coverage','monthly_budget','pitch_price') and val !~ '^[0-9]{1,9}([.][0-9]{1,2})?$')
    or (p_field='account' and val !~ '^[0-9]{5,17}$')
    or (p_field='routing' and (val !~ '^[0-9]{9}$' or val='000000000')) then
    raise exception 'Check the field' using errcode='22023';
  end if;
  if p_field='routing' and val is not null and
    (select sum(substr(val,n,1)::int*(array[3,7,1])[1+(n-1)%3])%10 from generate_series(1,9) n)<>0 then
    raise exception 'Check the routing number' using errcode='22023';
  end if;
  if i.status in ('sold','not_interested','bad_number') then close_time:=coalesce(i.status_at,now()); end if;
  select client_id into client from galaxy_operations.lead_application_private
    where item_id=p_item and grant_id=g;
  if client is null then
    client := (public.my_lead_to_pipeline(p_item)->>'client_id')::uuid;
  end if;
  if not exists(select from public.agentlink_clients c where c.id=client and c.agent_id=public.get_agent_id(p_actor)) then
    raise exception 'Client unavailable' using errcode='42501';
  end if;
  insert into galaxy_operations.lead_application_private(item_id,grant_id,client_id,closed_at)
    values(p_item,g,client,close_time) on conflict(item_id,grant_id) do update set client_id=excluded.client_id;
  if p_field in ('routing','account') then
    if exists(select from galaxy_operations.lead_application_private
      where item_id=p_item and grant_id=g and closed_at<=now()-interval '14 days') then
      raise exception 'Draft expired' using errcode='42501';
    end if;
    if val is not null then
      select decrypted_secret into strict key_text from vault.decrypted_secrets where name='lead_draft_v1';
      encrypted:=extensions.pgp_sym_encrypt(val,key_text,'cipher-algo=aes256');
    end if;
    if p_field='routing' then
      update galaxy_operations.lead_application_private set routing_cipher=encrypted,routing_last=right(val,4)
        where item_id=p_item and grant_id=g;
    else
      update galaxy_operations.lead_application_private set account_cipher=encrypted,account_last=right(val,4)
        where item_id=p_item and grant_id=g;
    end if;
  elsif p_field='health_notes' then
    update galaxy_operations.lead_application_private set health_notes=val where item_id=p_item and grant_id=g;
  else
    if p_field='email' then
      if val is null then update public.lead_bundle_items set email=null where id=p_item;
      else perform public.my_lead_update_contact(p_item,null,val); val:=lower(val); end if;
    end if;
    -- Identifier from the closed list above. Values are bound, never interpolated.
    execute format('update public.agentlink_clients set %I=$1::%s, updated_at=now() where id=$2',p_field,
      case when p_field='date_of_birth' then 'date' when p_field='draft_day' then 'smallint'
        when p_field in ('desired_coverage','monthly_budget','pitch_price') then 'numeric' else 'text' end)
      using val,client;
  end if;
  -- Automatic changes move forward only. Never mark an application submitted for the agent.
  if val is not null and i.status in ('new','no_answer','callback','appointment')
     and coalesce(i.attrs->>'call_stage','new') in ('new','reached','quoted') then
    if p_field in ('beneficiary_first_name','beneficiary_last_name','beneficiary_relationship','health_notes',
                   'bank_name','bank_account_type','draft_day','routing','account') then
      update public.lead_bundle_items set attrs=coalesce(attrs,'{}'::jsonb)||'{"call_stage":"application"}'::jsonb where id=p_item;
    elsif p_field in ('pitch_product','pitch_price','pitch_carrier') and i.attrs->>'call_stage' is distinct from 'quoted' then
      update public.lead_bundle_items set attrs=coalesce(attrs,'{}'::jsonb)||'{"call_stage":"quoted"}'::jsonb where id=p_item;
    end if;
  end if;
  return jsonb_build_object('ok',true,'client_id',client);
end $$;

create or replace function public.my_lead_number_show(p_item uuid, p_field text)
returns text language plpgsql security definer set search_path='' as $$
declare
  g uuid := galaxy_operations.capture_grant(p_item,false);
  cipher bytea;
  secret_key text;
begin
  select case p_field when 'routing' then routing_cipher when 'account' then account_cipher end
    into cipher from galaxy_operations.lead_application_private
    where item_id=p_item and grant_id=g and (closed_at is null or closed_at>now()-interval '14 days');
  if cipher is null then raise exception 'Number unavailable' using errcode='42501'; end if;
  insert into galaxy_operations.lead_number_views(actor,item_id,field) values(auth.uid(),p_item,p_field);
  select decrypted_secret into strict secret_key from vault.decrypted_secrets where name='lead_draft_v1';
  return extensions.pgp_sym_decrypt(cipher,secret_key);
end $$;

revoke all on function public.my_lead_capture(uuid), public.my_lead_capture_save(uuid,uuid,text,text),
  public.my_lead_number_show(uuid,text) from public,anon,authenticated;
grant execute on function public.my_lead_capture(uuid), public.my_lead_capture_save(uuid,uuid,text,text),
  public.my_lead_number_show(uuid,text) to authenticated;

create or replace function galaxy_operations.close_lead_draft()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.status in ('sold','bad_number','not_interested','do_not_call') or new.removed_at is not null
     or new.phone10 is distinct from old.phone10 or new.bundle_id is distinct from old.bundle_id then
    update galaxy_operations.lead_application_private set closed_at=now()
      where item_id=new.id and closed_at is null;
  end if;
  return new;
end $$;
revoke all on function galaxy_operations.close_lead_draft() from public,anon,authenticated;
drop trigger if exists close_lead_draft on public.lead_bundle_items;
create trigger close_lead_draft after update of status,removed_at,phone10,bundle_id on public.lead_bundle_items
  for each row execute function galaxy_operations.close_lead_draft();

-- Installed by the migration. No endpoint or external runner needs access.
select cron.schedule('expire-lead-drafts','17 * * * *',$job$
  update galaxy_operations.lead_application_private a set
    routing_cipher=null, routing_last=null, account_cipher=null, account_last=null
  from public.lead_bundle_grants g join public.lead_bundles b on b.id=g.bundle_id
  where a.grant_id=g.id and least(a.closed_at,g.revoked_at,b.archived_at)<=now()-interval '14 days'
    and (a.routing_cipher is not null or a.account_cipher is not null)
$job$);
