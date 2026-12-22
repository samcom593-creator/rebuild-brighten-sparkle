-- Review records outside of calling hours without changing dialing safeguards.
-- Only the two verified owner identities on the private seat can read this.
create or replace function public.galaxy_my_policyholder_queue_review()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if not galaxy_operations.private_pos_seat() then return '[]'::jsonb; end if;
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',f.id::text,'first_name',l.first_name,'last_name',l.last_name,'phone',f.phone10,
   'email',l.email,'state',f.state,'city',l.city,'address',l.street_address,'zip',l.zip,'age',l.age,'dob',l.dob,
   'carrier',l.policy_carrier,'product',l.policy_product,'monthly_premium',l.policy_monthly_premium,
   'annual_premium',l.policy_annual_premium,'face_amount',l.policy_face_amount,'policy_date',l.policy_date,
   'policy_number',l.policy_number,'original_agent',l.original_agent,'calling_window_open',w.callable,
   'attempted',f.done_at is not null
 ) order by f.done_at is not null, f.id),'[]'::jsonb) into result
 from public.dialer_call_first f join public.client_leads l on l.id::text=f.lead_id
 cross join lateral public.lead_calling_window(f.state,f.phone10) w
 where f.dialer_user='samtest' and f.kind='policyholder';
 return result;
end $$;
revoke all on function public.galaxy_my_policyholder_queue_review() from public,anon;
grant execute on function public.galaxy_my_policyholder_queue_review() to authenticated;
