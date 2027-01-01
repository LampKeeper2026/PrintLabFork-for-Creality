"""Cached filament usage estimation for Creality Hi / PrintLab .3mf plates.

Prefers slicer-reported weights from ``Metadata/slice_info.config`` when present.
For unsliced editable .3mf project files, runs an exact 2D-slice EDT wall +
fractional top/bottom shell + infill estimator against the mesh geometry and
``Metadata/project_settings.config``, caching results keyed by file size and
mtime so API reads stay sub-millisecond.
"""
from __future__ import annotations

import json
import math
import re
import threading
import zipfile
from pathlib import Path
from typing import Any

from . import core

ESTIMATOR_VERSION = 1

NS_3MF = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"
NS_PROD = "http://schemas.microsoft.com/3dmanufacturing/production/2015/06"
NS = {"m": NS_3MF, "p": NS_PROD}

UNIT_TO_MM: dict[str, float] = {
    "micron": 0.001,
    "millimeter": 1.0,
    "centimeter": 10.0,
    "inch": 25.4,
    "foot": 304.8,
    "meter": 1000.0,
}

DEFAULT_DENSITY: dict[str, float] = {
    "PETG": 1.27,
    "PLA": 1.24,
    "PLA+": 1.24,
    "TPU": 1.21,
    "ABS": 1.04,
    "ASA": 1.07,
    "PC": 1.20,
    "PA": 1.14,
}

_PRINT_MULT_RE = re.compile(r"(?<![A-Za-z0-9])print[_-]?([2-9]|[1-9]\d+)x(?![A-Za-z0-9])", re.I)
_OPTIONAL_RE = re.compile(r"(?:^|[_\-\s])optional(?:[_\-\s.]|$)", re.I)

_MEM_LOCK = threading.Lock()
_MEM_CACHE: dict[str, dict[str, Any]] | None = None
_MEM_CACHE_MTIME_NS: int = -1
_WARMING_PATHS: set[str] = set()
_FAST_META_CACHE: dict[str, tuple[int, int, dict[str, Any]]] = {}


def _cache_path() -> Path:
    return core.ROOT / "Runtime/cache/filament-estimates.json"


def _load_cache_locked() -> dict[str, dict[str, Any]]:
    global _MEM_CACHE, _MEM_CACHE_MTIME_NS
    p = _cache_path()
    try:
        st_mtime = p.stat().st_mtime_ns if p.is_file() else 0
    except OSError:
        st_mtime = 0
    if _MEM_CACHE is not None and st_mtime == _MEM_CACHE_MTIME_NS:
        return _MEM_CACHE
    try:
        raw = core.read_json(p, {})
        entries = raw.get("entries", {}) if isinstance(raw, dict) else {}
        if not isinstance(entries, dict):
            entries = {}
    except (OSError, ValueError, TypeError):
        entries = {}
    _MEM_CACHE = entries
    _MEM_CACHE_MTIME_NS = st_mtime
    return _MEM_CACHE


def _store_cache_entry(key: str, record: dict[str, Any]) -> None:
    global _MEM_CACHE, _MEM_CACHE_MTIME_NS
    with _MEM_LOCK:
        with core.lock("filament_cache"):
            entries = dict(_load_cache_locked())
            entries[key] = record
            p = _cache_path()
            core.write_json(p, {"schema_version": 1, "estimator_version": ESTIMATOR_VERSION, "entries": entries})
            _MEM_CACHE = entries
            try:
                _MEM_CACHE_MTIME_NS = p.stat().st_mtime_ns
            except OSError:
                _MEM_CACHE_MTIME_NS = 0


def _first_scalar(value: Any, default: Any = None) -> Any:
    if isinstance(value, list):
        return value[0] if value else default
    return value if value is not None else default


def _to_float(value: Any, default: float) -> float:
    raw = _first_scalar(value, default)
    if raw is None or raw == "":
        return float(default)
    if isinstance(raw, str):
        raw = raw.strip().rstrip("%").strip()
    try:
        v = float(raw)
        return v if math.isfinite(v) else float(default)
    except (TypeError, ValueError):
        return float(default)


