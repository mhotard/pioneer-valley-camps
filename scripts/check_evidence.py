#!/usr/bin/env python3
"""Offline, read-only validation of current seasonal facts and accepted evidence."""
import argparse
import datetime
import hashlib
import json
import math
from pathlib import Path
import re

from common import ROOT
from check_data import ABSENCE_PATHS, path_value, present, valid_year, validate_structure, validate_seasons


def strict_equal(a, b):
    """Preserve JSON types recursively, including boolean versus number."""
    if type(a) is not type(b):
        return False
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(strict_equal(a[k], b[k]) for k in a)
    if isinstance(a, list):
        return len(a) == len(b) and all(strict_equal(x, y) for x, y in zip(a, b))
    return a == b


def read_json(path):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError(f"duplicate JSON key: {key}")
            result[key] = value
        return result
    def constant(value):
        raise ValueError(f"non-finite JSON number: {value}")
    def finite_float(value):
        number = float(value)
        require(math.isfinite(number), f"non-finite JSON number: {value}")
        return number
    return json.loads(Path(path).read_text(encoding="utf-8"),
                      object_pairs_hook=pairs, parse_constant=constant, parse_float=finite_float)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def nonblank(value):
    return isinstance(value, str) and bool(value.strip())


def iso_date(value):
    require(isinstance(value, str), "verifiedOn must be an ISO date")
    require(datetime.date.fromisoformat(value).isoformat() == value,
            "verifiedOn must be YYYY-MM-DD")


def local_path(root, name, base=None):
    require(nonblank(name) and not any(c in name for c in ("\\", ":", "\x00")),
            f"invalid local reference {name!r}")
    require(not Path(name).is_absolute() and
            not any(p in ("", ".", "..") for p in name.split("/")),
            f"absolute/traversal reference forbidden: {name}")
    root = Path(root).resolve()
    path = ((base or root) / name).resolve()
    require(path.is_relative_to(root), f"reference escapes workspace: {name}")
    require(path.is_file(), f"missing reference: {name}")
    return path


def file_ref(root, ref):
    require(isinstance(ref, dict), "file reference must be an object")
    path = local_path(root, ref.get("path"))
    digest = ref.get("sha256")
    require(isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest),
            f"invalid SHA-256: {ref.get('path')}")
    require(hashlib.sha256(path.read_bytes()).hexdigest() == digest,
            f"checksum mismatch: {ref['path']}")
    return path


def pointer(document, value):
    require(nonblank(value) and value.startswith("/"), "JSON pointer required")
    for token in value[1:].split("/"):
        require(not re.search(r"~(?![01])", token), "invalid JSON pointer escape")
        token = token.replace("~1", "/").replace("~0", "~")
        if isinstance(document, list):
            require(bool(re.fullmatch(r"0|[1-9][0-9]*", token)), "invalid array pointer")
            index = int(token)
            require(index < len(document), "JSON pointer index out of range")
            document = document[index]
        else:
            require(isinstance(document, dict) and token in document,
                    f"missing JSON pointer token: {token}")
            document = document[token]
    return document


def fact_matches(record, entry, value_key="value"):
    require(isinstance(record, dict), "fact/decision must be an object")
    for key in ("campId", "fieldPath", "supportedSeason", "kind"):
        require(strict_equal(record.get(key), entry[key]), f"mismatched {key}")
    if entry["kind"] == "value":
        require(value_key in record and strict_equal(record[value_key], entry["value"]),
                f"mismatched {value_key} or type")
    else:
        require(value_key not in record, "absence must not include a value")


