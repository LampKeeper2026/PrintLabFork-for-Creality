"""Unit and integration tests for Creality Hi & SolidCraft customizations.

All network and hardware boundaries are simulated; no printer is contacted.
"""
from __future__ import annotations

import json
from pathlib import Path
import zipfile

import pytest
from fastapi.testclient import TestClient

from printlab import (
    bambuddy,
    cli,
    core,
    creality_hi,
    dispatch_plan,
    machine_profiles,
    monitor,
    slicer_guard,
    solidcraft_bridge,
    workspace,
)
from printlab.api import app


@pytest.fixture
def isolated_root(tmp_path, monkeypatch):
    monkeypatch.setattr(core, 'ROOT', tmp_path)
    (tmp_path / 'Context').mkdir(parents=True, exist_ok=True)
    (tmp_path / 'Project').mkdir(parents=True, exist_ok=True)
    (tmp_path / 'Runtime').mkdir(parents=True, exist_ok=True)
    (tmp_path / 'Templates/Project/Review').mkdir(parents=True, exist_ok=True)
    return tmp_path


def _sample_box_stl(path: Path, size=(40.0, 30.0, 20.0)) -> Path:
    import trimesh
    mesh = trimesh.creation.box(extents=size)
    mesh.export(str(path))
    return path


def test_creality_hi_model_recognition_and_profile_resolution(isolated_root):
    assert machine_profiles.model_id('Creality Hi') == 'CREALITY HI'
    assert machine_profiles.model_id('Creality Hi Combo') == 'CREALITY HI'
    assert machine_profiles.model_id('Hi') == 'CREALITY HI'
    assert machine_profiles.is_creality_model('Creality Hi')
    assert machine_profiles.single_nozzle_model('Creality Hi')

    creality_dir = isolated_root / 'profiles/Creality/machine'
    core.write_json(creality_dir / 'fdm_creality_common.json', {
        'name': 'fdm_creality_common',
        'printable_height': '300',
        'nozzle_diameter': ['0.4'],
    })
    core.write_json(creality_dir / 'Creality Hi 0.4 nozzle.json', {
        'name': 'Creality Hi 0.4 nozzle',
        'instantiation': 'true',
        'inherits': 'fdm_creality_common',
        'printer_model': 'Creality Hi',
        'printable_area': '0x0,260x0,260x260,0x260',
        'machine_start_gcode': 'START_PRINT EXTRUDER_TEMP=[nozzle_temperature_initial_layer]',
        'machine_end_gcode': 'END_PRINT',
    })
    core.write_json(isolated_root / 'Runtime/config.json', {
        'slicer_profiles_path': str(isolated_root / 'profiles'),
    })

    profiles = machine_profiles.list_profiles('Creality Hi')
    assert len(profiles) == 1
    assert profiles[0]['name'] == 'Creality Hi 0.4 nozzle'
    resolved = machine_profiles.read('Creality Hi 0.4 nozzle')
    assert resolved['settings']['printable_area'] == ['0x0', '260x0', '260x260', '0x260']
    assert not slicer_guard.template_issues(resolved['settings'])


@pytest.mark.parametrize('feeding', ['cfs', 'ams', 'external'])
def test_dispatch_plan_routes_creality_hi_without_bambuddy_permissions(isolated_root, feeding):
    result = dispatch_plan.plan(model='Creality Hi', feeding=feeding)
    assert result['model'] == 'CREALITY HI'
    assert result['preferred_route'] == 'creality_print_handoff'
    assert result['next_step'] == 'build_and_audit_creality_3mf'
    assert result['permissions_to_recommend'] == []
    assert result['ready_to_print'] is False


def test_dispatch_plan_creality_hi_unknown_feeding_requests_clarification(isolated_root):
    result = dispatch_plan.plan(model='Creality Hi', feeding='unknown')
    assert result['preferred_route'] is None
    assert result['next_step'] == 'confirm_missing_facts'
    assert 'TPU' in result['reasons'][0]


