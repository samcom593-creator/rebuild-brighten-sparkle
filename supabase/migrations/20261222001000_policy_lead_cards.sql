-- Keep the assigned-row and reveal predicates intact. Expose a category
-- only for an existing assignment, never compensation or producer debt.
do $patch$
declare
  def text := pg_get_functiondef('public.my_lead_bundles()'::regprocedure);
  anchor text := $a$'pos_policy_age', life.policy_age,$a$;
  projection text := $b$'pos_policy_age', life.policy_age,
     'sort_policy_date', cl.policy_date,
     'sort_policy_monthly', coalesce(cl.policy_monthly_premium,cl.policy_annual_premium/12.0),
     'chargeback', case when lower(trim(cl.policy_carrier))='ethos' and nullif(trim(cl.policy_number),'') is not null
       then exists(select 1 from public.carrier_book_chargebacks cb
         where cb.carrier='Ethos' and cb.policy_number=cl.policy_number)
       else false end,$b$;
begin
  if strpos(def,projection)>0 then return; end if;
  if strpos(def,anchor)=0 then raise exception 'Unexpected assigned policy projection'; end if;
  execute replace(def,anchor,projection);
end $patch$;
