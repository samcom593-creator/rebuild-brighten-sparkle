-- A prior grant or a cached pool is not permission to redistribute a client's book.
-- Check the current book in both selection and writes, including older assigned packs.
-- Evaluate the whole book once for a pack, including aliases and imported policy
-- numbers. The phone shown on an old pack can differ from the current source.
create view public.policy_repost_blocked_items with (security_invoker=true) as
with h as materialized (select * from public.policy_repost_holds)
select i.id as item_id
from public.lead_bundle_items i left join public.client_leads l on l.id=i.lead_id
where i.removed_at is null and (
  i.phone10 in (select phone10 from h)
  or i.attrs->>'replaced_phone10' in (select phone10 from h)
  or public.consumer_phone10(coalesce(l.phone_digits,l.phone_e164)) in (select phone10 from h)
  or public.repost_policy_key(l.policy_number) in (select policy_key from h)
  or public.repost_policy_key(i.attrs->>'policy_number') in (select policy_key from h)
  or (l.dob,public.fn_carrier_name_key(concat_ws(' ',i.first_name,i.last_name))) in
     (select dob,name_key from h where dob is not null)
);
revoke all on public.policy_repost_blocked_items from public,anon,authenticated;
grant select on public.policy_repost_blocked_items to service_role;

create function public.guard_lead_book_assignment() returns trigger
language plpgsql security definer set search_path='' as $$
declare denied boolean;
begin
  if tg_op='INSERT' then
    select exists(select 1 from new_items n join public.policy_repost_blocked_items h on h.item_id=n.id) into denied;
  else
    -- Logging an outcome, removing an item and updating an unrelated field
    -- must still work on historical assignments. Check new identities and reopens.
    with reassigned as materialized (
      select n.id from new_items n join old_items o using(id) where n.removed_at is null and
        (n.bundle_id,n.phone10,n.lead_id,n.first_name,n.last_name,n.attrs->>'policy_number',n.attrs->>'replaced_phone10',n.removed_at)
        is distinct from
        (o.bundle_id,o.phone10,o.lead_id,o.first_name,o.last_name,o.attrs->>'policy_number',o.attrs->>'replaced_phone10',o.removed_at)
    )
    select exists(select 1 from reassigned r join public.policy_repost_blocked_items h on h.item_id=r.id) into denied;
  end if;
  if denied then raise exception 'This client is protected from lead assignment.' using errcode='23514'; end if;
  return null;
end $$;
revoke all on function public.guard_lead_book_assignment() from public,anon,authenticated;
create trigger guard_lead_book_insert after insert on public.lead_bundle_items
  referencing new table as new_items for each statement execute function public.guard_lead_book_assignment();
create trigger guard_lead_book_reassignment after update on public.lead_bundle_items
  referencing old table as old_items new table as new_items for each statement execute function public.guard_lead_book_assignment();

-- The guarded base is also used by history-filtered previews and named-phone allocation.
-- Use an anti-join so the full lead inventory does not repeatedly resolve the book.
do $migration$
declare original text := rtrim(pg_get_viewdef('public.v_lead_pool_candidate_base'::regclass,true),E'; \n');
begin
  execute 'create or replace view public.v_lead_pool_candidate_base with (security_invoker=true) as
    with held as materialized (select phone10 from public.policy_repost_blocked_phones)
    select s.* from ('||original||') s
    where not exists (select 1 from held h where h.phone10=s.phone10)
      and not exists (select 1 from held h where h.phone10=s.flags->>''replaced_phone10'')';
end;
$migration$;

-- Preserve the authorization, phone masking and provider checks in each existing RPC.
-- Assert each edit against the installed definition and abort the migration if it drifts.
do $migration$
declare
  edit record;
  body text;
  candidate_filter text := ' and not exists (select 1 from public.policy_repost_blocked_phones h where h.phone10=';
  item_filter text := ' and i.id not in (select item_id from public.policy_repost_blocked_items)';
