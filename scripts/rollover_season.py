#!/usr/bin/env python3
"""Prepare a season from an explicit source, retaining a byte-exact source archive.

No network/cache activity. See fixtures/Y01/README.md for the shared data contract.
"""
import argparse
import copy
import datetime
import json
import os
from pathlib import Path
import sys
import tempfile

# Dry runs must not create local import caches either.
sys.dont_write_bytecode = True

from check_data import missing_fields, present, valid_year, validate_data
from common import CAMPS_FILE

SEASONAL_FIELDS = ("ages", "dates", "cost", "description", "notes", "waitlist")
REGISTRATION_FIELDS = ("opens", "deadline")


def historical_fields(block):
    """List useful retained fields; waitlist is an opaque, potentially structured value."""
    fields = []
    for field in SEASONAL_FIELDS:
        value = block.get(field)
        useful = (any(present(v) for v in value.values())
                  if field in ("ages", "dates", "cost") and isinstance(value, dict)
                  else present(value))
        if useful:
            fields.append(field)
    if any(present((block.get("registration") or {}).get(f)) for f in REGISTRATION_FIELDS):
        fields.append("registration")
    if block.get("confirmedAbsent"):
        fields.append("confirmedAbsent")
    return sorted(fields)


def historical_snapshot(camp, year):
    """Retain the old shape, including unknowns, only when some seasonal fact exists."""
    history = {"year": year}
    for field in SEASONAL_FIELDS:
        if field in camp:
            history[field] = copy.deepcopy(camp[field])
    if "registration" in camp:
        history["registration"] = copy.deepcopy(camp["registration"])
    if camp.get("confirmedAbsent"):
        history["confirmedAbsent"] = copy.deepcopy(camp["confirmedAbsent"])
    # registration.url is a retained contact endpoint, not itself a seasonal fact.
    if not historical_fields(camp):
        return None
    if "source" in camp:
        history["source"] = copy.deepcopy(camp["source"])
    return history


def prepare(data, target, *, legacy_2026=False):
    """Pure validation/conversion: return (result, JSON-serializable report)."""
    if not valid_year(target):
        raise ValueError("target season must be an integer from 2000 to 2100")
    if legacy_2026 and isinstance(data, dict) and "seasonYear" in data:
        raise ValueError("--legacy-2026 is only for data without seasonYear")
    errors, warnings = validate_data(data, require_explicit=True,
                                     legacy_year=2026 if legacy_2026 else None)
    if errors:
        raise ValueError("Invalid input: " + "; ".join(errors))
    # Enforce the same safety invariant for pure callers, CLI transitions, and repeats.
    for camp in data["camps"]:
        extra = set(camp.get("registration") or {}) - {"opens", "deadline", "url"}
        if extra:
            raise ValueError(f"{camp['id']}: unsupported registration fields: {sorted(extra)}")
    source = data.get("seasonYear", 2026)
    if target == source:
        if "seasonYear" not in data:
            raise ValueError("legacy initialization must roll 2026 forward to 2027")
        return copy.deepcopy(data), {"status": "already-complete", "sourceSeason": source,
                                     "targetSeason": target, "records": len(data["camps"]),
                                     "review": [], "warnings": warnings}
    if target != source + 1:
        raise ValueError("only the next consecutive season is supported")
    result = copy.deepcopy(data)
    result["seasonYear"] = target
    result["lastUpdated"] = datetime.date.today().isoformat()
    review = []
    for camp in result["camps"]:
        old = copy.deepcopy(camp)
        history = historical_snapshot(old, source)
        # Keep older useful context if the source year never acquired seasonal facts.
        # If it did, older context remains available in the full source archive.
        if history:
            camp["lastSeason"] = history
        cleared = []
        for field in SEASONAL_FIELDS:
            if field in camp:
                cleared.append(field)
                camp[field] = {} if field in ("ages", "dates", "cost") else None
        registration = camp.get("registration")
        if isinstance(registration, dict):
            for field in REGISTRATION_FIELDS:
                if field in registration:
                    cleared.append(f"registration.{field}")
                    registration[field] = None
        camp.pop("confirmedAbsent", None)  # Absence is evidence for the source year only.
        camp["incomplete"] = missing_fields(camp)
        review.append({"id": camp["id"], "cleared": cleared,
                       "historicalFields": historical_fields(camp.get("lastSeason") or {}),
                       "reason": "Reconfirm seasonal facts and prose; review identity/location/category/source URL before use."})
    errors, _ = validate_data(result)
    if errors:
        raise ValueError("Invalid converted result: " + "; ".join(errors))
    return result, {"status": "prepared", "sourceSeason": source, "targetSeason": target,
                    "records": len(data["camps"]), "review": review, "warnings": warnings,
                    "preserved": ["IDs/order", "name", "organization", "location", "category",
                                  "source (including lastVerified)", "registration.url", "version"],
                    "historicalPolicy": "All seasonal facts moved; no dates shifted; Older context retained when no source-season facts exist; otherwise in source archive."}


