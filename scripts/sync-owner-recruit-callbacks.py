"""Sync Sam's private verified recruiting sources. Use --publish only with the deployed migration."""

import argparse
import fcntl
import json
import os
import re
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen

CREDS = Path.home() / ".config/apex-creds"
BASE = "https://xrzweoneiieddzxogewk.supabase.co"
HOSTS = {
    "Instagram": "www.instagram.com",
    "TikTok": "www.tiktok.com",
    "Snapchat": "www.snapchat.com",
    "YouTube": "www.youtube.com",
}


def request_json(url, payload=None, headers=None, method=None):
    headers = {"Content-Type": "application/json", **(headers or {})}
    data = None if payload is None else json.dumps(payload).encode()
    with urlopen(
        Request(url, data=data, headers=headers, method=method), timeout=25
    ) as response:
        return json.load(response)


def get_snapshot(folder):
    reports = json.loads((folder / "licensed-social-reports.json").read_text())
    social = []
    for report in reports:
        platform, link = report["platform"], report["link"]
        if (
            urlsplit(link).scheme != "https"
            or urlsplit(link).hostname != HOSTS[platform]
        ):
            raise ValueError("Invalid social evidence link")
        if report.get("eligible", True) is False:
            continue
        handle = re.search(r"@([a-z0-9_.]+)", report["label"], re.I)
        phone = report.get("callbackPhone")
        if phone and not re.fullmatch(r"\+[1-9]\d{7,14}", phone):
            raise ValueError("Invalid verified callback number")
        social.append(
            dict(
                source_key=report.get("prioritySourceKey")
                or "licensed-social:" + platform.lower() + ":" + link,
                person=report["label"],
                source=platform,
                source_url=link,
                phone=phone,
                handle=handle[1].lower() if handle else None,
                reported_at=report.get("reportedAt"),
                called_at=report.get("confirmedCallAt"),
            )
        )
    roster = (folder / "licensed-calendar-roster.sql").read_text().strip().rstrip(";")
    template = Path(__file__).with_name("owner-recruit-callback-source.sql").read_text()
    data_sql = (
        "convert_from(decode('"
        + json.dumps(social).encode().hex()
        + "','hex'),'UTF8')::jsonb"
    )
    sql = template.replace("/* LICENSED_ROSTER */", roster).replace(
        "/* SOCIAL_REPORTS */", data_sql
    )
    result = request_json(
        (CREDS / "bot-sql.url").read_text().strip(),
        {"query": sql},
        {"Authorization": "Bearer " + (CREDS / "bot-sql.token").read_text().strip()},
    )
    if not result.get("ok") or len(result.get("rows", [])) != 1:
        raise ValueError("Callback sources unavailable; previous list preserved")
    snapshot = result["rows"][0]
    if not isinstance(snapshot["rows"], list) or not snapshot["checked_at"]:
        raise ValueError("Incomplete callback snapshot")
    return snapshot


def publish(snapshot):
    service = (CREDS / "supabase-service-role.key").read_text().strip()
    auth = {"apikey": service, "Authorization": "Bearer " + service}
    root = BASE + "/rest/v1/"
    applied = request_json(
        root + "rpc/sync_owner_recruit_callbacks",
        {"p_checked_at": snapshot["checked_at"], "p_rows": snapshot["rows"]},
        auth,
    )
    if not isinstance(applied, bool):
        raise ValueError("Missing callback sync acknowledgement")
    if not applied:
        return
    # The installed priority inbox handles grouped push and SMS. A readback verifies the queue separately.
    entries = []
    while True:
        params = urlencode(
            {
                "select": "id,source_key,phone",
                "callback_source": "not.is.null",
                "resolved_at": "is.null",
                "order": "id",
                "limit": 500,
                "offset": len(entries),
            }
        )
        page = request_json(root + "owner_priority_items?" + params, headers=auth)
        entries.extend(page)
        if len(page) < 500:
            break
    keys = {e["source_key"] for e in entries}
    known_numbers = {re.sub(r"\D", "", e["phone"])[-10:] for e in entries if e["phone"]}
    for row in snapshot["rows"]:
        if (
            row["called_at"]
            or row["source_key"] in keys
            or (row["phone"] and re.sub(r"\D", "", row["phone"])[-10:] in known_numbers)
        ):
            continue
        # A manual receipt can legitimately precede this sync. Query it only for an unmatched row.
        params = {
            "select": "id,outcome",
            "source_key": "eq." + row["source_key"],
            "outcome": "eq.called",
        }
        if row["application_id"]:
            params.pop("source_key")
            params["callback_application_id"] = "eq." + row["application_id"]
        if not request_json(
            root + "owner_priority_items?" + urlencode(params), headers=auth
        ):
            raise ValueError(
                "An eligible recruit has no verified dashboard entry or call receipt"
            )
    print("Dashboard readback verified:", len(entries), "open licensed callbacks.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source_folder", type=Path)
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    lock = args.source_folder / "owner-callback-sync.lock"
    fd = os.open(lock, os.O_CREAT | os.O_RDWR, 0o600)
    with os.fdopen(fd, "w") as guard:
        fcntl.flock(guard, fcntl.LOCK_EX)
        snap = get_snapshot(args.source_folder)
        print(
            "Verified source rows:",
            len(snap["rows"]),
            "outstanding:",
            sum(not r["called_at"] for r in snap["rows"]),
        )
        if args.publish:
            publish(snap)
