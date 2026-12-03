"""Offline Y01-S integration tests; every mutating operation uses temporary copies."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import check_data
import rollover_season as rollover

FIXTURES = Path(__file__).parent / "fixtures" / "Y01"
ROOT = Path(__file__).resolve().parent.parent


def fixture(name="legacy-2026.json"):
    return json.loads((FIXTURES / name).read_text())


class RolloverTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.input = self.root / "camps.json"
        self.archive = self.root / "archive.json"
        self.original = (FIXTURES / "legacy-2026.json").read_bytes()
        self.input.write_bytes(self.original)

    def run_cli(self, *args):
        return subprocess.run([sys.executable, str(ROOT / "scripts/rollover_season.py"),
                               "--input", str(self.input), "--archive", str(self.archive),
                               "--target-season", "2027", *args], text=True, capture_output=True)

    def test_real_cli_dry_run_and_repeat(self):
        before = {p.name: p.read_bytes() for p in self.root.iterdir()}
        dry = self.run_cli("--legacy-2026", "--dry-run")
        self.assertEqual(dry.returncode, 0, dry.stderr)
        self.assertEqual(json.loads(dry.stdout)["status"], "prepared")
        self.assertEqual(before, {p.name: p.read_bytes() for p in self.root.iterdir()})
        done = self.run_cli("--legacy-2026")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.archive.read_bytes(), self.original)
        converted = self.input.read_bytes()
        repeated = self.run_cli()
        self.assertEqual(repeated.returncode, 0, repeated.stderr)
        self.assertEqual(json.loads(repeated.stdout)["status"], "already-complete")
        self.assertEqual(self.input.read_bytes(), converted)
        self.assertEqual(self.archive.read_bytes(), self.original)

    def test_all_seasonal_shapes_and_zero_are_preserved(self):
        result, report = rollover.prepare(fixture(), 2027, legacy_2026=True)
        self.assertEqual(len(report["review"]), 8)
        camps = {c["id"]: c for c in result["camps"]}
        self.assertEqual(camps["free-full"]["lastSeason"]["cost"]["perWeek"], 0)
        for cid, field in [("hours-only", "dates"), ("care-only", "dates"),
                           ("registration-only", "registration"), ("dates-only", "dates"),
                           ("age-aid-prose", "description"), ("absence-only", "confirmedAbsent")]:
            self.assertIn(field, camps[cid]["lastSeason"])
        self.assertNotIn("unknown", camps)
        self.assertIn("unknown", report["retiredIds"])
        source = fixture()["camps"][0]
        current = camps["free-full"]
        for field in rollover.SEASONAL_FIELDS:
            self.assertEqual(current["lastSeason"][field], source[field])
            self.assertEqual(current[field], {} if field in ("ages", "dates", "cost") else None)
        self.assertEqual(current["registration"]["url"], source["registration"]["url"])
        self.assertIsNone(current["registration"]["opens"])
        self.assertEqual(current["source"], source["source"])
        self.assertEqual(current["lastSeason"]["dates"]["weeks"], ["2026-07-06"])
        self.assertEqual(check_data.validate_data(result)[0], [])

    def test_u03b_variable_pricing_preserved_and_reset_with_pruning(self):
        data=fixture('partial-2027.json')
        for price in [{'perWeekMin':325,'perWeekMax':425}, {'sessionPrice':{'min':694,'max':794,'basis':'4-day session'}}]:
            data['camps'][0]['cost']=price
            result,_=rollover.prepare(data,2028)
            self.assertEqual(result['camps'][0]['lastSeason']['cost'],price)
            self.assertEqual(result['camps'][0]['cost'],{})
            self.assertNotIn('unknown',[c['id'] for c in result['camps']])

    def test_invalid_and_mixed_seasons_never_mutate(self):
        variants = []
        no_opt_in = fixture()
        variants.append((no_opt_in, False))
        for year in (None, "2026", True, 1999, 2101):
            data = fixture(); data["seasonYear"] = year
            variants.append((data, False))
        mixed = fixture(); mixed["camps"][0]["dates"]["weeks"].append("2027-07-05")
        variants.append((mixed, True))
        malformed = fixture(); malformed["camps"][0]["dates"] = []
        variants.append((malformed, True))
        for data, legacy in variants:
            with self.subTest(data=data.get("seasonYear"), legacy=legacy):
                original = rollover.encode(data); self.input.write_bytes(original)
                with self.assertRaises(ValueError):
                    rollover.rollover(self.input, self.archive, 2027, legacy_2026=legacy)
                self.assertEqual(self.input.read_bytes(), original)
                self.assertFalse(self.archive.exists())
        self.input.write_text("{not json")
        self.assertNotEqual(self.run_cli("--legacy-2026").returncode, 0)
        self.assertEqual(self.input.read_text(), "{not json")

    def test_invalid_transitions(self):
        for target in (2025, 2026, 2028, True, "2027", 2101):
            with self.subTest(target=target), self.assertRaises(ValueError):
                rollover.prepare(fixture(), target, legacy_2026=True)
        explicit = fixture(); explicit["seasonYear"] = 2026
        with self.assertRaises(ValueError):
            rollover.prepare(explicit, 2027, legacy_2026=True)
        result, _ = rollover.prepare(explicit, 2027)
        self.assertEqual(result["seasonYear"], 2027)

    def test_archive_mismatch_even_dry_run_and_matching_archive(self):
        self.archive.write_bytes(b"different historical bytes\n")
        for dry in (False, True):
            with self.assertRaisesRegex(ValueError, "differs"):
                rollover.rollover(self.input, self.archive, 2027, dry_run=dry, legacy_2026=True)
        self.assertEqual(self.input.read_bytes(), self.original)
        self.assertEqual(self.archive.read_bytes(), b"different historical bytes\n")
        self.archive.write_bytes(self.original)
        report = rollover.rollover(self.input, self.archive, 2027, legacy_2026=True)
        self.assertEqual(report["archiveAction"], "verified-existing")
        self.assertEqual(self.archive.read_bytes(), self.original)

    def test_write_failure_leaves_original_and_no_staging_files(self):
        with patch.object(rollover.os, "replace", side_effect=OSError("simulated write failure")):
            with self.assertRaises(OSError):
                rollover.rollover(self.input, self.archive, 2027, legacy_2026=True)
        self.assertEqual(self.input.read_bytes(), self.original)
        self.assertEqual(self.archive.read_bytes(), self.original)
        self.assertEqual(sorted(p.name for p in self.root.iterdir()), ["archive.json", "camps.json"])
        # An archive saved before a failed replacement is safe for a retry.
        rollover.rollover(self.input, self.archive, 2027, legacy_2026=True)

    def test_staging_failure_leaves_input_and_archive_intact(self):
        with patch.object(rollover, "staged_file", side_effect=OSError("no space")):
            with self.assertRaises(OSError):
                rollover.rollover(self.input, self.archive, 2027, legacy_2026=True)
        self.assertEqual(self.input.read_bytes(), self.original)
        self.assertFalse(self.archive.exists())

    def test_path_collision_and_unknown_registration_field(self):
        with self.assertRaises(ValueError):
            rollover.rollover(self.input, self.input, 2027, legacy_2026=True)
        data = fixture(); data["camps"][0]["registration"]["availability"] = "Full in 2026"
        self.input.write_bytes(rollover.encode(data))
        with self.assertRaisesRegex(ValueError, "unsupported registration"):
            rollover.rollover(self.input, self.archive, 2027, legacy_2026=True)
        self.assertFalse(self.archive.exists())

    def test_partial_target_noop_and_old_context_survives_empty_source(self):
        partial = fixture("partial-2027.json")
        result, report = rollover.prepare(partial, 2027)
        self.assertEqual(report["status"], "already-complete")
        self.assertEqual(result, partial)
        empty = fixture("empty-2027.json")
        result, _ = rollover.prepare(empty, 2028)
        self.assertEqual(result["camps"], [])

    def test_legacy_context_ignores_missing_or_2027_edit_date(self):
        for edit_date in (None, "2027-01-05"):
            with self.subTest(edit_date=edit_date):
                data = fixture()
                if edit_date is None:
                    del data["lastUpdated"]
                else:
                    data["lastUpdated"] = edit_date
                _, report = rollover.prepare(data, 2027, legacy_2026=True)
                self.assertFalse(any("May-Sep 2027" in w for w in report["warnings"]))
                self.input.write_bytes(rollover.encode(data))
                cli = self.run_cli("--legacy-2026", "--dry-run")
                self.assertEqual(cli.returncode, 0, cli.stderr)
                self.assertFalse(any("May-Sep 2027" in w for w in json.loads(cli.stdout)["warnings"]))
                self.assertFalse(self.archive.exists())
                # Explicit attribution still rejects mixed source weeks.
                data["camps"][0]["dates"]["weeks"] = ["2027-07-05"]
                with self.assertRaisesRegex(ValueError, "May-Sep 2026"):
                    rollover.prepare(data, 2027, legacy_2026=True)

    def test_missing_archive_parent_fails_dry_run_and_real_run(self):
        archive = self.root / "not-created" / "2026.json"
        for dry_run in (True, False):
            with self.subTest(dry_run=dry_run):
                with self.assertRaisesRegex(ValueError, "parent directory"):
                    rollover.rollover(self.input, archive, 2027,
                                      dry_run=dry_run, legacy_2026=True)
                cli = self.run_cli("--legacy-2026", "--archive", str(archive),
                                   *(["--dry-run"] if dry_run else []))
                self.assertEqual(cli.returncode, 1)
                self.assertIn("parent directory", cli.stderr)
                self.assertEqual(self.input.read_bytes(), self.original)
                self.assertEqual([p.name for p in self.root.iterdir()], ["camps.json"])

    def test_unknown_registration_fields_rejected_by_prepare_and_repeat(self):
        for name, target, legacy in (("legacy-2026.json", 2027, True),
                                      ("partial-2027.json", 2028, False),
                                      ("partial-2027.json", 2027, False)):
            with self.subTest(fixture=name, target=target):
                data = fixture(name)
                data["camps"][0]["registration"]["availability"] = "Full in source year"
                with self.assertRaisesRegex(ValueError, "unsupported registration"):
                    rollover.prepare(data, target, legacy_2026=legacy)
                original = rollover.encode(data); self.input.write_bytes(original)
                with self.assertRaisesRegex(ValueError, "unsupported registration"):
                    rollover.rollover(self.input, self.archive, target, legacy_2026=legacy)
                self.assertEqual(self.input.read_bytes(), original)
                self.assertFalse(self.archive.exists())
                cli = self.run_cli("--target-season", str(target),
                                   *(["--legacy-2026"] if legacy else []))
                self.assertEqual(cli.returncode, 1)
                self.assertIn("unsupported registration", cli.stderr)
                self.assertEqual(self.input.read_bytes(), original)
                self.assertFalse(self.archive.exists())

    def test_review_lists_actual_carried_history_and_omits_empty_fields(self):
        result, report = rollover.prepare(fixture("partial-2027.json"), 2028)
        rows = {r["id"]: r for r in report["review"]}
        camps = {c["id"]: c for c in result["camps"]}
        self.assertNotIn("care-only", camps)
        self.assertIn("care-only", report["retiredIds"])
        self.assertEqual(rows["care-only"]["historicalFields"], ["dates"])
        self.assertEqual(rows["free-full"]["historicalFields"], ["confirmedAbsent", "cost", "dates"])
        self.assertNotIn("unknown", rows)
        self.assertEqual(rows["absence-only"]["historicalFields"], ["confirmedAbsent"])
        # Empty keys remain in the historical object for fidelity, but not the report.
        self.assertEqual(camps["free-full"]["lastSeason"]["ages"], {})
        self.assertIsNone(camps["free-full"]["lastSeason"]["description"])

    def test_new_archive_permissions_and_existing_archive_mode_preserved(self):
        self.input.chmod(0o640)
        rollover.rollover(self.input, self.archive, 2027, legacy_2026=True)
        self.assertEqual(self.input.stat().st_mode & 0o777, 0o640)
        self.assertEqual(self.archive.stat().st_mode & 0o777, 0o640)
        self.assertEqual(self.archive.read_bytes(), self.original)
        self.input.write_bytes(self.original)
        self.archive.chmod(0o440)
        rollover.rollover(self.input, self.archive, 2027, legacy_2026=True)
        self.assertEqual(self.archive.stat().st_mode & 0o777, 0o440)
        self.assertEqual(self.archive.read_bytes(), self.original)

    def test_opaque_waitlist_presence_is_consistent_with_history_and_absence(self):
        for value in (False, True, "2026 full", {"status": "unknown", "notes": "Contact provider"},
                      {"status": None, "notes": ""}, {}):
            with self.subTest(value=value):
                data = {"seasonYear": 2026, "totalCamps": 1,
                        "camps": [{"id": "waitlist-shape", "waitlist": value}]}
                result, report = rollover.prepare(data, 2027)
                retained = result["camps"][0].get("lastSeason") if result["camps"] else None
                if check_data.present(value):
                    self.assertEqual(retained["waitlist"], value)
                    self.assertEqual(report["review"][0]["historicalFields"], ["waitlist"])
                else:
                    self.assertIsNone(retained)
                    self.assertEqual(report["review"][0]["historicalFields"], [])
                data["camps"][0]["confirmedAbsent"] = ["waitlist"]
                if check_data.present(value):
                    with self.assertRaisesRegex(ValueError, "conflicts"):
                        rollover.prepare(data, 2027)
                else:
                    self.assertEqual(rollover.prepare(data, 2027)[0]["camps"][0]
                                     ["lastSeason"]["confirmedAbsent"], ["waitlist"])

    def test_empty_explicit_dataset(self):
        empty = {"seasonYear": 2026, "lastUpdated": "2026-11-28", "totalCamps": 0, "camps": []}
        result, report = rollover.prepare(empty, 2027)
        self.assertEqual(result["seasonYear"], 2027)
        self.assertEqual(report["review"], [])
        self.assertEqual(check_data.validate_data(result)[0], [])

    def test_real_99_record_copy_only(self):
        active = ROOT / "data/camps.json"
        legacy = ROOT / "data/2026/camps.json"
        protected = {p: p.read_bytes() for p in (active, legacy,
                    ROOT / "data/2026/camps-baseline-2026-06-16.json",
                    ROOT / "data/2027/evidence.json")}
        self.input.write_bytes(protected[legacy])
        done = self.run_cli("--legacy-2026")
        self.assertEqual(done.returncode, 0, done.stderr)
        result = json.loads(self.input.read_bytes()); source = json.loads(protected[legacy])
        self.assertEqual(len(result["camps"]), 99)
        self.assertEqual([c["id"] for c in result["camps"]], [c["id"] for c in source["camps"]])
        for before, after in zip(source["camps"], result["camps"]):
            self.assertEqual(before["source"], after["source"])
            self.assertEqual(after["lastSeason"], rollover.historical_snapshot(before, 2026))
            self.assertFalse((after.get("dates") or {}).get("weeks"))
        for p, content in protected.items():
            self.assertEqual(p.read_bytes(), content)
        # This temporary rollover has no current facts, regardless of live ledger contents.
        evidence = self.root / "evidence.json"
        evidence.write_text(json.dumps({"schemaVersion": 1, "seasonYear": 2027,
                                        "entries": [], "superseded": []}))
        validated = subprocess.run([sys.executable, str(ROOT / "scripts/check_data.py"),
                                    "--input", str(self.input), "--root", str(self.root),
                                    "--evidence", evidence.name], text=True, capture_output=True)
        self.assertEqual(validated.returncode, 0, validated.stdout + validated.stderr)
        self.assertIn("ERRORS (0)", validated.stdout)
        self.assertEqual(self.archive.read_bytes(), protected[legacy])


if __name__ == "__main__":
    unittest.main()