begin
  for edit in select * from (values
    ('lead_pool_preview_candidates(text,jsonb)',
     $s$) s
    where s.source=p_source$s$, $s$) s
    where s.source=p_source and s.phone10 not in (select h.phone10 from public.policy_repost_blocked_phones h where h.phone10 is not null)
      and not exists (select 1 from public.policy_repost_blocked_phones h where h.phone10=s.replaced_phone10)$s$),
    ('fn_lead_blend_inventory(text[],integer,jsonb)', 'where not exists (select 1 from public.lead_bundle_items i where i.phone10 = w.phone10',
     'where w.phone10 not in (select h.phone10 from public.policy_repost_blocked_phones h where h.phone10 is not null) and not exists (select 1 from public.lead_bundle_items i where i.phone10 = w.phone10'),
    ('fn_starter_pack_inventory(text[],integer)', 'and not exists (select 1 from public.lead_bundle_items i where i.phone10 = p.phone10 and i.removed_at is null)',
     'and p.phone10 not in (select h.phone10 from public.policy_repost_blocked_phones h where h.phone10 is not null) and not exists (select 1 from public.lead_bundle_items i where i.phone10 = p.phone10 and i.removed_at is null)'),
    ('sellable_leads_match(jsonb)', $s$where s.phone10 ~ '^[0-9]{10}$'$s$, $s$where s.phone10 ~ '^[0-9]{10}$'$s$ ||candidate_filter||'s.phone10)'),
    ('lead_bundle_pool(integer)', 'where public.can_view_sold_calls()', 'where public.can_view_sold_calls()'||candidate_filter||'q.phone10)'),
    ('lead_bundle_create(text,text,text[],integer,integer,text)', 'where q.quality_tier = any (v_tiers)', 'where q.quality_tier = any (v_tiers)'||candidate_filter||'q.phone10)'),
    ('lead_move_unworked(uuid,uuid,integer,boolean)', 'from public.fn_lead_unworked_items(p_from) u',
     'from public.fn_lead_unworked_items(p_from) u where u.item_id not in (select item_id from public.policy_repost_blocked_items)'),
    ('my_lead_bundles_raw()', 'where g.user_id = auth.uid() and g.revoked_at is null', 'where g.user_id = auth.uid() and g.revoked_at is null'||item_filter),
    ('my_lead_phone_grant(uuid)', 'where i.id = p_item and i.removed_at is null','where i.id = p_item and i.removed_at is null'||item_filter),
    ('my_lead_detail_raw(uuid)', 'where i.id = p_item and i.removed_at is null','where i.id = p_item and i.removed_at is null'||item_filter),
    ('my_lead_source_history_raw(uuid)', 'where i.id = p_item and i.removed_at is null','where i.id = p_item and i.removed_at is null'||item_filter),
    ('my_lead_dial_tap(uuid)', 'where i.id = p_item_id and i.removed_at is null','where i.id = p_item_id and i.removed_at is null'||item_filter),
    ('lead_item_add_recording(uuid,text,jsonb)', 'where i.id = p_item and i.removed_at is null','where i.id = p_item and i.removed_at is null'||item_filter),
    ('lead_bundle_followup_set(uuid,timestamptz,text)', 'where i.id = p_item and i.removed_at is null','where i.id = p_item and i.removed_at is null'||item_filter),
    ('lead_bundle_item_log(uuid,text,text,text)', 'from public.lead_bundle_items where id = p_item and removed_at is null','from public.lead_bundle_items i where i.id = p_item and i.removed_at is null'||item_filter),
    ('lead_bundle_item_set(uuid,text,text)', 'from public.lead_bundle_items where id = p_item and removed_at is null','from public.lead_bundle_items i where i.id = p_item and i.removed_at is null'||item_filter),
    ('lead_bundle_items_manage(uuid)', 'where i.bundle_id = p_bundle and i.removed_at is null', 'where i.bundle_id = p_bundle and i.removed_at is null'||item_filter),
    ('lead_bundle_export(uuid)', 'where i.bundle_id = p_bundle and i.removed_at is null','where i.bundle_id = p_bundle and i.removed_at is null'||item_filter),
    ('lead_bundle_export_detail(uuid)', 'where i.bundle_id=p_bundle and i.removed_at is null','where i.bundle_id=p_bundle and i.removed_at is null'||item_filter),
    ('lead_bundle_grant(uuid,uuid,text)', 'if v_id is null then',
     $s$if v_id is null then
        if exists(select 1 from public.lead_bundle_items i where i.bundle_id=p_bundle and i.removed_at is null)
            and not exists(select 1 from public.lead_bundle_items i where i.bundle_id=p_bundle and i.removed_at is null
              and i.id not in (select item_id from public.policy_repost_blocked_items)) then
          raise exception 'This pack contains only protected clients.' using errcode='23514';
        end if;$s$),
    ('lead_bundle_mark_sold(uuid,text,integer,text)', 'with ins as (',
     $s$if not exists (select 1 from public.lead_bundle_items i where i.bundle_id=p_bundle and i.removed_at is null and i.id not in (select item_id from public.policy_repost_blocked_items)) then
          raise exception 'This pack has no eligible clients to sell.' using errcode='23514';
        end if;
        with ins as ($s$),
    ('lead_bundle_mark_sold(uuid,text,integer,text)', $s$and i.phone10 ~ '^[0-9]{10}$'$s$, $s$and i.phone10 ~ '^[0-9]{10}$'$s$||item_filter),
    ('lead_bundle_mark_sold(uuid,text,integer,text)', $s$and status <> 'sold'$s$, $s$and status <> 'sold' and id not in (select item_id from public.policy_repost_blocked_items)$s$),
    ('easy_resells()', 'from dedup d', 'from dedup d where not public.policy_repost_blocked(d.phone,d.flip_policy_number,d.client_name,d.dob)'),
    ('book_flip_set(text,text,text,text,timestamptz,boolean,uuid,text,text,numeric,text)', $s$if v_status = 'resold' then$s$,
     $s$if v_status = 'resold' then
      if (not v_had_prev or v_prev.flip_status is distinct from 'resold')
          and public.policy_repost_blocked(null,v_policy) then
        raise exception 'This policy is protected from reposting.' using errcode='23514';
      end if;$s$),
    ('sold_call_set_status(uuid,text,text)', 'insert into public.sold_call_work as w',
     $s$if v_status in ('resold','pushed') and not exists (
            select 1 from public.sold_call_work w where w.call_id=p_call_id and w.status=v_status
          ) and exists (
            select 1 from public.readymode_dialer_calls c left join public.readymode_booking_packets p on p.call_id=c.id
            where c.id=p_call_id and public.policy_repost_blocked(coalesce(nullif(p.client_phone,''),c.lead_phone),
              coalesce(p.booked_policy_number,p.policy_number),concat_ws(' ',p.client_first_name,p.client_last_name),p.client_dob)
          ) then raise exception 'This client is protected from reposting.' using errcode='23514'; end if;
        insert into public.sold_call_work as w$s$)
  ) changes(signature,anchor,replacement)
  loop
    body := pg_get_functiondef(('public.'||edit.signature)::regprocedure);
    if length(body)-length(replace(body,edit.anchor,'')) <> length(edit.anchor) then
      raise exception 'Unrecognized lead distribution definition for %', edit.signature;
    end if;
    execute replace(body,edit.anchor,edit.replacement);
  end loop;
