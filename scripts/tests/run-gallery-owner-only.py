#!/usr/bin/env python3
"""Runs gallery-owner-only.sql, with this branch's migration inside it, against the live database through bot-sql.
It ends in ROLLBACK: nothing persists and nothing is recorded as applied. Exit code 1 if any row is not PASS."""
import json, os, re, sys, urllib.error, urllib.request
here, home = os.path.dirname(os.path.abspath(__file__)), os.path.expanduser("~")
migration = open(os.path.join(here, "../../supabase/migrations/20261230103000_sam_gallery_files.sql")).read()
sql = open(os.path.join(here, "gallery-owner-only.sql")).read()
if re.search(r"^\s*(commit|end)\s*;", migration + sql.split("do $$")[0], re.I | re.M) or not re.search(r"rollback;\s*$", sql):
    sys.exit("refused: this proof must stay inside one rolled-back transaction")
cred = lambda n: open(f"{home}/.config/apex-creds/{n}").read().strip()
req = urllib.request.Request(cred("bot-sql.url"), data=json.dumps({"query": sql.replace("--MIGRATION--", migration)}).encode(),
                             headers={"Authorization": f"Bearer {cred('bot-sql.token')}", "Content-Type": "application/json"})
try:
    r = json.loads(urllib.request.urlopen(req, timeout=55).read())
except urllib.error.HTTPError as e:
    sys.exit(f"HTTP {e.code} {e.read().decode()[:800]}")
if not r.get("ok"):
    sys.exit(f"ERROR {r.get('error')}")
bad = [x for x in r["rows"] if x["verdict"] != "PASS"]
for x in r["rows"]:
    print(x["verdict"], x["test"], "" if x["verdict"] == "PASS" else f"got={x['outcome']!r} expected={x['expected']!r}")
print(f"\n{len(r['rows']) - len(bad)}/{len(r['rows'])} passed")
sys.exit(1 if bad or not r["rows"] else 0)
