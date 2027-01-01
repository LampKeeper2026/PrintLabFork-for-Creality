"""Read-only union of device archives and individual print runs.

No project creation, device commands, inventory deduction or inferred acceptance.
Only an allowlist of fields survives into the local cache and browser.
"""
from __future__ import annotations

import base64
import datetime as dt
import hashlib
import io
import math
import os
import tempfile
import threading
import re
import time
import zipfile
from urllib.parse import quote

import httpx

from . import bambuddy, core

PAGE_SIZE = 100
MAX_PAGES = 100
CREALITY_PAGE_SIZE = 100
CREALITY_MAX_PAGES = 50
CREALITY_HEADER_RANGE_BYTES = 98304
CREALITY_HEADER_MAX_BYTES = 131072
CREALITY_MAX_HEADER_FETCHES_PER_SYNC = 12
CREALITY_HEADER_RETRY_COOLDOWN_S = 3600
_HISTORY_SYNC_LOCK = threading.Lock()
_MATERIAL_DENSITIES = {
    'PLA': 1.24,
    'PETG': 1.27,
    'TPU': 1.21,
    'ABS': 1.04,
    'ASA': 1.07,
    'PC': 1.20,
    'PA': 1.14,
    'NYLON': 1.14,
    'PVA': 1.23,
    'HIPS': 1.04,
}
_CREALITY_THUMB_RE = re.compile(
    r';\s*thumbnail\s+begin\s+(\d+)x(\d+)\s+(\d+)\s*\r?\n(.*?);\s*thumbnail\s+end',
    re.S | re.I,
)
_CREALITY_MAT_RE = re.compile(
    r'_(PLA|PETG|TPU|ABS|ASA|PC|PA|NYLON|PVA|HIPS)(?:_|\.)',
    re.I,
)


def timestamp(value):
    if not value:
        return None
    try:
        stamp = dt.datetime.fromisoformat(str(value).replace('Z', '+00:00'))
        return stamp.replace(tzinfo=stamp.tzinfo or dt.timezone.utc).isoformat()
    except ValueError:
        return None


def pages(client, route, printer_id):
    rows, seen = [], set()
    for page in range(MAX_PAGES):
        data = client.get(f'{route}/?printer_id={printer_id}&limit={PAGE_SIZE}&offset={page * PAGE_SIZE}')
        batch = data if isinstance(data, list) else data['items']
        fresh = [r for r in batch if r['id'] not in seen]
        rows.extend(fresh)
        seen.update(r['id'] for r in fresh)
        if len(batch) < PAGE_SIZE:
            return rows
        if not fresh:
            raise ValueError('Pagination did not advance')
    raise ValueError('History exceeds pagination bound')


def archive_photo(client, archive):
    """Copy an existing archive photo; never create or infer a model file."""
    from PIL import Image, UnidentifiedImageError
    aid, photos = archive.get('id'), archive.get('photos') or []
    if type(aid) is not int or aid <= 0 or not isinstance(photos, list) or not photos:
        return None
    name = photos[0]
    if not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9_-]+[.](?:jpg|jpeg|png|webp)', name, re.I):
        return None
    ext = name.rsplit('.', 1)[-1].lower()
    tag = hashlib.sha256(name.encode()).hexdigest()[:12]
    rel = f'Library/References/PrintHistory/ArchivePhotos/{aid}-{tag}.{ext}'
    try:
        path = core.safe_path(core.ROOT, rel, require_file=False)
        if not path.is_file():
            response = client.http.get(f'archives/{aid}/photos/{name}')
            response.raise_for_status()
            data = response.content
            if len(data) > 8 * 1024 * 1024:
                return None
            with Image.open(io.BytesIO(data)) as im:
                if im.format not in {'JPEG','PNG','WEBP'}:
                    return None
                im.verify()
            path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
                temp = tmp.name
                tmp.write(data)
            try:
                os.replace(temp, path)
            finally:
                if os.path.exists(temp): os.unlink(temp)
        return '/api/documents/' + rel
    except (httpx.HTTPError, OSError, ValueError, AttributeError, UnidentifiedImageError, core.WorkflowError):
        return None


def archive_thumbnail(client, archive):
    """Use the declared path only as a cache key, never as a download URL."""
    aid, source = archive.get('id'), archive.get('thumbnail_path')
    if type(aid) is not int or aid <= 0 or not isinstance(source, str) or not source.strip():
        return None

    from PIL import Image
    from .preview_recovery import atomic_image, png_digest

    try:
        tag = hashlib.sha256(source.encode()).hexdigest()[:12]
        rel = f'Library/References/PrintHistory/ArchiveThumbnails/{aid}-{tag}.png'
        path = core.safe_path(core.ROOT, rel, require_file=False)
        if not path.is_file():
            response = client.http.get(f'archives/{aid}/thumbnail')
            if response.status_code != 200:
                return None
            data = response.content
            png_digest(data)
            atomic_image(path, data)
        return {'url': '/api/documents/' + rel, 'kind': 'archive_thumbnail'}
    except (httpx.HTTPError, OSError, ValueError, SyntaxError, Image.DecompressionBombError, core.WorkflowError):
        return None


