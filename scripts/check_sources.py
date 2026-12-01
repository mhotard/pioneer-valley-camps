#!/usr/bin/env python3
"""Detect which camp source pages changed since the last snapshot, for free.

Fetches each unique camp source URL at most once per run, compares each camp
against its own prior snapshot in cache/, and prints one line per camp
(CHANGED / SAME / NEW / ERROR) plus a grouped summary.

Comparison rules:
- HTML/text pages: strip scripts/styles/comments/tags, collapse whitespace, and
  compare visible text. Saved as cache/YYYY-MM-DD/<camp-id>.html.gz.
- PDFs (detected by Content-Type, .pdf URL path, or %PDF- header): retain exact
  raw bytes and compare SHA-256 digests. Saved as cache/YYYY-MM-DD/<camp-id>.pdf.gz.
  A PDF digest change detects altered bytes, not factual correctness; SAME does
  not confirm a new season.
- Shared URLs: fetched once per run, compared individually against each camp's
  own baseline, and saved under each camp ID so subset runs (--ids) work.
- Same-day reruns: by default, compare against the most recent prior date
  (< today) so retries do not mask changes from earlier runs today; pass
  --compare-latest to compare against an earlier fetch from today instead.
  Existing same-day snapshot files are never overwritten: if bytes or format
  differ from the latest observation today (including reversions to an earlier
  snapshot), a new <camp-id>.run-HHMMSS[-N].<ext>.gz file is recorded after it.

Usage:
  python3 scripts/check_sources.py                  # check all camps
  python3 scripts/check_sources.py --limit 10       # first 10 (for testing)
  python3 scripts/check_sources.py --ids camp-a b   # only selected camp IDs
  python3 scripts/check_sources.py --compare-latest # include earlier today
"""
from __future__ import annotations

import argparse
import datetime
import gzip
import hashlib
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path

from common import CACHE_DIR, load_camps

UA = "Mozilla/5.0 (compatible; PioneerValleyCamps data refresh; +https://mhotard.github.io/pioneer-valley-camps)"
SNAPSHOT_EXTENSIONS = ("html.gz", "pdf.gz")


def visible_text(html: str) -> str:
    """Strip scripts, styles, comments, and tags; collapse whitespace."""
    html = re.sub(r"<(script|style)\b.*?</\1>", " ", html, flags=re.DOTALL | re.IGNORECASE)
    html = re.sub(r"<!--.*?-->", " ", html, flags=re.DOTALL)
    html = re.sub(r"<[^>]+>", " ", html)
    return re.sub(r"\s+", " ", html).strip()


def is_pdf_response(url: str, content_type: str, raw_bytes: bytes) -> bool:
    """Return True when the fetched resource is a PDF."""
    if "application/pdf" in (content_type or "").lower():
        return True
    if urllib.parse.urlsplit(url).path.lower().endswith(".pdf"):
        return True
    return raw_bytes.startswith(b"%PDF-")


def fetch(url: str) -> tuple[bytes, str]:
    """Fetch raw bytes and Content-Type header for a URL."""
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=20) as resp:
        content_type = resp.headers.get("Content-Type", "") if resp.headers else ""
        return resp.read(), content_type


def _parse_snapshot_name(camp_id: str, filename: str) -> tuple[int, str, int, str] | None:
    """Parse a snapshot filename for camp_id into (is_rerun, hhmmss, seq, ext)."""
    match = re.match(
        rf"^{re.escape(camp_id)}(?:\.run-(\d{{6}})(?:-(\d+))?)?\.(html\.gz|pdf\.gz)$",
        filename,
    )
    if not match:
        return None
    stamp, seq_str, ext = match.groups()
    if stamp is None:
        return (0, "", 0, ext)
    return (1, stamp, int(seq_str) if seq_str is not None else 0, ext)