def parse_plate_multiplier(filename: str) -> int:
    """Detect repeat-plate markers like ``Print2x`` (never confuses part counts like ``x20``)."""
    m = _PRINT_MULT_RE.search(str(filename or ""))
    if not m:
        return 1
    try:
        n = int(m.group(1))
        return max(1, min(99, n))
    except ValueError:
        return 1


def is_optional_plate(filename: str) -> bool:
    """Detect optional plates explicitly marked ``_Optional_`` in the filename."""
    return bool(_OPTIONAL_RE.search(str(filename or "")))


def _norm_colour(raw: Any) -> str | None:
    s = str(_first_scalar(raw, "") or "").strip()
    if not s:
        return None
    if re.fullmatch(r"#?[0-9a-fA-F]{6}([0-9a-fA-F]{2})?", s):
        return "#" + s.lstrip("#")[:6].upper()
    return None


def _parse_slicer_estimate(zf: zipfile.ZipFile) -> tuple[float | None, float | None]:
    if "Metadata/slice_info.config" not in zf.namelist():
        return None, None
    try:
        from lxml import etree as ET
        root = ET.fromstring(zf.read("Metadata/slice_info.config"))
    except Exception:
        return None, None
    total_w = 0.0
    total_t = 0.0
    found_w = False
    found_t = False
    for plate in root.findall(".//plate"):
        meta = {m.get("key"): m.get("value") for m in plate.findall("metadata")}
        w_raw = meta.get("weight")
        if w_raw is not None:
            try:
                w = float(w_raw)
                if math.isfinite(w) and w > 0:
                    total_w += w
                    found_w = True
            except ValueError:
                pass
        t_raw = meta.get("prediction")
        if t_raw is not None:
            try:
                t = float(t_raw)
                if math.isfinite(t) and t >= 0:
                    total_t += t
                    found_t = True
            except ValueError:
                pass
    return (round(total_w, 2) if found_w else None), (round(total_t, 1) if found_t else None)


def _parse_tf(tf_str: str | None, np_mod: Any) -> Any:
    if not tf_str:
        return np_mod.eye(4, dtype=np_mod.float64)
    vals = [float(x) for x in tf_str.strip().split()]
    if len(vals) != 12:
        return np_mod.eye(4, dtype=np_mod.float64)
    m = np_mod.eye(4, dtype=np_mod.float64)
    m[:3, :3] = np_mod.array(vals[:9], dtype=np_mod.float64).reshape(3, 3).T
    m[:3, 3] = vals[9:12]
    return m