def local_jobs():
    rows = []
    for path in sorted((core.ROOT / 'Project').glob('*/Print/*/job.json')):
        job = core.read_json(path, {})
        project = core.read_json(path.parents[2] / 'project.json', {})
        if not job.get('id') or not project.get('id'):
            continue
        aids = {job['archive_id']} if job.get('archive_id') else set()
        for filename in ('official-observation.json', 'observation.json'):
            observation = core.read_json(path.parent / filename, {})
            if observation.get('archive_id'):
                aids.add(observation['archive_id'])
            match = observation.get('match') or {}
            if isinstance(match, dict) and match.get('archive_id'):
                aids.add(match['archive_id'])
        rows.append({'id': job['id'], 'printer_id': job.get('printer_id'), 'archive_ids': aids,
                     'project_id': project['id'], 'project_name': project.get('name'),
                     'revision': job.get('revision'), 'artifact': job.get('artifact'), 'plate': job.get('plate', 1)})
    return rows


def model_preview(archive, jobs):
    """Only an exact task/archive association may use its sliced plate preview."""
    name = archive.get('print_name') or ''
    ids = set(re.findall(r'J\d{8}-\d{6}-[a-zA-Z0-9]+', name))
    matches = [j for j in jobs if j['printer_id'] == archive.get('printer_id') and
               (archive.get('id') in j['archive_ids'] or j['id'] in ids)]
    if len(matches) != 1:
        return None
    job = matches[0]
    try:
        from PIL import Image
        if not job.get('artifact'):
            rev = job.get('revision')
            if not isinstance(rev, str) or not re.fullmatch(r'v\d+', rev):
                return None
            proj = core.project_path(job['project_id'])
            cover = core.safe_path(proj, f'Preview/{rev}/cover.png')
            if cover.stat().st_size > 8 * 1024 * 1024:
                return None
            with Image.open(cover) as img:
                if img.format != 'PNG' or img.width * img.height > 20_000_000:
                    return None
                img.verify()
            return {'url': core.file_url(job['project_id'], f'Preview/{rev}/cover.png'),
                    'job_id': job['id'], 'revision': rev, 'kind': 'reference_model'}
        jd = core.job_path(job['project_id'], job['id'])
        source = core.safe_path(jd, job['artifact'])
        plate = int(job.get('plate') or 1)
        if plate < 1 or plate > 100:
            return None
        with zipfile.ZipFile(source) as z:
            info = z.getinfo(f'Metadata/plate_{plate}.png')
            if info.file_size > 8 * 1024 * 1024:
                return None
            data = z.read(info)
        with Image.open(io.BytesIO(data)) as img:
            if img.format != 'PNG' or img.width * img.height > 20_000_000:
                return None
            img.verify()
        digest = hashlib.sha256(data).hexdigest()[:20]
        rel = f'Library/References/PrintHistory/ModelPreviews/{job["id"]}-{plate}-{digest}.png'
        path = core.safe_path(core.ROOT, rel, require_file=False)
        if not path.is_file():
            path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
                temp = tmp.name
                tmp.write(data)
            try: os.replace(temp, path)
            finally:
                if os.path.exists(temp): os.unlink(temp)
        return {'url': '/api/documents/' + rel, 'job_id': job['id'], 'revision': job['revision'], 'kind': 'sliced_plate'}
    except (OSError, ValueError, TypeError, KeyError, zipfile.BadZipFile, core.WorkflowError):
        return None


def association(archive, jobs):
    name = archive.get('print_name') or ''
    # Task IDs are unique. Similar titles, filenames and MakerWorld designs are not.
    ids = set(re.findall(r'J\d{8}-\d{6}-[a-zA-Z0-9]+', name))
    matches = [j for j in jobs if j['printer_id'] == archive.get('printer_id') and
               (archive.get('id') in j['archive_ids'] or j['id'] in ids)]
    projects = {j['project_id'] for j in matches}
    if len(projects) == 1:
        return {k: matches[0][k] for k in ('project_id', 'project_name')}
    return {'project_id': None, 'project_name': None}


def clean_reason(value):
    if isinstance(value, str):
        return ' '.join(value.split())[:1024] or None
    return None


def add_queue_errors(client, items, printer_id):
    """Queue access is optional. Never assign an archive error to one of several runs."""
    try:
        queue = client.get('queue/')
    except Exception:
        return
    if not isinstance(queue, list):
        return
    archives, logs = {}, {}
    for row in items:
        aid = row['archive_id']
        if type(aid) is int and aid > 0:
            archives[aid] = None if aid in archives else row
        if row['id'].startswith('run-'):
            logs[row['id']] = row

    by_log, by_archive = {}, {}
    for entry in queue:
        if not isinstance(entry, dict) or entry.get('printer_id', printer_id) != printer_id:
            continue
        message = clean_reason(entry.get('error_message'))
        if not message:
            continue
        aid = entry.get('archive_id')
        log_ids = [entry[k] for k in ('print_log_id', 'log_id') if entry.get(k) is not None]
        if aid is not None and (type(aid) is not int or aid <= 0):
            continue
        if log_ids:
            if any(type(i) is not int or i <= 0 or i != log_ids[0] for i in log_ids):
                continue
            row = logs.get(f'run-{log_ids[0]}')
            if row and aid is not None and aid != row['archive_id']:
                continue
        else:
            row = archives.get(aid)
        if not row or row['failure_reason'] or row['status'] not in ('failed', 'archived', 'cancelled', 'unresolved'):
            continue
        candidates = by_log if log_ids else by_archive
        candidates.setdefault(row['id'], set()).add(message)
    for row in items:
        # Queue order cannot disambiguate retries. Use only the strongest evidence.
        messages = by_log.get(row['id']) or by_archive.get(row['id'])
        if messages and len(messages) == 1:
            row['failure_reason'] = next(iter(messages))


