-- Use the exact already-authorized policy source for age, DOB and contact
-- details. Native lanes previously looked only in the retired ReadyMode file.
set local lock_timeout='3s';
do $$
declare d text;
begin
 d:=pg_get_functiondef('galaxy_operations.dialer_assigned_policy_context(text)'::regprocedure);
 if strpos(d,'''date_of_birth'',dob')=0 then
   d:=replace(d,'cl.policy_number, cl.original_agent','cl.policy_number, cl.original_agent, cl.age, cl.dob, cl.street_address, cl.city, cl.state, cl.zip, cl.email');
   d:=replace(d,'cl.policy_number,cl.original_agent','cl.policy_number,cl.original_agent,cl.age,cl.dob,cl.street_address,cl.city,cl.state,cl.zip,cl.email');
   if strpos(d,'cl.street_address')=0 then raise exception 'Policy contact source changed'; end if;
   d:=replace(d,$a$'original_agent',original_agent,'standing'$a$,$a$'original_agent',original_agent,'age',age,'date_of_birth',dob,'address',street_address,'city',city,'state',state,'zip',zip,'email',email,'standing'$a$);
   if strpos(d,'''date_of_birth'',dob')=0 then raise exception 'Policy contact JSON changed'; end if;
   execute d;
 end if;
 d:=pg_get_functiondef('public.galaxy_my_dialer_lead_card()'::regprocedure);
 if strpos(d,'''date_of_birth'',policy->''date_of_birth''')=0 then
   if strpos(d,$a$return card || jsonb_build_object('policy',policy,'profile',profile);$a$)=0 then raise exception 'Policy card response changed'; end if;
   execute replace(d,$a$return card || jsonb_build_object('policy',policy,'profile',profile);$a$,$a$return card || jsonb_build_object('policy',policy,'profile',profile,'lead',
    coalesce(nullif(card->'lead','null'::jsonb),'{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'age',policy->'age','date_of_birth',policy->'date_of_birth','address',policy->'address',
      'city',policy->'city','state',policy->'state','zip',policy->'zip','email',policy->'email','lead_type','Policyholder')));$a$);
 end if;
end $$;
