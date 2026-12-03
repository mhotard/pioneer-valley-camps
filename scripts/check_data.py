#!/usr/bin/env python3
"""Validate camps.json and report staleness. No network, no dependencies.

Usage:
  python3 scripts/check_data.py            # full validation + staleness summary
  python3 scripts/check_data.py --stale 60 # list camps not verified in 60+ days
"""
import argparse
import collections
import datetime
import json
from pathlib import Path
import sys

from common import ROOT, CAMPS_FILE, CENTER, REGION_RADIUS_MILES, haversine_miles, load_camps, load_json


def nonblank(value):
    return value is not None and (not isinstance(value, str) or bool(value.strip()))


GAP_PATHS = {"dates": "dates.weeks", "cost": "cost.perWeek", "hours": "dates.hours",
             "ages": "ages.min", "registration": "registration.opens"}


def confirmed_absent_gaps(camp):
    absent = set(camp.get("confirmedAbsent") or [])
    return {field for field, path in GAP_PATHS.items() if path in absent}


def pricing_known(cost):
    """Structured session prices count as pricing, never as a weekly rate."""
    return (cost.get('perWeek') is not None or
            (cost.get('perWeekMin') is not None and cost.get('perWeekMax') is not None) or
            cost.get('sessionPrice') is not None)


def missing_fields(camp):
    """Ages are incomplete when the minimum is missing; zero is known."""
    dates = camp.get("dates") or {}
    checks = {
        "dates": bool(dates.get("weeks")),
        "cost": pricing_known(camp.get("cost") or {}),
        "hours": nonblank(dates.get("hours")),
        "ages": (camp.get("ages") or {}).get("min") is not None,
        "registration": nonblank((camp.get("registration") or {}).get("opens")),
    }
    absent = confirmed_absent_gaps(camp)
    return [field for field, known in checks.items() if not known and field not in absent]


def missing_queue(camps):
    rows = []
    for camp in sorted(camps, key=lambda c: c["id"]):
        missing = missing_fields(camp)
        if missing:
            source = camp.get("source") or {}
            rows.append({"id": camp["id"], "organization": camp.get("organization"),
                         "town": (camp.get("location") or {}).get("town"),
                         "missing": missing, "sourceUrl": source.get("url"),
                         "lastVerified": source.get("lastVerified")})
    return rows


# Confirmed absence is per field; it never suppresses sibling fallback.
ABSENCE_PATHS = frozenset({
    "dates.weeks", "dates.hours", "dates.extendedCare", "dates.sessionLength",
    "dates.weeksPerSession", "cost.perWeek", "cost.perWeekMin", "cost.perWeekMax", "cost.sessionPrice", "cost.notes", "cost.financialAid",
    "registration.opens", "registration.deadline", "ages.min", "ages.max",
    "description", "notes", "waitlist",
})


def valid_year(value):
    return type(value) is int and 2000 <= value <= 2100


def present(value):
    """Zero and False are facts; null, blank text and empty collections are unknown."""
    return value is not None and (bool(value.strip()) if isinstance(value, str)
                                  else bool(value) if isinstance(value, (list, dict)) else True)


def path_value(block, path):
    value = block
    for part in path.split("."):
        if not isinstance(value, dict):
            return None
        value = value.get(part)
    return value


