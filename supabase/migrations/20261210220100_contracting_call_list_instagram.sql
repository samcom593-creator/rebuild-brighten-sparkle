-- Expose the existing profile handle in the owner-authorized contracting call list.
-- The RPC's existing role checks, agent scope, queue logic and follow-up writes are unchanged.
do $$
declare
  v_def text;
  v_new text;
  v_old_profile constant text := $old_profile$coalesce(nullif(btrim(pu.phone), ''), nullif(btrim(pp.phone), ''), nullif(btrim(ap.phone), '')) as phone$old_profile$;
  v_new_profile constant text := $new_profile$coalesce(nullif(btrim(pu.phone), ''), nullif(btrim(pp.phone), ''), nullif(btrim(ap.phone), '')) as phone,
           public.fn_normalize_instagram_handle(coalesce(nullif(btrim(pu.instagram_handle), ''), nullif(btrim(pp.instagram_handle), ''), nullif(btrim(ap.instagram_handle), ''))) as instagram_handle$new_profile$;
  v_old_json constant text := $old_json$'agent_id', g.id, 'display_name', g.display_name, 'phone', g.phone,$old_json$;
  v_new_json constant text := $new_json$'agent_id', g.id, 'display_name', g.display_name, 'phone', g.phone, 'instagram_handle', g.instagram_handle,$new_json$;
begin
  v_def := pg_get_functiondef('public.contracting_call_list()'::regprocedure);
  if position($marker$'instagram_handle', g.instagram_handle$marker$ in v_def) > 0 then
    return;
  end if;

  v_new := replace(v_def, v_old_profile, v_new_profile);
  v_new := replace(v_new, v_old_json, v_new_json);
  if v_new = v_def
     or position(v_new_profile in v_new) = 0
     or position(v_new_json in v_new) = 0
     or length(v_new) - length(v_def) <> (length(v_new_profile) - length(v_old_profile)) + (length(v_new_json) - length(v_old_json)) then
    raise exception 'contracting_call_list definition drifted; refusing a partial Instagram field patch';
  end if;

  execute v_new;
end;
$$;