def test_build_and_audit_creality_3mf_enforces_centering_enums_and_cad_volume(isolated_root):
    stl = _sample_box_stl(isolated_root / 'part_a.stl', (40.0, 30.0, 20.0))
    out_3mf = isolated_root / 'part_a_CrealityHi.3mf'
    preview = isolated_root / 'part_a_layout.png'
    built = creality_hi.build_3mf(
        [stl],
        out_3mf,
        filament='ELEGOO RAPID PETG Orange @Creality Hi 0.4 nozzle',
        role='petg_structural',
        bed_type='Epoxy Resin Plate',
        support='off',
        seam='aligned:external',
        xy_hole=0.05,
        preview_path=preview,
        cad_volumes={'part_a': 24000.0},
        cfg={},
    )
    assert out_3mf.is_file()
    assert preview.is_file() and preview.stat().st_size > 100
    assert built['audit']['ok'] is True
    assert built['audit']['total_errors'] == 0
    assert built['audit']['total_warnings'] == 0
    assert built['parts'][0]['center_xy'] == [130.0, 130.0]

    # Reject OrcaSlicer-only seam_slope_type at build time
    with pytest.raises(core.WorkflowError, match='seam_slope_type'):
        creality_hi.build_3mf([stl], isolated_root / 'bad.3mf', seam='aligned:contour_and_hole', cfg={})

    # Tamper project_settings.config with invalid OrcaSlicer enum and confirm audit catches it
    tampered = isolated_root / 'tampered.3mf'
    with zipfile.ZipFile(out_3mf) as src, zipfile.ZipFile(tampered, 'w') as dst:
        for item in src.infolist():
            data = src.read(item.filename)
            if item.filename == 'Metadata/project_settings.config':
                cfg = json.loads(data.decode('utf-8'))
                cfg['seam_slope_type'] = 'contour_and_hole'
                data = json.dumps(cfg).encode('utf-8')
            dst.writestr(item, data)
    bad_audit = creality_hi.audit_3mf(tampered)
    assert bad_audit['ok'] is False
    assert any('seam_slope_type' in e for e in bad_audit['errors'])

    # CAD volume mismatch > 0.5% must fail audit
    vol_mismatch = creality_hi.audit_3mf(out_3mf, cad_volumes={'part_a': 20000.0})
    assert vol_mismatch['ok'] is False
    assert any('volume diff' in e for e in vol_mismatch['errors'])


def test_klipper_gcode_audit_for_creality_hi():
    settings = {
        'printer_model': 'Creality Hi',
        'nozzle_temperature_initial_layer': ['255'],
        'seam_slope_type': 'external',
    }
    good_gcode = 'START_PRINT EXTRUDER_TEMP=255 BED_TEMP=75\nM104 S255\n;BEFORE_LAYER_CHANGE\nG1 X10 Y10 E1\n'
    assert slicer_guard.audit(good_gcode, settings)['ok'] is True

    bad_temp = 'START_PRINT EXTRUDER_TEMP=210 BED_TEMP=60\n;BEFORE_LAYER_CHANGE\nG1 X10 Y10 E1\n'
    res = slicer_guard.audit(bad_temp, settings)
    assert res['ok'] is False
    assert any('255' in issue for issue in res['issues'])

    bad_enum = slicer_guard.audit(good_gcode, {**settings, 'seam_slope_type': 'contour'})
    assert bad_enum['ok'] is False


def test_user_filaments_and_tpu_cfs_guard(isolated_root):
    appdata = isolated_root / 'CrealityAppData/8.0'
    fil_dir = appdata / 'user/123456/filament'
    fil_dir.mkdir(parents=True)
    (appdata / 'Creality.conf').write_text('{"app":{"preset_folder":"123456"}}\n# MD5 checksum abc', encoding='utf-8')
    core.write_json(fil_dir / 'ELEGOO RAPID PETG Orange @Creality Hi 0.4 nozzle.json', {
        'name': 'ELEGOO RAPID PETG Orange @Creality Hi 0.4 nozzle',
        'filament_type': ['PETG'],
        'filament_vendor': ['ELEGOO'],
        'default_filament_colour': ['#FF7A00'],
        'nozzle_temperature': ['250'],
        'epoxy_resin_plate_temp': ['70'],
        'compatible_printers': ['Creality Hi 0.4 nozzle'],
    })
    core.write_json(fil_dir / 'TINMORRY TPU 95A Black @Creality Hi 0.4 nozzle.json', {
        'name': 'TINMORRY TPU 95A Black @Creality Hi 0.4 nozzle',
        'filament_type': ['TPU'],
        'filament_vendor': ['TINMORRY'],
        'default_filament_colour': ['#1E1E1E'],
        'nozzle_temperature': ['230'],
        'epoxy_resin_plate_temp': ['45'],
        'compatible_printers': ['Creality Hi 0.4 nozzle'],
    })
    cfg = {'creality_appdata_path': str(appdata), 'printer_backend': 'creality_hi'}
    core.write_json(isolated_root / 'Runtime/config.json', cfg)

    rows = {r['name']: r for r in creality_hi.list_user_filaments(cfg)}
    assert len(rows) == 2
    assert rows['ELEGOO RAPID PETG Orange @Creality Hi 0.4 nozzle']['cfs_compatible'] is True
    assert rows['TINMORRY TPU 95A Black @Creality Hi 0.4 nozzle']['cfs_compatible'] is False

    inv = bambuddy.inventory()
    assert inv['state'] == 'online'
    assert inv['kind'] == 'creality_print_presets'
    assert len(inv['items']) == 2


