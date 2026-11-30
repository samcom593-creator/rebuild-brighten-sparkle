-- Keep the team access and compensation rules. Every positive producer now ranks.
do $migration$
declare
  board text := pg_get_functiondef('public.leaderboard_team_board(date,date)'::regprocedure);
  cheer text := pg_get_functiondef('public.leaderboard_set_cheer(text,date,boolean)'::regprocedure);
  qualification text := $filter$    select w.*, mt.month_ap
      from window_totals w
      join month_totals mt on mt.agent_key = w.agent_key
     where mt.month_ap >= v_minimum
       and w.ap > 0$filter$;
  base_source text := 'from public.v_production_comp_truth t';
  first_policy text := 'min(b.posted_date) as first_on';
  below_bar text := $below$    'below_bar_ap', case when v_full then (
      select round(coalesce(sum(w.ap), 0), 2)
        from window_totals w
        left join month_totals mt on mt.agent_key = w.agent_key
       where coalesce(mt.month_ap, 0) < v_minimum
         and w.ap > 0
    ) end,$below$;
  roster_anchor text := $anchor$    'minimum', v_minimum,$anchor$;
begin
  if strpos(board, 'v_minimum constant numeric := 5000;')=0
    or strpos(board, roster_anchor)=0 or strpos(board, qualification)=0
    or strpos(board, below_bar)=0 or strpos(board, first_policy)=0 or strpos(board, base_source)=0
    or strpos(cheer,'coalesce(v_month_ap, 0) < v_minimum')=0 then
    raise exception 'Unexpected leaderboard or cheer definition';
  end if;
  board := replace(board,'v_minimum constant numeric := 5000;','v_minimum constant numeric := 0;');
  -- Use the dashboard's production snapshot so newly posted sales appear in both totals together.
  board := replace(board, base_source, 'from public.mv_production_comp_truth t');
  board := replace(board, below_bar, $below$    'below_bar_ap', case when v_full then 0::numeric end,$below$);
  board := replace(board, first_policy, 'min(b.posted_date) filter (where b.annual_premium>0) as first_on');
  board := replace(board,qualification,$open$    select w.*,coalesce(mt.month_ap,0) as month_ap
      from window_totals w
      left join month_totals mt on mt.agent_key=w.agent_key
      where w.ap>0$open$);
  board := replace(board, roster_anchor, roster_anchor || $roster$
    'roster_without_sales', case when v_team then coalesce((
      select jsonb_agg(jsonb_build_object('agent_id',a.id,'name',names.display_name,
        'readable',v_full or public.production_can_read_agent(a.id)) order by names.display_name,a.id)
      from public.agents a
      left join public.v_agent_canonical_map m on m.agent_id=a.id
      left join public.profiles pr on pr.id=a.profile_id
      cross join lateral (select coalesce(
        case when pr.full_name not like '%@%' then nullif(btrim(pr.full_name),'') end,
        case when a.display_name not like '%@%' then nullif(btrim(a.display_name),'') end
      ) as display_name) names
      where a.user_id is not null and a.status='active'
        and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
        and coalesce(m.canonical_agent_id,a.id)=a.id
        and coalesce(a.account_mode::text,'agent') not in ('recruiter','applicant','va')
        and names.display_name is not null
        and not exists(select 1 from ranked r where r.agent_id=a.id)
    ), '[]'::jsonb) else '[]'::jsonb end,
$roster$);
  execute board;
  cheer := replace(cheer,'  v_minimum constant numeric := 5000;' || chr(10),'');
  execute replace(cheer,'coalesce(v_month_ap, 0) < v_minimum','coalesce(v_month_ap, 0) <= 0');
end;
$migration$;
comment on function public.leaderboard_team_board(date,date) is
  'Team leaderboard for the selected Phoenix window, from the dashboard production snapshot. Ranks every positive producer and includes active linked roster members without ranked sales. Existing audience and income gates apply.';

-- The scoreboard and its drill-down share authorized rows and the same historical production book.
create or replace function public.scoped_production_scoreboard_uncached(p_start date,p_end date)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $fn$
declare v jsonb; downline jsonb; with_milestones jsonb;
begin
  v := public.scoped_production_scoreboard_before_outcomes(p_start,p_end);
  select jsonb_build_object('ap',coalesce(sum((r->>'ap')::numeric),0),
    'policies',coalesce(sum((r->>'policies')::integer),0), 'agents',count(*)) into downline
    from jsonb_array_elements(coalesce(v->'by_agent','[]'::jsonb)) r
   where coalesce((r->>'is_self')::boolean,false)=false
     and coalesce((r->>'external')::boolean,false)=false
     and nullif(r->>'first_hop_id','') is not null;

  select coalesce(jsonb_agg(r.row_data || jsonb_build_object('first_policy_date', milestone.first_on)
    order by r.position), '[]'::jsonb)
    into with_milestones
    from jsonb_array_elements(coalesce(v->'by_agent','[]'::jsonb)) with ordinality r(row_data,position)
    left join lateral (
      select min(p.posted_date) as first_on from public.mv_production_comp_truth p
      where p.agent_id=case when not coalesce((r.row_data->>'external')::boolean,false)
        then nullif(r.row_data->>'agent_id','')::uuid end
        and p.origin is distinct from 'external_daily_gap' and p.annual_premium>0
    ) milestone on true;
  return v || jsonb_build_object('downline_only',downline,'by_agent',with_milestones);
end $fn$;
revoke all on function public.scoped_production_scoreboard_uncached(date,date) from public, anon, authenticated;