def validate_structure(data):
    """Reject malformed containers before any field-level checks can crash."""
    errors = []
    if not isinstance(data, dict) or not isinstance(data.get("camps"), list):
        return ["dataset must be an object with a camps array"]
    for i, c in enumerate(data["camps"]):
        label = f"camp[{i}]"
        if not isinstance(c, dict) or not isinstance(c.get("id"), str) or not c["id"].strip():
            errors.append(f"{label}: expected an object with a nonblank string id")
            continue
        label = c["id"]
        blocks = [(label, c)]
        if "lastSeason" in c:
            if not isinstance(c["lastSeason"], dict):
                errors.append(f"{label}: lastSeason must be an object")
            else:
                blocks.append((f"{label}.lastSeason", c["lastSeason"]))
        for prefix, block in blocks:
            for field in ("dates", "cost", "ages", "registration", "source", "location"):
                if block.get(field) is not None and not isinstance(block[field], dict):
                    errors.append(f"{prefix}.{field}: must be an object or null")
            dates = block.get("dates")
            if isinstance(dates, dict) and dates.get("weeks") is not None:
                if not isinstance(dates["weeks"], list) or any(not isinstance(w, str) for w in dates["weeks"]):
                    errors.append(f"{prefix}.dates.weeks: must be an array of date strings or null")
            for field in ("category", "incomplete", "confirmedAbsent"):
                if block.get(field) is not None and (not isinstance(block[field], list)
                        or any(not isinstance(v, str) for v in block[field])):
                    errors.append(f"{prefix}.{field}: must be an array of strings")
            for field in ("min", "max"):
                value = (block.get("ages") or {}).get(field) if isinstance(block.get("ages"), dict) else None
                if value is not None and (type(value) not in (int, float) or not 0 <= value <= 100):
                    errors.append(f"{prefix}.ages.{field}: must be a number from 0 to 100 or null")
            cost = block.get("cost")
            if isinstance(cost, dict):
                def amount(v):
                    return type(v) in (int, float) and 0 <= v < float('inf')
                for key in ('perWeek', 'perWeekMin', 'perWeekMax'):
                    if cost.get(key) is not None and not amount(cost[key]):
                        errors.append(f"{prefix}.cost.{key}: must be a finite nonnegative number or null")
                low, high = cost.get('perWeekMin'), cost.get('perWeekMax')
                if (low is None) != (high is None):
                    errors.append(f"{prefix}.cost: weekly range endpoints must be paired")
                if amount(low) and amount(high) and low > high:
                    errors.append(f"{prefix}.cost: weekly range minimum exceeds maximum")
                if cost.get('perWeek') is not None and (low is not None or high is not None):
                    errors.append(f"{prefix}.cost: exact weekly price and weekly range are mutually exclusive")
                session = cost.get('sessionPrice')
                if session is not None:
                    if (not isinstance(session, dict) or set(session) != {'min','max','basis'} or
                            not amount(session.get('min')) or not amount(session.get('max')) or
                            session['min'] > session['max'] or not isinstance(session.get('basis'), str) or
                            not session['basis'].strip() or len(session['basis']) > 80 or
                            any(ord(ch) < 32 for ch in session['basis']) or '<' in session['basis'] or '>' in session['basis']):
                        errors.append(f"{prefix}.cost.sessionPrice: expected atomic min/max nonnegative range and concise plain-text basis")
            source = block.get("source")
            value = source.get("lastVerified") if isinstance(source, dict) else None
            if value is not None:
                try:
                    datetime.date.fromisoformat(value)
                except (ValueError, TypeError):
                    errors.append(f"{prefix}.source.lastVerified: invalid ISO date")
    return errors


def validate_seasons(data, *, require_explicit=False, legacy_year=None):
    """Explicit datasets are strict; legacy validation keeps its old edit-year warning path.

    Only rollover may opt into a known legacy season, never infer it from the clock.
    """
    errors, warnings = [], []
    explicit = "seasonYear" in data
    if explicit:
        year = data["seasonYear"]
        if not valid_year(year):
            return ["seasonYear must be an integer from 2000 to 2100"], []
    elif legacy_year is not None:
        year = legacy_year
    elif require_explicit:
        return ["seasonYear is required (legacy 2026 needs explicit opt-in)"], []
    else:
        # Backward compatibility for ordinary legacy validator/queue users only.
        try:
            year = datetime.date.fromisoformat(data["lastUpdated"]).year
        except (KeyError, ValueError, TypeError):
            return ["legacy data requires a valid lastUpdated ISO date"], []
    for c in data["camps"]:
        blocks = [(c["id"], c, year)]
        history = c.get("lastSeason")
        if history is not None:
            old_year = history.get("year")
            if not valid_year(old_year) or old_year >= year:
                errors.append(f"{c['id']}: lastSeason.year must be an earlier integer season")
            else:
                blocks.append((f"{c['id']}.lastSeason", history, old_year))
        for label, block, expected in blocks:
            for w in (block.get("dates") or {}).get("weeks") or []:
                try:
                    date = datetime.date.fromisoformat(w)
                except (ValueError, TypeError):
                    errors.append(f"{label}: bad week date '{w}'")
                    continue
                if date.year != expected:
                    issue = f"{label}: week {w} falls outside the May-Sep {expected} camp season (typo?)"
                    (errors if explicit or legacy_year is not None or block is not c else warnings).append(issue)
                elif not 5 <= date.month <= 9:
                    warnings.append(f"{label}: week {w} falls outside the May-Sep {expected} camp season (typo?)")
            ages = block.get("ages") or {}
            if block is not c and ages.get("min") is not None and ages.get("max") is not None and ages["min"] > ages["max"]:
                errors.append(f"{label}: ages.min > ages.max")
            span = (block.get("dates") or {}).get("weeksPerSession")
            if block is not c and span is not None and (type(span) is not int or not 1 <= span <= 8):
                errors.append(f"{label}: weeksPerSession should be an int between 1 and 8")
            absent = block.get("confirmedAbsent") or []
            if len(set(absent)) != len(absent):
                errors.append(f"{label}: duplicate confirmedAbsent path")
            for path in absent:
                if path not in ABSENCE_PATHS:
                    errors.append(f"{label}: unsupported confirmedAbsent path '{path}'")
                elif present(path_value(block, path)):
                    errors.append(f"{label}: confirmedAbsent '{path}' conflicts with a populated value")
    return errors, warnings


