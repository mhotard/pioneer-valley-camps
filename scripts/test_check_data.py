"""Offline regression checks for validation and the missing-field queue."""
import contextlib
from pathlib import Path
import io
import json
import sys
import unittest
import tempfile
from unittest.mock import patch

import check_data


def camp(cid="sample"):
    return {
        "id": cid, "organization": "Example", "location": {"town": "Amherst"},
        "ages": {"min": 0, "max": 10},
        "dates": {"weeks": ["2026-07-06"], "hours": "9-3"},
        "cost": {"perWeek": 0}, "registration": {"opens": "January"},
        "source": {"url": "https://example.org", "lastVerified": "2026-06-16"},
        "category": ["general"], "incomplete": [],
    }


def run_cli(camps, *args):
    data = {"lastUpdated": "2026-06-16", "totalCamps": len(camps), "camps": camps}
    out = io.StringIO()
    # Explicit historical input keeps these legacy reporting tests independent
    # of the mandatory active-season publication gate.
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / "legacy.json"
        source.write_text(json.dumps(data))
        return run_legacy_cli(source, out, args)


def run_legacy_cli(source, out, args):
    with patch.object(check_data, "load_json", return_value={"categories": [{"id": "general"}]}), \
         patch.object(sys, "argv", ["check_data.py", "--input", str(source), *args]), contextlib.redirect_stdout(out):
        try:
            check_data.main()
            status = 0
        except SystemExit as exc:
            status = exc.code
    return status, out.getvalue()


class ValidatorTests(unittest.TestCase):
    def test_zero_null_and_omitted_values(self):
        c = camp()
        self.assertEqual(check_data.missing_fields(c), [])
        c["cost"]["perWeek"] = None
        c["ages"]["min"] = None
        self.assertEqual(check_data.missing_fields(c), ["cost", "ages"])
        del c["cost"]["perWeek"]
        self.assertIn("cost", check_data.missing_fields(c))

    def test_missing_weeks_and_blank_strings(self):
        for value in (None, []):
            c = camp()
            c["dates"]["weeks"] = value
            c["dates"]["hours"] = "  "
            c["registration"]["opens"] = "\t"
            self.assertEqual(check_data.missing_fields(c), ["dates", "hours", "registration"])
        del c["dates"]["weeks"]
        self.assertIn("dates", check_data.missing_fields(c))

    def test_metadata_diagnostics_are_warnings(self):
        c = camp()
        c["dates"]["weeks"] = []
        c["cost"]["perWeek"] = None
        c["incomplete"] = ["weeks", "hours", "mystery"]
        status, output = run_cli([c])
        self.assertEqual(status, 0)
        self.assertIn("legacy 'weeks'", output)
        self.assertIn("lists 'hours' but the data is present", output)
        self.assertIn("unknown token 'mystery'", output)
        self.assertIn("missing cost but incomplete[] does not list it", output)
        self.assertNotIn("missing dates but incomplete[]", output)

    def test_queue_uses_values_and_is_deterministic(self):
        a, b, complete = camp("a"), camp("b"), camp("complete")
        a["registration"]["opens"] = None
        a["incomplete"] = []
        b["cost"]["perWeek"] = None
        b["incomplete"] = ["hours"]
        status, output = run_cli([b, complete, a], "--missing-queue")
        self.assertEqual(status, 0)
        self.assertEqual(output, run_cli([a, b, complete], "--missing-queue")[1])
        rows = json.loads(output)
        self.assertEqual([r["id"] for r in rows], ["a", "b"])
        self.assertEqual(rows[0], {"id": "a", "organization": "Example", "town": "Amherst",
                                   "missing": ["registration"], "sourceUrl": "https://example.org",
                                   "lastVerified": "2026-06-16"})
        self.assertEqual(rows[1]["missing"], ["cost"])

    def test_real_validation_error_still_fails(self):
        c = camp()
        c["ages"] = {"min": 12, "max": 5}
        status, output = run_cli([c])
        self.assertEqual(status, 1)
        self.assertIn("ages.min 12 > ages.max 5", output)


