"""High-accuracy print ETA and time-progress estimator for Creality Hi / Moonraker.

Root causes this module solves:
1. Raw ``virtual_sdcard.progress`` is G-code byte fraction, which under-reports
   slow first/bottom layers by 5-7x (producing wildly inflated 44h ETAs on a 7h print).
2. Creality Print 8.0 emits broken ``M73 P/R`` progress on multi-object plates
   (observed ``M73 P35 R286`` at 97.4% actual completion), so ``display_status.progress``
   must NOT be trusted over ``;TIME_ELAPSED:`` markers.
3. Creality Print 8.0 also emits a duplicate ``;TIME_ELAPSED:`` right after
   ``;TIME_FLUSH_CANDIDATE:`` that trails the true ``;LAYER_CHANGE`` marker by ~55s;
   we filter flush-candidate markers whenever a layer-change marker sits nearby.
4. Creality OS WebSocket ``printLeftTime`` is static (``slicer_total - printJobTime``)
   and ignores real Klipper kinematics pace (typically +1% to +10% slower than slicer
   estimate across 338 historical Creality Hi prints) as well as live ``M220`` speed_factor.

Strictly read-only: only HTTP GET (with ``Range:`` headers) against Moonraker/Fluidd.
"""
from __future__ import annotations

import bisect
import math
import re
import statistics
import threading
import time
import urllib.parse
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

from . import core

# Verified empirical medians from Creality Hi Moonraker history (n=85 recent prints >= 20 min)
DEFAULT_PACE_PRIORS: dict[str, float] = {
    'PLA': 1.045,
    'PETG': 1.036,
    'TPU': 1.012,
    'ABS': 1.040,
    'ASA': 1.040,
    'DEFAULT': 1.035,
}

PRIOR_WEIGHT_S = 1800.0          # Empirical Bayes shrinkage strength (30 min of slicer time)
HISTORY_TTL_S = 1800.0           # Refresh /server/history/list at most every 30 min
MIN_HISTORY_SAMPLES = 5          # Minimum samples before trusting empirical median
MIN_HISTORY_EST_S = 1200.0       # Exclude <20 min prints so START_PRINT overhead doesn't skew slope
MAX_KNOT_SPAN_BYTES = 1_500_000  # Avoid extra HTTP Range requests while bracket is <= 1.5 MB
HEAD_READ_BYTES = 65_536
TAIL_READ_BYTES = 65_536
BRACKET_WINDOWS = (262_144, 524_288, 1_048_576)
PACE_MIN = 0.50
PACE_MAX = 2.50
SPEED_FACTOR_MIN = 0.10
SPEED_FACTOR_MAX = 5.00
HTTP_TIMEOUT_S = 1.5
MAX_CHECKPOINTS = 24
CHECKPOINT_MIN_SPACING_S = 120.0
RECENT_WINDOW_MIN_S = 600.0

_TIME_ELAPSED_RE = re.compile(rb';TIME_ELAPSED:\s*([0-9]+(?:\.[0-9]+)?)')
_GCODE_TIME_RE = re.compile(rb';TIME:\s*([0-9]+(?:\.[0-9]+)?)')
_FILAMENT_MM_RE = re.compile(rb';\s*filament used \[mm\]\s*=\s*([^\r\n]+)')
_TOTAL_LAYERS_RE = re.compile(rb';\s*total (?:layer number|layers count)\s*[:=]\s*([0-9]+)', re.I)
_EST_NORMAL_RE = re.compile(
    rb';\s*estimated printing time \(normal mode\)\s*=\s*([^\r\n]+)', re.I
)
_EST_ANY_RE = re.compile(
    rb';\s*estimated printing time(?:\s*\([^)]*\))?\s*=\s*([^\r\n]+)', re.I
)
_DURATION_TOKEN_RE = re.compile(r'(\d+(?:\.\d+)?)\s*([dhms])', re.I)
_FN_DURATION_RE = re.compile(r'_(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?\.gcode$', re.I)
_MAT_RE = re.compile(r'(?<![A-Za-z0-9])(PETG|PLA|TPU|ABS|ASA|PA|PC)(?![A-Za-z0-9])', re.I)