def validate_entry(entry, camp, year, root):
    require(type(entry.get("supportedSeason")) is int and entry["supportedSeason"] == year,
            "supportedSeason differs from current season")
    kind = entry.get("kind")
    require(kind in ("value", "absent"), "kind must be value or absent")
    value = path_value(camp, entry["fieldPath"])
    absent = entry["fieldPath"] in (camp.get("confirmedAbsent") or [])
    if kind == "value":
        require(not absent and present(value) and "value" in entry and
                strict_equal(value, entry["value"]), "value/type differs from current field or is stale")
    else:
        require(absent and not present(value) and "value" not in entry,
                "absence differs from current field or conflicts with value")
    iso_date(entry.get("verifiedOn"))
    require(nonblank(entry.get("seasonRationale")), "seasonRationale required")

    proposal_ref = entry.get("proposal")
    proposal_file = file_ref(root, proposal_ref)
    report = read_json(proposal_file)
    require(isinstance(report, dict) and nonblank(report.get("taskId")) and
            strict_equal(report.get("targetSeason"), year), "batch targetSeason/taskId invalid")
    loc = proposal_ref.get("pointer")
    require(isinstance(loc, str) and re.fullmatch(r"/camps/(0|[1-9][0-9]*)/fields/(0|[1-9][0-9]*)", loc),
            "proposal pointer must identify /camps/N/fields/N")
    program = pointer(report, loc.rsplit("/fields/", 1)[0])
    require(isinstance(program, dict) and program.get("id") == entry["campId"],
            "proposal camp ID mismatch")
    require(sum(isinstance(c, dict) and c.get("id") == entry["campId"]
                for c in report.get("camps", [])) == 1, "duplicate camp in batch")
    require(sum(isinstance(f, dict) and f.get("fieldPath") == entry["fieldPath"]
                for f in program.get("fields", [])) == 1, "duplicate field in batch")
    proposal = pointer(report, loc)
    require(isinstance(proposal, dict) and proposal.get("status") == "supported",
            "batch proposal is not supported")
    # camp ID comes from the enclosing report program, never from a guessed locator.
    fact_matches({**proposal, "campId": program["id"]}, entry, "proposedValue")

    review_ref = entry.get("review")
    decision_file = file_ref(root, review_ref)
    review = read_json(decision_file)
    require(isinstance(review, dict) and nonblank(review.get("reviewer")), "reviewer required")
    iso_date(review.get("reviewedOn"))
    decision_pointer = review_ref.get("pointer")
    require(isinstance(decision_pointer, str) and re.fullmatch(r"/decisions/(0|[1-9][0-9]*)", decision_pointer),
            "review pointer must identify /decisions/N")
    require(sum(isinstance(d, dict) and strict_equal(d.get("proposal"), proposal_ref)
                for d in review.get("decisions", [])) == 1, "duplicate/missing decision for proposal")
    decision = pointer(review, decision_pointer)
    fact_matches(decision, entry)
    require(decision.get("decision") == "accepted", "review decision is not accepted")
    require(strict_equal(decision.get("proposal"), proposal_ref), "review does not accept this exact proposal")
    note_ref = review.get("reviewNote")
    note = file_ref(root, note_ref).read_text(encoding="utf-8")
    require(nonblank(note_ref.get("section")) and note_ref["section"] in note and
            nonblank(note_ref.get("excerpt")) and note_ref["excerpt"] in note,
            "review note section/excerpt missing from saved note")

    sources = entry.get("sources")
    require(isinstance(sources, list) and sources, "at least one source required")
    ids = []
    for source in sources:
        require(isinstance(source, dict) and nonblank(source.get("sourceId")), "sourceId required")
        sid = source["sourceId"]
        ids.append(sid)
        manifest_path = file_ref(root, source.get("manifest"))
        manifest = read_json(manifest_path)
        require(isinstance(manifest, dict) and isinstance(manifest.get("sources"), list) and
                isinstance(manifest.get("files"), list), f"{sid}: invalid source manifest")
        matches = [s for s in manifest["sources"] if isinstance(s, dict) and s.get("sourceId") == sid]
        require(len(matches) == 1, f"{sid}: missing/duplicate manifest source")
        saved = matches[0]
        require(strict_equal(saved.get("supportedSeason"), year), f"{sid}: source season mismatch")
        require(saved.get("evidenceType") in ("downloaded_original_html", "downloaded_original_pdf",
                "indexed_representation", "archived_representation"), f"{sid}: evidenceType required")
        require(nonblank(saved.get("method")) and isinstance(saved.get("requestedUrl"), str) and
                saved["requestedUrl"].startswith(("https://", "http://")), f"{sid}: URL/method required")
        captured = saved.get("capturedAtUTC") or saved.get("completedAtUTC")
        require(isinstance(captured, str) and datetime.datetime.fromisoformat(captured).utcoffset() is not None,
                f"{sid}: timezone-aware capture timestamp required")
        original_name = saved.get("originalFile") if saved["evidenceType"].startswith("downloaded_original") else saved.get("representationFile")
        text_name = saved.get("extractedTextFile") or saved.get("representationFile")
        for role, name in (("original", original_name), ("text", text_name)):
            path = file_ref(root, source.get(role))
            require(path == local_path(root, name, manifest_path.parent), f"{sid}: {role} not from source")
        # Every inventoried artifact must retain its identity, including readable extracts.
        file_names = set()
        for item in manifest["files"]:
            require(isinstance(item, dict), f"{sid}: invalid manifest file entry")
            name = item.get("path")
            path = local_path(root, name, manifest_path.parent)
            require(name not in file_names, f"{sid}: duplicate manifest file")
            file_names.add(name)
            digest = item.get("sha256")
            require(isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest) and
                    hashlib.sha256(path.read_bytes()).hexdigest() == digest,
                    f"{sid}: manifest checksum mismatch: {name}")
        require(original_name in file_names and text_name in file_names,
                f"{sid}: original/text missing from file inventory")
        text = file_ref(root, source["text"]).read_text(encoding="utf-8")
        require(nonblank(source.get("section")) and source["section"] in text and
                nonblank(source.get("excerpt")) and source["excerpt"] in text,
                f"{sid}: section/excerpt missing from saved text")
    require(len(set(ids)) == len(ids), "duplicate entry sourceId")
    require(strict_equal(proposal.get("sourceIds"), ids), "proposal sourceIds differ from entry sources")


