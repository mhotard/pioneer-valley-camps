"""E27-01: isolated offline regressions for accepted seasonal provenance."""
import contextlib
import copy
import hashlib
import io
import json
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import check_data
import check_evidence as gate

ROOT = Path(__file__).resolve().parent.parent


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.build()

    def write(self, name, value):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value if isinstance(value, str) else json.dumps(value, indent=2) + "\n")
        return self.ref(name)

    def ref(self, name):
        return {"path": name, "sha256": hashlib.sha256((self.root / name).read_bytes()).hexdigest()}

    def build(self, field="cost.perWeek", value=350, kind="value"):
        camp = {"id": "example", "category": ["general"], "incomplete": [],
                "lastSeason": {"year": 2026, "cost": {"perWeek": 300}}}
        if kind == "absent":
            camp["confirmedAbsent"] = [field]
        else:
            node = camp
            parts = field.split(".")
            for part in parts[:-1]:
                node = node.setdefault(part, {})
            node[parts[-1]] = value
        self.data = {"seasonYear": 2027, "totalCamps": 1, "camps": [camp]}
        camp["incomplete"] = check_data.missing_fields(camp)
        text = "Camp Example — summer 2027\nSynthetic source only; price and hours are test data.\n"
        self.write("sources/original.html", "<p>" + text + "</p>")
        self.write("sources/text.txt", text)
        manifest = {"sources": [{"sourceId": "example-2027", "supportedSeason": 2027,
            "evidenceType": "downloaded_original_html", "requestedUrl": "https://example.org/camp",
            "method": "synthetic direct-capture fixture; no request made",
            "capturedAtUTC": "2026-12-01T12:00:00+00:00", "requestUserAgent": "SyntheticTest/1.0",
            "originalFile": "original.html", "extractedTextFile": "text.txt"}],
            "files": [{"path": name, "sha256": self.ref("sources/" + name)["sha256"]}
                      for name in ["original.html", "text.txt"]]}
        self.write("sources/manifest.json", manifest)
        proposal = {"fieldPath": field, "supportedSeason": 2027, "status": "supported",
                    "kind": kind, "sourceIds": ["example-2027"]}
        if kind == "value":
            proposal["proposedValue"] = value
        self.write("report.json", {"taskId": "SYNTHETIC", "targetSeason": 2027,
                                   "camps": [{"id": "example", "fields": [proposal]}]})
        proposal_ref = {**self.ref("report.json"), "pointer": "/camps/0/fields/0"}
        self.write("review.md", "# Acceptance\nAccepted synthetic proposal for summer 2027.\n")
        decision = {"campId": "example", "fieldPath": field, "supportedSeason": 2027,
                    "kind": kind, "decision": "accepted", "proposal": proposal_ref}
        if kind == "value":
            decision["value"] = value
        self.write("decisions.json", {"reviewer": "Independent fixture reviewer", "reviewedOn": "2026-12-02",
            "reviewNote": {**self.ref("review.md"), "section": "# Acceptance",
                           "excerpt": "Accepted synthetic proposal for summer 2027."}, "decisions": [decision]})
        self.entry = {"campId": "example", "fieldPath": field, "supportedSeason": 2027, "kind": kind,
            "verifiedOn": "2026-12-02", "seasonRationale": "The source section explicitly names summer 2027.",
            "proposal": proposal_ref, "review": {**self.ref("decisions.json"), "pointer": "/decisions/0"},
            "sources": [{"sourceId": "example-2027", "manifest": self.ref("sources/manifest.json"),
                         "original": self.ref("sources/original.html"), "text": self.ref("sources/text.txt"),
                         "section": "Camp Example — summer 2027", "excerpt": "Synthetic source only;"}]}
        if kind == "value":
            self.entry["value"] = value
        self.ledger = {"schemaVersion": 1, "seasonYear": 2027, "entries": [self.entry], "superseded": []}

    def errors(self):
        return gate.validate_evidence(self.data, self.ledger, self.root)

    def fails(self, text):
        self.assertIn(text, "\n".join(self.errors()))

    def change_report(self, change):
        obj = gate.read_json(self.root / "report.json")
        change(obj)
        self.write("report.json", obj)
        self.entry["proposal"].update(self.ref("report.json"))

    def change_review(self, change):
        obj = gate.read_json(self.root / "decisions.json")
        change(obj)
        self.write("decisions.json", obj)
        self.entry["review"].update(self.ref("decisions.json"))

    def change_manifest(self, change):
        obj = gate.read_json(self.root / "sources/manifest.json")
        change(obj)
        self.write("sources/manifest.json", obj)
        self.entry["sources"][0]["manifest"].update(self.ref("sources/manifest.json"))

    def test_valid_partial_and_all_eighteen_paths(self):
        values = {"dates.weeks": ["2027-07-05"], "dates.sessionLength": "1 week",
                  "dates.weeksPerSession": 1, "dates.hours": "9–3", "dates.extendedCare": "8–5",
                  "ages.min": 0, "ages.max": 12, "cost.perWeek": 0,
                  "cost.perWeekMin": 325, "cost.perWeekMax": 425, "cost.sessionPrice": {"min":694,"max":794,"basis":"4-day session"},
                  "cost.notes": "$350 member; $400 nonmember", "cost.financialAid": False,
                  "registration.opens": "December 2026 for summer 2027", "registration.deadline": "2027-06-01",
                  "description": "Camp activities", "notes": "Holiday exclusion", "waitlist": False}
        self.assertEqual(set(values), check_data.ABSENCE_PATHS)
        for field, value in values.items():
            with self.subTest(field=field):
                if field in ('cost.perWeekMin', 'cost.perWeekMax'):
                    self.build_weekly_range()
                else:
                    self.build(field, value)
                self.assertEqual(self.errors(), [])

    def build_weekly_range(self):
        self.build('cost.perWeekMin', 325)
        report = gate.read_json(self.root / 'report.json')
        review = gate.read_json(self.root / 'decisions.json')
        proposal = copy.deepcopy(report['camps'][0]['fields'][0])
        proposal.update(fieldPath='cost.perWeekMax', proposedValue=425)
        report['camps'][0]['fields'].append(proposal)
        self.write('report.json', report)
        self.entry['proposal'].update(self.ref('report.json'))
        decision = review['decisions'][0]
        decision['proposal'] = copy.deepcopy(self.entry['proposal'])
        upper = copy.deepcopy(decision)
        upper.update(fieldPath='cost.perWeekMax', value=425)
        upper['proposal']['pointer'] = '/camps/0/fields/1'
        review['decisions'].append(upper)
        self.write('decisions.json', review)
        self.entry['review'].update(self.ref('decisions.json'))
        entry = copy.deepcopy(self.entry)
        entry.update(fieldPath='cost.perWeekMax', value=425)
        entry['proposal']['pointer'] = '/camps/0/fields/1'
        entry['review']['pointer'] = '/decisions/1'
        self.ledger['entries'].append(entry)
        self.data['camps'][0]['cost']['perWeekMax'] = 425

    def test_structured_price_coverage_is_path_specific_and_atomic(self):
        self.build_weekly_range()
        self.assertEqual(self.errors(), [])
        self.ledger['entries'][1]['sources'][0]['excerpt'] = 'price and hours are test data.'
        self.assertEqual(self.errors(), [])  # path-specific excerpts may differ within the same source
        self.ledger['entries'].pop()
        self.fails('cost.perWeekMax: missing accepted')
        self.build_weekly_range()
        self.ledger['entries'][1]['review']['path'] = 'other-decisions.json'
        self.fails('coupled review artifact')
        self.build('cost.sessionPrice', {'min':694,'max':794,'basis':'4-day session'})
        self.assertEqual(self.errors(), [])
        self.ledger['entries'] = []
        self.fails('cost.sessionPrice: missing accepted')
        self.build('cost.sessionPrice', {'min':694,'max':794,'basis':'4-day session'})
        self.entry['value']['min'] = 650
        # The proposal/review still bind the original atomic object.
        self.fails('proposedValue')
        for field in ('cost.perWeekMin','cost.perWeekMax','cost.sessionPrice'):
            self.build(field, kind='absent')
            self.assertEqual(self.errors(), [])

    def test_actual_pending_dataset_passes_empty_ledger(self):
        data = gate.read_json(ROOT / "data/camps.json")
        ledger = gate.read_json(ROOT / "data/2027/evidence.json")
        self.assertEqual(gate.validate_evidence(data, ledger, ROOT), [])

    def test_unknown_values_and_history_need_no_current_evidence(self):
        self.ledger["entries"] = []
        self.data["camps"][0]["cost"]["perWeek"] = None
        for value in [None, " ", [], {}]:
            self.data["camps"][0]["description"] = value
            self.assertEqual(self.errors(), [])

    def test_zero_false_missing_evidence_and_type_changes(self):
        for field, value, wrong in [("cost.perWeek", 0, False), ("cost.financialAid", False, 0),
                                    ("waitlist", {"full": False}, {"full": 0}),
                                    ("cost.perWeek", 350, 350.0)]:
            with self.subTest(field=field, value=value):
                self.build(field, value)
                self.entry["value"] = wrong
                self.fails("value/type differs")
                self.ledger["entries"] = []
                self.fails("missing accepted 2027 evidence")

    def test_explicit_absence_and_conflict(self):
        self.build("dates.extendedCare", kind="absent")
        self.assertEqual(self.errors(), [])
        self.ledger["entries"] = []
        self.fails("missing accepted")
        self.ledger["entries"] = [self.entry]
        self.data["camps"][0]["dates"] = {"extendedCare": "8–5"}
        self.fails("absence conflicts")

    def test_empty_or_removed_current_fact_cannot_keep_evidence(self):
        self.data["camps"][0]["cost"] = {}
        self.fails("stale")

    def test_wrong_ledger_and_entry_seasons(self):
        for year in [2026, "2027", True]:
            with self.subTest(year=year):
                self.build()
                self.ledger["seasonYear"] = year
                self.fails("seasonYear")
                self.ledger["seasonYear"] = 2027
                self.entry["supportedSeason"] = year
                self.fails("supportedSeason")

    def test_duplicate_unknown_entry_keys(self):
        self.ledger["entries"].append(copy.deepcopy(self.entry))
        self.fails("duplicate current")
        for key, value in [("campId", "missing"), ("fieldPath", "source.lastVerified")]:
            self.build()
            self.entry[key] = value
            self.fails("unknown")
        self.build()
        self.data["camps"].append(copy.deepcopy(self.data["camps"][0]))
        self.fails("duplicate camp ID")

    def test_missing_metadata_and_malformed_shapes(self):
        for key in ["kind", "verifiedOn", "seasonRationale", "proposal", "review", "sources"]:
            with self.subTest(key=key):
                self.build()
                self.entry.pop(key)
                self.assertTrue(self.errors())
        for value in [None, [], {}, {"schemaVersion": True}, {"schemaVersion": 1, "seasonYear": 2027}]:
            self.ledger = value
            self.assertTrue(self.errors())

    def test_proposal_rejections_after_rehash(self):
        for key, value in [("status", "not_found"), ("supportedSeason", 2026),
                           ("proposedValue", 300), ("fieldPath", "ages.min"),
                           ("sourceIds", ["different-source"])]:
            with self.subTest(key=key):
                self.build()
                self.change_report(lambda d: d["camps"][0]["fields"][0].update({key: value}))
                self.assertTrue(self.errors())
        self.build()
        self.change_report(lambda d: d["camps"][0].update(id="other"))
        self.fails("camp ID mismatch")

    def test_duplicate_batch_fields_or_review_decisions_are_ambiguous(self):
        self.change_report(lambda d: d["camps"][0]["fields"].append(copy.deepcopy(d["camps"][0]["fields"][0])))
        self.fails("duplicate field in batch")
        self.build()
        self.change_review(lambda d: d["decisions"].append(copy.deepcopy(d["decisions"][0])))
        self.fails("duplicate/missing decision")

    def test_saved_synthetic_example_passes(self):
        root = ROOT / "scripts/fixtures/E27-01/valid-partial"
        data = gate.read_json(root / "data/camps.json")
        self.assertEqual(gate.check_dataset(data, root), [])

    def test_review_rejections_after_rehash(self):
        for key, value in [("decision", "pending"), ("value", 300), ("supportedSeason", 2026),
                           ("proposal", {"path": "other.json"})]:
            with self.subTest(key=key):
                self.build()
                self.change_review(lambda d: d["decisions"][0].update({key: value}))
                self.assertTrue(self.errors())
        self.build()
        self.change_review(lambda d: d.update(reviewer=""))
        self.fails("reviewer required")
        self.build()
        self.change_review(lambda d: d["reviewNote"].update(excerpt="not present"))
        self.fails("section/excerpt")

    def test_manifest_season_type_timestamp_and_source_mapping(self):
        for key, value in [("supportedSeason", 2026), ("evidenceType", "unknown"),
                           ("capturedAtUTC", "2026-12-01T12:00:00"),
                           ("originalFile", "text.txt"), ("sourceId", "other")]:
            with self.subTest(key=key):
                self.build()
                self.change_manifest(lambda d: d["sources"][0].update({key: value}))
                self.assertTrue(self.errors())
        self.build()
        self.entry["sources"][0]["section"] = "a different program block"
        self.fails("section/excerpt")

    def test_all_file_hashes_and_missing_files(self):
        names = ["report.json", "decisions.json", "review.md", "sources/manifest.json",
                 "sources/original.html", "sources/text.txt"]
        for name in names:
            for mode in ["modify", "delete"]:
                with self.subTest(name=name, mode=mode):
                    self.build()
                    p = self.root / name
                    p.write_bytes(p.read_bytes() + b" ") if mode == "modify" else p.unlink()
                    self.assertTrue(self.errors())

    def test_changed_manifest_inventory_cannot_hide_modified_extra_file(self):
        self.write("sources/extra.txt", "original")
        self.change_manifest(lambda d: d["files"].append({"path": "extra.txt", "sha256": self.ref("sources/extra.txt")["sha256"]}))
        self.assertEqual(self.errors(), [])
        self.write("sources/extra.txt", "changed")
        self.fails("manifest checksum mismatch: extra.txt")

    def test_absolute_traversal_network_and_symlink_escapes(self):
        for name in ["/etc/passwd", "../outside", "https://example.org/source", "sources/../report.json", "sources\\report.json"]:
            with self.subTest(name=name):
                self.build()
                self.entry["proposal"]["path"] = name
                self.assertTrue(self.errors())
        self.build()
        with tempfile.TemporaryDirectory() as outside:
            p = Path(outside) / "report.json"
            p.write_text("{}")
            (self.root / "escape.json").symlink_to(p)
            self.entry["proposal"] = {"path": "escape.json", "sha256": hashlib.sha256(p.read_bytes()).hexdigest(), "pointer": "/camps/0/fields/0"}
            self.fails("escapes workspace")
        self.build()
        self.change_manifest(lambda d: d["files"][0].update(path="../report.json"))
        self.fails("traversal")

    def test_pointer_failures_and_duplicate_json_keys(self):
        for loc in ["/camps/99/fields/0", "/camps/-1/fields/0", "/camps/0/fields/99", "/camps/00/fields/0", "not-a-pointer"]:
            self.build()
            self.entry["proposal"]["pointer"] = loc
            self.assertTrue(self.errors())
        p = self.root / "duplicates.json"
        p.write_text('{"schemaVersion":1,"schemaVersion":2}')
        with self.assertRaisesRegex(ValueError, "duplicate JSON key"):
            gate.read_json(p)
        p.write_text('{"price": NaN}')
        with self.assertRaisesRegex(ValueError, "non-finite"):
            gate.read_json(p)

    def test_superseded_refs_preserve_bytes_but_never_cover_current_values(self):
        self.write("old-ledger.json", {"entries": []})
        self.ledger["superseded"] = [{**self.ref("old-ledger.json"), "reason": "Replaced after independent review"}]
        self.assertEqual(self.errors(), [])
        self.ledger["entries"] = []
        self.fails("missing accepted")
        self.write("old-ledger.json", "changed")
        self.fails("checksum mismatch")

    def test_current_dates_cannot_use_2026_even_with_matching_evidence_value(self):
        self.build("dates.weeks", ["2026-07-06"])
        self.fails("May-Sep 2027")

    def test_overflowing_json_numbers_are_rejected(self):
        self.write("overflow.json", '{"value": 1e999}')
        with self.assertRaisesRegex(ValueError, "non-finite"):
            gate.read_json(self.root / "overflow.json")

    def test_no_network_or_file_mutations(self):
        before = {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}
        with patch.object(socket, "socket", side_effect=AssertionError("network prohibited")):
            self.assertEqual(self.errors(), [])
        self.assertEqual(before, {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()})

    def test_cli_and_normal_validator_enforce_the_gate(self):
        source = self.root / "data/camps.json"
        self.write("data/camps.json", self.data)
        self.write("data/2027/evidence.json", self.ledger)
        for command in ["check_evidence.py", "check_data.py"]:
            args = [sys.executable, str(ROOT / "scripts" / command), "--root", str(self.root), "--input", "data/camps.json" if command == "check_evidence.py" else str(source)]
            good = subprocess.run(args, text=True, capture_output=True)
            self.assertEqual(good.returncode, 0, good.stdout + good.stderr)
            self.write("data/2027/evidence.json", {**self.ledger, "entries": []})
            bad = subprocess.run(args, text=True, capture_output=True)
            self.assertNotEqual(bad.returncode, 0)
            self.assertIn("missing accepted 2027 evidence", bad.stdout)
            self.write("data/2027/evidence.json", self.ledger)

    def test_missing_ledger_and_future_season_fail_even_for_pending_data(self):
        self.data["camps"][0]["cost"] = {}
        self.assertIn("missing reference", " ".join(gate.check_dataset(self.data, self.root)))
        self.data["seasonYear"] = 2028
        self.write("data/2027/evidence.json", self.ledger)
        self.assertIn("2028", " ".join(gate.check_dataset(self.data, self.root)))

    def test_default_cli_requires_explicit_season_and_evidence_for_current_values(self):
        for remove_year in [False, True]:
            data = copy.deepcopy(self.data)
            if remove_year:
                data.pop("seasonYear")
                data["lastUpdated"] = "2026-11-30"
            out = io.StringIO()
            with patch.object(check_data, "load_camps", return_value=data), patch.object(sys, "argv", ["check_data.py"]), contextlib.redirect_stdout(out):
                with self.assertRaises(SystemExit) as exc:
                    check_data.main()
            self.assertEqual(exc.exception.code, 1)
            self.assertIn("explicit integer seasonYear" if remove_year else "missing accepted", out.getvalue())


if __name__ == "__main__":
    unittest.main()
