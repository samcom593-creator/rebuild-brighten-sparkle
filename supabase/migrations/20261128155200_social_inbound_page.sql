create or replace function public.social_inbound_page(
  p_account text,
  p_keyword text,
  p_oldest_first boolean,
  p_page integer
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare result jsonb;
begin
  if public.is_sam() is not true then
    raise exception 'Owner access required' using errcode = '42501';
  end if;

  with open_messages as (
    select i.id, i.ts, i.handle, i.message, i.source_url, i.tier, i.intent,
      case
        when lower(i.platform) like 'youtube%' or lower(i.platform) = 'yt' then 'youtube'
        when lower(i.platform) like 'tiktok%' then 'tiktok-main'
        when lower(i.platform) like 'snap%' then 'snapchat'
        when lower(i.platform) like 'instagram%' or lower(i.platform) = 'ig' then 'instagram'
      end as account
    from public.social_bot_inbound i
    where i.status <> 'replied'
  ), classified as materialized (
    select o.id, o.ts, o.handle, o.message, o.source_url, o.account,
      -- Match the leftmost typed keyword before using the bot's tier and intent.
      coalesce(substring(upper(o.message) collate "C" from
        '(?:^|[^A-Z0-9_])(TEAM|BODY|BUILD)(?:[^A-Z0-9_]|$)'), case
        when hint.value ~ 'fit|body|gym|weight' then 'BODY'
        when hint.value ~ 'agency|build|owner|imo' then 'BUILD'
        when hint.value ~ 'join|apex|team|career|recruit'
          or upper(o.message) collate "C" ~ '(^|[^A-Z0-9_])APEX([^A-Z0-9_]|$)' then 'TEAM'
      end) as keyword
    from open_messages o
    cross join lateral (select lower(concat(o.tier, ' ', o.intent)) as value) hint
    where p_account = 'all' or o.account = p_account
  ), matching as materialized (
    select * from classified c
    where p_keyword = 'all'
      or (p_keyword = 'none' and c.keyword is null)
      or c.keyword = p_keyword
  ), bounds as (
    select count(*) as total, least(greatest(p_page, 0), greatest((count(*) - 1) / 25, 0)) as page
    from matching
  ), page_rows as (
    select * from matching m
    order by case when p_oldest_first then m.ts end asc,
             case when not p_oldest_first then m.ts end desc,
             m.id asc
    limit 25 offset (select page * 25 from bounds)
  )
  select jsonb_build_object(
    'openCount', (select count(*) from classified),
    'total', b.total,
    'page', b.page,
    'rows', coalesce((select jsonb_agg(to_jsonb(r) order by
      case when p_oldest_first then r.ts end asc,
      case when not p_oldest_first then r.ts end desc,
      r.id asc) from page_rows r), '[]'::jsonb)
  ) into result
  from bounds b;
  return result;
end;
$$;

revoke execute on function public.social_inbound_page(text, text, boolean, integer) from public, anon;
grant execute on function public.social_inbound_page(text, text, boolean, integer) to authenticated;
