-- Sam's active personal Hawaii seat. Keep Veterans first and offer the screened backups.
update public.dialer_agent_logins
   set campaigns=array['GXHIVET','GXHIBEN','GXHIFEX']::text[],
       types_by_owner=array['VET','BEN','FEX']::text[], updated_at=now()
 where user_id='811fc5f4-05f4-446e-a916-445ce7fd051f' and dialer_user='samtest'
   and active and states_by_owner=array['HI']::text[] and campaigns=array['GXHIVET']::text[]
   and (now() at time zone 'Pacific/Honolulu')::date=date '2026-12-16'
returning campaigns,active,states_by_owner;
