"""Send one personal, receipted award email per producer and completed Phoenix period."""
import base64
import datetime as dt
import fcntl
import hashlib
import html
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time
from urllib import parse, request
import uuid
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
HOME = Path.home()
ROOT = HOME / "business-ops/production-posters"
CREDS = HOME / ".config/apex-creds"
LAUNCH_DAY = dt.date(2026, 12, 2)
PHOENIX = ZoneInfo("America/Phoenix")
WALL = "https://galaxyfinancial.org/dashboard/awards"
FROM = "Sam at Galaxy Financial <sam@galaxyfinancial.org>"
REPLY = "info@kingofsales.net"


def secret(name):
    return (CREDS / name).read_text().strip()


def request_bytes(url, headers, payload=None):
    req = request.Request(url, headers={"User-Agent": "Galaxy-Recognition/1.0", **headers},
                          data=json.dumps(payload).encode() if payload is not None else None)
    with request.urlopen(req, timeout=30) as response:
        return response.read()


def periods(day):
    yield "daily"
    if day.weekday() == 6:
        yield "weekly"
    if (day + dt.timedelta(days=1)).day == 1:
        yield "monthly"


def recipients(ids):
    identifiers = ",".join("'" + str(uuid.UUID(i)) + "'" for i in ids)
    sql = (HERE / "award-email-recipients.sql").read_text().replace("$IDS", identifiers)
    pooler = (HOME / "projects/rebuild-brighten-sparkle/supabase/.temp/pooler-url").read_text().strip()
    try:
        raw = subprocess.check_output(["/opt/homebrew/opt/libpq/bin/psql", "-XAtq", pooler, "-v",
            "ON_ERROR_STOP=1", "-f", "-"], input=sql, text=True, timeout=35, env={**os.environ,
            "PGPASSWORD": secret("supabase-db-password.token"), "PGCONNECT_TIMEOUT": "5",
            "PGOPTIONS": "-c statement_timeout=14000"})
        rows = json.loads(raw)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        reply = json.loads(request_bytes(secret("bot-sql.url"), {"Authorization":"Bearer "+secret("bot-sql.token"),
            "Content-Type":"application/json"}, {"query":sql}))
        if not reply.get("ok") or len(reply.get("rows",[])) != 1:
            raise RuntimeError("Producer email eligibility could not be verified")
        rows = reply["rows"][0]["recipients"]
    return {r["id"]: r for r in rows}