class U03aPricingTests(unittest.TestCase):
    def test_structured_pricing_validation_and_completeness(self):
        valid = [{'perWeek':0},{'perWeekMin':0,'perWeekMax':425},
                 {'sessionPrice':{'min':694,'max':794,'basis':'4-day session'}},
                 {'perWeekMin':325,'perWeekMax':425,'sessionPrice':{'min':225,'max':225,'basis':'2-day session'}}]
        invalid = [{'perWeek':True},{'perWeekMin':325},{'perWeekMax':425},
                   {'perWeekMin':425,'perWeekMax':325},{'perWeek':350,'perWeekMin':325,'perWeekMax':425},
                   {'perWeekMin':False,'perWeekMax':425},{'perWeekMin':0,'perWeekMax':float('inf')},
                   {'sessionPrice':{'min':0,'max':1,'basis':' '}},
                   {'sessionPrice':{'min':1,'max':0,'basis':'4 days'}},
                   {'sessionPrice':{'min':True,'max':1,'basis':'4 days'}},
                   {'sessionPrice':{'min':-1,'max':1,'basis':'4 days'}},
                   {'sessionPrice':{'min':0,'max':float('nan'),'basis':'4 days'}},
                   {'sessionPrice':{'min':0,'basis':'4 days'}},
                   {'sessionPrice':{'min':0,'max':1,'basis':'4 days','extra':1}},
                   {'sessionPrice':'$694 for 4 days'}]
        for cost in valid:
            for historical in (False, True):
                c=camp();c['cost']=cost
                if historical:c={'id':'sample','lastSeason':{'year':2026,'cost':cost}}
                self.assertEqual(check_data.validate_structure({'camps':[c]}),[],cost)
            self.assertNotIn('cost',check_data.missing_fields({'cost':cost}))
        for cost in invalid:
            for historical in (False, True):
                c={'id':'sample','cost':cost} if not historical else {'id':'sample','lastSeason':{'year':2026,'cost':cost}}
                self.assertTrue(check_data.validate_structure({'camps':[c]}),cost)
        self.assertIn('cost',check_data.missing_fields({'cost':{'notes':'Variable fees'}}))

    def test_new_price_absences_and_populated_conflicts(self):
        for path, value in [('cost.perWeekMin',325),('cost.perWeekMax',425),('cost.sessionPrice',{'min':694,'max':794,'basis':'4 days'})]:
            data={'seasonYear':2027,'camps':[{'id':'sample','confirmedAbsent':[path]}]}
            self.assertEqual(check_data.validate_seasons(data)[0],[])
            data['camps'][0]['cost']={path.split('.')[1]:value}
            self.assertIn('conflicts',';'.join(check_data.validate_seasons(data)[0]))