def _estimate_mesh_shell_core(
    verts: Any,
    tris: Any,
    wall_t: float,
    top_t: float,
    bot_t: float,
    lh: float,
    np_mod: Any,
    ndimage_mod: Any,
    pitch: float = 0.5,
) -> tuple[float, float, float]:
    """Return (true_solid_mm3, shell_mm3, core_mm3) using 2D EDT + fractional Z shells."""
    if len(verts) == 0 or len(tris) == 0:
        return 0.0, 0.0, 0.0

    p0 = verts[tris[:, 0]]
    p1 = verts[tris[:, 1]]
    p2 = verts[tris[:, 2]]
    true_vol = float(abs(np_mod.sum(np_mod.einsum("ij,ij->i", p0, np_mod.cross(p1 - p0, p2 - p0))) / 6.0))
    if true_vol <= 0.0:
        return 0.0, 0.0, 0.0

    mins = verts.min(axis=0)
    maxs = verts.max(axis=0)
    size = maxs - mins
    if np_mod.any(size <= 0):
        return true_vol, true_vol, 0.0

    # Keep raster bounded for very large parts while keeping fine detail for typical parts.
    max_xy = max(float(size[0]), float(size[1]))
    eff_pitch = max(pitch, max_xy / 320.0)
    max_shell_tb = max(top_t, bot_t, lh)
    z_step = max(lh, min(0.5, float(size[2]) / 32.0, max_shell_tb))
    if size[2] / z_step > 180.0:
        z_step = float(size[2]) / 180.0
    if z_step <= 0:
        return true_vol, true_vol, 0.0

    zs = np_mod.arange(mins[2] + z_step * 0.5, maxs[2], z_step)
    if len(zs) == 0:
        zs = np_mod.array([(mins[2] + maxs[2]) * 0.5])

    nx = max(1, int(math.ceil(float(size[0]) / eff_pitch)))
    ny = max(1, int(math.ceil(float(size[1]) / eff_pitch)))
    nz = len(zs)
    ys = mins[1] + (np_mod.arange(ny) + 0.5) * eff_pitch

    tzmin = np_mod.minimum(np_mod.minimum(p0[:, 2], p1[:, 2]), p2[:, 2])
    tzmax = np_mod.maximum(np_mod.maximum(p0[:, 2], p1[:, 2]), p2[:, 2])
    edges = ((p0, p1), (p1, p2), (p2, p0))

    solid = np_mod.zeros((nz, ny, nx), dtype=bool)
    for zi, z in enumerate(zs):
        active = (tzmin <= z) & (tzmax > z)
        if not np_mod.any(active):
            continue
        idx = np_mod.nonzero(active)[0]
        xs_pair = np_mod.empty((len(idx), 2), dtype=np_mod.float64)
        ys_pair = np_mod.empty((len(idx), 2), dtype=np_mod.float64)
        cnt = np_mod.zeros(len(idx), dtype=np_mod.int8)
        for a, b in edges:
            aa = a[idx]
            bb = b[idx]
            za = aa[:, 2]
            zb = bb[:, 2]
            cross = ((za <= z) & (zb > z)) | ((zb <= z) & (za > z))
            ci = np_mod.nonzero(cross)[0]
            if len(ci):
                t = (z - za[ci]) / (zb[ci] - za[ci])
                xi = aa[ci, 0] + t * (bb[ci, 0] - aa[ci, 0])
                yi = aa[ci, 1] + t * (bb[ci, 1] - aa[ci, 1])
                slot = cnt[ci]
                ok = slot < 2
                xs_pair[ci[ok], slot[ok]] = xi[ok]
                ys_pair[ci[ok], slot[ok]] = yi[ok]
                cnt[ci[ok]] += 1
        valid = cnt == 2
        if not np_mod.any(valid):
            continue
        x0s = xs_pair[valid, 0]
        y0s = ys_pair[valid, 0]
        x1s = xs_pair[valid, 1]
        y1s = ys_pair[valid, 1]
        mask = np_mod.zeros((ny, nx), dtype=np_mod.int32)
        y_lo = np_mod.minimum(y0s, y1s)
        y_hi = np_mod.maximum(y0s, y1s)
        r0 = np_mod.clip(np_mod.ceil((y_lo - mins[1]) / eff_pitch - 0.5).astype(np_mod.int32), 0, ny)
        r1 = np_mod.clip(np_mod.floor((y_hi - mins[1]) / eff_pitch - 0.5).astype(np_mod.int32) + 1, 0, ny)
        keep = r1 > r0
        for sx0, sy0, sx1, sy1, rr0, rr1 in zip(x0s[keep], y0s[keep], x1s[keep], y1s[keep], r0[keep], r1[keep]):
            dy = sy1 - sy0
            if abs(dy) < 1e-12:
                continue
            ry = ys[rr0:rr1]
            tx = sx0 + (ry - sy0) / dy * (sx1 - sx0)
            cx = np_mod.clip(np_mod.ceil((tx - mins[0]) / eff_pitch - 0.5).astype(np_mod.int32), 0, nx)
            ok = cx < nx
            if np_mod.any(ok):
                rows = np_mod.arange(rr0, rr1)[ok]
                np_mod.add.at(mask, (rows, cx[ok]), 1)
        solid[zi] = (np_mod.cumsum(mask, axis=1) & 1).astype(bool)

    vox_solid_cnt = float(solid.sum())
    if vox_solid_cnt <= 0.0:
        return true_vol, true_vol, 0.0

    # 2D wall shell fraction per slice using Euclidean Distance Transform in mm
    shell_frac = np_mod.zeros((nz, ny, nx), dtype=np_mod.float32)
    if wall_t > 0.0:
        for zi in range(nz):
            sl = solid[zi]
            if np_mod.any(sl):
                dist = ndimage_mod.distance_transform_edt(
                    np_mod.pad(sl, 1, constant_values=False)
                )[1:-1, 1:-1] * eff_pitch
                shell_frac[zi] = np_mod.where(sl & (dist <= wall_t), 1.0, 0.0)

    # Fractional vertical top/bottom shell thickness (avoids layer discretization bias)
    if top_t > 0.0:
        n_top = int(math.ceil(top_t / z_step))
        for k in range(1, n_top + 1):
            frac = min(1.0, max(0.0, (top_t - (k - 1) * z_step) / z_step))
            if frac <= 0.0:
                break
            shifted = np_mod.zeros_like(solid)
            if k < nz:
                shifted[:-k] = solid[k:]
            hit = solid & (~shifted)
            shell_frac = np_mod.where(hit, np_mod.maximum(shell_frac, np_mod.float32(frac)), shell_frac)

    if bot_t > 0.0:
        n_bot = int(math.ceil(bot_t / z_step))
        for k in range(1, n_bot + 1):
            frac = min(1.0, max(0.0, (bot_t - (k - 1) * z_step) / z_step))
            if frac <= 0.0:
                break
            shifted = np_mod.zeros_like(solid)
            if k < nz:
                shifted[k:] = solid[:-k]
            hit = solid & (~shifted)
            shell_frac = np_mod.where(hit, np_mod.maximum(shell_frac, np_mod.float32(frac)), shell_frac)

    shell_sum = float(np_mod.sum(shell_frac))
    core_sum = max(0.0, vox_solid_cnt - shell_sum)
    shell_ratio = max(0.0, min(1.0, shell_sum / vox_solid_cnt))
    shell_mm3 = true_vol * shell_ratio
    core_mm3 = max(0.0, true_vol - shell_mm3)
    return true_vol, shell_mm3, core_mm3


