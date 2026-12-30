"""SolidCraft parametric CAD + CLI/MCP bridge for PrintLab.

Integrates SolidCraft (`solidcraft-cli` / `solidcraft`) as a first-class
parametric CAD engine in PrintLab: evaluates `.sc` designs and JSON command
scripts, exports verified STL/STEP/3MF/GLB meshes + per-body CAD volumes,
and renders multi-view PNG previews directly via `solidcraft-cli snapshot`
without requiring Blender.
"""
from __future__ import annotations

import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

from . import core


def find_solidcraft(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Locate SolidCraft desktop app and headless CLI without executing them."""
    cfg = cfg if cfg is not None else core.config()
    cli_candidates: list[Path] = []
    app_candidates: list[Path] = []
    if cfg.get('solidcraft_cli_path'):
        cli_candidates.append(Path(cfg['solidcraft_cli_path']))
    if cfg.get('solidcraft_app_path'):
        app_candidates.append(Path(cfg['solidcraft_app_path']))
    for name in ('solidcraft-cli', 'solidcraft-cli.exe'):
        hit = shutil.which(name)
        if hit:
            cli_candidates.append(Path(hit))
    for name in ('solidcraft', 'solidcraft.exe'):
        hit = shutil.which(name)
        if hit:
            app_candidates.append(Path(hit))
    if sys.platform == 'win32':
        programs = Path(os.environ.get('ProgramFiles', 'C:/Program Files'))
        local = Path(os.environ.get('LOCALAPPDATA', ''))
        cli_candidates.extend([
            programs / 'SolidCraft/solidcraft-cli.exe',
            local / 'Programs/SolidCraft/solidcraft-cli.exe',
        ])
        app_candidates.extend([
            programs / 'SolidCraft/solidcraft.exe',
            local / 'Programs/SolidCraft/solidcraft.exe',
        ])
    elif sys.platform == 'darwin':
        cli_candidates.extend([
            Path('/Applications/SolidCraft.app/Contents/MacOS/solidcraft-cli'),
            Path.home() / 'Applications/SolidCraft.app/Contents/MacOS/solidcraft-cli',
        ])
        app_candidates.extend([
            Path('/Applications/SolidCraft.app/Contents/MacOS/solidcraft'),
            Path.home() / 'Applications/SolidCraft.app/Contents/MacOS/solidcraft',
        ])
    cli = next((str(p) for p in cli_candidates if p.is_file()), None)
    app = next((str(p) for p in app_candidates if p.is_file()), None)
    return {
        'available': bool(cli),
        'cli_path': cli,
        'app_path': app,
    }


def _require_cli(cfg: dict[str, Any] | None = None) -> str:
    info = find_solidcraft(cfg)
    if not info['cli_path']:
        raise core.WorkflowError(
            'solidcraft-cli was not found. Install SolidCraft or set solidcraft_cli_path in Runtime/config.json.'
        )
    return info['cli_path']


def _param_flags(params: dict[str, Any] | None) -> list[str]:
    flags: list[str] = []
    if params:
        for key, value in params.items():
            flags.extend(['--param', f'{key}={value}'])
    return flags


def eval_design(design_path: Path, *, params: dict[str, Any] | None = None, cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Evaluate a SolidCraft `.sc` design, `.step`, or command script `.json` via `solidcraft-cli eval`."""
    design_path = Path(design_path).resolve()
    if not design_path.is_file():
        raise core.WorkflowError(f'SolidCraft design file not found: {design_path}')
    cli = _require_cli(cfg)
    with tempfile.TemporaryDirectory(prefix='printlab-sc-eval-') as tmp:
        report_file = Path(tmp) / 'eval.json'
        cmd = [cli, 'eval', str(design_path), '--json-out', str(report_file), '--quiet', *_param_flags(params)]
        run = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=180)
        if run.returncode != 0 or not report_file.is_file():
            raise core.WorkflowError('solidcraft-cli eval failed: ' + (run.stderr or run.stdout)[-1000:])
        raw = json.loads(report_file.read_text(encoding='utf-8'))
    volumes: dict[str, float] = {}
    bodies = raw.get('bodies') if isinstance(raw, dict) else None
    if isinstance(bodies, list):
        for b in bodies:
            if isinstance(b, dict) and b.get('name') and isinstance(b.get('volume_mm3') or b.get('volume'), (int, float)):
                volumes[str(b['name'])] = float(b.get('volume_mm3') if 'volume_mm3' in b else b['volume'])
    return {
        'design_path': str(design_path),
        'design_sha256': core.digest(design_path),
        'raw': raw,
        'body_volumes_mm3': volumes,
    }