def _snapshot_sort_key(camp_id: str, path: Path) -> tuple[str, int, str, int, str]:
    """Order snapshots by date dir, primary vs rerun, timestamp, and numeric seq."""
    parsed = _parse_snapshot_name(camp_id, path.name)
    if parsed is None:
        return (path.parent.name, -1, "", -1, path.name)
    is_rerun, stamp, seq, _ = parsed
    return (path.parent.name, is_rerun, stamp, seq, path.name)


def _snapshots_in_dir(directory: Path, camp_id: str) -> list[Path]:
    """Return all snapshots for camp_id in directory, ordered oldest to newest."""
    if not directory.is_dir():
        return []
    matches = [
        p for p in directory.iterdir()
        if p.is_file() and _parse_snapshot_name(camp_id, p.name) is not None
    ]
    matches.sort(key=lambda p: _snapshot_sort_key(camp_id, p))
    return matches


def latest_cached(camp_id: str, before_date: str | None = None, cache_dir: Path | None = None) -> Path | None:
    """Most recent cached snapshot for camp_id (optionally strictly before a date)."""
    base = cache_dir if cache_dir is not None else CACHE_DIR
    if not base.is_dir():
        return None
    candidates = []
    for day_dir in base.iterdir():
        if not day_dir.is_dir():
            continue
        if before_date is not None and day_dir.name >= before_date:
            continue
        candidates.extend(_snapshots_in_dir(day_dir, camp_id))
    if not candidates:
        return None
    candidates.sort(key=lambda p: _snapshot_sort_key(camp_id, p))
    return candidates[-1]


def save_snapshot(outdir: Path, camp_id: str, raw_bytes: bytes, is_pdf: bool, now: datetime.datetime | None = None) -> Path:
    """Write gzipped snapshot while preserving observation ordering and prior evidence."""
    ext = "pdf.gz" if is_pdf else "html.gz"
    outdir.mkdir(parents=True, exist_ok=True)
    existing_today = _snapshots_in_dir(outdir, camp_id)

    if not existing_today:
        primary = outdir / f"{camp_id}.{ext}"
        primary.write_bytes(gzip.compress(raw_bytes))
        return primary

    latest_today = existing_today[-1]
    latest_is_pdf = latest_today.name.endswith(".pdf.gz")
    if latest_is_pdf == is_pdf and gzip.decompress(latest_today.read_bytes()) == raw_bytes:
        return latest_today

    stamp = (now or datetime.datetime.now(datetime.timezone.utc)).strftime("%H%M%S")
    _, latest_is_rerun, latest_stamp, latest_seq, _ = _snapshot_sort_key(camp_id, latest_today)
    if latest_is_rerun and stamp <= latest_stamp:
        stamp = latest_stamp
        seq = latest_seq + 1
    else:
        seq = 0

    def slot_taken(s: str, n: int) -> bool:
        suffix = f"{s}-{n}" if n > 0 else s
        return any((outdir / f"{camp_id}.run-{suffix}.{e}").exists() for e in SNAPSHOT_EXTENSIONS)

    while slot_taken(stamp, seq):
        seq += 1

    suffix = f"{stamp}-{seq}" if seq > 0 else stamp
    candidate = outdir / f"{camp_id}.run-{suffix}.{ext}"
    candidate.write_bytes(gzip.compress(raw_bytes))
    return candidate