class ExplicitSeasonTests(unittest.TestCase):
    def fixture(self, name="partial-2027.json"):
        return json.loads((Path(__file__).parent / "fixtures/Y01" / name).read_text())

    def test_explicit_target_with_empty_weeks_and_2026_edit_date(self):
        data = self.fixture("empty-2027.json")
        self.assertEqual(data["lastUpdated"], "2026-11-28")
        self.assertEqual(data["seasonYear"], 2027)
        errors, _ = check_data.validate_data(data)
        self.assertEqual(errors, [])
        data["camps"][0]["dates"]["weeks"] = ["2027-07-05"]
        self.assertEqual(check_data.validate_data(data)[0], [])
        data["camps"][0]["dates"]["weeks"] = ["2026-07-06"]
        self.assertTrue(any("May-Sep 2027" in e for e in check_data.validate_data(data)[0]))

    def test_history_validated_against_its_own_year(self):
        data = self.fixture()
        self.assertEqual(check_data.validate_data(data)[0], [])
        data["camps"][0]["lastSeason"]["dates"]["weeks"] = ["2027-07-05"]
        self.assertTrue(any("lastSeason" in e and "2026" in e for e in check_data.validate_data(data)[0]))
        data["camps"][0]["lastSeason"]["year"] = 2027
        self.assertTrue(any("lastSeason.year" in e for e in check_data.validate_data(data)[0]))

    def test_explicit_missing_and_invalid_metadata(self):
        data = self.fixture()
        for year in (None, "2027", True, 1999, 2101):
            data["seasonYear"] = year
            self.assertTrue(check_data.validate_data(data)[0])
        del data["seasonYear"]
        self.assertIn("seasonYear is required", check_data.validate_seasons(data, require_explicit=True)[0][0])
        legacy = self.fixture("legacy-2026.json")
        self.assertEqual(check_data.validate_seasons(legacy, require_explicit=True, legacy_year=2026)[0], [])
        # Ordinary legacy validation retains its documented warning path.
        legacy["camps"][0]["dates"]["weeks"] = ["2027-07-05"]
        errors, warnings = check_data.validate_data(legacy)
        self.assertEqual(errors, [])
        self.assertTrue(any("May-Sep 2026" in w for w in warnings))

    def test_absence_is_independent_of_hours_and_siblings(self):
        data = self.fixture()
        c = data["camps"][0]
        self.assertEqual(c["confirmedAbsent"], ["dates.extendedCare"])
        self.assertEqual(c["dates"]["hours"], "9am-4pm")
        self.assertEqual(c["lastSeason"]["dates"]["extendedCare"], "8am-5pm")
        self.assertEqual(check_data.validate_data(data)[0], [])
        self.assertNotIn("hours", check_data.missing_fields(c))
        c["dates"]["extendedCare"] = "8am-5pm"
        self.assertTrue(any("conflicts" in e for e in check_data.validate_data(data)[0]))
        c["dates"]["extendedCare"] = None
        c["confirmedAbsent"] = ["dates"]
        self.assertTrue(any("unsupported confirmedAbsent" in e for e in check_data.validate_data(data)[0]))

    def test_confirmed_absence_is_known_but_zero_and_false_are_values(self):
        c = {"id": "known-absent", "confirmedAbsent": ["dates.weeks", "cost.perWeek",
             "dates.hours", "ages.min", "registration.opens"]}
        self.assertEqual(check_data.missing_fields(c), [])
        self.assertTrue(check_data.present(0))
        self.assertTrue(check_data.present(False))
        for unknown in (None, " ", [], {}):
            self.assertFalse(check_data.present(unknown))
        c["cost"] = {"perWeek": 0}
        data = {"seasonYear": 2027, "totalCamps": 1, "camps": [c]}
        self.assertTrue(any("conflicts" in e for e in check_data.validate_data(data)[0]))

    def test_bad_historical_values_and_containers_fail_cleanly(self):
        for field, value in (("lastSeason", []), ("dates", {"weeks": 42}),
                             ("ages", {"min": "5"}), ("cost", {"perWeek": -1}),
                             ("confirmedAbsent", "dates.hours")):
            data = self.fixture()
            data["camps"][0][field] = value
            self.assertTrue(check_data.validate_data(data)[0])
        data = self.fixture()
        data["camps"][0]["lastSeason"]["dates"]["weeksPerSession"] = True
        self.assertTrue(check_data.validate_data(data)[0])
        data = self.fixture()
        data["camps"][0]["lastSeason"]["ages"] = {"min": 12, "max": 5}
        self.assertTrue(check_data.validate_data(data)[0])

    def test_full_validation_accepts_explicit_legacy_context(self):
        data = self.fixture("legacy-2026.json")
        for edit_date in (None, "2027-01-05"):
            if edit_date is None:
                data.pop("lastUpdated", None)
            else:
                data["lastUpdated"] = edit_date
            errors, warnings = check_data.validate_data(data, require_explicit=True, legacy_year=2026)
            self.assertEqual(errors, [])
            self.assertFalse(any("May-Sep 2027" in w for w in warnings))
        # The ordinary standalone legacy path keeps its original edit-year warnings.
        self.assertTrue(any("May-Sep 2027" in w for w in check_data.validate_data(data)[1]))

    def test_incomplete_warning_distinguishes_confirmed_absence(self):
        c = camp()
        c["dates"]["hours"] = None
        c["confirmedAbsent"] = ["dates.hours"]
        c["incomplete"] = ["hours"]
        status, output = run_cli([c])
        self.assertEqual(status, 0)
        self.assertIn("lists 'hours' but the field is confirmed absent", output)
        self.assertNotIn("lists 'hours' but the data is present", output)

    def test_ids_counts_and_partial_zero_price(self):
        data = self.fixture()
        self.assertNotIn("cost", check_data.missing_fields(data["camps"][1]))
        data["totalCamps"] = 0
        self.assertTrue(any("totalCamps" in e for e in check_data.validate_data(data)[0]))
        data["totalCamps"] = len(data["camps"])
        data["camps"][1]["id"] = data["camps"][0]["id"]
        self.assertTrue(any("duplicate id" in e for e in check_data.validate_data(data)[0]))


if __name__ == "__main__":
    unittest.main()