def _compute_plate_estimate(path: Path) -> dict[str, Any]:
    multiplier = parse_plate_multiplier(path.name)
    optional = is_optional_plate(path.name)

    with zipfile.ZipFile(path, "r") as zf:
        names = set(zf.namelist())
        settings: dict[str, Any] = {}
        if "Metadata/project_settings.config" in names:
            try:
                loaded = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))
                if isinstance(loaded, dict):
                    settings = loaded
            except (ValueError, UnicodeDecodeError):
                settings = {}

        fil_name = str(_first_scalar(settings.get("filament_settings_id"), "") or "").strip()
        fil_type = str(_first_scalar(settings.get("filament_type"), "") or "").strip()
        if not fil_type:
            upper_name = (fil_name + " " + path.name).upper()
            for cand in ("TPU", "PETG", "ABS", "ASA", "PLA"):
                if cand in upper_name:
                    fil_type = cand
                    break
            else:
                fil_type = "PETG"
        fil_colour = _norm_colour(settings.get("filament_colour"))
        density = _to_float(settings.get("filament_density"), DEFAULT_DENSITY.get(fil_type.upper(), 1.24))
        if density <= 0.1 or density > 5.0:
            density = DEFAULT_DENSITY.get(fil_type.upper(), 1.24)
        infill_pct = max(0.0, min(1.0, _to_float(settings.get("sparse_infill_density"), 25.0) / 100.0))
        wall_loops = max(0.0, _to_float(settings.get("wall_loops"), 3.0))
        lh = max(0.04, _to_float(settings.get("layer_height"), 0.2))
        top_layers = max(0.0, _to_float(settings.get("top_shell_layers"), 4.0))
        bot_layers = max(0.0, _to_float(settings.get("bottom_shell_layers"), 4.0))
        lw_def = max(0.1, _to_float(settings.get("line_width"), 0.42))
        lw_outer = max(0.1, _to_float(settings.get("outer_wall_line_width"), lw_def))
        lw_inner = max(0.1, _to_float(settings.get("inner_wall_line_width"), max(lw_def, 0.45)))
        wall_t = (lw_outer + max(0.0, wall_loops - 1.0) * lw_inner) if wall_loops > 0 else 0.0
        top_t = max(top_layers * lh, max(0.0, _to_float(settings.get("top_shell_thickness"), 0.0)))
        bot_t = max(bot_layers * lh, max(0.0, _to_float(settings.get("bottom_shell_thickness"), 0.0)))
        enable_support = str(_first_scalar(settings.get("enable_support"), "0")) == "1"

        slicer_g, slicer_sec = _parse_slicer_estimate(zf)
        if slicer_g is not None:
            return {
                "method": "slicer_estimate",
                "grams": round(slicer_g, 1),
                "total_grams": round(slicer_g * multiplier, 1),
                "multiplier": multiplier,
                "optional": optional,
                "prediction_seconds": slicer_sec,
                "solid_grams": None,
                "shell_grams": None,
                "core_grams": None,
                "filament_type": fil_type,
                "filament_name": fil_name,
                "filament_colour": fil_colour,
                "density": round(density, 3),
                "infill_percent": round(infill_pct * 100.0, 1),
                "wall_loops": int(round(wall_loops)),
                "layer_height": lh,
                "enable_support": enable_support,
            }

        if "3D/3dmodel.model" not in names:
            raise core.WorkflowError(f"3MF missing 3D/3dmodel.model: {path.name}")

        import numpy as np
        from lxml import etree as ET
        from scipy import ndimage

        root = ET.fromstring(zf.read("3D/3dmodel.model"))
        unit_scale = UNIT_TO_MM.get(str(root.get("unit") or "millimeter").lower(), 1.0)
        objs = {o.get("id"): o for o in root.findall(".//m:resources/m:object", NS)}
        items = root.findall(".//m:build/m:item", NS)
        sub_cache: dict[str, tuple[float, dict[str, Any]]] = {}

        # Deduplicate repeated meshes by (source_entry, object_id, quantized_scale_and_rot)
        # Rotation around Z preserves slice geometry completely; we still pass exact
        # orientation when rotations differ to keep top/bottom shell exact.
        mesh_instances: list[tuple[tuple[str, str], Any, Any]] = []
        for it in items:
            oid = it.get("objectid")
            obj = objs.get(oid)
            if obj is None:
                continue
            tf = _parse_tf(it.get("transform"), np)
            m = obj.find("m:mesh", NS)
            if m is not None:
                mesh_instances.append((("3D/3dmodel.model", str(oid)), m, (tf, unit_scale)))
                continue
            for comp in obj.findall("m:components/m:component", NS):
                cp = comp.get(f"{{{NS_PROD}}}path", "").lstrip("/")
                coid = comp.get("objectid")
                ctf = tf @ _parse_tf(comp.get("transform"), np)
                if cp and cp in names:
                    if cp not in sub_cache:
                        sr = ET.fromstring(zf.read(cp))
                        s_scale = UNIT_TO_MM.get(str(sr.get("unit") or "millimeter").lower(), unit_scale)
                        sub_cache[cp] = (s_scale, {o.get("id"): o for o in sr.findall(".//m:resources/m:object", NS)})
                    s_scale, sobjs = sub_cache[cp]
                    so = sobjs.get(coid)
                    src_key = (cp, str(coid))
                else:
                    s_scale = unit_scale
                    so = objs.get(coid)
                    src_key = ("3D/3dmodel.model", str(coid))
                if so is not None:
                    sm = so.find("m:mesh", NS)
                    if sm is not None:
                        mesh_instances.append((src_key, sm, (ctf, s_scale)))

        parsed_mesh_cache: dict[tuple[str, str], tuple[Any, Any]] = {}
        eval_cache: dict[tuple[str, str, tuple[float, ...]], tuple[float, float, float]] = {}
        tot_solid = 0.0
        tot_shell = 0.0
        tot_core = 0.0

        for src_key, mesh_el, (tf, s_scale) in mesh_instances:
            if src_key not in parsed_mesh_cache:
                ve = mesh_el.findall("m:vertices/m:vertex", NS)
                te = mesh_el.findall("m:triangles/m:triangle", NS)
                verts = np.fromiter(
                    (float(v.get(a)) for v in ve for a in ("x", "y", "z")),
                    dtype=np.float64,
                    count=len(ve) * 3,
                ).reshape(-1, 3) * s_scale
                tris = np.fromiter(
                    (int(t.get(a)) for t in te for a in ("v1", "v2", "v3")),
                    dtype=np.int32,
                    count=len(te) * 3,
                ).reshape(-1, 3)
                parsed_mesh_cache[src_key] = (verts, tris)

            # Translation does not alter shell/core volume; rounded linear 3x3 matrix
            # lets identical translated copies reuse the exact same EDT result.
            rot_key = tuple(round(float(x), 4) for x in tf[:3, :3].ravel())
            full_key = (src_key[0], src_key[1], rot_key)
            if full_key not in eval_cache:
                base_verts, tris = parsed_mesh_cache[src_key]
                v_rot = base_verts @ tf[:3, :3].T
                eval_cache[full_key] = _estimate_mesh_shell_core(
                    v_rot, tris, wall_t, top_t, bot_t, lh, np, ndimage, pitch=0.5
                )
            v_s, v_sh, v_co = eval_cache[full_key]
            tot_solid += v_s
            tot_shell += v_sh
            tot_core += v_co

    est_vol = tot_shell + tot_core * infill_pct
    solid_g = (tot_solid / 1000.0) * density
    shell_g = (tot_shell / 1000.0) * density
    core_g = (tot_core / 1000.0) * density
    est_g = (est_vol / 1000.0) * density

    return {
        "method": "geometry_estimate",
        "grams": round(est_g, 1),
        "total_grams": round(est_g * multiplier, 1),
        "multiplier": multiplier,
        "optional": optional,
        "prediction_seconds": None,
        "solid_grams": round(solid_g, 1),
        "shell_grams": round(shell_g, 1),
        "core_grams": round(core_g, 1),
        "filament_type": fil_type,
        "filament_name": fil_name,
        "filament_colour": fil_colour,
        "density": round(density, 3),
        "infill_percent": round(infill_pct * 100.0, 1),
        "wall_loops": int(round(wall_loops)),
        "layer_height": lh,
        "enable_support": enable_support,
    }