def compare_snapshot(prev_path: Path | None, raw_bytes: bytes, is_pdf: bool) -> tuple[str, str]:
    """Compare raw_bytes against prev_path and return (status, detail_note)."""
    if prev_path is None:
        kind = "pdf" if is_pdf else "html"
        return "NEW", f"(no baseline, {kind} snapshot saved)"

    prev_is_pdf = prev_path.name.endswith(".pdf.gz")
    prev_bytes = gzip.decompress(prev_path.read_bytes())
    prev_date = prev_path.parent.name

    if is_pdf and prev_is_pdf:
        same = hashlib.sha256(prev_bytes).digest() == hashlib.sha256(raw_bytes).digest()
        return ("SAME" if same else "CHANGED"), f"(pdf sha256 vs {prev_date})"

    if is_pdf and not prev_is_pdf:
        return "CHANGED", f"(pdf baseline migrated from legacy html snapshot on {prev_date})"

    if not is_pdf and prev_is_pdf:
        return "CHANGED", f"(content type changed from pdf on {prev_date} to html)"

    prev_text = visible_text(prev_bytes.decode("utf-8", errors="replace"))
    curr_text = visible_text(raw_bytes.decode("utf-8", errors="replace"))
    return ("SAME" if prev_text == curr_text else "CHANGED"), f"(vs {prev_date})"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int)
    parser.add_argument("--ids", nargs="*")
    parser.add_argument(
        "--compare-latest",
        action="store_true",
        help="compare against the latest snapshot including earlier runs today "
             "(default compares against the latest snapshot from a prior date)",
    )
    args = parser.parse_args()

    camps = load_camps()["camps"]
    if args.ids:
        wanted = set(args.ids)
        camps = [c for c in camps if c["id"] in wanted]
        missing_ids = sorted(wanted - {c["id"] for c in camps})
        for mid in missing_ids:
            print(f"WARNING  {mid:45} (unknown camp id)", file=sys.stderr)
    if args.limit is not None:
        camps = camps[: args.limit]

    today = datetime.date.today().isoformat()
    outdir = CACHE_DIR / today
    before_date = None if args.compare_latest else today

    results = {"CHANGED": [], "SAME": [], "NEW": [], "ERROR": []}
    fetched_urls = {}

    for camp in camps:
        cid = camp["id"]
        url = (camp.get("source") or {}).get("url")
        if not url:
            msg = "(no source url)"
            results["ERROR"].append((cid, "", msg))
            print(f"ERROR    {cid:45} {msg}")
            continue

        reused = url in fetched_urls
        if reused:
            entry = fetched_urls[url]
        else:
            try:
                raw_bytes, content_type = fetch(url)
                entry = {
                    "bytes": raw_bytes,
                    "is_pdf": is_pdf_response(url, content_type, raw_bytes),
                }
            except Exception as e:
                entry = {"error": str(e)}
            fetched_urls[url] = entry

        if "error" in entry:
            detail = entry["error"] + (" (shared url)" if reused else "")
            results["ERROR"].append((cid, url, detail))
            print(f"ERROR    {cid:45} {detail}")
            continue

        raw_bytes = entry["bytes"]
        is_pdf = entry["is_pdf"]
        prev_path = latest_cached(cid, before_date=before_date)
        status, extra = compare_snapshot(prev_path, raw_bytes, is_pdf)
        save_snapshot(outdir, cid, raw_bytes, is_pdf)

        if reused:
            extra = f"{extra} [shared url]"
        results[status].append((cid, url, extra))
        print(f"{status:8} {cid:45} {extra}")

    print(
        f"\nSummary: {len(results['CHANGED'])} changed, {len(results['SAME'])} same, "
        f"{len(results['NEW'])} new baselines, {len(results['ERROR'])} errors"
    )
    if results["CHANGED"]:
        print("\nChanged sources (review against target season):")
        for cid, url, extra in results["CHANGED"]:
            print(f"  {cid:45} {extra}  {url}")
    if results["ERROR"]:
        print("\nFetch errors (check URL or retry):")
        for cid, url, detail in results["ERROR"]:
            print(f"  {cid:45} {detail}  {url}".rstrip())
    if results["NEW"]:
        print("\nNew baselines saved:")
        for cid, url, extra in results["NEW"]:
            print(f"  {cid:45} {extra}  {url}")

    # Fail loudly only if every checked camp failed (e.g., total network outage)
    if camps and len(results["ERROR"]) == len(camps):
        sys.exit(1)


if __name__ == "__main__":
    main()