def normalize(archive, run, jobs):
    source = run or archive
    reason = None
    if source.get('status') != 'completed':
        reason = (clean_reason(source.get('failure_reason')) or clean_reason(archive.get('failure_reason'))
                  or clean_reason(source.get('error_message')) or clean_reason(archive.get('error_message')))
    raw = ((archive.get('extra_data') or {}).get('_print_data') or {}).get('raw_data') or {}
    design_id = str(raw.get('design_id') or '')
    started = timestamp(source.get('started_at'))
    ended = timestamp(source.get('completed_at'))
    duration = source.get('duration_seconds') if run else archive.get('actual_time_seconds')
    if duration is None and started and ended:
        duration = max(0, int((dt.datetime.fromisoformat(ended) - dt.datetime.fromisoformat(started)).total_seconds()))
    linked = association(archive, jobs) if archive else {'project_id': None, 'project_name': None}
    return {
        'id': f"run-{run['id']}" if run else f"archive-{archive['id']}",
        'archive_id': archive.get('id') or source.get('archive_id'),
        'printer_id': source.get('printer_id'),
        'name': source.get('print_name') or archive.get('print_name') or '未命名打印',
        **linked,
        'origin': 'linked_project' if linked['project_id'] else 'external',
        'launch_app': None,  # Cloud task/design IDs do not prove Handy versus Studio.
        'failure_reason': reason,
        'status': source.get('status', 'unknown'),
        'started_at': started, 'completed_at': ended,
        'created_at': timestamp(source.get('created_at')),
        'duration_seconds': duration,
        'estimated_seconds': archive.get('print_time_seconds'),
        'reported_weight_grams': source.get('filament_used_grams'),
        'weight_basis': 'bambuddy_record_not_weighed',
        'archive_photo_url': archive.get('_printlab_photo_url'),
        'model_preview': archive.get('_printlab_model_preview'),
        'has_3mf': bool(archive.get('file_path')),
        'has_source_3mf': bool(archive.get('source_3mf_path')),
        'file_missing_reason': (archive.get('extra_data') or {}).get('no_3mf_reason'),
        'makerworld_url': f'https://makerworld.com.cn/zh/models/{design_id}' if design_id.isdigit() and int(design_id) > 0 else None,
        'is_print_event': bool(run or started),
        'physical_review': 'not_verified',
        'status_source': 'bambuddy_print_log' if run else 'bambuddy_archive',
    }


def combine(archives, runs, jobs):
    by_id = {a['id']: a for a in archives}
    items = [normalize(by_id.get(r.get('archive_id'), {}), r, jobs) for r in runs]
    represented = {(r.get('archive_id'), timestamp(r.get('started_at'))) for r in runs}
    for archive in archives:
        if (archive['id'], timestamp(archive.get('started_at'))) not in represented:
            items.append(normalize(archive, None, jobs))
    return sorted(items, key=lambda r: r['started_at'] or r['created_at'] or '', reverse=True)


def detach_project(project_id):
    """Keep captured printer events after project deletion, including offline.

    The caller holds the print-history lock through removal of the project.
    """
    relative = 'Runtime/history/latest.json'
    cache_path = core.safe_path(core.ROOT, relative, require_file=False)
    if cache_path != core.ROOT / relative:
        raise core.WorkflowError('历史缓存目录已重定向，无法安全清理')
    cached = core.read_json(cache_path, {})
    items = cached.get('items', [])
    linked = [row for row in items if row.get('project_id') == project_id]
    if not linked:
        return
    for row in linked:
        row.update(project_id=None, project_name=None, origin='external')
    events = [row for row in items if row.get('is_print_event')]
    cached.setdefault('counts', {}).update(
        linked=sum(row.get('origin') == 'linked_project' for row in events),
        external=sum(row.get('origin') == 'external' for row in events),
    )
    core.write_json(cache_path, cached)


def _creality_host(cfg):
    host = cfg.get('creality_hi_host')
    if not isinstance(host, str):
        return None
    host = host.strip()
    if not host or '/' in host or '@' in host or '?' in host or '#' in host or any(c.isspace() for c in host):
        return None
    if not re.fullmatch(r'[A-Za-z0-9._:\-\[\]]+', host):
        return None
    return host


def _creality_base_urls(cfg):
    host = _creality_host(cfg)
    if not host:
        return []
    ports = []
    for key, default in (('creality_hi_moonraker_port', 7125), ('creality_hi_fluidd_port', 4408)):
        try:
            port = int(cfg.get(key) or default)
        except (TypeError, ValueError):
            continue
        if 1 <= port <= 65535 and port not in ports:
            ports.append(port)
    bracket = f'[{host}]' if ':' in host and not host.startswith('[') else host
    return [f'http://{bracket}:{port}' for port in ports]


