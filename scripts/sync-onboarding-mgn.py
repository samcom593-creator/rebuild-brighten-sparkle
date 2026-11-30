#!/usr/bin/env python3
"""Refresh the Galaxy onboarding reconciliation from MGN. Google requests are read-only."""
import argparse
import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

CREDS = Path.home() / ".config" / "apex-creds"
WORKBOOK = "1qcJPeepOcXLpEsIG9kxDdYrbY7o6XY6-Rk69brPw1zc"
NEW_HEADER = [
    "agent first name", "agent last name", "unique mobile number", "unique email address",
    "personal npn", "direct upline's personal npn", "comp level", "payment tier", "sent to ethos",
]
UPDATE_HEADER = ["first name (required)", "last name (required)", "personal npn (required)"]


def request(url, *, token=None, payload=None, json_body=False):
    headers = {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    body = None
    if payload is not None:
        headers["Content-Type"] = "application/json" if json_body else "application/x-www-form-urlencoded"
        body = (json.dumps(payload) if json_body else urllib.parse.urlencode(payload)).encode()
    with urllib.request.urlopen(urllib.request.Request(url, body, headers), timeout=35) as response:
        return json.load(response)


def normalized(value):
    return " ".join(str(value).split())


def npn(value):
    digits = re.sub(r"[^0-9]", "", normalized(value))
    return digits if re.fullmatch(r"[1-9][0-9]{4,9}", digits) else None


def sent_flag(value):
    value = normalized(value).casefold()
    if value in ("yes", "true", "sent", "x", "✓", "checked", "1"):
        return "yes"
    if value in ("no", "false", "not sent", "unchecked", "0", ""):
        return "no"
    return "unknown"


def parse(new, updates):
    if not new or [normalized(x).casefold() for x in new[0][:9]] != NEW_HEADER:
        raise ValueError("MGN New Agents header changed")
    if not updates or [normalized(x).casefold() for x in updates[0][:3]] != UPDATE_HEADER:
        raise ValueError("MGN Update Agent header changed")
    roster = []
    for index, row in enumerate(new[1:], 2):
        cells = row + [""] * (9 - len(row))
        name = normalized(f"{cells[0]} {cells[1]}")
        identity = npn(cells[4])
        if name or identity:
            roster.append({"row_no": index, "name": name or "Unnamed MGN row", "npn": identity,
                           "upline": npn(cells[5]), "comp": normalized(cells[6]) or None,
                           "sent": sent_flag(cells[8])})
    update_rows = []
    for index, row in enumerate(updates[1:], 2):
        cells = row + [""] * (3 - len(row))
        name = normalized(f"{cells[0]} {cells[1]}")
        identity = npn(cells[2])
        if name or identity:
            update_rows.append({"row_no": index, "name": name or "Unnamed MGN update", "npn": identity})
    if not roster or sum(row["npn"] is not None for row in roster) * 2 < len(roster):
        raise ValueError("MGN roster is empty or most rows have invalid NPNs")
    return roster, update_rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Read and validate without changing the dashboard")
    args = parser.parse_args()
    credentials = json.loads((CREDS / "google-oauth-sheets.json").read_text())
    oauth = {key: credentials[key] for key in ("client_id", "client_secret", "refresh_token")}
    oauth["grant_type"] = "refresh_token"
    token = request("https://oauth2.googleapis.com/token", payload=oauth)["access_token"]
    query = urllib.parse.urlencode([
        ("ranges", "'New Agents'!A:I"), ("ranges", "'Update Agent'!A:H"),
        ("valueRenderOption", "FORMATTED_VALUE"),
    ])
    result = request(f"https://sheets.googleapis.com/v4/spreadsheets/{WORKBOOK}/values:batchGet?{query}", token=token)
    new, updates = (item["values"] for item in result["valueRanges"])
    roster, update_rows = parse(new, updates)
    print(f"MGN validated {len(roster)} roster rows, {sum(r['sent']=='yes' for r in roster)} sent flags, "
          f"{sum(r['sent']=='unknown' for r in roster)} unknown flags, {len(update_rows)} update rows")
    if args.check:
        return
    def literal(value):
        return "'" + json.dumps(value, ensure_ascii=True).replace("'", "''") + "'::jsonb"

    sql = f"""insert into galaxy_operations.onboarding_mgn_snapshot (singleton, roster, updates)
              values (true, {literal(roster)}, {literal(update_rows)})
              on conflict (singleton) do update set roster = excluded.roster, updates = excluded.updates,
                fetched_at = excluded.fetched_at
              returning fetched_at, jsonb_array_length(roster) as rows"""
    receipt = request((CREDS / "bot-sql.url").read_text().strip(),
                      token=(CREDS / "bot-sql.token").read_text().strip(),
                      payload={"query": sql}, json_body=True)
    rows = receipt.get("rows", [])
    if not receipt.get("ok") or len(rows) != 1 or int(rows[0]["rows"]) != len(roster) or not rows[0].get("fetched_at"):
        raise ValueError("Galaxy did not confirm the snapshot write")
    print(f"Galaxy confirmed {len(roster)} MGN rows at {rows[0]['fetched_at']}")


if __name__ == "__main__":
    try:
        main()
    except urllib.error.HTTPError as error:
        print(f"MGN sync HTTP {error.code}", file=sys.stderr)
        sys.exit(1)
    except (KeyError, OSError, ValueError) as error:
        print(f"MGN sync failed ({type(error).__name__})", file=sys.stderr)
        sys.exit(1)
