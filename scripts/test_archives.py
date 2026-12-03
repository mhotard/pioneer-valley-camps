"""U03b synthetic retention, manifest and transaction regressions."""
import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import check_archives as archives
import rollover_season as rollover
from check_data import ABSENCE_PATHS


class ArchiveTests(unittest.TestCase):
    def test_exact_path_eligibility_including_zero_false_and_absence(self):
        for path in ABSENCE_PATHS:
            for value in (0, False, 'fact'):
                block = {}; node = block; keys = path.split('.')
                for k in keys[:-1]:
                    node[k] = {}; node = node[k]
                node[keys[-1]] = value
                self.assertTrue(archives.eligible(block, 2027), path)
                self.assertTrue(archives.eligible({'lastSeason': {'year': 2026, **block}}, 2027))
                self.assertFalse(archives.eligible({'lastSeason': {'year': 2025, **block}}, 2027))
            self.assertTrue(archives.eligible({'confirmedAbsent': [path]}, 2027))
        for block in ({}, {'dates': {'unsupported': 1}}, {'registration': {'url': 'https://example.org'}}, {'location': {'town': 'X'}, 'source': {'lastVerified': '2027-01-01'}}, {'confirmedAbsent': ['unsupported']}):
            self.assertFalse(archives.eligible(block, 2027))

    def test_manifest_paths_years_and_aliases(self):
        valid = {'schemaVersion': 1, 'archives': [{'seasonYear': 2026, 'path': 'data/2026/camps.json'}]}
        self.assertEqual(archives.manifest_entries(valid), valid['archives'])
        for path in ('../private.json', 'data/2026/camps-baseline-2026-06-16.json', '/data/2026/camps.json', 'data/2027/camps.json'):
            invalid = copy.deepcopy(valid); invalid['archives'][0]['path'] = path
            with self.assertRaises(ValueError): archives.manifest_entries(invalid)
        invalid = copy.deepcopy(valid); invalid['archives'] *= 2
        with self.assertRaises(ValueError): archives.manifest_entries(invalid)
        archives.check_aliases({'aliases': {'old': 'retired'}})
        for aliases in ({'a': 'b', 'b': 'a'}, {'a': ''}, {'': 'retired'}, {'a': 'b', 'b': []}):
            with self.assertRaises(ValueError): archives.check_aliases({'aliases': aliases})

    def test_archive_first_transaction_failure_and_retry(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve(); (root / '2027').mkdir()
            active = root / 'camps.json'; archive = root / '2027/camps.json'; manifest = root / 'archives.json'
            source = {'seasonYear': 2027, 'totalCamps': 3, 'aliases': {'alias': 'retired'}, 'camps': [
                {'id': 'keep', 'cost': {'perWeek': 0}}, {'id': 'retired', 'lastSeason': {'year': 2026, 'cost': {'perWeek': 1}}}, {'id': 'metadata', 'dates': {}}]}
            original = rollover.encode(source); active.write_bytes(original)
            before = rollover.encode({'schemaVersion': 1, 'archives': []}); manifest.write_bytes(before)
            manifest.chmod(0o644)
            self.assertEqual(rollover.rollover(active, archive, 2028, dry_run=True, manifest_path=manifest)['retiredIds'], ['retired', 'metadata'])
            self.assertEqual(manifest.read_bytes(), before); self.assertFalse(archive.exists())
            real_replace = rollover.os.replace
            def fail_active(src, dst):
                if Path(dst) == active: raise OSError('synthetic active failure')
                return real_replace(src, dst)
            with patch.object(rollover.os, 'replace', side_effect=fail_active), self.assertRaises(OSError):
                rollover.rollover(active, archive, 2028, manifest_path=manifest)
            self.assertEqual(active.read_bytes(), original); self.assertEqual(archive.read_bytes(), original)
            self.assertEqual(manifest.read_bytes(), before)
            self.assertEqual(manifest.stat().st_mode & 0o777, 0o644)
            rollover.rollover(active, archive, 2028, manifest_path=manifest)
            result = json.loads(active.read_text())
            self.assertEqual([c['id'] for c in result['camps']], ['keep'])
            self.assertEqual(result['totalCamps'], 1); self.assertEqual(result['aliases'], source['aliases'])
            self.assertEqual(json.loads(manifest.read_text())['archives'], [{'seasonYear': 2027, 'path': 'data/2027/camps.json'}])
            frozen = [p.read_bytes() for p in (active, archive, manifest)]
            rollover.rollover(active, archive, 2028, manifest_path=manifest)
            self.assertEqual(frozen, [p.read_bytes() for p in (active, archive, manifest)])
            self.assertFalse(list(root.rglob('*.tmp')))

    def test_manifest_content_and_active_validation(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve(); (root / 'data/2026').mkdir(parents=True)
            archive = root / 'data/2026/camps.json'
            archive.write_text(json.dumps({'seasonYear': 2026, 'totalCamps': 1, 'camps': [{'id': 'historic'}]}))
            manifest = root / 'data/archives.json'
            manifest.write_text(json.dumps({'schemaVersion': 1, 'archives': [{'seasonYear': 2026, 'path': 'data/2026/camps.json'}]}))
            archives.check_archives(root, {'seasonYear': 2027, 'camps': [{'id': 'zero', 'cost': {'perWeek': 0}}]})
            with self.assertRaisesRegex(ValueError, 'ineligible'): archives.check_archives(root, {'seasonYear': 2027, 'camps': [{'id': 'no-facts'}]})
            archive.write_text(json.dumps({'seasonYear': 2025, 'totalCamps': 0, 'camps': []}))
            with self.assertRaisesRegex(ValueError, 'season mismatch'): archives.check_archives(root)
            archive.unlink(); archive.symlink_to(root / 'other.json')
            with self.assertRaisesRegex(ValueError, 'symlink'): archives.check_archives(root)

    def test_manifest_and_archive_conflicts_leave_all_originals(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve(); (root / '2027').mkdir()
            active=root/'camps.json'; archive=root/'2027/camps.json'; manifest=root/'archives.json'
            source=rollover.encode({'seasonYear':2027,'totalCamps':1,'camps':[{'id':'keep','cost':{'financialAid':False}}]})
            active.write_bytes(source)
            before=rollover.encode({'schemaVersion':1,'archives':[]}); manifest.write_bytes(before)
            archive.write_bytes(b'conflicting exact bytes')
            with self.assertRaisesRegex(ValueError,'differs'):
                rollover.rollover(active,archive,2028,manifest_path=manifest)
            self.assertEqual(active.read_bytes(),source);self.assertEqual(manifest.read_bytes(),before)
            archive.unlink()
            with self.assertRaisesRegex(ValueError,'requires --manifest'):
                rollover.rollover(active,archive,2028)
            # Failure publishing the manifest leaves an exact archive and unchanged active/index.
            replace=rollover.os.replace
            def fail_manifest(src,dst):
                if Path(dst)==manifest: raise OSError('index failure')
                return replace(src,dst)
            with patch.object(rollover.os,'replace',side_effect=fail_manifest), self.assertRaises(OSError):
                rollover.rollover(active,archive,2028,manifest_path=manifest)
            self.assertEqual(active.read_bytes(),source);self.assertEqual(manifest.read_bytes(),before)
            self.assertEqual(archive.read_bytes(),source);self.assertFalse(list(root.rglob('*.tmp')))


    def test_manifest_and_data_directory_symlinks_rejected_before_read(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp).resolve(); (root/'data').mkdir()
            outside=root/'outside.json';outside.write_text('{"schemaVersion":1,"archives":[]}')
            manifest=root/'data/archives.json';manifest.symlink_to(outside)
            with self.assertRaisesRegex(ValueError,'symlink'): archives.check_archives(root)
            manifest.unlink();(root/'data').rmdir()
            external=root/'external';external.mkdir();(external/'archives.json').write_bytes(outside.read_bytes())
            (root/'data').symlink_to(external,target_is_directory=True)
            with self.assertRaisesRegex(ValueError,'symlink'): archives.check_archives(root)

    def test_rollover_allows_external_ancestor_alias_but_rejects_data_symlinks(self):
        with tempfile.TemporaryDirectory() as temp:
            base=Path(temp).resolve(); (base/'real/work/data/2027').mkdir(parents=True)
            (base/'alias').symlink_to(base/'real',target_is_directory=True)
            # An ancestor outside the selected data directory may be a system alias.
            root=base/'alias/work/data'
            active=root/'camps.json';archive=root/'2027/camps.json';manifest=root/'archives.json'
            active.write_bytes(rollover.encode({'seasonYear':2027,'totalCamps':1,'camps':[{'id':'keep','cost':{'perWeek':0}}]}))
            manifest.write_text('{"schemaVersion":1,"archives":[]}')
            rollover.rollover(active,archive,2028,dry_run=True,manifest_path=manifest)
            manifest.unlink();manifest.symlink_to(base/'external.json')
            with self.assertRaisesRegex(ValueError,'symlink'):
                rollover.rollover(active,archive,2028,dry_run=True,manifest_path=manifest)
            manifest.unlink();manifest.write_text('{"schemaVersion":1,"archives":[]}')
            (root/'2027').rmdir();(root/'2027').symlink_to(base/'elsewhere',target_is_directory=True)
            with self.assertRaisesRegex(ValueError,'symlink'):
                rollover.rollover(active,archive,2028,dry_run=True,manifest_path=manifest)