def _clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def _is_finite_pos(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0


def parse_duration_text(text: str) -> float | None:
    """Parse slicer durations like '7h 21m 19s', '50m49s', '1d 2h 3m 4s'."""
    if not text:
        return None
    matches = _DURATION_TOKEN_RE.findall(text)
    if not matches:
        return None
    scale = {'d': 86400.0, 'h': 3600.0, 'm': 60.0, 's': 1.0}
    total = 0.0
    for raw_num, unit in matches:
        total += float(raw_num) * scale[unit.lower()]
    return total if total > 0 and math.isfinite(total) else None


def parse_filename_duration_s(filename: str) -> float | None:
    """Extract Creality Print's trailing '_7h21m19s.gcode' estimate in seconds."""
    if not filename:
        return None
    m = _FN_DURATION_RE.search(filename.strip())
    if not m or not any(m.groups()):
        return None
    days = int(m.group(1)) if m.group(1) else 0
    hours = int(m.group(2)) if m.group(2) else 0
    mins = int(m.group(3)) if m.group(3) else 0
    secs = int(m.group(4)) if m.group(4) else 0
    total = days * 86400.0 + hours * 3600.0 + mins * 60.0 + secs
    return total if total > 0 else None


def normalize_material(raw_material: str | None, filename: str = '') -> str:
    """Normalize material family ('PLA', 'PETG', 'TPU', 'ABS', 'ASA', or 'DEFAULT')."""
    for candidate in (raw_material or '', filename or ''):
        m = _MAT_RE.search(candidate.replace('_', ' '))
        if m:
            key = m.group(1).upper()
            if key in DEFAULT_PACE_PRIORS:
                return key
    return 'DEFAULT'


def parse_estimated_time_s(chunk: bytes) -> float | None:
    """Extract slicer total estimated time (seconds) from a G-code head/tail chunk."""
    m = _EST_NORMAL_RE.search(chunk)
    if m:
        val = parse_duration_text(m.group(1).decode('utf-8', 'replace'))
        if val:
            return val
    m = _EST_ANY_RE.search(chunk)
    if m:
        val = parse_duration_text(m.group(1).decode('utf-8', 'replace'))
        if val:
            return val
    m = _GCODE_TIME_RE.search(chunk)
    if m:
        try:
            val = float(m.group(1))
            if val > 0 and math.isfinite(val):
                return val
        except ValueError:
            pass
    return None


def parse_filament_total_mm(chunk: bytes) -> float | None:
    """Sum '; filament used [mm] = a, b, ...' from a G-code tail chunk."""
    m = _FILAMENT_MM_RE.search(chunk)
    if not m:
        return None
    raw = m.group(1).decode('utf-8', 'replace')
    total = 0.0
    found = False
    for part in raw.split(','):
        part = part.strip()
        if not part:
            continue
        try:
            v = float(part)
        except ValueError:
            return None
        if math.isfinite(v) and v >= 0:
            total += v
            found = True
    return total if found and total > 0 else None


def parse_total_layers(chunk: bytes) -> int | None:
    m = _TOTAL_LAYERS_RE.search(chunk)
    if not m:
        return None
    try:
        n = int(m.group(1))
        return n if n > 0 else None
    except ValueError:
        return None


def parse_time_elapsed_markers(chunk: bytes, base_offset: int = 0) -> list[tuple[int, float]]:
    """Parse (abs_byte_offset, time_elapsed_s) knots, filtering flush-candidate duplicates.

    Creality Print 8.0 writes ``;TIME_FLUSH_CANDIDATE:`` followed by a ``;TIME_ELAPSED:``
    that lags the true ``;LAYER_CHANGE`` / ``G92 E0`` ``;TIME_ELAPSED:`` by ~55 seconds.
    When both occur within 450 bytes, only the non-flush marker is kept.
    """
    raw: list[tuple[int, float, bool]] = []
    for m in _TIME_ELAPSED_RE.finditer(chunk):
        try:
            val = float(m.group(1))
        except ValueError:
            continue
        if not math.isfinite(val) or val < 0:
            continue
        abs_pos = base_offset + m.start()
        prefix = chunk[max(0, m.start() - 160):m.start()]
        flush_idx = prefix.rfind(b';TIME_FLUSH_CANDIDATE')
        layer_idx = prefix.rfind(b';LAYER_CHANGE')
        is_flush = flush_idx != -1 and flush_idx > layer_idx
        raw.append((abs_pos, val, is_flush))

    if not raw:
        return []

    non_flush_positions = [pos for pos, _, is_flush in raw if not is_flush]
    cleaned: list[tuple[int, float]] = []
    for pos, val, is_flush in raw:
        if is_flush and any(abs(pos - npos) <= 450 for npos in non_flush_positions):
            continue
        cleaned.append((pos, val))

    cleaned.sort(key=lambda item: item[0])
    return cleaned


def _safe_gcode_url(base_url: str, filename: str) -> str | None:
    if not base_url or not filename:
        return None
    norm = filename.replace('\\', '/').lstrip('/')
    parts = norm.split('/')
    if any(p in ('', '.', '..') for p in parts):
        return None
    encoded = '/'.join(urllib.parse.quote(p, safe='') for p in parts)
    return f'{base_url.rstrip("/")}/server/files/gcodes/{encoded}'


def _http_get_range(url: str, start: int, end: int, timeout: float = HTTP_TIMEOUT_S) -> bytes | None:
    if start < 0 or end < start:
        return None
    try:
        resp = httpx.get(
            url,
            headers={'Range': f'bytes={start}-{end}'},
            timeout=timeout,
            trust_env=False,
            follow_redirects=False,
        )
    except (httpx.HTTPError, OSError, ValueError):
        return None
    status = getattr(resp, 'status_code', None)
    if status not in (200, 206):
        return None
    content = getattr(resp, 'content', None)
    if not isinstance(content, (bytes, bytearray)) or not content:
        return None
    # Guard against servers ignoring Range and returning the whole huge file on 200
    expected = end - start + 1
    if status == 200 and start > 0 and len(content) > expected + 1024:
        return None
    return bytes(content[:expected + 1024]) if status == 200 and start == 0 else bytes(content)


def compute_priors_from_history(jobs: list[dict[str, Any]]) -> tuple[dict[str, float], dict[str, int]]:
    """Learn median actual/slicer pace ratios per material from Moonraker history jobs."""
    buckets: dict[str, list[float]] = {k: [] for k in DEFAULT_PACE_PRIORS}
    all_ratios: list[float] = []
    for job in jobs:
        if not isinstance(job, dict) or job.get('status') != 'completed':
            continue
        fn = str(job.get('filename') or '')
        meta = job.get('metadata') if isinstance(job.get('metadata'), dict) else {}
        est = meta.get('estimated_time') if _is_finite_pos(meta.get('estimated_time')) else parse_filename_duration_s(fn)
        pd = job.get('print_duration')
        if not (_is_finite_pos(est) and _is_finite_pos(pd)):
            continue
        est_f = float(est)
        pd_f = float(pd)
        if est_f < MIN_HISTORY_EST_S:
            continue
        ratio = pd_f / est_f
        # Drop paused/corrupted/restarted outliers
        if not (0.75 <= ratio <= 1.35):
            continue
        mat = normalize_material(str(meta.get('filament_type') or ''), fn)
        buckets.setdefault(mat, []).append(ratio)
        all_ratios.append(ratio)

    priors = dict(DEFAULT_PACE_PRIORS)
    counts: dict[str, int] = {'DEFAULT': len(all_ratios)}
    if len(all_ratios) >= MIN_HISTORY_SAMPLES:
        overall_med = statistics.median(all_ratios)
        priors['DEFAULT'] = round(_clamp(overall_med, 0.85, 1.25), 4)
    for mat, vals in buckets.items():
        if mat == 'DEFAULT':
            continue
        counts[mat] = len(vals)
        if len(vals) >= MIN_HISTORY_SAMPLES:
            priors[mat] = round(_clamp(statistics.median(vals), 0.85, 1.25), 4)
        else:
            priors[mat] = priors['DEFAULT']
    return priors, counts


def interpolate_slicer_elapsed(
    knots: list[tuple[int, float]],
    file_position: int,
    *,
    gcode_start_byte: int | None = None,
    gcode_end_byte: int | None = None,
    slicer_total_s: float | None = None,
) -> tuple[float | None, bool]:
    """Interpolate slicer elapsed seconds at ``file_position`` from sorted monotonic knots.

    Returns ``(elapsed_s, is_tight_bracket)`` where ``is_tight_bracket`` is True when
    the enclosing knot span is <= ``MAX_KNOT_SPAN_BYTES`` (no extra fetch needed).
    """
    if not knots:
        return None, False
    positions = [k[0] for k in knots]
    idx = bisect.bisect_right(positions, file_position)

    if idx == 0:
        b0, t0 = knots[0]
        if gcode_start_byte is not None and file_position < gcode_start_byte:
            return 0.0, True
        return max(0.0, t0), (b0 - file_position) <= MAX_KNOT_SPAN_BYTES

    if idx >= len(knots):
        b_last, t_last = knots[-1]
        if gcode_end_byte is not None and file_position >= gcode_end_byte and slicer_total_s is not None:
            return float(slicer_total_s), True
        if slicer_total_s is not None and gcode_end_byte is not None and gcode_end_byte > b_last:
            frac = _clamp((file_position - b_last) / (gcode_end_byte - b_last), 0.0, 1.0)
            return t_last + frac * max(0.0, slicer_total_s - t_last), (gcode_end_byte - b_last) <= MAX_KNOT_SPAN_BYTES
        return float(t_last), False

    b0, t0 = knots[idx - 1]
    b1, t1 = knots[idx]
    span = b1 - b0
    if span <= 0:
        return float(t0), True
    frac = _clamp((file_position - b0) / span, 0.0, 1.0)
    # Linear interpolation within a single enclosing layer bracket
    est = t0 + frac * max(0.0, t1 - t0)
    if slicer_total_s is not None:
        est = min(est, float(slicer_total_s))
    return est, span <= MAX_KNOT_SPAN_BYTES


def compute_pace_factor(
    *,
    prior: float,
    slicer_elapsed_s: float | None,
    base_elapsed_s: float | None,
    recent_delta_s: float | None = None,
    recent_delta_base_s: float | None = None,
    prior_weight_s: float = PRIOR_WEIGHT_S,
) -> tuple[float, float | None, float]:
    """Empirical Bayes blend of historical pace prior and live speed-normalized pace.

    Returns ``(pace_factor, live_pace_or_none, live_weight)``.
    """
    prior = _clamp(prior, PACE_MIN, PACE_MAX)
    if not (_is_finite_pos(slicer_elapsed_s) and _is_finite_pos(base_elapsed_s)):
        return prior, None, 0.0
    s_now = float(slicer_elapsed_s)
    t_base = float(base_elapsed_s)
    if s_now < 120.0 or t_base < 60.0:
        return prior, None, 0.0

    alpha_cum = _clamp(t_base / s_now, PACE_MIN, PACE_MAX)
    alpha_live = alpha_cum
    if (
        _is_finite_pos(recent_delta_s)
        and _is_finite_pos(recent_delta_base_s)
        and float(recent_delta_s) >= RECENT_WINDOW_MIN_S
    ):
        alpha_recent = _clamp(float(recent_delta_base_s) / float(recent_delta_s), PACE_MIN, PACE_MAX)
        alpha_live = 0.65 * alpha_cum + 0.35 * alpha_recent

    weight = s_now / (s_now + max(1.0, prior_weight_s))
    est = (1.0 - weight) * prior + weight * alpha_live
    return _clamp(est, PACE_MIN, PACE_MAX), round(alpha_live, 4), round(weight, 3)


def compute_eta_from_state(
    *,
    state: str,
    slicer_total_s: float | None,
    slicer_elapsed_s: float | None,
    slicer_elapsed_source: str | None,
    print_duration_s: float | None,
    file_progress_pct: float | None,
    filament_used_mm: float | None,
    filament_total_mm: float | None,
    ws_print_left_s: float | None,
    speed_factor: float,
    pace_prior: float,
    history_samples: int,
    base_elapsed_s: float | None = None,
    recent_delta_s: float | None = None,
    recent_delta_base_s: float | None = None,
    in_startup: bool = False,
    in_end_print: bool = False,
) -> tuple[float | None, float | None, dict[str, Any]]:
    """Pure ETA computation returning ``(remaining_min, time_progress_pct, eta_meta)``."""
    sf = _clamp(speed_factor if _is_finite_pos(speed_factor) else 1.0, SPEED_FACTOR_MIN, SPEED_FACTOR_MAX)
    pd = float(print_duration_s) if _is_finite_pos(print_duration_s) else None
    t_base = float(base_elapsed_s) if _is_finite_pos(base_elapsed_s) else pd
    elapsed_min = round(pd / 60.0, 1) if pd is not None else None
    file_pct = round(_clamp(float(file_progress_pct), 0.0, 100.0), 2) if (
        isinstance(file_progress_pct, (int, float)) and not isinstance(file_progress_pct, bool) and math.isfinite(file_progress_pct)
    ) else None

    if state != 'RUNNING':
        meta = {
            'source': slicer_elapsed_source or 'unavailable',
            'elapsed_min': elapsed_min,
            'slicer_total_min': round(float(slicer_total_s) / 60.0, 1) if _is_finite_pos(slicer_total_s) else None,
            'speed_factor': round(sf, 3),
            'pace_prior': round(pace_prior, 4),
            'history_samples': int(history_samples),
            'file_progress_pct': file_pct,
        }
        return None, None, meta

    # 1) Gold: G-code ;TIME_ELAPSED: bracketed by file_position
    if slicer_elapsed_source == 'gcode_time_elapsed' and _is_finite_pos(slicer_total_s):
        total_s = float(slicer_total_s)
        if in_startup:
            rem_s = (total_s * pace_prior) / sf
            est_total_s = (pd or 0.0) + rem_s
            return round(rem_s / 60.0, 1), 0.0, {
                'source': 'gcode_startup',
                'elapsed_min': elapsed_min,
                'slicer_total_min': round(total_s / 60.0, 1),
                'slicer_elapsed_min': 0.0,
                'slicer_remaining_min': round(total_s / 60.0, 1),
                'estimated_total_min': round(est_total_s / 60.0, 1),
                'pace_factor': round(pace_prior, 4),
                'pace_prior': round(pace_prior, 4),
                'pace_live': None,
                'pace_weight': 0.0,
                'speed_factor': round(sf, 3),
                'confidence': 'medium',
                'file_progress_pct': file_pct,
                'time_progress_pct': 0.0,
                'history_samples': int(history_samples),
            }
        if in_end_print:
            return 0.2, 99.9, {
                'source': 'gcode_end',
                'elapsed_min': elapsed_min,
                'slicer_total_min': round(total_s / 60.0, 1),
                'slicer_elapsed_min': round(total_s / 60.0, 1),
                'slicer_remaining_min': 0.0,
                'estimated_total_min': elapsed_min,
                'pace_factor': round(pace_prior, 4),
                'pace_prior': round(pace_prior, 4),
                'pace_live': None,
                'pace_weight': 1.0,
                'speed_factor': round(sf, 3),
                'confidence': 'high',
                'file_progress_pct': file_pct,
                'time_progress_pct': 99.9,
                'history_samples': int(history_samples),
            }
        if slicer_elapsed_s is not None and slicer_elapsed_s >= 0:
            s_now = _clamp(float(slicer_elapsed_s), 0.0, total_s)
            pace, pace_live, weight = compute_pace_factor(
                prior=pace_prior,
                slicer_elapsed_s=s_now,
                base_elapsed_s=t_base,
                recent_delta_s=recent_delta_s,
                recent_delta_base_s=recent_delta_base_s,
            )
            s_rem = max(0.0, total_s - s_now)
            rem_s = (s_rem * pace) / sf
            est_total_s = (pd or 0.0) + rem_s
            time_pct = round(_clamp((s_now / total_s) * 100.0, 0.0, 99.9), 1)
            conf = 'high' if s_now >= 600.0 else 'medium'
            return round(rem_s / 60.0, 1), time_pct, {
                'source': 'gcode_time_elapsed',
                'elapsed_min': elapsed_min,
                'slicer_total_min': round(total_s / 60.0, 1),
                'slicer_elapsed_min': round(s_now / 60.0, 1),
                'slicer_remaining_min': round(s_rem / 60.0, 1),
                'estimated_total_min': round(est_total_s / 60.0, 1),
                'pace_factor': round(pace, 4),
                'pace_prior': round(pace_prior, 4),
                'pace_live': pace_live,
                'pace_weight': weight,
                'speed_factor': round(sf, 3),
                'confidence': conf,
                'file_progress_pct': file_pct,
                'time_progress_pct': time_pct,
                'history_samples': int(history_samples),
            }

    # 2) Silver: filament extrusion fraction * slicer total (far better than byte fraction)
    if (
        _is_finite_pos(slicer_total_s)
        and _is_finite_pos(filament_total_mm)
        and isinstance(filament_used_mm, (int, float))
        and not isinstance(filament_used_mm, bool)
        and math.isfinite(filament_used_mm)
        and filament_used_mm >= 0
    ):
        total_s = float(slicer_total_s)
        f_frac = _clamp(float(filament_used_mm) / float(filament_total_mm), 0.0, 0.999)
        s_now = f_frac * total_s
        pace, pace_live, weight = compute_pace_factor(
            prior=pace_prior,
            slicer_elapsed_s=s_now,
            base_elapsed_s=t_base,
        )
        s_rem = max(0.0, total_s - s_now)
        rem_s = (s_rem * pace) / sf
        est_total_s = (pd or 0.0) + rem_s
        time_pct = round(_clamp(f_frac * 100.0, 0.0, 99.9), 1)
        return round(rem_s / 60.0, 1), time_pct, {
            'source': 'filament_progress',
            'elapsed_min': elapsed_min,
            'slicer_total_min': round(total_s / 60.0, 1),
            'slicer_elapsed_min': round(s_now / 60.0, 1),
            'slicer_remaining_min': round(s_rem / 60.0, 1),
            'estimated_total_min': round(est_total_s / 60.0, 1),
            'pace_factor': round(pace, 4),
            'pace_prior': round(pace_prior, 4),
            'pace_live': pace_live,
            'pace_weight': weight,
            'speed_factor': round(sf, 3),
            'confidence': 'medium',
            'file_progress_pct': file_pct,
            'time_progress_pct': time_pct,
            'history_samples': int(history_samples),
        }

    # 3) Bronze: slicer total calibrated with historical prior - print_duration
    if _is_finite_pos(slicer_total_s) and pd is not None:
        total_s = float(slicer_total_s)
        est_total_s = total_s * pace_prior
        base_elapsed = t_base if t_base is not None else pd
        rem_base_s = max(0.0, est_total_s - base_elapsed)
        rem_s = rem_base_s / sf
        time_pct = round(_clamp((base_elapsed / est_total_s) * 100.0, 0.0, 99.9), 1) if est_total_s > 0 else None
        return round(rem_s / 60.0, 1), time_pct, {
            'source': 'slicer_remaining',
            'elapsed_min': elapsed_min,
            'slicer_total_min': round(total_s / 60.0, 1),
            'slicer_elapsed_min': round(min(total_s, base_elapsed / pace_prior) / 60.0, 1),
            'slicer_remaining_min': round(max(0.0, total_s - base_elapsed / pace_prior) / 60.0, 1),
            'estimated_total_min': round((pd + rem_s) / 60.0, 1),
            'pace_factor': round(pace_prior, 4),
            'pace_prior': round(pace_prior, 4),
            'pace_live': None,
            'pace_weight': 0.0,
            'speed_factor': round(sf, 3),
            'confidence': 'medium' if est_total_s >= base_elapsed else 'low',
            'file_progress_pct': file_pct,
            'time_progress_pct': time_pct,
            'history_samples': int(history_samples),
        }

    # 4) Raw Creality WS printLeftTime (scaled by speed_factor)
    if _is_finite_pos(ws_print_left_s):
        rem_s = float(ws_print_left_s) / sf
        return round(rem_s / 60.0, 1), None, {
            'source': 'ws_print_left_time',
            'elapsed_min': elapsed_min,
            'slicer_total_min': None,
            'estimated_total_min': round(((pd or 0.0) + rem_s) / 60.0, 1),
            'pace_factor': 1.0,
            'pace_prior': round(pace_prior, 4),
            'pace_live': None,
            'pace_weight': 0.0,
            'speed_factor': round(sf, 3),
            'confidence': 'low',
            'file_progress_pct': file_pct,
            'time_progress_pct': None,
            'history_samples': int(history_samples),
        }

    # 5) Last resort: damped byte progress ONLY after 2% & 120s (never emit 44h on Layer 1!)
    if pd is not None and pd >= 120.0 and file_pct is not None and 2.0 <= file_pct < 100.0:
        rem_s = pd / (file_pct / 100.0) - pd
        return round(rem_s / 60.0, 1), None, {
            'source': 'byte_progress_fallback',
            'elapsed_min': elapsed_min,
            'slicer_total_min': None,
            'estimated_total_min': round((pd + rem_s) / 60.0, 1),
            'pace_factor': 1.0,
            'pace_prior': round(pace_prior, 4),
            'pace_live': None,
            'pace_weight': 0.0,
            'speed_factor': round(sf, 3),
            'confidence': 'low',
            'file_progress_pct': file_pct,
            'time_progress_pct': None,
            'history_samples': int(history_samples),
        }

    return None, None, {
        'source': 'unavailable',
        'elapsed_min': elapsed_min,
        'file_progress_pct': file_pct,
        'speed_factor': round(sf, 3),
        'pace_prior': round(pace_prior, 4),
        'history_samples': int(history_samples),
    }


@dataclass
class _JobCache:
    key: tuple[Any, ...]
    url: str | None
    file_size: int
    gcode_start_byte: int | None = None
    gcode_end_byte: int | None = None
    slicer_total_s: float | None = None
    filament_total_mm: float | None = None
    total_layers: int | None = None
    head_tail_loaded: bool = False
    knots: list[tuple[int, float]] = field(default_factory=list)
    scanned_ranges: list[tuple[int, int]] = field(default_factory=list)
    last_pd_s: float | None = None
    last_sf: float = 1.0
    base_elapsed_s: float | None = None
    checkpoints: list[tuple[float, float]] = field(default_factory=list)  # (slicer_elapsed_s, base_elapsed_s)

    def mark_scanned(self, lo: int, hi: int) -> None:
        if hi < lo:
            return
        ranges = sorted(self.scanned_ranges + [(lo, hi)])
        merged: list[tuple[int, int]] = []
        for a, b in ranges:
            if merged and a <= merged[-1][1] + 1:
                merged[-1] = (merged[-1][0], max(merged[-1][1], b))
            else:
                merged.append((a, b))
        self.scanned_ranges = merged[-64:]

    def is_covered(self, lo: int, hi: int) -> bool:
        if hi < lo:
            return True
        return any(a <= lo and hi <= b for a, b in self.scanned_ranges)

    def merge_knots(self, new_knots: list[tuple[int, float]]) -> None:
        if not new_knots:
            return
        by_pos = {p: t for p, t in self.knots}
        for p, t in new_knots:
            if self.slicer_total_s is not None and t > self.slicer_total_s + 120.0:
                continue
            by_pos[p] = t
        # Enforce strictly non-decreasing time across sorted byte positions
        merged: list[tuple[int, float]] = []
        max_t = -1.0
        for p in sorted(by_pos):
            t = by_pos[p]
            if t + 0.01 < max_t:
                continue
            if t > max_t:
                max_t = t
            merged.append((p, t))
        # Cap memory to 512 knots while keeping endpoints
        if len(merged) > 512:
            step = max(2, len(merged) // 256)
            merged = [merged[0]] + merged[1:-1:step] + [merged[-1]]
        self.knots = merged

    def record_sample(self, pd_s: float | None, sf: float, slicer_elapsed_s: float | None) -> tuple[float | None, float | None]:
        if pd_s is None:
            return None, None
        # Detect print restart / duration reset
        if self.last_pd_s is not None and pd_s + 10.0 < self.last_pd_s:
            self.base_elapsed_s = pd_s
            self.checkpoints.clear()
        elif self.base_elapsed_s is None or self.last_pd_s is None:
            self.base_elapsed_s = pd_s
        else:
            dpd = pd_s - self.last_pd_s
            if 0.0 <= dpd <= 300.0:
                avg_sf = 0.5 * (self.last_sf + sf)
                self.base_elapsed_s += dpd * avg_sf
            elif dpd > 300.0:
                # Long gap (e.g. PrintLab closed & reopened); avoid corrupting speed history
                self.base_elapsed_s += dpd * sf
        self.last_pd_s = pd_s
        self.last_sf = sf

        if slicer_elapsed_s is not None and slicer_elapsed_s > 0 and self.base_elapsed_s is not None:
            if not self.checkpoints or (slicer_elapsed_s - self.checkpoints[-1][0]) >= CHECKPOINT_MIN_SPACING_S:
                self.checkpoints.append((slicer_elapsed_s, self.base_elapsed_s))
                if len(self.checkpoints) > MAX_CHECKPOINTS:
                    self.checkpoints.pop(0)
            # Find oldest checkpoint at least RECENT_WINDOW_MIN_S ago (prefer ~600-1800s window)
            chosen = None
            for s_cp, b_cp in reversed(self.checkpoints):
                ds = slicer_elapsed_s - s_cp
                if ds >= RECENT_WINDOW_MIN_S:
                    chosen = (s_cp, b_cp)
                    if ds >= 1200.0:
                        break
            if chosen is not None:
                ds = slicer_elapsed_s - chosen[0]
                db = self.base_elapsed_s - chosen[1]
                if ds > 0 and db > 0:
                    return ds, db
        return None, None


class _HistoryPriorStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._mem: dict[str, tuple[float, dict[str, float], dict[str, int]]] = {}

    def _cache_file(self) -> Path:
        return core.ROOT / 'Runtime/cache/creality-eta-history.json'

    def get(self, base_url: str | None) -> tuple[dict[str, float], dict[str, int]]:
        if not base_url:
            return dict(DEFAULT_PACE_PRIORS), {'DEFAULT': 0}
        now = time.time()
        with self._lock:
            cached = self._mem.get(base_url)
            if cached and (now - cached[0]) < HISTORY_TTL_S:
                return dict(cached[1]), dict(cached[2])

        # Try disk cache before hitting network
        disk_key = base_url.rstrip('/')
        try:
            disk = core.read_json(self._cache_file(), {})
            entry = (disk.get('hosts') or {}).get(disk_key) if isinstance(disk, dict) else None
            if (
                isinstance(entry, dict)
                and _is_finite_pos(entry.get('updated_at'))
                and (now - float(entry['updated_at'])) < HISTORY_TTL_S
                and isinstance(entry.get('priors'), dict)
            ):
                priors = {k: float(v) for k, v in entry['priors'].items() if _is_finite_pos(v)}
                counts = {k: int(v) for k, v in (entry.get('counts') or {}).items() if isinstance(v, (int, float))}
                for k, dv in DEFAULT_PACE_PRIORS.items():
                    priors.setdefault(k, dv)
                with self._lock:
                    self._mem[base_url] = (float(entry['updated_at']), priors, counts)
                return dict(priors), dict(counts)
        except Exception:
            pass

        # Refresh read-only from Moonraker /server/history/list
        priors = dict(DEFAULT_PACE_PRIORS)
        counts: dict[str, int] = {'DEFAULT': 0}
        try:
            resp = httpx.get(
                f'{disk_key}/server/history/list?limit=200',
                timeout=HTTP_TIMEOUT_S,
                trust_env=False,
                follow_redirects=False,
            )
            if getattr(resp, 'status_code', None) == 200:
                payload = resp.json()
                jobs = ((payload.get('result') or {}).get('jobs') or []) if isinstance(payload, dict) else []
                if isinstance(jobs, list) and jobs:
                    priors, counts = compute_priors_from_history(jobs)
                    try:
                        with core.lock('eta_history_cache'):
                            disk = core.read_json(self._cache_file(), {})
                            if not isinstance(disk, dict):
                                disk = {}
                            hosts = disk.get('hosts') if isinstance(disk.get('hosts'), dict) else {}
                            hosts[disk_key] = {
                                'updated_at': now,
                                'priors': priors,
                                'counts': counts,
                            }
                            core.write_json(self._cache_file(), {'schema_version': 1, 'hosts': hosts})
                    except Exception:
                        pass
        except (httpx.HTTPError, OSError, ValueError, TypeError):
            # Back off slightly on unreachable history endpoint (use stale memory if present)
            with self._lock:
                if base_url in self._mem:
                    return dict(self._mem[base_url][1]), dict(self._mem[base_url][2])
                self._mem[base_url] = (now - HISTORY_TTL_S + 300.0, priors, counts)
            return dict(priors), dict(counts)

        with self._lock:
            self._mem[base_url] = (now, priors, counts)
        return dict(priors), dict(counts)


class PrintEtaTracker:
    """Thread-safe per-job cache combining G-code TIME_ELAPSED knots and history priors."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._job: _JobCache | None = None
        self._history = _HistoryPriorStore()

    def reset(self) -> None:
        with self._lock:
            self._job = None

    def _get_or_init_job(
        self,
        *,
        base_url: str | None,
        filename: str,
        file_size: int,
        modified: Any,
        start_time: Any,
        gcode_start_byte: int | None,
        gcode_end_byte: int | None,
    ) -> _JobCache:
        key = (base_url or '', filename, file_size, modified, start_time)
        with self._lock:
            if self._job is not None and self._job.key == key:
                if self._job.gcode_start_byte is None and gcode_start_byte is not None:
                    self._job.gcode_start_byte = gcode_start_byte
                if self._job.gcode_end_byte is None and gcode_end_byte is not None:
                    self._job.gcode_end_byte = gcode_end_byte
                return self._job
            url = _safe_gcode_url(base_url, filename) if base_url and file_size > 0 else None
            job = _JobCache(
                key=key,
                url=url,
                file_size=file_size,
                gcode_start_byte=gcode_start_byte,
                gcode_end_byte=gcode_end_byte,
            )
            self._job = job
            return job

    def _load_head_tail(self, job: _JobCache) -> None:
        if job.head_tail_loaded or not job.url or job.file_size <= 0:
            return
        job.head_tail_loaded = True
        head_end = min(job.file_size - 1, HEAD_READ_BYTES - 1)
        head = _http_get_range(job.url, 0, head_end)
        tail = None
        tail_start = max(0, job.file_size - TAIL_READ_BYTES)
        if tail_start > 0:
            tail = _http_get_range(job.url, tail_start, job.file_size - 1)
        else:
            tail = head

        if head:
            job.mark_scanned(0, min(job.file_size - 1, len(head) - 1))
            if job.total_layers is None:
                job.total_layers = parse_total_layers(head)
            head_est = parse_estimated_time_s(head)
            if head_est is not None and job.slicer_total_s is None:
                job.slicer_total_s = head_est
            head_knots = parse_time_elapsed_markers(head, 0)
            if head_knots:
                if job.gcode_start_byte is None:
                    job.gcode_start_byte = head_knots[0][0]
                job.merge_knots(head_knots)

        if tail:
            job.mark_scanned(tail_start, min(job.file_size - 1, tail_start + len(tail) - 1))
            if job.total_layers is None:
                job.total_layers = parse_total_layers(tail)
            tail_est = parse_estimated_time_s(tail)
            tail_knots = parse_time_elapsed_markers(tail, tail_start)
            tail_max_te = tail_knots[-1][1] if tail_knots else None
            if tail_est is not None:
                job.slicer_total_s = tail_est
            elif tail_max_te is not None:
                job.slicer_total_s = tail_max_te
            elif job.slicer_total_s is None:
                job.slicer_total_s = parse_estimated_time_s(tail)
            if tail_knots:
                if job.gcode_end_byte is None:
                    job.gcode_end_byte = tail_knots[-1][0]
                job.merge_knots(tail_knots)
            fil_mm = parse_filament_total_mm(tail)
            if fil_mm is not None:
                job.filament_total_mm = fil_mm

    def _ensure_bracket(self, job: _JobCache, file_position: int) -> None:
        if not job.url or job.file_size <= 0:
            return
        if job.gcode_start_byte is not None and file_position < job.gcode_start_byte:
            return
        if job.gcode_end_byte is not None and file_position >= job.gcode_end_byte:
            return

        def _sides_status() -> tuple[bool, bool]:
            positions = [k[0] for k in job.knots]
            idx = bisect.bisect_right(positions, file_position)
            prev_ok = idx > 0 and job.is_covered(job.knots[idx - 1][0], file_position)
            next_ok = idx < len(job.knots) and job.is_covered(file_position, job.knots[idx][0])
            return prev_ok, next_ok

        prev_ok, next_ok = _sides_status()
        if prev_ok and next_ok:
            return

        for win in BRACKET_WINDOWS:
            prev_ok, next_ok = _sides_status()
            if prev_ok and next_ok:
                return
            fetched_any = False

            if not prev_ok:
                lo = max(0, file_position - win)
                hi = max(lo, file_position - 1)
                chunk = _http_get_range(job.url, lo, hi)
                if chunk:
                    job.mark_scanned(lo, min(hi, lo + len(chunk) - 1))
                    ks = parse_time_elapsed_markers(chunk, lo)
                    if ks:
                        job.merge_knots(ks)
                    fetched_any = True

            if not next_ok:
                lo = max(0, file_position)
                hi = min(job.file_size - 1, file_position + win)
                chunk = _http_get_range(job.url, lo, hi)
                if chunk:
                    job.mark_scanned(lo, min(hi, lo + len(chunk) - 1))
                    ks = parse_time_elapsed_markers(chunk, lo)
                    if ks:
                        job.merge_knots(ks)
                    fetched_any = True

            if not fetched_any:
                return

    def estimate(
        self,
        *,
        base_url: str | None,
        state: str,
        filename: str,
        moonraker_data: dict[str, Any] | None,
        ws_print_left_s: float | None = None,
        ws_print_job_s: float | None = None,
        filament_type: str | None = None,
        allow_network: bool = True,
    ) -> tuple[float | None, float | None, dict[str, Any]]:
        """Estimate remaining print minutes and time-based progress percentage."""
        mr = moonraker_data if isinstance(moonraker_data, dict) else {}
        ps = mr.get('print_stats') if isinstance(mr.get('print_stats'), dict) else {}
        vsd = mr.get('virtual_sdcard') if isinstance(mr.get('virtual_sdcard'), dict) else {}
        gm = mr.get('gcode_move') if isinstance(mr.get('gcode_move'), dict) else {}
        cpd = vsd.get('cur_print_data') if isinstance(vsd.get('cur_print_data'), dict) else {}
        meta = cpd.get('metadata') if isinstance(cpd.get('metadata'), dict) else {}

        raw_pd = ps.get('print_duration')
        print_duration_s = float(raw_pd) if _is_finite_pos(raw_pd) else (
            float(ws_print_job_s) if _is_finite_pos(ws_print_job_s) else None
        )
        raw_prog = vsd.get('progress')
        file_progress_pct = float(raw_prog) * 100.0 if (
            isinstance(raw_prog, (int, float)) and not isinstance(raw_prog, bool) and math.isfinite(raw_prog)
        ) else None
        raw_sf = gm.get('speed_factor')
        speed_factor = float(raw_sf) if _is_finite_pos(raw_sf) else 1.0
        raw_fil = ps.get('filament_used')
        filament_used_mm = float(raw_fil) if (
            isinstance(raw_fil, (int, float)) and not isinstance(raw_fil, bool) and math.isfinite(raw_fil)
        ) else None

        file_size = int(vsd.get('file_size') or meta.get('size') or 0)
        file_pos_raw = vsd.get('file_position')
        file_pos = int(file_pos_raw) if isinstance(file_pos_raw, (int, float)) and not isinstance(file_pos_raw, bool) and file_pos_raw >= 0 else None
        gcode_start_byte = int(meta['gcode_start_byte']) if _is_finite_pos(meta.get('gcode_start_byte')) else None
        gcode_end_byte = int(meta['gcode_end_byte']) if _is_finite_pos(meta.get('gcode_end_byte')) else None

        mat = normalize_material(filament_type or str(meta.get('filament_type') or ''), filename)
        if allow_network and base_url:
            priors, counts = self._history.get(base_url)
        else:
            priors, counts = dict(DEFAULT_PACE_PRIORS), {'DEFAULT': 0}
        pace_prior = priors.get(mat, priors.get('DEFAULT', DEFAULT_PACE_PRIORS['DEFAULT']))
        history_samples = counts.get(mat, counts.get('DEFAULT', 0))

        job = self._get_or_init_job(
            base_url=base_url,
            filename=filename,
            file_size=file_size,
            modified=meta.get('modified'),
            start_time=cpd.get('start_time'),
            gcode_start_byte=gcode_start_byte,
            gcode_end_byte=gcode_end_byte,
        )

        # Fetch head/tail once per job + tight bracket around current file_position
        if state == 'RUNNING' and allow_network and filename and file_size > 0 and base_url:
            self._load_head_tail(job)
            if file_pos is not None and job.knots:
                self._ensure_bracket(job, file_pos)

        # Resolve best slicer total seconds across all authoritative sources
        slicer_total_s = job.slicer_total_s
        if not _is_finite_pos(slicer_total_s) and _is_finite_pos(meta.get('estimated_time')):
            slicer_total_s = float(meta['estimated_time'])
        if not _is_finite_pos(slicer_total_s):
            slicer_total_s = parse_filename_duration_s(filename)
        if not _is_finite_pos(slicer_total_s) and _is_finite_pos(ws_print_left_s) and _is_finite_pos(ws_print_job_s):
            slicer_total_s = float(ws_print_left_s) + float(ws_print_job_s)

        filament_total_mm = job.filament_total_mm
        if not _is_finite_pos(filament_total_mm) and _is_finite_pos(meta.get('filament_total')):
            filament_total_mm = float(meta['filament_total'])

        slicer_elapsed_s: float | None = None
        slicer_elapsed_source: str | None = None
        in_startup = False
        in_end_print = False
        if state == 'RUNNING' and file_pos is not None and job.knots and _is_finite_pos(slicer_total_s):
            if job.gcode_start_byte is not None and file_pos < job.gcode_start_byte:
                in_startup = True
                slicer_elapsed_s = 0.0
                slicer_elapsed_source = 'gcode_time_elapsed'
            elif job.gcode_end_byte is not None and file_pos >= job.gcode_end_byte:
                in_end_print = True
                slicer_elapsed_s = float(slicer_total_s)
                slicer_elapsed_source = 'gcode_time_elapsed'
            else:
                interp, _ = interpolate_slicer_elapsed(
                    job.knots,
                    file_pos,
                    gcode_start_byte=job.gcode_start_byte,
                    gcode_end_byte=job.gcode_end_byte,
                    slicer_total_s=slicer_total_s,
                )
                if interp is not None:
                    slicer_elapsed_s = interp
                    slicer_elapsed_source = 'gcode_time_elapsed'

        recent_ds, recent_db = job.record_sample(
            print_duration_s if state == 'RUNNING' else None,
            speed_factor,
            slicer_elapsed_s if not in_startup else None,
        )

        rem_min, time_pct, eta_meta = compute_eta_from_state(
            state=state,
            slicer_total_s=slicer_total_s,
            slicer_elapsed_s=slicer_elapsed_s,
            slicer_elapsed_source=slicer_elapsed_source,
            print_duration_s=print_duration_s,
            file_progress_pct=file_progress_pct,
            filament_used_mm=filament_used_mm,
            filament_total_mm=filament_total_mm,
            ws_print_left_s=ws_print_left_s,
            speed_factor=speed_factor,
            pace_prior=pace_prior,
            history_samples=history_samples,
            base_elapsed_s=job.base_elapsed_s,
            recent_delta_s=recent_ds,
            recent_delta_base_s=recent_db,
            in_startup=in_startup,
            in_end_print=in_end_print,
        )
        eta_meta['material'] = mat
        return rem_min, time_pct, eta_meta


_DEFAULT_TRACKER = PrintEtaTracker()


def get_default_tracker() -> PrintEtaTracker:
    return _DEFAULT_TRACKER