def mail_content(edition, cards, email):
    period, day = edition["period"], edition["day"]
    main = next(c for c in cards if c["kind"] == "producer")
    end = dt.date.fromisoformat(day)
    start = dt.date.fromisoformat(edition["startDay"])
    when = end.strftime("%B %-d, %Y")
    if period == "weekly":
        when = f"{start.strftime('%b %-d')} – {end.strftime('%b %-d, %Y')}"
    if period == "monthly":
        when = end.strftime("%B %Y")
    name = main["name"].split()[0]
    amount = f"${main['ap']:,.2f}"
    deals = f"{main['deals']} {'deal' if main['deals'] == 1 else 'deals'}"
    title = main["honor"]
    subject = f"{title} · {when} | Galaxy Financial"
    opening = f"Thank you for the dedication you bring to Galaxy Financial. You posted {amount} in annual premium across {deals}, and I appreciate the work behind that result."
    recognition = ""
    if any(c["kind"] == "first" for c in cards):
        first = next(c for c in cards if c["kind"] == "first")
        recognition = f"You also opened the day for Galaxy with the first posted deal at {first['summary'].split(' first posted')[0]}."
    if period == "weekly" and main.get("leader"):
        recognition = "You earned " + title + ". We’ll feature your achievement in the Galaxy Monday Overview."
    link = WALL + "?" + parse.urlencode({"period": period, "day": day, "producer": main["producerId"]})
    unsub = secret("supabase.url").rstrip("/") + "/functions/v1/unsubscribe?u=" + parse.quote(email,safe="")
    text = "\n\n".join(filter(None, [f"{title}\n{when}", f"{name},", opening, recognition,
        "Your award is attached. View and save your recognition: " + link,
        "With appreciation,\nSamuel James\nCEO & Founder, Galaxy Financial", "Manage email preferences: " + unsub]))
    esc = html.escape
    body = f"""<!doctype html><html><body style="margin:0;background:#f4f1ec;color:#261e20;font:16px/1.55 Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" style="max-width:560px;background:#fff;border:1px solid #e2d9d5;border-radius:14px;overflow:hidden" cellpadding="0" cellspacing="0">
<tr><td style="background:#260912;border-top:5px solid #b82042;padding:22px 28px;color:#fff">
<img alt="Galaxy Financial" width="160" src="https://galaxyfinancial.org/img/galaxy-financial-logo.webp" style="display:block;max-width:100%">
<h1 style="font:normal 34px/1.12 Georgia,serif;margin:22px 0 6px;color:#fff">{esc(title)}</h1>
<p style="font-size:14px;color:#efd5cb;margin:0">{esc(when)}</p></td></tr>
<tr><td style="padding:24px 28px"><p style="margin:0 0 14px">{esc(name)},</p><p>{esc(opening)}</p>
{('<p>'+esc(recognition)+'</p>') if recognition else ''}
<p style="margin:22px 0"><a href="{esc(link)}" style="background:#8c1535;border-radius:6px;color:#fff;padding:12px 18px;display:inline-block;font-weight:700;text-decoration:none">View and save your award</a></p>
<p style="margin:26px 0 0">With appreciation,</p><p style="font:normal 24px Georgia,serif;margin:5px 0">Samuel James</p>
<p style="margin:0;font-size:14px;color:#615254">CEO &amp; Founder, Galaxy Financial</p></td></tr></table>
<p style="font-size:12px;color:#6a5f60"><a style="color:#6a5f60" href="{esc(unsub)}">Email preferences</a></p></td></tr></table></body></html>"""
    return {"from":FROM,"reply_to":REPLY,"to":[email],"subject":subject,"html":body,"text":text,
            "headers":{"List-Unsubscribe":f"<{unsub}>","List-Unsubscribe-Post":"List-Unsubscribe=One-Click"},
            "tags":[{"name":"source","value":"producer-appreciation"},{"name":"period","value":period}]}


def attachments(edition, cards):
    day, period = edition["day"], edition["period"]
    prefix = f"artwork/{day}/" if period == "daily" else f"artwork/{period}/{day}/"
    api = secret("supabase.url").rstrip("/") + "/storage/v1/object/galaxy-award-posters/"
    key = secret("supabase-service-role.key")
    files = []
    for card in cards:
        for field, ext in [("path","png"),("videoPath","mp4")]:
            if field not in card:
                continue
            path = card[field]
            if not re.fullmatch(re.escape(prefix) + r"[0-9a-f]{64}\." + ext, path):
                raise ValueError("Invalid personal award path")
            data = request_bytes(api+path, {"apikey":key,"Authorization":"Bearer "+key})
            if hashlib.sha256(data).hexdigest() != Path(path).stem:
                raise ValueError("Award attachment did not match the published file")
            name = re.sub(r"[^\w -]", "",card["title"]).strip()
            files.append({"filename":f"{name} - {day}.{ext}", "content":base64.b64encode(data).decode()})
    return files


def valid_email(address):
    if not address or not re.fullmatch(r"[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+", address):
        return False
    return not re.search(r"(@|\.)(example\.(com|net|org)|apex|invalid|test|local|example|localhost)$",address,re.I)


