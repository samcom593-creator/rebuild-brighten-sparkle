// Agency days off are rest days in the producer plan and the owner's five-day pace (20261230230500).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const migration = name => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const body = (sql, name) => {
  const start = sql.toLowerCase().indexOf(`create or replace function public.${name}`);
  assert.ok(start >= 0, `${name} moved; point this test at it`);
  const tag = /as (\$\w*\$)/i.exec(sql.slice(start));
  const open = start + tag.index + tag[0].length;
  return sql.slice(start, sql.indexOf(";", sql.indexOf(tag[1], open)) + 1);
};
const agent = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const def = async fn => (await db.query("select pg_get_functiondef($1::regprocedure) as d", [fn])).rows[0].d;
const MONTH = "public.producer_month_workspace(uuid)", OWNER = "public.owner_production_worklist(date,date)";

try {
  await db.exec(`
    set check_function_bodies = off;
    create function public.producer_can_access_agent(uuid) returns boolean language sql as 'select true';
    create table public.agents(id uuid, canonical_agent_id uuid);
    insert into public.agents values ('${agent}', null);
    create table public.team_goals(agent_id uuid, period_start date, period_end date, personal_ap_goal numeric);
    create table public.v_production_canonical(agent_id uuid, annual_premium numeric, posted_date date, synced_at timestamptz);
    create table public.producer_work_schedules(agent_id uuid, effective_on date, selling_days integer[]);
    create table public.readymode_dialer_calls(id uuid, agent_id uuid, external_call_id text, call_started_at timestamptz,
      call_ended_at timestamptz, duration_seconds integer, disposition text, updated_at timestamptz);
    create table public.carrier_book_policies(agent_id uuid, status_bucket text, annual_premium numeric, sold_on date,
      effective_on date, updated_at timestamptz, last_seen_on date);
    insert into public.v_production_canonical
      select '${agent}', 900, d::date, now() from unnest(array['2026-12-23','2026-12-24','2026-12-28','2026-12-29']) d;`);
  await db.exec(body(await migration("20261224111500_days_off_never_count.sql"), "agency_day_off"));
  await db.exec(body(await migration("20261124120000_producer_workspace.sql"), "producer_month_workspace"));
  await db.exec(body(await migration("20261130191000_materialize_owner_hire_clock.sql"), "owner_production_worklist"));

  const plan = async at => {
    const live = await def(MONTH);
    await db.exec(live.replaceAll("now()", `'${at}'::timestamptz`));
    const { r } = (await db.query("select public.producer_month_workspace($1) as r", [agent])).rows[0];
    await db.exec(live);
    return { ...r, on: day => r.days.find(d => d.day === day)?.scheduled };
  };
  assert.equal((await plan("2026-12-29T18:00:00Z")).on("2026-12-25"), true, "the old rule counted Christmas");

  const patch = await migration("20261230230500_days_off_not_selling_days.sql");
  await db.exec(patch);
  const once = [await def(MONTH), await def(OWNER)];
  await db.exec(patch);
  assert.deepEqual([await def(MONTH), await def(OWNER)], once, "a second run changes nothing");

  const dec = await plan("2026-12-29T18:00:00Z");
  assert.equal(dec.on("2026-12-25"), false);
  assert.deepEqual(["2026-12-24", "2026-12-28"].map(dec.on), [true, true]);
  const jan1 = await plan("2027-01-01T18:00:00Z");
  assert.deepEqual([jan1.on("2027-01-01"), jan1.selling_days_total, jan1.selling_days_elapsed, jan1.selling_days_remaining], [false, 20, 0, 20]);
  const jan4 = await plan("2027-01-04T18:00:00Z");
  assert.deepEqual([jan4.on("2027-01-04"), jan4.selling_days_elapsed, jan4.selling_days_remaining], [true, 1, 20]);

  // The owner's window, taken from the patched function itself: always five selling days, never a day off.
  const query = /select array_agg\(day order by day desc\) into v_weekdays([\s\S]*?recent_days);/.exec(once[1]);
  const { rows } = await db.query(`select t::text as today, w.days from generate_series(date '2026-01-01', date '2028-12-31', interval '1 day') t,
    lateral (select array_agg(day::text order by day desc) as days ${query[1].replaceAll("v_today", "t::date")}) w`);
  assert.ok(rows.every(r => r.days.length === 5 && !r.days.some(d => /-(12-25|01-01)$/.test(d))));
  assert.ok(once[1].includes("extract(isodow from d) < 6 and not public.agency_day_off(d::date)"), "a new hire's first field day");

  await db.exec(once[1].replace("v_today - 14", "v_today - 12"));
  await assert.rejects(db.exec(patch), /no longer reads as expected/, "a changed function is refused, not half patched");
  // The owner's month pace and the goal card's days left (20261231093000), with the counting query taken from each patched function.
  const DAILY = "public.fn_daily_standard()", GOAL = "public.fn_goal_scorecard(uuid,date,date)";
  await db.exec(body(await migration("20261218203000_owner_daily_standard_one_read.sql"), "fn_daily_standard"));
  await db.exec(body(await migration("20261119040000_goal_income_split_trailing.sql"), "fn_goal_scorecard"));
  const count = async today => {
    const [daily, goal] = [await def(DAILY), await def(GOAL)];
    const d = /select (count\(\*\) filter[^;]*?)\s+into v_biz_elapsed, v_biz_remaining([^;]*);/.exec(daily);
    const g = /select count\(\*\) into v_biz_remaining([^;]*);/.exec(goal);
    const month = `date_trunc('month', date '${today}')`, end = `(${month} + interval '1 month - 1 day')::date`;
    const fill = sql => sql.replaceAll("v_today", `date '${today}'`).replaceAll("v_ms", `${month}::date`)
      .replaceAll("v_me", end).replaceAll("v_win_start", `date '${today}'`).replaceAll("v_pe", end);
    const one = (await db.query(fill(`select ${d[1].replace(/,\s*count/, " as gone, count")} as ahead ${d[2]}`))).rows[0];
    const two = (await db.query(fill(`select count(*) as ahead ${g[1]}`))).rows[0];
    return [one.gone, one.ahead, two.ahead].map(Number);
  };
  assert.deepEqual(await count("2027-01-01"), [1, 20, 21], "the old rule counted New Year's Day");
  const goalPatch = await migration("20261231093000_days_off_goal_pace.sql");
  await db.exec(goalPatch);
  const both = [await def(DAILY), await def(GOAL)];
  await db.exec(goalPatch);
  assert.deepEqual([await def(DAILY), await def(GOAL)], both, "a second run changes nothing");
  assert.deepEqual(await count("2027-01-01"), [0, 20, 20]);
  assert.deepEqual(await count("2027-01-04"), [1, 19, 20]);
  assert.deepEqual(await count("2026-12-24"), [18, 4, 5], "Christmas is not a day left");
  assert.deepEqual(await count("2027-02-10"), [8, 12, 13], "a month with no day off is unchanged");

  console.log(`days off: streak, pace and ${rows.length} owner windows agree`);
} finally {
  await db.close();
}