def _creality_iso(epoch):
    if epoch is None or isinstance(epoch, bool):
        return None
    try:
        val = float(epoch)
        if not math.isfinite(val) or val <= 0:
            return None
        return dt.datetime.fromtimestamp(val, tz=dt.timezone.utc).isoformat()
    except (TypeError, ValueError, OSError, OverflowError):
        return None


def _creality_safe_gcode_name(filename):
    if not isinstance(filename, str) or not filename or '\x00' in filename:
        return None
    normalized = filename.replace('\\', '/')
    if normalized.startswith('/') or '..' in normalized.split('/'):
        return None
    return normalized


def _creality_filament_weight(filename, filament_mm, gcode_info):
    if filament_mm is None or isinstance(filament_mm, bool):
        return None, None
    try:
        length_mm = float(filament_mm)
    except (TypeError, ValueError):
        return None, None
    if not math.isfinite(length_mm) or length_mm <= 0:
        return None, None
    density = gcode_info.get('filament_density') if isinstance(gcode_info, dict) else None
    diameter = gcode_info.get('filament_diameter') if isinstance(gcode_info, dict) else None
    basis = 'moonraker_gcode_density'
    if not (isinstance(density, (int, float)) and math.isfinite(density) and 0.5 <= float(density) <= 4.0):
        mat_match = _CREALITY_MAT_RE.search(str(filename or ''))
        mat_key = mat_match.group(1).upper() if mat_match else 'PLA'
        density = _MATERIAL_DENSITIES.get(mat_key, 1.24)
        basis = 'moonraker_material_estimated'
    if not (isinstance(diameter, (int, float)) and math.isfinite(diameter) and 1.0 <= float(diameter) <= 4.0):
        diameter = 1.75
    area_mm2 = math.pi * (float(diameter) / 2.0) ** 2
    volume_cm3 = (length_mm * area_mm2) / 1000.0
    grams = round(volume_cm3 * float(density), 2)
    return (grams if grams >= 0 else None), basis


def _creality_parse_gcode_header(raw_bytes):
    text = raw_bytes.decode('utf-8', errors='replace')
    info = {}
    for key, pattern in (
        ('filament_density', r'^;\s*filament_density\s*[:=]\s*([0-9]+(?:\.[0-9]+)?)'),
        ('filament_diameter', r'^;\s*filament_diameter\s*[:=]\s*([0-9]+(?:\.[0-9]+)?)'),
    ):
        match = re.search(pattern, text, re.M | re.I)
        if match:
            try:
                info[key] = float(match.group(1))
            except ValueError:
                pass
    slicer_match = re.search(r'^;\s*generated by\s+([^\r\n]+)', text, re.M | re.I)
    if slicer_match:
        info['slicer'] = slicer_match.group(1).strip()[:80]
    best_thumb = None
    best_area = 0
    for match in _CREALITY_THUMB_RE.finditer(text):
        try:
            w, h = int(match.group(1)), int(match.group(2))
        except ValueError:
            continue
        if w <= 0 or h <= 0 or w * h < best_area:
            continue
        b64_lines = [ln.lstrip(';').strip() for ln in match.group(4).splitlines()]
        b64_blob = ''.join(b64_lines)
        if not b64_blob:
            continue
        try:
            png_bytes = base64.b64decode(b64_blob, validate=False)
        except (ValueError, base64.binascii.Error):
            continue
        if len(png_bytes) < 64 or len(png_bytes) > 2 * 1024 * 1024:
            continue
        best_thumb = png_bytes
        best_area = w * h
    return info, best_thumb


def _creality_gcode_cache_path():
    return core.safe_path(core.ROOT, 'Library/References/PrintHistory/CrealityGcodeCache.json', require_file=False)