def encode(data):
    return (json.dumps(data, indent=2, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")


def staged_file(path, content):
    """Write/fsync beside the destination so replace/link stays on one filesystem."""
    fd, name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    temporary = Path(name)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        return temporary
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def rollover(input_path, archive_path, target, *, dry_run=False, legacy_2026=False):
    """Validate all input first; protect archives; atomically replace the active copy."""
    input_path, archive_path = Path(input_path), Path(archive_path)
    if input_path.resolve() == archive_path.resolve():
        raise ValueError("input and archive must be different files")
    original = input_path.read_bytes()
    data = json.loads(original)
    result, report = prepare(data, target, legacy_2026=legacy_2026)
    report.update({"input": str(input_path), "archive": str(archive_path), "dryRun": dry_run})
    if report["status"] == "already-complete":
        # No writes even when a target-season dataset is partially populated.
        return report
    exists = archive_path.exists()
    if exists and archive_path.read_bytes() != original:
        raise ValueError("existing archive differs from source bytes; refusing to overwrite it")
    report["archiveAction"] = "verified-existing" if exists else "create-exact-source-copy"
    if not archive_path.parent.is_dir():
        raise ValueError("archive parent directory must already exist")
    if dry_run:
        return report
    temporary = staged_file(input_path, encode(result))
    archive_temp = None
    try:
        source_mode = input_path.stat().st_mode & 0o777
        os.chmod(temporary, source_mode)
        if not exists:
            archive_temp = staged_file(archive_path, original)
            os.chmod(archive_temp, source_mode)
            try:
                os.link(archive_temp, archive_path)  # atomic creation, never clobbers a concurrent file
            except FileExistsError:
                if archive_path.read_bytes() != original:
                    raise ValueError("archive appeared with different bytes; refusing to overwrite it")
        # Check again after staging; do not erase a changed source/archive.
        if input_path.read_bytes() != original or archive_path.read_bytes() != original:
            raise ValueError("source or archive changed during rollover")
        os.replace(temporary, input_path)
    finally:
        temporary.unlink(missing_ok=True)
        if archive_temp is not None:
            archive_temp.unlink(missing_ok=True)
    report["status"] = "completed"
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=CAMPS_FILE)
    parser.add_argument("--archive", type=Path, required=True,
                        help="exact source archive; parent must already exist")
    parser.add_argument("--target-season", type=int, required=True)
    parser.add_argument("--legacy-2026", action="store_true",
                        help="explicitly attribute a validated metadata-free input to 2026")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    try:
        report = rollover(args.input, args.archive, args.target_season,
                          dry_run=args.dry_run, legacy_2026=args.legacy_2026)
    except (OSError, ValueError, TypeError) as exc:
        print(f"Rollover refused: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
