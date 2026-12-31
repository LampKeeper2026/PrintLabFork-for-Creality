"""Read the installed official Studio profiles and retain their exact provenance."""
from __future__ import annotations

import importlib.util
import math
from pathlib import Path

from . import core, platforms, workspace


def is_creality_model(value):
    mid = model_id(value)
    return mid.startswith('CREALITY ') or mid.startswith('SPARKX ')


def single_nozzle_model(value):
    """Models whose single-nozzle official slices are covered by the offline matrix."""
    mid = model_id(value)
    return mid in {'A1', 'A1 MINI', 'P1S', 'P2S', 'X1 CARBON'} or is_creality_model(mid)


def model_id(value):
    name = str(value or '').strip().upper().removeprefix('BAMBU LAB ').strip()
    if name.startswith('SPARKX '):
        return name
    if name.startswith('CREALITY '):
        name = name.removeprefix('CREALITY ').strip()
        if name in {'HI', 'HI COMBO'}:
            return 'CREALITY HI'
        return 'CREALITY ' + name
    return {
        'X1C': 'X1 CARBON',
        'A1MINI': 'A1 MINI',
        'HI': 'CREALITY HI',
        'HI COMBO': 'CREALITY HI',
        'CREALITY_HI': 'CREALITY HI',
        'CREALITY HI COMBO': 'CREALITY HI',
        'F018': 'CREALITY HI',
    }.get(name, name)


def _profile_directories():
    cfg = core.config()
    dirs = []
    base = platforms.profile_directory(cfg)
    for sub in ('BBL/machine', 'Creality/machine'):
        candidate = base / sub
        if candidate.is_dir():
            dirs.append((candidate, 'Installed official Creality Print profiles' if sub.startswith('Creality') else 'Installed official Bambu Studio profiles'))
    explicit_creality = cfg.get('creality_profiles_path')
    if explicit_creality:
        cand = Path(explicit_creality) / 'Creality/machine'
        if not cand.is_dir():
            cand = Path(explicit_creality) / 'machine'
        if cand.is_dir() and not any(d == cand for d, _ in dirs):
            dirs.append((cand, 'Installed official Creality Print profiles'))
    elif not cfg.get('slicer_profiles_path'):
        from . import creality_hi
        install = creality_hi.find_creality_print_install(cfg)
        if install.get('creality_profiles_dir'):
            cand = Path(install['creality_profiles_dir']) / 'machine'
            if cand.is_dir() and not any(d == cand for d, _ in dirs):
                dirs.append((cand, 'Installed official Creality Print profiles'))
    if not dirs:
        raise core.WorkflowError('Installed slicer machine profile directory is unavailable')
    return dirs


def _resolvers():
    spec = importlib.util.spec_from_file_location('printlab_profile_resolver',
        Path(__file__).parents[1] / 'resolve_bambu_profiles.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return [(module.ProfileResolver(directory), source_label) for directory, source_label in _profile_directories()]


def list_profiles(model=None):
    rows = []
    seen = set()
    for resolver, _source_label in _resolvers():
        for path in sorted(set(resolver.files.values())):
            row = core.read_json(path)
            if row.get('instantiation') != 'true' or not row.get('printer_model'):
                continue
            if model and model_id(model) != model_id(row['printer_model']):
                continue
            profile_name = row.get('name', path.stem)
            if profile_name in seen:
                continue
            seen.add(profile_name)
            rows.append({'name': profile_name, 'model': row['printer_model'],
                         'nozzle_diameter': row.get('nozzle_diameter'), 'path': str(path)})
    return rows


def read(name):
    last_error = None
    for resolver, source_label in _resolvers():
        if name not in resolver.files:
            continue
        try:
            settings = resolver.resolve(name)
        except ValueError as exc:
            last_error = exc
            continue
        if isinstance(settings.get('printable_area'), str):
            settings['printable_area'] = [p.strip() for p in settings['printable_area'].split(',') if p.strip()]
        if settings.get('instantiation') != 'true' or not settings.get('printer_model'):
            raise core.WorkflowError('Choose an instantiated official machine profile')
        nozzles = settings.get('nozzle_diameter')
        try:
            diameters = [float(value) for value in nozzles]
            if not diameters or any(not math.isfinite(n) or n <= 0 for n in diameters):
                raise ValueError()
        except (TypeError, ValueError):
            raise core.WorkflowError('Official profile has invalid nozzle dimensions') from None
        return {'name': name, 'settings': settings, 'source_files': list(resolver.sources.values()),
                'observed_at': core.now(), 'source': source_label}
    raise core.WorkflowError(str(last_error) if last_error else f'Missing profile reference: {name}')


def for_settings(settings):
    model = settings.get('printer_model')
    try:
        nozzle = [float(value) for value in settings.get('nozzle_diameter', [])]
    except (TypeError, ValueError):
        raise core.WorkflowError('Machine nozzle dimensions are invalid') from None
    if not model or not nozzle:
        raise core.WorkflowError('Machine model and nozzle dimensions are required')
    candidates = []
    for row in list_profiles(model):
        resolved = read(row['name'])
        actual = [float(value) for value in resolved['settings']['nozzle_diameter']]
        if actual == nozzle:
            candidates.append(resolved)
    preferred = [row for row in candidates if row['name'] in
                 {settings.get('name'), settings.get('printer_settings_id')}]
    if len(preferred) == 1:
        return preferred[0]
    if len(candidates) != 1:
        raise core.WorkflowError('Official machine profile is missing or ambiguous for these nozzle dimensions')
    return candidates[0]


def adopt(name, expected_sha256):
    profile = read(name)
    with core.lock('shared-context'):
        path = core.safe_path(core.ROOT, workspace.DOCUMENTS['device'], require_file=False)
        workspace.check_version(path, expected_sha256)
        card = core.read_json(path, {})
        selected = card.get('user_confirmed', {}).get('model') or card.get('model')
        if not selected or model_id(selected) != model_id(profile['settings']['printer_model']):
            raise core.WorkflowError('Official profile must match the selected device model')
        keys = ('printer_model', 'nozzle_diameter', 'printable_area', 'printable_height',
                'bed_exclude_area', 'physical_extruder_map', 'extruder_type')
        card['official_profile'] = {key: value for key, value in profile.items() if key != 'settings'}
        card['official_profile']['capabilities'] = {key: profile['settings'].get(key) for key in keys}
        core.write_json(path, card)
        return workspace.document('device')