def estimate_plate(path: Path, *, allow_compute: bool = True) -> dict[str, Any] | None:
    """Return cached (or freshly computed) filament estimate for a single .3mf plate."""
    path = Path(path)
    try:
        st = path.stat()
    except OSError:
        return None
    key = str(path.resolve())
    with _MEM_LOCK:
        entries = _load_cache_locked()
        cached = entries.get(key)
    if (
        isinstance(cached, dict)
        and cached.get("version") == ESTIMATOR_VERSION
        and cached.get("size") == int(st.st_size)
        and cached.get("mtime_ns") == int(st.st_mtime_ns)
        and isinstance(cached.get("data"), dict)
    ):
        return cached["data"]
    if not allow_compute:
        return None
    data = _compute_plate_estimate(path)
    _store_cache_entry(
        key,
        {
            "version": ESTIMATOR_VERSION,
            "size": int(st.st_size),
            "mtime_ns": int(st.st_mtime_ns),
            "data": data,
        },
    )
    return data


def _warm_paths_async(paths: list[Path]) -> None:
    pending: list[Path] = []
    with _MEM_LOCK:
        for p in paths:
            k = str(p.resolve())
            if k not in _WARMING_PATHS:
                _WARMING_PATHS.add(k)
                pending.append(p)
    if not pending:
        return

    def _worker() -> None:
        for p in pending:
            k = str(p.resolve())
            try:
                if p.is_file():
                    estimate_plate(p, allow_compute=True)
            except Exception:
                pass
            finally:
                with _MEM_LOCK:
                    _WARMING_PATHS.discard(k)

    threading.Thread(target=_worker, name="printlab-filament-warm", daemon=True).start()