end;
$migration$;

-- Keep the original book reader and its RLS for servicing. Book Flips is a
-- redistribution queue. Restrict its rows and dependent counts to workable policies.
-- The private source lets the authorized-key reader evaluate the book once per
-- request; it never returns contact details or broad phone/policy lookups.
do $migration$
declare original text := rtrim(pg_get_viewdef('public.v_book_flip_worklist'::regclass,true),E'; \n');
begin
  execute 'create view public.book_repost_flip_source with (security_invoker=true) as '||original;
end;
$migration$;
revoke all on public.book_repost_flip_source from public, anon, authenticated;

create function public.workable_book_flip_keys() returns table(key_hash text)
language sql stable security definer set search_path='' as $$
  with held as materialized (select * from public.policy_repost_holds),
  roles as materialized (
    select public.apex_is_admin() or public.api_is_full_reader() as full_book,
           public.has_role(auth.uid(),'manager'::public.app_role) as manager
  ), scope as materialized (select d.agent_id from public.my_downline_agent_ids() d)
  select md5(w.flip_key)
  from public.book_repost_flip_source w, roles r
  where (r.full_book or (r.manager and w.agent_id in (select agent_id from scope))
         or current_setting('role',true)='service_role'
         or (current_setting('role',true)='none' and auth.uid() is null and session_user in ('postgres','supabase_admin','service_role')))
    and not exists(select 1 from held h where h.policy_key=public.repost_policy_key(w.policy_number))
    and not exists(select 1 from held h where h.phone10=public.consumer_phone10(w.phone))
    and not exists(select 1 from held h where h.dob=w.dob and h.name_key=public.fn_carrier_name_key(w.client_name))
$$;
revoke all on function public.workable_book_flip_keys() from public,anon;
grant execute on function public.workable_book_flip_keys() to authenticated,service_role;

do $migration$
declare original text := rtrim(pg_get_viewdef('public.v_book_flip_worklist'::regclass,true),E'; \n');
begin
  execute 'create or replace view public.v_book_flip_worklist with (security_invoker=true) as
    select w.* from ('||original||') w where md5(w.flip_key) in (select key_hash from public.workable_book_flip_keys())';
end;
$migration$;
