"""Release boundary regressions: extras/symlinks and explicit CI omissions."""
from pathlib import Path
import tempfile
import contextlib
import io
import json
import sys
from unittest.mock import patch
import check_data
import unittest
from release_files import FILES, LOCAL_ONLY_TESTS, public_inventory


class PublicReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        for name in FILES:
            p = self.root / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text('synthetic')

    def test_exact_allowlist_passes(self):
        self.assertEqual(public_inventory(self.root), set(FILES))

    def test_real_evidence_and_other_extras_fail(self):
        for name in ['data/2027/evidence.json', 'reports/source.pdf', 'llm-feedback/review.md', '.github/workflows/check-sources.yml']:
            with self.subTest(name=name):
                p = self.root / name
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text('private')
                with self.assertRaisesRegex(ValueError, 'extra='):
                    public_inventory(self.root)
                p.unlink()

    def test_missing_file_and_symlink_fail(self):
        p = self.root / 'index.html'
        p.unlink()
        with self.assertRaisesRegex(ValueError, 'missing='):
            public_inventory(self.root)
        p.symlink_to(self.root / 'README.md')
        with self.assertRaisesRegex(ValueError, 'symlink forbidden'):
            public_inventory(self.root)

    def test_only_four_explicit_environment_tests_are_local(self):
        self.assertEqual(len(LOCAL_ONLY_TESTS), 4)
        self.assertIn('test_check_evidence.EvidenceTests.test_actual_pending_dataset_passes_empty_ledger', LOCAL_ONLY_TESTS)
        self.assertIn('test_rollover_season.RolloverTests.test_real_99_record_copy_only', LOCAL_ONLY_TESTS)

    def test_default_cli_still_requires_year_and_matching_evidence(self):
        # Public replacement for the older default-CLI test whose expected
        # error depended on the populated private production ledger.
        self.root.joinpath('data/2027').mkdir(parents=True, exist_ok=True)
        self.root.joinpath('data/2027/evidence.json').write_text(json.dumps({
            'schemaVersion': 1, 'seasonYear': 2027, 'entries': [], 'superseded': []}))
        for year, message in [(2027, 'missing accepted'), (None, 'explicit integer seasonYear')]:
            data = {'totalCamps': 1, 'camps': [{'id': 'synthetic', 'cost': {'perWeek': 0}}]}
            if year is not None:
                data['seasonYear'] = year
            out = io.StringIO()
            with patch.object(check_data, 'ROOT', self.root), patch.object(check_data, 'load_camps', return_value=data), patch.object(sys, 'argv', ['check_data.py']), contextlib.redirect_stdout(out):
                with self.assertRaises(SystemExit) as exc:
                    check_data.main()
            self.assertEqual(exc.exception.code, 1)
            self.assertIn(message, out.getvalue())


if __name__ == '__main__':
    unittest.main()