def test_creality_init_device_and_simulated_lan_monitor(isolated_root, monkeypatch):
    res = creality_hi.init_device_card(host='192.168.1.50', cfs_units=1, bed_type='Epoxy Resin Plate')
    assert res['printer_backend'] == 'creality_hi'
    card = json.loads(workspace.document('device')['text'])
    assert card['model'] == 'Creality Hi'
    assert card['user_confirmed']['printable_area'] == ['0x0', '260x0', '260x260', '0x260']
    assert card['user_confirmed']['printable_height'] == 300.0

    # Simulate Moonraker/Fluidd HTTP status without network access
    class FakeResp:
        status_code = 200
        def json(self):
            return {
                'result': {
                    'status': {
                        'extruder': {'temperature': 248.2, 'target': 250.0},
                        'heater_bed': {'temperature': 70.1, 'target': 70.0},
                        'print_stats': {'state': 'printing', 'filename': 'bracket_v001.gcode'},
                        'virtual_sdcard': {'progress': 0.42},
                        'toolhead': {'position': [130.0, 130.0, 12.4, 0.0]},
                    }
                }
            }

    monkeypatch.setattr(creality_hi.httpx, 'get', lambda *a, **k: FakeResp())
    monkeypatch.setattr(creality_hi, '_probe_ws_9999', lambda *a, **k: None)

    snap, raw = monitor.snapshot()
    assert snap['model'] == 'CREALITY HI'
    assert snap['state'] == 'RUNNING'
    assert snap['machine']['kinematics'] == 'bed_y'
    assert snap['machine']['bed']['width'] == 260.0
    assert snap['machine']['height_mm'] == 300.0
    assert snap['progress'] == 42.0


def test_creality_and_solidcraft_api_and_cli(isolated_root, capsys):
    client = TestClient(app)
    health = client.get('/api/health').json()
    assert 'creality-hi-v1' in health['features']
    assert 'solidcraft-cad-v1' in health['features']
    about = client.get('/api/about').json()
    assert about['edition'] == 'Creality Hi & SolidCraft Edition'
    assert about['license_name'] == 'PolyForm Noncommercial License 1.0.0'
    assert client.get('/api/creality/status').json()['state'] == 'unconfigured'
    assert client.get('/api/solidcraft/status').status_code == 200

    assert cli.main(['creality', 'roles']) == 0
    roles_out = json.loads(capsys.readouterr().out)
    assert 'petg_structural' in roles_out and 'tpu_flexible' in roles_out


def test_solidcraft_live_cli_import_and_creality_3mf_e2e(isolated_root, capsys):
    """End-to-end test using real local solidcraft-cli if installed (skipped if absent)."""
    info = solidcraft_bridge.find_solidcraft({})
    if not info['available']:
        pytest.skip('solidcraft-cli not installed on test host')

    project = core.new_project('SolidCraft Calibration Cube', kind='functional', brief='20mm calibration test')
    script = isolated_root / 'cube.json'
    core.write_json(script, [
        {'command': 'solid.box', 'params': {'length': 20, 'width': 20, 'height': 20, 'name': 'CalCube'}},
    ])
    manifest = solidcraft_bridge.import_revision(
        project['id'], 'v001', script, note='20mm calibration cube from SolidCraft CLI', quality='standard',
    )
    assert manifest['engine'] == 'solidcraft'
    assert manifest['verified'] is True
    assert manifest['dimensions_mm'] == [20.0, 20.0, 20.0]
    p_dir = core.project_path(project['id'])
    for rel in ('Exports/v001/model.stl', 'Exports/v001/model.step', 'Exports/v001/model.3mf',
                'Exports/v001/model.glb', 'Preview/v001/cover.png', 'Preview/v001/front.png',
                'Preview/v001/right.png', 'Preview/v001/top.png'):
        assert (p_dir / rel).is_file() and (p_dir / rel).stat().st_size > 0

    # Now package that exact SolidCraft revision into a Creality Print .3mf via CLI
    assert cli.main([
        'creality', 'build-3mf', project['id'], '--revision', 'v001',
        '--role', 'pla_fast', '--support', 'off', '--seam', 'aligned:none',
    ]) == 0
    built = json.loads(capsys.readouterr().out)
    assert built['audit']['ok'] is True
    assert built['audit']['total_errors'] == 0
    assert Path(built['path']).is_file()
    assert Path(built['preview_path']).is_file()
