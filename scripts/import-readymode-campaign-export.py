#!/usr/bin/env python3
"""Generate a psql transaction from a native Readymode Call Logs CSV.

Only the vendor call ID and attribution columns leave the input file.
Pipe into psql with ON_ERROR_STOP. Use --preview to roll back the import.
"""
import argparse
import csv
import hashlib
import io
from pathlib import Path
import re
import sys

FIELDS = ("Call Log ID", "Original campaign", "Current campaign", "Original lead file", "Call source", "Call type")

EXTRA_FIELDS = ("Profile ID", "Original lead ID", "Recording ID", "Recording Length (Seconds)")

def read_export(path):
    with path.open(encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        missing = set(FIELDS) - set(reader.fieldnames or [])
        if missing:
            raise ValueError("Missing export columns: " + ", ".join(sorted(missing)))
        records = {}
        for row in reader:
            item = tuple((row.get(key) or "").strip() for key in FIELDS + EXTRA_FIELDS)
            call_id, original, current, lead_file, _, _, profile, original_id, recording_id, seconds = item
            if not re.fullmatch(r"[0-9]{1,20}", call_id):
                raise ValueError(f"Invalid Call Log ID at export row {reader.line_num}")
            if not (original or current or lead_file):
                continue
            if any(len(value) > 240 or any(ord(char) < 32 for char in value) for value in item[1:]):
                raise ValueError(f"Invalid attribution field at export row {reader.line_num}")
            if any(value and not re.fullmatch(r"[0-9]{1,20}", value) for value in (profile, original_id, recording_id, seconds)):
                raise ValueError(f"Invalid vendor identifier or duration at export row {reader.line_num}")
            if seconds and (not recording_id or int(seconds) > 86400):
                raise ValueError(f"Duration has no recording or is out of range at export row {reader.line_num}")
            if call_id in records and records[call_id] != item:
                raise ValueError(f"Conflicting attribution for Call Log ID {call_id}")
            records[call_id] = item
    if not records:
        raise ValueError("Export has no rows with campaign or lead file evidence")
    return list(records.values())

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    parser.add_argument("--preview", action="store_true")
    args = parser.parse_args()
    rows = read_export(args.file)
    payload = io.StringIO()
    csv.writer(payload, lineterminator="\n").writerows(rows)
    data = payload.getvalue()
    digest = hashlib.sha256(data.encode("utf-8")).hexdigest()
    print("""\
\\set ON_ERROR_STOP on
begin;
create temporary table native_readymode_stage (
  external_id text primary key, original_campaign text, current_campaign text,
  original_lead_file text, call_source text, call_type text,
  vendor_profile_id text, vendor_original_lead_id text, recording_id text, recording_seconds integer
) on commit drop;
copy native_readymode_stage from stdin with (format csv);""")
    print(data, end="")
    print(r"\.")
    print("""
do $verify$
begin
  if exists (
    select 1 from native_readymode_stage s
    left join public.readymode_dialer_calls c on c.external_call_id=s.external_id
    where c.id is null
  ) then raise exception 'Native export contains call IDs missing in Galaxy. Import the vendor call logs first.'; end if;
  if exists (
    select 1 from native_readymode_stage s
    join public.readymode_dialer_calls c on c.external_call_id=s.external_id
    where s.recording_seconds is not null
      and (split_part(c.recording_url, '?', 1) like '%/' || s.recording_id || '_hq.mp3') is not true
  ) then raise exception 'Native recording IDs do not match the imported call recordings.'; end if;
end
$verify$;
""")
    print(f"""
with written as (
  insert into public.readymode_call_campaign_evidence as old (
    call_id, original_campaign, current_campaign, original_lead_file, call_source, call_type,
    vendor_profile_id, vendor_original_lead_id, recording_id, recording_seconds, export_sha256
  )
  select c.id,s.original_campaign,s.current_campaign,s.original_lead_file,s.call_source,s.call_type,
    s.vendor_profile_id,s.vendor_original_lead_id,s.recording_id,s.recording_seconds,'{digest}'
  from native_readymode_stage s join public.readymode_dialer_calls c on c.external_call_id=s.external_id
  on conflict (call_id) do update set
    original_campaign=excluded.original_campaign, current_campaign=excluded.current_campaign,
    original_lead_file=excluded.original_lead_file, call_source=excluded.call_source,
    call_type=excluded.call_type,
    vendor_profile_id=coalesce(excluded.vendor_profile_id,old.vendor_profile_id),
    vendor_original_lead_id=coalesce(excluded.vendor_original_lead_id,old.vendor_original_lead_id),
    recording_id=coalesce(excluded.recording_id,old.recording_id),
    recording_seconds=case when excluded.recording_id is distinct from old.recording_id and excluded.recording_id is not null
      then excluded.recording_seconds else coalesce(excluded.recording_seconds,old.recording_seconds) end,
    export_sha256=excluded.export_sha256, imported_at=now()
  where (old.original_campaign,old.current_campaign,old.original_lead_file,old.call_source,old.call_type)
    is distinct from (excluded.original_campaign,excluded.current_campaign,excluded.original_lead_file,excluded.call_source,excluded.call_type)
    or (excluded.vendor_profile_id is not null and excluded.vendor_profile_id is distinct from old.vendor_profile_id)
    or (excluded.vendor_original_lead_id is not null and excluded.vendor_original_lead_id is distinct from old.vendor_original_lead_id)
    or (excluded.recording_id is not null and excluded.recording_id is distinct from old.recording_id)
    or (excluded.recording_seconds is not null and excluded.recording_seconds is distinct from old.recording_seconds)
  returning 1
)
select (select count(*) from native_readymode_stage) as matched_export_calls, count(*) as changed from written;
{'rollback' if args.preview else 'commit'};
""")

if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, csv.Error) as error:
        sys.exit(str(error))