def _creality_fetch_gcode_info(http, base_url, job, cache_entries):
    safe_name = _creality_safe_gcode_name(job.get('filename'))
    if not safe_name or not job.get('exists'):
        return {}, False
    meta = job.get('metadata') if isinstance(job.get('metadata'), dict) else {}
    sig = f"{safe_name}|{meta.get('size')}|{meta.get('modified')}"
    cached = cache_entries.get(sig)
    now_ts = time.time()
    if isinstance(cached, dict):
        thumb_rel = cached.get('thumb_rel')
        thumb_ok = bool(thumb_rel) and (core.ROOT / thumb_rel).is_file()
        if cached.get('ok') and (thumb_ok or not cached.get('has_thumb')):
            return cached, False
        if not cached.get('ok') and (now_ts - float(cached.get('checked_at') or 0)) < CREALITY_HEADER_RETRY_COOLDOWN_S:
            return {}, False
    encoded = '/'.join(quote(part, safe='') for part in safe_name.split('/'))
    url = f'{base_url}/server/files/gcodes/{encoded}'
    raw = bytearray()
    try:
        with http.stream('GET', url, headers={'Range': f'bytes=0-{CREALITY_HEADER_RANGE_BYTES - 1}'}) as resp:
            if resp.status_code not in (200, 206):
                cache_entries[sig] = {'ok': False, 'checked_at': now_ts}
                return {}, True
            for chunk in resp.iter_bytes():
                raw.extend(chunk)
                if len(raw) >= CREALITY_HEADER_MAX_BYTES:
                    break
    except (httpx.HTTPError, OSError, ValueError):
        cache_entries[sig] = {'ok': False, 'checked_at': now_ts}
        return {}, True

    parsed, thumb_bytes = _creality_parse_gcode_header(bytes(raw))
    entry = {'ok': True, 'checked_at': now_ts, 'has_thumb': False, **parsed}
    if thumb_bytes:
        try:
            from PIL import Image, UnidentifiedImageError
            with Image.open(io.BytesIO(thumb_bytes)) as im:
                if im.format == 'PNG' and im.width * im.height <= 4_000_000:
                    im.verify()
                    digest = hashlib.sha256(sig.encode('utf-8')).hexdigest()[:16]
                    rel = f'Library/References/PrintHistory/CrealityThumbnails/{digest}.png'
                    dest = core.safe_path(core.ROOT, rel, require_file=False)
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
                        tmp_path = tmp.name
                        tmp.write(thumb_bytes)
                    try:
                        os.replace(tmp_path, dest)
                    finally:
                        if os.path.exists(tmp_path):
                            os.unlink(tmp_path)
                    entry['thumb_rel'] = rel
                    entry['has_thumb'] = True
        except (OSError, ValueError, UnidentifiedImageError, core.WorkflowError):
            pass
    cache_entries[sig] = entry
    return entry, True


def _creality_plate_preview(plate_match):
    if not plate_match:
        return None
    pid = plate_match.get('pid')
    layout_png = plate_match.get('layout_png')
    rev = plate_match.get('revision')
    if pid and layout_png is not None:
        try:
            folder = core.project_path(pid)
            rel = layout_png.resolve().relative_to(folder.resolve()).as_posix()
            if layout_png.is_file():
                return {'url': core.file_url(pid, rel), 'revision': rev, 'kind': 'reference_plate'}
        except (OSError, ValueError, core.WorkflowError):
            pass
    if pid and isinstance(rev, str) and re.fullmatch(r'v\d+', rev):
        try:
            folder = core.project_path(pid)
            cover = core.safe_path(folder, f'Preview/{rev}/cover.png')
            if cover.is_file():
                return {'url': core.file_url(pid, f'Preview/{rev}/cover.png'), 'revision': rev, 'kind': 'reference_model'}
        except core.WorkflowError:
            pass
    return None


def _creality_normalize_job(job, plate_match, gcode_info, live_info):
    job_id = str(job.get('job_id') or '').strip()
    if not job_id:
        return None
    filename = str(job.get('filename') or '').strip() or f'job-{job_id}'
    raw_status = str(job.get('status') or 'unknown').strip().lower()
    failure_reason = None
    status_source = 'moonraker_history'
    progress = None
    filament_mm = job.get('filament_used')
    duration = job.get('print_duration')
    if not isinstance(duration, (int, float)) or not math.isfinite(duration) or duration <= 0:
        total_dur = job.get('total_duration')
        duration = total_dur if isinstance(total_dur, (int, float)) and math.isfinite(total_dur) and total_dur > 0 else None

    if raw_status == 'completed':
        status = 'completed'
    elif raw_status == 'cancelled':
        status = 'cancelled'
    elif raw_status == 'in_progress':
        if live_info:
            status = live_info['status']
            progress = live_info.get('progress')
            status_source = 'fresh_moonraker_live'
            if live_info.get('print_duration'):
                duration = live_info['print_duration']
            if live_info.get('filament_used'):
                filament_mm = live_info['filament_used']
        else:
            status = 'unresolved'
            failure_reason = '終了状態未確定（途中停止・再起動など）'
    elif raw_status in ('klippy_shutdown', 'klippy_disconnect', 'error', 'server_exit'):
        status = 'failed'
        meta_msg = clean_reason(job.get('message'))
        failure_reason = meta_msg or raw_status
    else:
        status = 'unresolved'
        failure_reason = clean_reason(job.get('message')) or (raw_status if raw_status != 'unknown' else None)

    grams, weight_basis = _creality_filament_weight(filename, filament_mm, gcode_info)
    preview = None
    thumb_rel = gcode_info.get('thumb_rel') if isinstance(gcode_info, dict) else None
    if thumb_rel and (core.ROOT / thumb_rel).is_file():
        preview = {'url': '/api/documents/' + thumb_rel, 'kind': 'archive_thumbnail'}
    elif plate_match:
        preview = _creality_plate_preview(plate_match)

    pid = plate_match['pid'] if plate_match else None
    pname = plate_match['project_name'] if plate_match else None
    rev = plate_match['revision'] if plate_match else None
    if preview and rev and not preview.get('revision'):
        preview['revision'] = rev

    slicer_text = str((gcode_info or {}).get('slicer') or (job.get('metadata') or {}).get('slicer') or '')
    launch_app = 'Creality Print' if 'creality' in slicer_text.lower() else ('Creality Hi' if not pid else None)
    started = _creality_iso(job.get('start_time'))
    ended = _creality_iso(job.get('end_time'))
    row = {
        'id': f'moonraker-{job_id}',
        'archive_id': None,
        'printer_id': None,
        'printer_name': 'Creality Hi',
        'source': 'creality_hi_moonraker',
        'name': filename,
        'project_id': pid,
        'project_name': pname,
        'revision': rev,
        'origin': 'linked_project' if pid else 'external',
        'launch_app': launch_app,
        'failure_reason': failure_reason,
        'status': status,
        'started_at': started,
        'completed_at': ended,
        'created_at': started,
        'duration_seconds': int(round(duration)) if isinstance(duration, (int, float)) and duration > 0 else None,
        'estimated_seconds': None,
        'reported_weight_grams': grams,
        'weight_basis': weight_basis or 'moonraker_filament_length_estimated',
        'archive_photo_url': None,
        'model_preview': preview,
        'has_3mf': bool(plate_match),
        'has_source_3mf': False,
        'file_missing_reason': None if job.get('exists') else 'gcode_removed_from_printer',
        'makerworld_url': None,
        'is_print_event': True,
        'physical_review': 'not_verified',
        'status_source': status_source,
    }
    if progress is not None:
        row['progress'] = progress
    if raw_status == 'in_progress' and not live_info:
        row['reported_status'] = raw_status
    return row


