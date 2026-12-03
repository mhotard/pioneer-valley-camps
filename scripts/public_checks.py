#!/usr/bin/env python3
"""Public CI: structure/season rules and regressions; no private fact attestation."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

from check_data import validate_data
from release_files import LOCAL_ONLY_TESTS, NODE_SUITES, public_inventory

ROOT = Path(__file__).resolve().parent.parent


def flatten(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from flatten(item)
        else:
            yield item


def public_suite():
    suite = unittest.defaultTestLoader.discover(str(ROOT / 'scripts'), top_level_dir=str(ROOT / 'scripts'))
    tests = list(flatten(suite))
    found = {test.id() for test in tests} & LOCAL_ONLY_TESTS
    if found != LOCAL_ONLY_TESTS:
        raise ValueError(f'local-only test inventory changed: {found}')
    return unittest.TestSuite(test for test in tests if test.id() not in LOCAL_ONLY_TESTS)


def main():
    public_inventory(ROOT)
    data = json.loads((ROOT / 'data/camps.json').read_text())
    from check_archives import check_archives
    check_archives(ROOT, data)
    errors, warnings = validate_data(data, require_explicit=True)
    if errors:
        raise ValueError('\n'.join(errors))
    print(f'Public structure/season validation: {len(errors)} errors, {len(warnings)} warnings.', flush=True)
    print('Private production evidence is verified on the owner\'s Mac before export; GitHub does not verify it.', flush=True)
    for name in sorted(LOCAL_ONLY_TESTS):
        print(f'Local gate only (not run in public CI): {name}', flush=True)
    result = unittest.TextTestRunner(verbosity=2).run(public_suite())
    if not result.wasSuccessful():
        return 1
    for name in NODE_SUITES:
        subprocess.run(['node', str(ROOT / 'scripts' / name)], cwd=ROOT, check=True)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        sys.exit(str(exc))