def validate_data(data, *, require_explicit=False, legacy_year=None):
    errors = validate_structure(data)
    if errors:
        return errors, []
    warnings = []
    camps = data["camps"]

    # Counts and ids
    if type(data.get("totalCamps")) is not int or data.get("totalCamps") != len(camps):
        errors.append(f"totalCamps says {data.get('totalCamps')} but file has {len(camps)} camps")
    for cid, n in collections.Counter(c["id"] for c in camps).items():
        if n > 1:
            errors.append(f"duplicate id: {cid}")

    # Categories
    valid_cats = {c["id"] for c in load_json("categories.json")["categories"]}
    for c in camps:
        for cat in c.get("category") or []:
            if cat not in valid_cats:
                errors.append(f"{c['id']}: unknown category '{cat}'")

    # Explicit-season and historical blocks are independently validated.
    season_errors, season_warnings = validate_seasons(
        data, require_explicit=require_explicit, legacy_year=legacy_year)
    errors.extend(season_errors)
    warnings.extend(season_warnings)

    # incomplete[] is legacy metadata; compare it with the actual fields.
    known_fields = {"dates", "cost", "hours", "ages", "registration"}
    for c in camps:
        actual = set(missing_fields(c))
        marked = set()
        for token in c.get("incomplete") or []:
            if token == "weeks":
                warnings.append(f"{c['id']}: incomplete[] uses legacy 'weeks'; use 'dates'")
                field = "dates"
            else:
                field = token
            if field not in known_fields:
                warnings.append(f"{c['id']}: incomplete[] has unknown token '{token}'")
                continue
            marked.add(field)
            if field not in actual:
                reason = "the field is confirmed absent" if field in confirmed_absent_gaps(c) else "the data is present"
                warnings.append(f"{c['id']}: incomplete[] lists '{token}' but {reason}")
        for field in sorted(actual - marked):
            warnings.append(f"{c['id']}: missing {field} but incomplete[] does not list it")

    # Field sanity: age ranges, session spans, coordinate types
    for c in camps:
        ages = c.get("ages") or {}
        if ages.get("min") is not None and ages.get("max") is not None and ages["min"] > ages["max"]:
            errors.append(f"{c['id']}: ages.min {ages['min']} > ages.max {ages['max']}")
        span = (c.get("dates") or {}).get("weeksPerSession")
        if span is not None and (type(span) is not int or not 1 <= span <= 8):
            errors.append(f"{c['id']}: weeksPerSession '{span}' should be an int between 1 and 8")
        loc = c.get("location") or {}
        for k in ("lat", "lng"):
            v = loc.get(k)
            if v is not None and not isinstance(v, (int, float)):
                errors.append(f"{c['id']}: location.{k} '{v}' is not a number")

    # Geocoding: flag un-geocoded camps and any that landed out of region
    # (the latter catches wrong-state entries, e.g. a Northampton in another state)
    for c in camps:
        loc = c.get("location") or {}
        lat, lng = loc.get("lat"), loc.get("lng")
        if lat is None:
            if loc.get("address"):
                warnings.append(f"{c['id']}: has an address but no coordinates (run scripts/geocode.py)")
            continue
        if not isinstance(lat, (int, float)) or not isinstance(lng, (int, float)):
            continue  # already reported as a type error above
        dist = haversine_miles(CENTER, (lat, lng))
        if dist > REGION_RADIUS_MILES:
            warnings.append(f"{c['id']}: geocodes {round(dist)} mi from center, "
                            f"outside the {REGION_RADIUS_MILES}-mi region (wrong town/state?)")

    return errors, warnings


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--stale", type=int, metavar="DAYS",
                        help="list camps not verified in DAYS+ days and exit")
    parser.add_argument("--missing-queue", action="store_true",
                        help="print a JSON queue of actual missing fields and exit")
    parser.add_argument("--input", type=Path, help="validate a caller-selected JSON file")
    parser.add_argument("--evidence", help="workspace-relative seasonal evidence ledger")
    parser.add_argument("--root", type=Path, default=ROOT, help="local root for evidence references")
    args = parser.parse_args()

    try:
        data = json.loads(args.input.read_text()) if args.input else load_camps()
    except (OSError, ValueError) as exc:
        parser.exit(1, f"Invalid input: {exc}\n")
    shape_errors = validate_structure(data)
    if shape_errors:
        parser.exit(1, "Invalid input: " + "; ".join(shape_errors) + "\n")
    camps = data["camps"]
    today = datetime.date.today()

    if args.missing_queue:
        print(json.dumps(missing_queue(camps), indent=2, ensure_ascii=False))
        return

    if args.stale is not None:
        cutoff = today - datetime.timedelta(days=args.stale)
        rows = []
        for c in camps:
            v = (c.get("source") or {}).get("lastVerified")
            d = datetime.date.fromisoformat(v) if v else None
            if d is None or d <= cutoff:
                rows.append((d or datetime.date.min, c["id"],
                             (c.get("source") or {}).get("url") or "(no url)"))
        rows.sort()
        for d, cid, url in rows:
            print(f"{d if d != datetime.date.min else 'never':10}  {cid:45} {url}")
        print(f"\n{len(rows)} of {len(camps)} camps not verified in the last {args.stale} days")
        return

    errors, warnings = validate_data(data)
    # Structural callers/rollover retain their existing API. Full CLI validation
    # gates the actual active file and any explicit current-season input.
    active_input = args.input is None or args.input.resolve() == CAMPS_FILE.resolve()
    if active_input or (valid_year(data.get("seasonYear")) and data["seasonYear"] >= 2027):
        from check_evidence import check_dataset
        errors.extend(check_dataset(data, args.root, args.evidence))

    if active_input:
        from check_archives import check_archives
        try:
            check_archives(args.root, data)
        except (OSError, ValueError) as exc:
            errors.append(str(exc))

    # Staleness summary
    buckets = collections.Counter()
    for c in camps:
        v = (c.get("source") or {}).get("lastVerified")
        if not v:
            buckets["never"] += 1
        else:
            age = (today - datetime.date.fromisoformat(v)).days
            buckets["<30 days" if age < 30 else "30-90 days" if age < 90 else ">90 days"] += 1

    # Missing-data summary
    missing = collections.Counter()
    for c in camps:
        missing.update(missing_fields(c))

    print(f"camps.json: {len(camps)} camps")
    print(f"\nERRORS ({len(errors)}):")
    for e in errors:
        print(f"  - {e}")
    print(f"\nWARNINGS ({len(warnings)}):")
    for w in warnings:
        print(f"  - {w}")
    print("\nLast verified:")
    for k in ["<30 days", "30-90 days", ">90 days", "never"]:
        if buckets.get(k):
            print(f"  {k:10} {buckets[k]}")
    print("\nMissing data:")
    for field, n in missing.most_common():
        print(f"  {field:13} {n}/{len(camps)}")

    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
