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


def probe_live_control(port: int = 27878, timeout: float = 0.25) -> bool:
    """Read-only check whether SolidCraft desktop app is listening with --control PORT."""
    import socket
    try:
        with socket.create_connection(('127.0.0.1', int(port)), timeout=timeout):
            return True
    except OSError:
        return False


def get_version(cli_path: str | None) -> str | None:
    if not cli_path or not Path(cli_path).is_file():
        return None
    try:
        r = subprocess.run([cli_path, '--version'], capture_output=True, text=True, timeout=8)
        if r.returncode == 0 and r.stdout.strip():
            return r.stdout.strip().splitlines()[0][:64]
    except OSError:
        pass
    return None


def launch_solidcraft(
    path: Path | None = None,
    *,
    enable_control: bool = True,
    control_port: int = 27878,
    cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Launch SolidCraft GUI (optionally opening a .sc/.step file with --control PORT for MCP)."""
    info = find_solidcraft(cfg)
    app = info.get('app_path')
    if not app or not Path(app).is_file():
        raise core.WorkflowError('SolidCraft desktop application was not found on this machine')
    args = [app]
    if enable_control and not probe_live_control(control_port):
        args.extend(['--control', str(int(control_port))])
    if path is not None:
        target = Path(path).resolve()
        if not target.is_file() or target.suffix.lower() not in {'.sc', '.step', '.stp', '.3mf', '.stl'}:
            raise core.WorkflowError('Unsupported CAD file format for SolidCraft')
        args.append(str(target))
    creation = 0x08000000 if sys.platform == 'win32' else 0
    subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=creation)
    return {
        'opened': True,
        'app': app,
        'path': str(path) if path else None,
        'control_port': int(control_port) if enable_control else None,
        'note': 'SolidCraft を起動しました（MCP ライブ制御ポート対応）。',
    }


_WORKSPACE_CAD_EXTS = {'.sc', '.step', '.stp'}
_WORKSPACE_CAD_SKIP_DIRS = {'.git', '.venv', 'venv', 'node_modules', '__pycache__', 'dist', 'build', 'tmp'}
_BAD_BASENAME_RE = re.compile(r'[/\\:\x00]')
_REV_DIR_RE = re.compile(r'(?:^|/)(v\d+)(?:/|$)', re.I)
_REV_NUM_RE = re.compile(r'^v(\d+)$', re.I)


def _rev_num(rev: str | None) -> int:
    if not rev:
        return -1
    m = _REV_NUM_RE.fullmatch(rev)
    return int(m.group(1)) if m else -1


def _extract_revision(rel_posix: str) -> str | None:
    m = _REV_DIR_RE.search(rel_posix)
    return m.group(1).lower() if m else None


def _validate_workspace_basename(name: str) -> str:
    if not isinstance(name, str):
        raise core.WorkflowError('Invalid CAD filename')
    cleaned = name.strip()
    if (
        not cleaned
        or cleaned != name
        or len(cleaned) > 255
        or cleaned in {'.', '..'}
        or '..' in cleaned
        or _BAD_BASENAME_RE.search(cleaned)
        or Path(cleaned).name != cleaned
        or Path(cleaned).suffix.lower() not in _WORKSPACE_CAD_EXTS
    ):
        raise core.WorkflowError(f'Invalid workspace CAD filename: {name!r}')
    return cleaned


def _iter_workspace_cad_candidates(cfg: dict[str, Any] | None = None):
    from . import manuals
    roots = manuals.configured_roots()
    for root_idx, root in enumerate(roots):
        if not root.is_dir():
            continue
        try:
            root_resolved = root.resolve()
        except OSError:
            continue
        for dirpath, dirnames, filenames in os.walk(root_resolved):
            dirnames[:] = sorted(
                d for d in dirnames
                if d not in _WORKSPACE_CAD_SKIP_DIRS and not d.startswith('.')
            )
            base = Path(dirpath)
            for fname in sorted(filenames):
                if Path(fname).suffix.lower() not in _WORKSPACE_CAD_EXTS:
                    continue
                fp = base / fname
                try:
                    if fp.is_symlink() or not fp.is_file():
                        continue
                    resolved = fp.resolve()
                    if not resolved.is_relative_to(root_resolved):
                        continue
                    st = resolved.stat()
                except OSError:
                    continue
                yield root_idx, resolved, st


def list_workspace_cad_files(cfg: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """List allowlisted .sc/.step/.stp CAD files inside configured workspace roots (no host paths exposed)."""
    best: dict[str, tuple[int, int, dict[str, Any]]] = {}
    for root_idx, resolved, st in _iter_workspace_cad_candidates(cfg):
        key = resolved.name.lower()
        cand = (
            st.st_mtime_ns,
            -root_idx,
            {'name': resolved.name, 'size': st.st_size, 'mtime_ns': st.st_mtime_ns},
        )
        prev = best.get(key)
        if prev is None or (cand[0], cand[1]) > (prev[0], prev[1]):
            best[key] = cand
    return [best[k][2] for k in sorted(best)]


def find_workspace_cad_file(name: str, cfg: dict[str, Any] | None = None) -> Path:
    """Resolve a workspace CAD file strictly by basename inside manuals.configured_roots()."""
    cleaned = _validate_workspace_basename(name)
    target_key = cleaned.lower()
    best: tuple[int, int, Path] | None = None
    for root_idx, resolved, st in _iter_workspace_cad_candidates(cfg):
        if resolved.name.lower() != target_key:
            continue
        cand = (st.st_mtime_ns, -root_idx, resolved)
        if best is None or (cand[0], cand[1]) > (best[0], best[1]):
            best = cand
    if best is None:
        raise core.WorkflowError(f'Workspace CAD file not found: {cleaned}')
    return best[2]


def list_project_cad_files(project_dir: Path) -> list[dict[str, Any]]:
    """List SolidCraft-editable .sc/.step/.stp files inside a PrintLab project, latest revision first."""
    root = Path(project_dir)
    current_rev: str | None = None
    pj = root / 'project.json'
    if pj.is_file():
        try:
            meta = core.read_json(pj, {})
            raw_rev = meta.get('current_revision')
            if isinstance(raw_rev, str) and re.fullmatch(r'v\d+', raw_rev.strip(), re.I):
                current_rev = raw_rev.strip().lower()
        except Exception:
            current_rev = None

    found: list[dict[str, Any]] = []
    for sub in ('Design', 'Sources', 'Exports'):
        d = root / sub
        if not d.is_dir():
            continue
        for p in sorted(d.rglob('*')):
            if p.is_file() and not p.is_symlink() and p.suffix.lower() in _WORKSPACE_CAD_EXTS:
                try:
                    st = p.stat()
                except OSError:
                    continue
                rel = p.relative_to(root).as_posix()
                rev = _extract_revision(rel)
                primary = p.suffix.lower() == '.sc' and sub == 'Design'
                found.append({
                    'name': p.name,
                    'relative_path': rel,
                    'category': sub,
                    'ext': p.suffix.lower(),
                    'size': st.st_size,
                    'primary': primary,
                    'revision': rev,
                    'is_latest': False,
                })

    def _sort_key(r: dict[str, Any]) -> tuple[int, int, str]:
        is_current = bool(r['primary'] and current_rev and r['revision'] == current_rev)
        tier = 0 if is_current else 1 if r['primary'] else 2 if r['ext'] == '.sc' else 3
        return (tier, -_rev_num(r['revision']), r['relative_path'])

    found.sort(key=_sort_key)
    if found:
        found[0]['is_latest'] = True
    return found


def doctor(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Check SolidCraft installation, version, live MCP control port, and built-in AI skills."""
    cfg = cfg if cfg is not None else core.config()
    info = find_solidcraft(cfg)
    control_port = int(cfg.get('solidcraft_control_port', 27878))
    result = {
        **info,
        'app_available': bool(info.get('app_path')),
        'version': get_version(info.get('cli_path')),
        'live_control': {
            'port': control_port,
            'listening': probe_live_control(control_port),
        },
        'skills': [],
        'gpu_tier': None,
    }
    if info['cli_path']:
        try:
            r = subprocess.run([info['cli_path'], 'skill'], capture_output=True, text=True, timeout=15)
            if r.returncode == 0:
                result['skills'] = re.findall(r'^(solidcraft-[a-z0-9-]+)\s*$', r.stdout, re.M)
        except OSError:
            pass
    return result