def _creality_sync_and_write(cfg, cached, cache_path):
    from . import creality_hi

    host = _creality_host(cfg)
    gcode_cache_path = _creality_gcode_cache_path()
    gcode_cache = core.read_json(gcode_cache_path, {'schema_version': 1, 'entries': {}})
    if not isinstance(gcode_cache, dict) or not isinstance(gcode_cache.get('entries'), dict):
        gcode_cache = {'schema_version': 1, 'entries': {}}
    cache_entries = gcode_cache['entries']

    base_urls = _creality_base_urls(cfg)
    jobs = None
    active_base = None
    live_state = None
    try:
        with httpx.Client(timeout=3.5, trust_env=False, follow_redirects=False) as http:
            for base_url in base_urls:
                try:
                    probe = http.get(f'{base_url}/server/history/list?limit={CREALITY_PAGE_SIZE}&start=0')
                    if probe.status_code != 200:
                        continue
                    payload = probe.json()
                    res = payload.get('result') if isinstance(payload, dict) else None
                    batch = res.get('jobs') if isinstance(res, dict) else None
                    if not isinstance(batch, list):
                        continue
                    active_base = base_url
                    total_count = int(res.get('count') or len(batch))
                    jobs = list(batch)
                    seen_ids = {str(j.get('job_id')) for j in jobs if isinstance(j, dict) and j.get('job_id')}
                    offset = len(batch)
                    for _ in range(CREALITY_MAX_PAGES - 1):
                        if len(batch) < CREALITY_PAGE_SIZE or offset >= total_count:
                            break
                        page_resp = http.get(f'{base_url}/server/history/list?limit={CREALITY_PAGE_SIZE}&start={offset}')
                        if page_resp.status_code != 200:
                            break
                        page_res = (page_resp.json() or {}).get('result') or {}
                        batch = page_res.get('jobs') or []
                        fresh = [j for j in batch if isinstance(j, dict) and str(j.get('job_id')) not in seen_ids]
                        if not fresh:
                            break
                        jobs.extend(fresh)
                        seen_ids.update(str(j.get('job_id')) for j in fresh)
                        offset += len(batch)
                    break
                except (httpx.HTTPError, ValueError, OSError):
                    continue
            if jobs is None or not active_base:
                raise httpx.ConnectError('Creality Hi Moonraker unreachable')

            try:
                live_resp = http.get(f'{active_base}/printer/objects/query?print_stats&virtual_sdcard')
                if live_resp.status_code == 200:
                    st = ((live_resp.json() or {}).get('result') or {}).get('status') or {}
                    ps = st.get('print_stats') or {}
                    vsd = st.get('virtual_sdcard') or {}
                    pstate = str(ps.get('state') or '').lower()
                    if pstate in ('printing', 'paused') and ps.get('filename'):
                        pct = None
                        if isinstance(vsd.get('progress'), (int, float)) and math.isfinite(vsd['progress']):
                            pct = round(max(0.0, min(100.0, float(vsd['progress']) * 100.0)), 1)
                        live_state = {
                            'filename': str(ps['filename']),
                            'status': 'paused' if pstate == 'paused' else 'printing',
                            'progress': pct,
                            'print_duration': ps.get('print_duration'),
                            'filament_used': ps.get('filament_used'),
                        }
            except (httpx.HTTPError, ValueError, OSError):
                live_state = None

            # Identify the single newest in_progress job matching live print_stats
            live_job_id = None
            if live_state:
                candidates = [
                    j for j in jobs
                    if str(j.get('status') or '').lower() == 'in_progress'
                    and str(j.get('filename') or '') == live_state['filename']
                ]
                if candidates:
                    candidates.sort(key=lambda j: float(j.get('start_time') or 0), reverse=True)
                    live_job_id = str(candidates[0].get('job_id') or '')

            plates = creality_hi.index_all_project_plates()
            plate_match_cache = {}
            fetched = 0
            cache_dirty = False
            items = []
            # Sort newest first so recent prints get thumbnails prioritized
            jobs_sorted = sorted(jobs, key=lambda j: float(j.get('start_time') or 0), reverse=True)
            for job in jobs_sorted:
                fname = str(job.get('filename') or '')
                if fname not in plate_match_cache:
                    plate_match_cache[fname] = creality_hi.match_history_filename(fname, plates)
                pmatch = plate_match_cache[fname]
                meta = job.get('metadata') if isinstance(job.get('metadata'), dict) else {}
                sig = f"{_creality_safe_gcode_name(fname)}|{meta.get('size')}|{meta.get('modified')}"
                gcode_info = cache_entries.get(sig) if sig in cache_entries else {}
                if (
                    fetched < CREALITY_MAX_HEADER_FETCHES_PER_SYNC
                    and job.get('exists')
                    and (not isinstance(gcode_info, dict) or (not gcode_info.get('ok') and (time.time() - float(gcode_info.get('checked_at') or 0)) >= CREALITY_HEADER_RETRY_COOLDOWN_S))
                ):
                    gcode_info, did_fetch = _creality_fetch_gcode_info(http, active_base, job, cache_entries)
                    if did_fetch:
                        fetched += 1
                        cache_dirty = True
                elif isinstance(gcode_info, dict) and not gcode_info.get('ok'):
                    gcode_info = {}
                is_live = bool(live_job_id and str(job.get('job_id') or '') == live_job_id)
                row = _creality_normalize_job(job, pmatch, gcode_info or {}, live_state if is_live else None)
                if row:
                    items.append(row)

            if cache_dirty:
                gcode_cache['updated_at'] = core.now()
                core.write_json(gcode_cache_path, gcode_cache)

        events = [r for r in items if r['is_print_event']]
        recovery = {
            'policy': 'moonraker_gcode_or_project_plate',
            'records': len(events),
            'preview_available': sum(bool(r.get('model_preview')) for r in events),
            'missing_preview': sum(not r.get('model_preview') for r in events),
            'missing_with_source_link': 0,
            'cloud_history': 'not_applicable',
        }
        result = {
            'state': 'current',
            'stale': False,
            'source': 'creality_hi_moonraker',
            'host': host,
            'printer_name': 'Creality Hi',
            'updated_at': core.now(),
            'printer_id': None,
            'items': items,
            'archive_count': 0,
            'run_count': len(items),
            'counts': {
                'records': len(items),
                'prints': len(events),
                'external': sum(r['origin'] == 'external' for r in events),
                'linked': sum(r['origin'] == 'linked_project' for r in events),
                'completed': sum(r['status'] == 'completed' for r in events),
            },
            'coverage': {
                'from': min((r['started_at'] for r in events if r['started_at']), default=None),
                'all_recorded_pages_loaded': True,
                'all_lifetime_prints_verified': False,
                'cloud_history_synced': False,
            },
            'recovery': recovery,
            'message': 'Creality Hi (Moonraker) の印刷履歴を読み込みました。',
        }
        with core.lock('print-history'):
            core.write_json(cache_path, result)
        return result
    except (httpx.HTTPError, core.WorkflowError, OSError, ValueError, KeyError, TypeError):
        return {**cached, 'state': 'unavailable', 'stale': True, 'source': 'creality_hi_moonraker',
                'host': host, 'printer_name': 'Creality Hi', 'items': cached.get('items', []),
                'message': 'Creality Hi の履歴取得に失敗したため、前回取得済みの履歴を表示しています。'}


