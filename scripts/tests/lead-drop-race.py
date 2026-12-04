"""Run with PGHOST=/path/to/local/postgres/socket python3 scripts/tests/lead-drop-race.py.
The test creates and removes its own empty database. PostgreSQL client tools must be on PATH.
"""
from pathlib import Path
import os
import subprocess
import time
import uuid

if not os.path.isabs(os.environ.get("PGHOST", "")):
    raise SystemExit("A local PostgreSQL socket directory is required.")
env = {**os.environ, "PGDATABASE": "lead_drop_test_" + uuid.uuid4().hex, "PGOPTIONS": "-c statement_timeout=12s"}
psql = ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1"]
migrations = Path(__file__).resolve().parents[2] / "supabase/migrations"


def sql(statement, check=True):
    return subprocess.run(psql, input=statement, env=env, text=True, capture_output=True, check=check)


def wait_until(statement, process):
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        if sql(statement).stdout.strip() == "t":
            return
        if process.poll() is not None:
            raise AssertionError("Fixture session exited early: " + process.stderr.read())
        time.sleep(.03)
    raise AssertionError("The expected database lock did not occur")


setup = """
create schema auth;
create function auth.uid() returns uuid language sql as $$select md5('fixture manager')::uuid$$;
create function can_view_sold_calls() returns bool language sql as $$select true$$;
create function fn_agent_is_roster_excluded(uuid) returns bool language sql as $$select false$$;
create function lead_context_time(text) returns timestamptz language sql as $$select null::timestamptz$$;
create table agents(id uuid,user_id uuid,display_name text,status text,is_deactivated bool,is_inactive bool,canonical_agent_id uuid,created_at timestamptz);
create table lead_bundles(id uuid primary key default gen_random_uuid(),name text,format text,criteria jsonb,note text,created_by uuid);
create table lead_bundle_items(bundle_id uuid,lead_id uuid,source_kind text,phone10 text,first_name text,last_name text,email text,state text,age int,
  quality_tier text,quality_reason text,status text,attrs jsonb,attempts int,last_dialed_at timestamptz,last_disposition text,last_agent text,
  callback_at timestamptz,next_action text,removed_at timestamptz);
create unique index one_live_phone on lead_bundle_items(phone10) where removed_at is null;
create table lead_bundle_grants(bundle_id uuid,user_id uuid,granted_by uuid,note text);
create table lead_bundle_events(bundle_id uuid,user_id uuid,actor uuid,action text,detail jsonb);
create table inventory(lead_id uuid,phone10 text,first_name text,last_name text,email text,state text,age int,tier text,tags text,flags jsonb,lead_age_days int,under_9mo bool);
create sequence candidate_reads;
create function sellable_pool(text,jsonb) returns setof inventory language plpgsql stable as $$
begin
  perform nextval('candidate_reads');
  return query select p.* from inventory p where not exists(select 1 from lead_bundle_items i where i.phone10=p.phone10 and i.removed_at is null);
end$$;
insert into agents(id,user_id,display_name,status)
  select md5('agent'||n)::uuid,md5('user'||n)::uuid,'Agent '||n,'active' from generate_series(1,3) n;
insert into inventory(phone10,first_name,tier,flags,lead_age_days)
  select (6025550100+n)::text,'Fixture','A','{}',n from generate_series(1,4) n;
"""
original = (migrations / "20261124110000_lead_context_and_filters.sql").read_text()
start = original.index("CREATE OR REPLACE FUNCTION public.lead_pool_assign(")
end = original.index("$function$;", original.index("AS $function$", start)) + len("$function$;")
retry = (migrations / "20261204031000_retry_contended_lead_drop.sql").read_text()


def drop(agent, limit=2):
    return f"select lead_pool_assign('marketing','{{}}',{limit},md5('user{agent}')::uuid)->>'items';"


def race(hold_limit=2, wait_limit=2):
    holder = subprocess.Popen(psql, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
    waiter = None
    try:
        holder.stdin.write("begin;\n" + drop(1, hold_limit) + "\nselect pg_advisory_xact_lock(71233);\n")
        holder.stdin.flush()
        wait_until("select exists(select from pg_locks where locktype='advisory' and objid=71233 and granted and database=(select oid from pg_database where datname=current_database()));", holder)
        waiter = subprocess.Popen(psql + ["-c", drop(2, wait_limit)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                  env={**env, "PGAPPNAME": "contended_drop_fixture"})
        wait_until("select exists(select from pg_stat_activity where datname=current_database() and application_name='contended_drop_fixture' and cardinality(pg_blocking_pids(pid))>0);", waiter)
        first, first_error = holder.communicate("commit;\n", timeout=12)
        second, second_error = waiter.communicate(timeout=12)
        if holder.returncode != 0 or first.strip() != str(hold_limit):
            raise AssertionError(first_error or first)
        return waiter.returncode, second.strip(), second_error
    finally:
        for proc in [holder, waiter]:
            if proc and proc.poll() is None:
                proc.kill()
                proc.wait()


subprocess.run(["createdb", env["PGDATABASE"]], env=env, check=True)
try:
    sql(setup + original[start:end])
    rc, _, error = race()
    assert rc != 0 and "No assignable leads remain" in error, error
    sql("truncate lead_bundle_events,lead_bundle_grants,lead_bundle_items,lead_bundles;")
    sql("begin;\n" + retry + "\ncommit;")
    definition = "select pg_get_functiondef('lead_pool_assign(text,jsonb,integer,uuid,text,text)'::regprocedure);"
    before = sql(definition).stdout
    sql("begin;\n" + retry + "\ncommit;")
    assert before == sql(definition).stdout
    rc, count, error = race()
    assert rc == 0 and count == "2", error
    assert sql("""select count(distinct g.user_id),count(distinct g.bundle_id),count(*),count(distinct i.phone10)
      from lead_bundle_grants g join lead_bundle_items i using(bundle_id);""").stdout.strip() == "2|2|4|4"
    reads = int(sql("select last_value from candidate_reads;").stdout)
    empty = sql(drop(3), check=False)
    assert int(sql("select last_value from candidate_reads;").stdout) == reads + 1
    assert empty.returncode != 0 and "No assignable leads remain" in empty.stderr
    assert sql("select count(*) from lead_bundles;").stdout.strip() == "2"
    sql("truncate lead_bundle_events,lead_bundle_grants,lead_bundle_items,lead_bundles;")
    rc, count, error = race(1, 2)
    assert rc == 0 and count == "1", error
    print("Passed: concurrent packs are distinct, partial success is preserved, an empty pool is checked once and rolled back, and migration replay is stable.")
finally:
    subprocess.run(["dropdb", env["PGDATABASE"]], env=env, check=True)
