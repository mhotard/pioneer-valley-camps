"""Explicit public file boundary. Real research/ledger paths never belong here."""
from pathlib import Path

# Destination -> source. Keep every inclusion reviewable; no recursive copying.
FILES = {p: p for p in '''index.html
archive.html
js/archive-data.js
js/archive.js
data/archives.json
scripts/check_archives.py
scripts/test_archives.py
scripts/test_archive_ui.js
css/styles.css
js/app.js
favicon.svg
og-image.png
og-image.svg
data/camps.json
data/categories.json
data/regions.json
data/2026/camps.json
data/2026/camps-baseline-2026-06-16.json
scripts/common.py
scripts/check_data.py
scripts/check_evidence.py
scripts/check_sources.py
scripts/rollover_season.py
scripts/test_check_data.py
scripts/test_check_evidence.py
scripts/test_check_sources.py
scripts/test_rollover_season.py
scripts/test_planner_migration.js
scripts/test_season_ui.js
scripts/test_ui_care_sort.js
scripts/test_ui_release.js
scripts/release_files.py
scripts/public_checks.py
scripts/test_public_release.py
vendor/README.md
vendor/checksums.txt
vendor/leaflet/leaflet.css
vendor/leaflet/leaflet.js
vendor/leaflet/images/marker-icon-2x.png
vendor/leaflet/images/marker-icon.png
vendor/leaflet/images/marker-shadow.png
vendor/leaflet.markercluster/MarkerCluster.css
vendor/leaflet.markercluster/MarkerCluster.Default.css
vendor/leaflet.markercluster/leaflet.markercluster.js
scripts/fixtures/Y01/partial-2027.json
scripts/fixtures/Y01/legacy-2026.json
scripts/fixtures/Y01/empty-2027.json
scripts/fixtures/Y01/README.md
scripts/fixtures/Y01-UI/y01-f-search-session.json
scripts/fixtures/Y01-UI/browser-partial-2027.json
scripts/fixtures/Y01-UI/harness.js
scripts/fixtures/UI-RELEASE/harness.js
scripts/fixtures/E27-01/valid-partial/data/2027/evidence.json
scripts/fixtures/E27-01/valid-partial/data/camps.json
scripts/fixtures/E27-01/valid-partial/review.md
scripts/fixtures/E27-01/valid-partial/sources/original.html
scripts/fixtures/E27-01/valid-partial/sources/text.txt
scripts/fixtures/E27-01/valid-partial/sources/manifest.json
scripts/fixtures/E27-01/valid-partial/decisions.json
scripts/fixtures/E27-01/valid-partial/report.json'''.splitlines()}
FILES.update({
    '.github/workflows/validate.yml': 'scripts/release_templates/validate.yml',
    'README.md': 'scripts/release_templates/README.md',
    'data/2026/README.md': 'scripts/release_templates/archive-2026.md',
    '.gitignore': 'scripts/release_templates/gitignore',
})
NODE_SUITES = ('test_planner_migration.js', 'test_season_ui.js',
               'test_ui_care_sort.js', 'test_ui_release.js', 'test_archive_ui.js')
LOCAL_ONLY_TESTS = frozenset({
    'test_check_evidence.EvidenceTests.test_actual_pending_dataset_passes_empty_ledger',
    'test_rollover_season.RolloverTests.test_real_99_record_copy_only',
    'test_check_evidence.EvidenceTests.test_default_cli_requires_explicit_season_and_evidence_for_current_values',
    'test_check_sources.SourceCheckerTests.test_workflow_reports_all_error_run_while_keeping_failure_and_independent_save',
})


def public_inventory(root):
    """Reject extras, including symlinks; ignore only Git internals/bytecode."""
    root = Path(root)
    files = set()
    for path in root.rglob('*'):
        rel = path.relative_to(root)
        if '.git' in rel.parts or '__pycache__' in rel.parts:
            continue
        if path.is_symlink():
            raise ValueError(f'symlink forbidden: {rel}')
        if path.is_file():
            files.add(rel.as_posix())
    missing, extra = set(FILES) - files, files - set(FILES)
    if missing or extra:
        raise ValueError(f'public file boundary failed; missing={sorted(missing)}, extra={sorted(extra)}')
    return files
