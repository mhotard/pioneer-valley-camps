"""Canonical public archive inventory and two-season eligibility. No evidence claims."""
import json
from pathlib import Path
from check_data import ABSENCE_PATHS, path_value, present, valid_year, validate_data


def seasonal_fact(block):
    return isinstance(block, dict) and (any(present(path_value(block, p)) for p in ABSENCE_PATHS)
        or bool(set(block.get('confirmedAbsent') or []) & ABSENCE_PATHS))


def eligible(camp, year):
    history = camp.get('lastSeason') or {}
    return seasonal_fact(camp) or (history.get('year') == year - 1 and seasonal_fact(history))


def manifest_entries(data):
    if not isinstance(data, dict) or set(data) != {'schemaVersion', 'archives'} or data['schemaVersion'] != 1 or type(data['schemaVersion']) is not int or not isinstance(data['archives'], list):
        raise ValueError('invalid archive manifest shape')
    years = set()
    for entry in data['archives']:
        if not isinstance(entry, dict) or set(entry) != {'seasonYear', 'path'}:
            raise ValueError('invalid archive entry shape')
        year = entry['seasonYear']
        if not valid_year(year) or year in years or entry['path'] != f'data/{year}/camps.json':
            raise ValueError('archive requires unique year and canonical data/Y/camps.json path')
        years.add(year)
    return sorted(data['archives'], key=lambda e: e['seasonYear'], reverse=True)


def check_aliases(data):
    aliases = data.get('aliases', {})
    if not isinstance(aliases, dict):
        raise ValueError('aliases must be an object')
    for source, target in aliases.items():
        if not isinstance(source, str) or not source.strip() or not isinstance(target, str) or not target.strip():
            raise ValueError('alias IDs must be nonempty strings')
    for source, target in aliases.items():
        seen = {source}
        while target in aliases:
            if target in seen:
                raise ValueError('alias cycle')
            seen.add(target)
            target = aliases[target]


def check_archives(root, active=None):
    root = Path(root).resolve()
    manifest = root / 'data/archives.json'
    if manifest.is_symlink() or manifest.parent.is_symlink():
        raise ValueError('archive manifest symlinks forbidden')
    entries = manifest_entries(json.loads(manifest.read_text()))
    for entry in entries:
        path = root / entry['path']
        if any(p.is_symlink() for p in [path, *path.parents]):
            raise ValueError('archive symlinks forbidden')
        data = json.loads(path.read_text())
        year = entry['seasonYear']
        if data.get('seasonYear', 2026) != year or ('seasonYear' not in data and year != 2026):
            raise ValueError('archive season mismatch')
        errors, _ = validate_data(data, require_explicit=True, legacy_year=2026 if year == 2026 and 'seasonYear' not in data else None)
        if errors:
            raise ValueError('invalid archive: ' + '; '.join(errors))
        check_aliases(data)
    if active is not None:
        check_aliases(active)
        retired = [c['id'] for c in active['camps'] if not eligible(c, active.get('seasonYear', 2026))]
        if retired:
            raise ValueError('ineligible active records: ' + ', '.join(retired))
    return entries