def _read_plate_meta_fast(path: Path) -> dict[str, Any]:
    """Read lightweight filament colour/material metadata from project_settings.config (no EDT)."""
    try:
        st = path.stat()
    except OSError:
        return {}
    key = str(path.resolve())
    size = int(st.st_size)
    mtime_ns = int(st.st_mtime_ns)
    with _MEM_LOCK:
        cached = _FAST_META_CACHE.get(key)
        if cached and cached[0] == size and cached[1] == mtime_ns:
            return cached[2]

    fil_name = ""
    fil_type = ""
    fil_colour = None
    enable_support = False
    try:
        with zipfile.ZipFile(path, "r") as zf:
            if "Metadata/project_settings.config" in zf.namelist():
                loaded = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))
                if isinstance(loaded, dict):
                    fil_name = str(_first_scalar(loaded.get("filament_settings_id"), "") or "").strip()
                    fil_type = str(_first_scalar(loaded.get("filament_type"), "") or "").strip()
                    fil_colour = _norm_colour(
                        loaded.get("filament_colour") or loaded.get("default_filament_colour")
                    )
                    enable_support = str(_first_scalar(loaded.get("enable_support"), "0")) == "1"
    except (zipfile.BadZipFile, OSError, ValueError, UnicodeDecodeError):
        pass

    if not fil_type:
        upper_name = (fil_name + " " + path.name).upper()
        for cand in ("TPU", "PETG", "ABS", "ASA", "PLA"):
            if cand in upper_name:
                fil_type = cand
                break
        else:
            fil_type = "PETG"

    meta = {
        "filament_type": fil_type.upper(),
        "filament_name": fil_name,
        "filament_colour": fil_colour,
        "enable_support": enable_support,
    }
    with _MEM_LOCK:
        if len(_FAST_META_CACHE) > 256:
            _FAST_META_CACHE.clear()
        _FAST_META_CACHE[key] = (size, mtime_ns, meta)
    return meta