def validate_evidence(data, evidence, root):
    """Return errors without modifying inputs/files or making network requests."""
    errors = validate_structure(data)
    if errors:
        return errors
    year = data.get("seasonYear")
    if not valid_year(year):
        return ["evidence gate requires an explicit integer seasonYear"]
    errors.extend(validate_seasons(data, require_explicit=True)[0])
    if not isinstance(evidence, dict) or type(evidence.get("schemaVersion")) is not int or evidence["schemaVersion"] != 1:
        return ["evidence schemaVersion must be 1"]
    if not strict_equal(evidence.get("seasonYear"), year):
        return ["evidence seasonYear does not match dataset"]
    if set(evidence) != {"schemaVersion", "seasonYear", "entries", "superseded"} or not isinstance(evidence.get("entries"), list) or not isinstance(evidence.get("superseded"), list):
        return ["evidence requires entries and superseded arrays; unknown ledger keys forbidden"]
    camps = {}
    for camp in data["camps"]:
        if camp["id"] in camps:
            errors.append(f"duplicate camp ID: {camp['id']}")
        camps[camp["id"]] = camp
    covered = set()
    for i, entry in enumerate(evidence["entries"]):
        label = f"evidence entry[{i}]"
        try:
            require(isinstance(entry, dict), "entry must be an object")
            cid, field = entry.get("campId"), entry.get("fieldPath")
            require(isinstance(cid, str) and cid in camps, "unknown camp ID")
            require(isinstance(field, str) and field in ABSENCE_PATHS, "unknown seasonal field path")
            label = f"{cid}.{field}"
            require((cid, field) not in covered, "duplicate current evidence key")
            covered.add((cid, field))
            validate_entry(entry, camps[cid], year, Path(root))
        except (ValueError, OSError, TypeError, KeyError, UnicodeError, OverflowError) as exc:
            errors.append(f"{label}: {exc}")
    for cid, camp in camps.items():
        for field in sorted(ABSENCE_PATHS):
            absent = field in (camp.get("confirmedAbsent") or [])
            if present(path_value(camp, field)) or absent:
                if (cid, field) not in covered:
                    errors.append(f"{cid}.{field}: missing accepted {year} evidence")
                if absent and present(path_value(camp, field)):
                    errors.append(f"{cid}.{field}: absence conflicts with populated value")
    # Weekly endpoint facts are one reviewed proposal set, with two path-specific entries.
    for cid, camp in camps.items():
        if present(path_value(camp, 'cost.perWeekMin')) and present(path_value(camp, 'cost.perWeekMax')):
            pair = [next((e for e in evidence['entries'] if isinstance(e, dict) and e.get('campId') == cid and e.get('fieldPath') == path), None)
                    for path in ('cost.perWeekMin', 'cost.perWeekMax')]
            if all(pair):
                for key in ('proposal', 'review'):
                    refs = [entry.get(key) if isinstance(entry.get(key), dict) else {} for entry in pair]
                    if any(refs[0].get(k) != refs[1].get(k) for k in ('path','sha256')):
                        errors.append(f"{cid}: weekly endpoints require a coupled {key} artifact")
                def source_refs(entry):
                    sources = entry.get('sources')
                    return [{k: source.get(k) for k in ('sourceId','manifest','original','text')}
                            for source in sources if isinstance(source, dict)] if isinstance(sources, list) else None
                if source_refs(pair[0]) != source_refs(pair[1]):
                    errors.append(f"{cid}: weekly endpoints require the same supporting sources")
    # Retired entries are retained through immutable old-ledger references, never coverage.
    for i, ref in enumerate(evidence["superseded"]):
        try:
            file_ref(root, ref)
            require(nonblank(ref.get("reason")), "superseded reference reason required")
        except (ValueError, OSError, TypeError, UnicodeError) as exc:
            errors.append(f"superseded[{i}]: {exc}")
    return errors


def check_dataset(data, root=ROOT, evidence_path=None):
    """Load the matching explicit-season ledger; a missing file is an error."""
    year = data.get("seasonYear") if isinstance(data, dict) else None
    if not valid_year(year):
        return ["evidence gate requires an explicit integer seasonYear"]
    try:
        path = local_path(root, evidence_path or f"data/{year}/evidence.json")
        return validate_evidence(data, read_json(path), root)
    except (OSError, ValueError, UnicodeError) as exc:
        return [f"{year} evidence: {exc}"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT, help="bounded local workspace")
    parser.add_argument("--input", default="data/camps.json", help="workspace-relative dataset")
    parser.add_argument("--evidence", help="workspace-relative ledger (default: matching season)")
    args = parser.parse_args()
    try:
        data = read_json(local_path(args.root, args.input))
        errors = check_dataset(data, args.root, args.evidence)
    except (ValueError, OSError, UnicodeError) as exc:
        errors = [str(exc)]
    for error in errors:
        print(f"ERROR: {error}")
    if not errors:
        print("Seasonal evidence checks pass.")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