def send_one(db, edition, group, recipient):
    agent = group[0]["producerId"]
    identity = f"recognition/{edition['period']}/{edition['day']}/{agent}"
    row = db.execute("select state,address,attempted,body from mail where identity=?", (identity,)).fetchone()
    if row and row[0] == "sent":
        return
    status, email = recipient["status"], recipient["email"]
    if status != "eligible" or not valid_email(email):
        reason = status if status != "eligible" else "invalid"
        if row and row[2]:
            raise RuntimeError("Prior attempt requires reconciliation before changing recipient eligibility")
        db.execute("insert into mail(identity,state) values(?,?) on conflict(identity) do update set state=excluded.state",(identity,reason))
        db.commit()
        if reason in ("missing","ambiguous","invalid"):
            raise RuntimeError("No deliverable verified address for "+agent)
        return
    if row and row[2]:
        if row[1] != email or time.time()-row[2] >= 23*3600:
            raise RuntimeError("An unconfirmed provider receipt needs reconciliation: "+identity)
        body = json.loads(row[3])
    else:
        body = mail_content(edition,group,email)
        body["attachments"] = attachments(edition,group)
        db.execute("""insert into mail(identity,state,address,attempted,body) values(?,'sending',?,?,?)
          on conflict(identity) do update set state='sending',address=excluded.address,attempted=excluded.attempted,body=excluded.body""",
          (identity,email,time.time(),json.dumps(body)))
        db.commit()
    raw = request_bytes("https://api.resend.com/emails",{"Authorization":"Bearer "+secret("resend.key"),
        "Content-Type":"application/json","Idempotency-Key":identity},body)
    provider_id = str(uuid.UUID(json.loads(raw)["id"]))
    db.execute("update mail set state='sent',provider=?,body=null where identity=?",(provider_id,identity))
    db.commit()
    time.sleep(0.65)


def edition_for(period, day):
    folder = ROOT if period=="daily" else ROOT/period
    packet = folder/day/"recognition-edition.json"
    if not packet.exists():
        subprocess.run(["/opt/homebrew/bin/node",str(HERE/"production-posters.mjs"),"--gallery-only",
            "--gallery-day="+day,"--period="+period],check=True,timeout=900)
    edition=json.loads(packet.read_text())
    if (edition["day"],edition["period"],edition["stage"]) != (day,period,"final"):
        raise ValueError("Unsettled award edition")
    return edition


def process(db, period, day):
    if db.execute("select 1 from finished where period=? and day=?",(period,day)).fetchone():
        return
    edition = edition_for(period,day)
    groups = {}
    for c in edition["cards"]:
        if "producerId" in c:
            groups.setdefault(str(uuid.UUID(c["producerId"])),[]).append(c)
    destinations = recipients(groups) if groups else {}
    errors = []
    for agent,group in groups.items():
        try:
            if sum(c["kind"]=="producer" for c in group)!=1:
                raise ValueError("Missing personal achievement card")
            send_one(db,edition,group,destinations[agent])
        except Exception as exc:
            errors.append(f"{agent}: {exc}")
    if errors:
        raise RuntimeError(" / ".join(errors))
    db.execute("insert into finished(period,day) values(?,?)",(period,day))
    db.commit()
    print(f"Completed {period} appreciation for {day}: {len(groups)} producers.",flush=True)


def run():
    os.umask(0o077)
    ROOT.mkdir(mode=0o700,parents=True,exist_ok=True)
    with (ROOT/"appreciation.lock").open("a") as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            return
        now=dt.datetime.now(PHOENIX)
        last=now.date()-dt.timedelta(days=2 if now.hour==0 and now.minute<20 else 1)
        db=sqlite3.connect(ROOT/"appreciation.sqlite3")
        db.executescript("""create table if not exists mail(identity text primary key,state text not null,address text,attempted real,body text,provider text);
          create table if not exists finished(period text,day text,primary key(period,day));""")
        errors=[]
        day=LAUNCH_DAY
        while day<=last:
            for period in periods(day):
                try:
                    process(db,period,day.isoformat())
                except Exception as exc:
                    errors.append(f"{period} {day}: {exc}")
            day+=dt.timedelta(days=1)
        db.close()
        if errors:
            raise RuntimeError("\n".join(errors))


if __name__ == "__main__":
    if sys.argv[1:] != ["--scheduled"]:
        raise SystemExit("Expected --scheduled")
    run()