def export_design(
    design_path: Path,
    out_dir: Path,
    *,
    quality: str = 'fine',
    params: dict[str, Any] | None = None,
    cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Export STL, STEP, 3MF, and GLB from a SolidCraft `.sc` design or `.json` script."""
    design_path = Path(design_path).resolve()
    out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    if quality not in {'standard', 'fine', 'finest'}:
        raise core.WorkflowError('quality must be standard, fine, or finest')
    cli = _require_cli(cfg)

    stl = out_dir / 'model.stl'
    step = out_dir / 'model.step'
    three_mf = out_dir / 'model.3mf'
    glb = out_dir / 'model.glb'
    report_file = out_dir / 'solidcraft-eval.json'

    if design_path.suffix.lower() == '.json':
        cmd = [cli, 'run', str(design_path)]
    else:
        cmd = [cli, 'run', '--in', str(design_path)]
    cmd.extend([
        '--out', str(stl),
        '--out', str(step),
        '--out', str(three_mf),
        '--quality', quality,
        '--json-out', str(report_file),
        '--quiet',
        *_param_flags(params),
    ])
    run = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=300)
    if run.returncode != 0 or not stl.is_file():
        raise core.WorkflowError('solidcraft-cli run export failed: ' + (run.stderr or run.stdout)[-1000:])

    # Generate Y-up meter-scale GLB for PrintLab Studio's Three.js viewer.
    import trimesh

    mesh = trimesh.load(str(stl), force='mesh', allow_remote=False)
    presentation = mesh.copy()
    presentation.apply_scale(0.001)
    presentation.units = 'm'
    presentation.apply_transform(trimesh.transformations.rotation_matrix(-math.pi / 2, [1, 0, 0]))
    presentation.export(str(glb))

    cad_volumes: dict[str, float] = {}
    if report_file.is_file():
        try:
            raw_eval = json.loads(report_file.read_text(encoding='utf-8'))
            bodies = raw_eval.get('bodies') if isinstance(raw_eval, dict) else None
            if isinstance(bodies, list):
                for b in bodies:
                    if isinstance(b, dict) and b.get('name'):
                        vol = b.get('volume_mm3') if 'volume_mm3' in b else b.get('volume')
                        if isinstance(vol, (int, float)) and math.isfinite(vol):
                            cad_volumes[str(b['name'])] = round(float(vol), 4)
        except ValueError:
            pass
    if cad_volumes:
        core.write_json(out_dir / 'cad_volumes.json', cad_volumes)
    return {
        'stl': str(stl),
        'step': str(step) if step.is_file() else None,
        '3mf': str(three_mf) if three_mf.is_file() else None,
        'glb': str(glb),
        'cad_volumes': cad_volumes,
    }


def render_snapshots(
    design_path: Path,
    preview_dir: Path,
    *,
    width: int = 1200,
    height: int = 900,
    quality: str = 'fine',
    params: dict[str, Any] | None = None,
    cfg: dict[str, Any] | None = None,
) -> list[str]:
    """Render cover/front/right/top PNG previews directly via `solidcraft-cli snapshot`."""
    design_path = Path(design_path).resolve()
    preview_dir = Path(preview_dir).resolve()
    preview_dir.mkdir(parents=True, exist_ok=True)
    cli = _require_cli(cfg)
    generated: list[str] = []
    for out_name, view in (('cover.png', 'iso'), ('front.png', 'front'), ('right.png', 'right'), ('top.png', 'top')):
        target = preview_dir / out_name
        if design_path.suffix.lower() == '.json':
            cmd = [cli, 'snapshot', str(design_path)]
        else:
            cmd = [cli, 'snapshot', '--in', str(design_path)]
        cmd.extend([
            '--out', str(target),
            '--view', view,
            '--width', str(width),
            '--height', str(height),
            '--quality', quality,
            '--no-grid', '--no-axes',
            *_param_flags(params),
        ])
        run = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=180)
        if run.returncode != 0 or not target.is_file() or not target.stat().st_size:
            raise core.WorkflowError(f'solidcraft-cli snapshot ({view}) failed: ' + (run.stderr or run.stdout)[-1000:])
        generated.append(str(target))
    return generated


def import_revision(
    pid: str,
    revision: str,
    design_path: Path,
    *,
    note: str = '',
    params: dict[str, Any] | None = None,
    quality: str = 'fine',
    cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Freeze a SolidCraft `.sc`/`.json`/`.step` design into a verified PrintLab revision."""
    import numpy as np
    import trimesh
    from . import constraints

    if not re.fullmatch(r'v\d{3,}', str(revision)):
        raise core.WorkflowError('Revision must be v001-style')
    source = Path(design_path).expanduser().resolve()
    if not source.is_file() or source.suffix.lower() not in {'.sc', '.json', '.step', '.stp'}:
        raise core.WorkflowError('SolidCraft source must be a .sc, .json script, or .step file')

    project = core.project_path(pid)
    design_dir = core.safe_path(project, f'Design/{revision}', require_file=False)
    exports_dir = core.safe_path(project, f'Exports/{revision}', require_file=False)
    preview_dir = core.safe_path(project, f'Preview/{revision}', require_file=False)

    envelope = constraints.build_envelope(pid)
    with core.project_write_lock(project):
        if any(p.exists() for p in (design_dir, exports_dir, preview_dir)):
            raise core.WorkflowError('Revision already exists; create a new revision instead of overwriting')
        with tempfile.TemporaryDirectory(dir=project) as tmp:
            stage = Path(tmp)
            s_design = stage / 'Design'
            s_exports = stage / 'Exports'
            s_preview = stage / 'Preview'
            s_design.mkdir()
            s_exports.mkdir()
            s_preview.mkdir()

            frozen_name = 'model' + source.suffix.lower()
            frozen = s_design / frozen_name
            shutil.copy2(source, frozen)
            if params:
                core.write_json(s_design / 'params.json', params)

            exported = export_design(frozen, s_exports, quality=quality, params=params, cfg=cfg)
            render_snapshots(frozen, s_preview, quality='normal' if quality == 'standard' else 'fine', params=params, cfg=cfg)

            mesh = trimesh.load(str(s_exports / 'model.stl'), force='mesh', allow_remote=False)
            checks = {
                'finite': bool(np.isfinite(mesh.vertices).all()),
                'watertight': bool(mesh.is_watertight),
                'consistent_winding': bool(mesh.is_winding_consistent),
                'positive_volume': bool(mesh.volume > 0),
                'nonzero_dimensions': bool((mesh.extents > 0).all()),
            }
            if envelope.get('known'):
                checks['within_configured_print_volume'] = bool((mesh.extents <= envelope['dimensions_mm']).all())
            else:
                checks['within_creality_hi_260x260x300'] = bool((mesh.extents <= [260.0, 260.0, 300.0]).all())

            cad_vols = exported.get('cad_volumes') or {}
            if cad_vols:
                total_cad = sum(cad_vols.values())
                if total_cad > 0:
                    diff_pct = abs(float(mesh.volume) - total_cad) / total_cad * 100.0
                    checks['cad_mesh_volume_within_0_5pct'] = diff_pct <= 0.5

            if not all(checks.values()):
                raise core.WorkflowError('SolidCraft revision failed geometry checks: ' + json.dumps(checks))

            core.write_json(s_preview / 'dimensions.json', {
                'dimensions_mm': [round(float(x), 3) for x in mesh.extents],
                'checks': checks,
            })

            manifest = {
                'engine': 'solidcraft',
                'revision': revision,
                'built_at': core.now(),
                'note': note.strip()[:240] if note else '',
                'units': {'parameters': 'mm', 'geometry_engine': 'mm', 'stl': 'mm', 'glb': 'm'},
                'dimensions_mm': [round(float(x), 3) for x in mesh.extents],
                'volume_mm3': round(float(mesh.volume), 3),
                'cad_volumes_mm3': cad_vols,
                'checks': checks,
                'verified': True,
                'target_build_envelope': envelope,
                'preview_required': True,
                'verification_limits': [
                    'SolidCraft B-rep & mesh checks pass; physical fit and tolerances require a test print on Creality Hi',
                ],
                'tools': {'solidcraft_cli': find_solidcraft(cfg).get('cli_path')},
                'source_sha256': {
                    f'Design/{revision}/{f.name}': core.digest(f)
                    for f in sorted(s_design.iterdir()) if f.is_file()
                },
                'artifacts': {
                    f'{cat}/{revision}/{f.name}': core.digest(f)
                    for cat, folder in (('Exports', s_exports), ('Preview', s_preview))
                    for f in sorted(folder.iterdir()) if f.is_file()
                },
            }
            core.write_json(s_exports / 'build.json', manifest)

            moved: list[Path] = []
            try:
                for src_dir, dst_dir in ((s_design, design_dir), (s_exports, exports_dir), (s_preview, preview_dir)):
                    dst_dir.parent.mkdir(parents=True, exist_ok=True)
                    os.replace(src_dir, dst_dir)
                    moved.append(dst_dir)
                meta = core.read_json(project / 'project.json')
                meta.pop('current_job_id', None)
                meta.update(current_revision=revision, status='awaiting_review', updated_at=core.now())
                core.write_json(project / 'project.json', meta)
            except Exception:
                for dst in reversed(moved):
                    shutil.rmtree(dst, ignore_errors=True)
                raise
            return manifest


def doctor(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Check SolidCraft installation and built-in AI skill availability."""
    info = find_solidcraft(cfg)
    result = {**info, 'skills': [], 'gpu_tier': None}
    if info['cli_path']:
        try:
            r = subprocess.run([info['cli_path'], 'skill'], capture_output=True, text=True, timeout=15)
            if r.returncode == 0:
                result['skills'] = re.findall(r'^(solidcraft-[a-z0-9-]+)\s*$', r.stdout, re.M)
        except OSError:
            pass
    return result