def _view_creality_hi(cfg, cached, force=False, *, read_only=False):
    host = _creality_host(cfg)
    if not host:
        return {'state': 'unconfigured', 'stale': False, 'items': [],
                'message': 'Creality Hi のホスト (creality_hi_host) を設定すると印刷履歴を表示します。'}
    if cached.get('source') != 'creality_hi_moonraker' or cached.get('host') != host:
        cached = {}
    if read_only:
        return cached if cached else {'items': []}

    stamp = timestamp(cached.get('updated_at'))
    age = (dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(stamp)).total_seconds() if stamp else None
    if not force and age is not None and 0 <= age < 30:
        return cached

    cache_path = core.ROOT / 'Runtime/history/latest.json'
    acquired = _HISTORY_SYNC_LOCK.acquire(blocking=force)
    if not acquired:
        return cached if cached else {
            'state': 'syncing',
            'stale': False,
            'source': 'creality_hi_moonraker',
            'host': host,
            'printer_name': 'Creality Hi',
            'items': [],
            'message': 'Creality Hi の印刷履歴を読み込み中です。',
        }
    try:
        # Re-check cache once inside the lock in case a sibling thread just finished syncing.
        fresh_cached = core.read_json(cache_path, {})
        if fresh_cached.get('source') == 'creality_hi_moonraker' and fresh_cached.get('host') == host:
            cached = fresh_cached
            stamp = timestamp(cached.get('updated_at'))
            age = (dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(stamp)).total_seconds() if stamp else None
            if not force and age is not None and 0 <= age < 30:
                return cached
        return _creality_sync_and_write(cfg, cached, cache_path)
    finally:
        _HISTORY_SYNC_LOCK.release()