def project_filament_summary(project_dir: Path, *, allow_compute: bool = False) -> dict[str, Any] | None:
    """Aggregate estimated filament usage across ``Print/CrealityHi/*.3mf`` plates."""
    plate_dir = Path(project_dir) / "Print" / "CrealityHi"
    if not plate_dir.is_dir():
        return None
    plate_paths = sorted(plate_dir.glob("*.3mf"))
    if not plate_paths:
        return None

    missing: list[Path] = []
    plate_rows: list[dict[str, Any]] = []
    by_mat: dict[str, dict[str, Any]] = {}
    meta_by_mat: dict[str, dict[str, Any]] = {}
    methods: set[str] = set()
    required_grams = 0.0
    single_pass_grams = 0.0
    optional_grams = 0.0
    required_count = 0
    optional_count = 0
    has_multiplier = False
    has_support = False

    for path in plate_paths:
        rel = path.relative_to(project_dir).as_posix()
        mult_fallback = parse_plate_multiplier(path.name)
        opt_fallback = is_optional_plate(path.name)
        est = estimate_plate(path, allow_compute=allow_compute)
        if est is None:
            missing.append(path)
            fast = _read_plate_meta_fast(path)
            mt = str(fast.get("filament_type") or "PETG").upper()
            fc = fast.get("filament_colour")
            if opt_fallback:
                optional_count += 1
            else:
                required_count += 1
                if mult_fallback > 1:
                    has_multiplier = True
            if fast.get("enable_support"):
                has_support = True
            mb = meta_by_mat.setdefault(mt, {"type": mt, "colour": fc, "required_count": 0, "optional_count": 0})
            if not mb["colour"] and fc:
                mb["colour"] = fc
            if opt_fallback:
                mb["optional_count"] += 1
            else:
                mb["required_count"] += 1
            plate_rows.append(
                {
                    "name": path.name,
                    "relative_path": rel,
                    "grams": None,
                    "multiplier": mult_fallback,
                    "total_grams": None,
                    "optional": opt_fallback,
                    "filament_type": mt,
                    "filament_name": fast.get("filament_name") or "",
                    "filament_colour": fc,
                    "enable_support": bool(fast.get("enable_support")),
                    "method": "pending",
                }
            )
            continue
        g = float(est.get("grams") or 0.0)
        mult = int(est.get("multiplier") or 1)
        tot_g = float(est.get("total_grams") if est.get("total_grams") is not None else g * mult)
        opt = bool(est.get("optional"))
        mat_type = str(est.get("filament_type") or "PETG").upper()
        colour = est.get("filament_colour")
        methods.add(str(est.get("method") or "geometry_estimate"))
        if est.get("enable_support"):
            has_support = True
        if opt:
            optional_count += 1
            optional_grams += tot_g
        else:
            required_count += 1
            required_grams += tot_g
            single_pass_grams += g
            if mult > 1:
                has_multiplier = True

        bucket = by_mat.setdefault(
            mat_type,
            {"type": mat_type, "grams": 0.0, "optional_grams": 0.0, "colour": colour},
        )
        if not bucket["colour"] and colour:
            bucket["colour"] = colour
        if opt:
            bucket["optional_grams"] += tot_g
        else:
            bucket["grams"] += tot_g

        plate_rows.append(
            {
                "name": path.name,
                "relative_path": rel,
                "grams": round(g, 1),
                "multiplier": mult,
                "total_grams": round(tot_g, 1),
                "optional": opt,
                "filament_type": mat_type,
                "filament_name": est.get("filament_name") or "",
                "filament_colour": colour,
                "enable_support": bool(est.get("enable_support")),
                "method": est.get("method"),
            }
        )

    if missing and not allow_compute:
        _warm_paths_async(missing)

    if not by_mat:
        fast_primary = None
        if meta_by_mat:
            fast_primary = sorted(
                meta_by_mat.values(),
                key=lambda m: (-(m["required_count"]), -(m["optional_count"])),
            )[0]
        return {
            "plate_count": len(plate_paths),
            "required_plate_count": required_count,
            "optional_plate_count": optional_count,
            "estimated_grams": None,
            "optional_grams": 0.0,
            "total_with_optional_grams": None,
            "single_pass_grams": None,
            "has_multiplier": has_multiplier,
            "has_support": has_support,
            "has_optional": optional_count > 0,
            "method": "pending",
            "primary_type": fast_primary["type"] if fast_primary else None,
            "primary_colour": fast_primary["colour"] if fast_primary else None,
            "by_material": [],
            "plates": plate_rows,
            "complete": False,
        }

    materials = sorted(
        (
            {
                "type": m["type"],
                "grams": round(m["grams"], 1),
                "optional_grams": round(m["optional_grams"], 1),
                "colour": m["colour"],
            }
            for m in by_mat.values()
        ),
        key=lambda m: -(m["grams"] + m["optional_grams"]),
    )
    primary = materials[0] if materials else None
    method = "mixed" if len(methods) > 1 else next(iter(methods))
    return {
        "plate_count": len(plate_paths),
        "required_plate_count": required_count,
        "optional_plate_count": optional_count,
        "estimated_grams": round(required_grams, 1),
        "optional_grams": round(optional_grams, 1),
        "total_with_optional_grams": round(required_grams + optional_grams, 1),
        "single_pass_grams": round(single_pass_grams, 1),
        "has_multiplier": has_multiplier,
        "has_support": has_support,
        "has_optional": optional_count > 0,
        "method": method,
        "primary_type": primary["type"] if primary else None,
        "primary_colour": primary["colour"] if primary else None,
        "by_material": materials,
        "plates": plate_rows,
        "complete": not missing,
    }


def prewarm_all_projects() -> list[dict[str, Any]]:
    """Compute and cache estimates for all project .3mf plates under ``Project/``."""
    results: list[dict[str, Any]] = []
    project_root = core.ROOT / "Project"
    if not project_root.is_dir():
        return results
    for path in sorted(project_root.glob("P*-*/Print/CrealityHi/*.3mf")):
        est = estimate_plate(path, allow_compute=True)
        if est is not None:
            results.append({"project": path.parents[2].name, "plate": path.name, **est})
    return results