def view(force=False, client_factory=None, *, read_only=False):
    cache_path = core.ROOT / 'Runtime/history/latest.json'
    # The background observer publishes snapshots via atomic replacement.
    if read_only:
        cached = core.read_json(cache_path, {})
        cfg = core.config()
        pid = cfg.get('printer_id')
        if type(pid) is int and cached.get('printer_id') == pid:
            return cached
        if client_factory is None and cfg.get('printer_backend') == 'creality_hi':
            return _view_creality_hi(cfg, cached, read_only=True)
        return {'items': []}
    cfg = core.config()
    pid = cfg.get('printer_id')
    if type(pid) is not int:
        cached = core.read_json(cache_path, {})
        if client_factory is None and cfg.get('printer_backend') == 'creality_hi' and _creality_host(cfg):
            return _view_creality_hi(cfg, cached, force=force)
        return {'state': 'unconfigured', 'stale': False, 'items': [],
                'message': '连接 Bambuddy 并配置打印机后，这里会显示已捕获的打印历史。'}
    with _HISTORY_SYNC_LOCK:
        with core.lock('print-history'):
            cached = core.read_json(cache_path, {})
            cfg = core.config()
            pid = cfg.get('printer_id')
            if type(pid) is not int:
                return {'state': 'unconfigured', 'stale': False, 'items': [],
                        'message': '连接 Bambuddy 并配置打印机后，这里会显示已捕获的打印历史。'}
        if cached.get('printer_id') != pid:
            cached = {}
        stamp = timestamp(cached.get('updated_at'))
        age = (dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(stamp)).total_seconds() if stamp else None
        if not force and age is not None and 0 <= age < 30:
            return cached
        client = None
        try:
            if not isinstance(pid, int):
                raise ValueError('Printer is not configured')
            client = (client_factory or bambuddy.Client)()
            archives = pages(client, 'archives', pid)
            runs = pages(client, 'print-log', pid)
            jobs = local_jobs()
            recovered = core.read_json(core.ROOT / 'Library/References/PrintHistory/recovered-previews.json', {})
            for archive in archives:
                archive['_printlab_photo_url'] = archive_photo(client, archive)
                archive['_printlab_model_preview'] = model_preview(archive, jobs)
                if not archive['_printlab_model_preview']:
                    from .preview_recovery import saved_preview
                    archive['_printlab_model_preview'] = (saved_preview(recovered, archive)
                                                          or archive_thumbnail(client, archive))
            items = combine(archives, runs, jobs)
            # A stale unfinished archive must not look like a live running print.
            active = [r for r in items if r['status'] in {'printing', 'running', 'paused'}]
            if active:
                try:
                    live = client.get(f'printers/{pid}/status')
                    telemetry_age = bambuddy.telemetry_age(live)
                    fresh = live.get('connected') is True and telemetry_age is not None and telemetry_age <= 60
                except (httpx.HTTPError, ValueError):
                    live, fresh = {}, False
                for row in active:
                    if fresh and live.get('current_archive_id') == row['archive_id'] and live.get('state') in {'RUNNING', 'PAUSE'}:
                        row.update(status='paused' if live['state'] == 'PAUSE' else 'printing',
                                   progress=live.get('progress'), status_source='fresh_device_archive_id')
                    else:
                        row.update(reported_status=row['status'], status='unresolved')
            add_queue_errors(client, items, pid)
            events = [r for r in items if r['is_print_event']]
            recovery = {'policy': 'exact_plate_or_explicit_reference',
                        'records': len(events),
                        'preview_available': sum(bool(r.get('model_preview')) for r in events),
                        'missing_preview': sum(not r.get('model_preview') for r in events),
                        'missing_with_source_link': sum(not r.get('model_preview') and bool(r.get('makerworld_url')) for r in events),
                        'cloud_history': 'not_connected'}
            result = {'state': 'current', 'stale': False, 'updated_at': core.now(), 'printer_id': pid,
                      'items': items, 'archive_count': len(archives), 'run_count': len(runs),
                      'counts': {'records': len(items), 'prints': len(events),
                                 'external': sum(r['origin'] == 'external' for r in events),
                                 'linked': sum(r['origin'] == 'linked_project' for r in events),
                                 'completed': sum(r['status'] == 'completed' for r in events)},
                      'coverage': {'from': min((r['started_at'] for r in events if r['started_at']), default=None),
                                   'all_recorded_pages_loaded': True, 'all_lifetime_prints_verified': False,
                                   'cloud_history_synced': False},
                      'recovery': recovery,
                      'message': '已读取 Bambuddy 保存的全部分页记录。账号旧历史导入已排除在本轮开发范围外。'}
            with core.lock('print-history'):
                core.write_json(cache_path, result)
            return result
        except (httpx.HTTPError, core.WorkflowError, OSError, ValueError, KeyError, TypeError):
            return {**cached, 'state': 'unavailable', 'stale': True, 'items': cached.get('items', []),
                    'message': '历史同步失败，保留上次成功记录；本次没有确认完整覆盖。'}
        finally:
            if client:
                client.close()
