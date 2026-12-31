"""Small scope for home controls. Never dispatch, acknowledge or clear a print."""
from __future__ import annotations

import secrets
import threading
import time
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from . import monitor, monitor_bridge, monitor_plate
from .prepared_api import _origin, _session

router = APIRouter(prefix='/api/monitor')
_tickets = {}
_gate = threading.Lock()
_blocked_until = 0.
_last_command = 0.
_pending = None


def _observed(controls, raw):
    """All tabs wait for device readback, including any configured interlock."""
    if not _pending:
        return True
    target, action, until = _pending
    if time.monotonic() >= until:
        return True
    if controls.get(target, {}).get('state') != action:
        return False
    if target == 'exhaust' and action == 'on' and raw.get('_adapter') and raw['_adapter'][2]:
        return raw.get('_interlock') == 'off'
    return True


@router.get('')
def overview(request: Request):
    global _pending
    _origin(request)
    started = time.monotonic()
    data, raw = monitor.snapshot()
    data['ticket'] = None
    controls = data['controls']
    if controls and any(item['enabled'] for item in controls.values()):
        if _gate.acquire(blocking=False):
            try:
                now = time.monotonic()
                for old in list(_tickets):
                    if now >= _tickets[old][0] or len(_tickets) >= 64:
                        del _tickets[old]
                if started >= _last_command and now >= _blocked_until and _observed(controls, raw):
                    _pending = None
                    ticket = secrets.token_urlsafe(24)
                    _tickets[ticket] = (now+15, monitor.fingerprint(raw, controls))
                    data['ticket'] = ticket
            finally:
                _gate.release()
    return data


def _current():
    raw, model = monitor.read_printer()
    if not monitor.fresh(raw):
        raise HTTPException(409, '请先核对打印机实时连接')
    return raw, model


@router.get('/creality-plate/{pid}/{digest}.{suffix}')
def creality_plate(pid: str, digest: str, suffix: Literal['glb', 'png'], request: Request):
    _origin(request)
    from . import core, creality_hi
    cfg = core.config()
    host = cfg.get('creality_hi_host')
    color_hex = None
    if host:
        try:
            lan = creality_hi.probe_lan(
                host,
                fluidd_port=int(cfg.get('creality_hi_fluidd_port', 4408)),
                moonraker_port=int(cfg.get('creality_hi_moonraker_port', 7125)),
                ws_port=int(cfg.get('creality_hi_ws_port', 9999)),
                timeout=2.0,
            )
            raw = lan.get('printer') or {}
            color_hex = raw.get('filament_color')
        except Exception:
            pass
    project_root = core.ROOT / 'Project'
    target_info = None
    for path in sorted(project_root.glob(f'{pid}-*/Print/CrealityHi/*.3mf')):
        try:
            info = creality_hi._index_project_plate(path)
        except OSError:
            continue
        if info['digest'] == digest:
            target_info = info
            break
    if not target_info:
        raise HTTPException(404, 'Plate not found')
    try:
        if suffix == 'glb':
            data = creality_hi.build_bed_glb(target_info['path'], color_hex or target_info.get('color'))
            return Response(data, media_type='model/gltf-binary')
        layout_png = target_info.get('layout_png')
        if not layout_png or not layout_png.is_file():
            raise HTTPException(404, 'Preview not found')
        return Response(layout_png.read_bytes(), media_type='image/png')
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(503, 'Creality Hi plate preview unavailable') from None


@router.get('/creality-fallback.glb')
def creality_fallback_glb(request: Request):
    _origin(request)
    from . import core, creality_hi
    cfg = core.config()
    host = cfg.get('creality_hi_host')
    if not host:
        raise HTTPException(404, 'Creality Hi host not configured')
    try:
        lan = creality_hi.probe_lan(
            host,
            fluidd_port=int(cfg.get('creality_hi_fluidd_port', 4408)),
            moonraker_port=int(cfg.get('creality_hi_moonraker_port', 7125)),
            ws_port=int(cfg.get('creality_hi_ws_port', 9999)),
            timeout=2.5,
        )
        raw = lan.get('printer') or {}
        eo = raw.get('exclude_objects') or []
        height = float(raw.get('object_height_mm') or 10.0)
        data = creality_hi.build_exclude_object_glb(eo, height, raw.get('filament_color'))
        return Response(data, media_type='model/gltf-binary')
    except Exception:
        raise HTTPException(503, 'External print geometry unavailable') from None


@router.get('/plate/{pid}/{jid}/{digest}.{suffix}')
def plate(pid: str, jid: str, digest: str, suffix: Literal['glb', 'png'], request: Request):
    _origin(request)
    try:
        bound = monitor.binding(*_current())
    except monitor.READ_ERRORS:
        bound = None
    if not bound or (pid, jid, digest) != tuple(bound[0][key] for key in ('project', 'id', 'digest')):
        raise HTTPException(409, '当前切片包已改变')
    job, source = bound
    try:
        if suffix == 'glb':
            return Response(monitor_plate.glb(source), media_type='model/gltf-binary')
        return Response(monitor_plate.cover(source), media_type='image/png')
    except monitor.READ_ERRORS:
        raise HTTPException(503, '当前切片预览不可用') from None


@router.get('/camera')
def camera(request: Request):
    _origin(request)
    try:
        raw, _ = _current()
        if raw.get('ipcam') is not True:
            raise HTTPException(409, '设备未报告摄像头')
        data = monitor.camera_frame(raw)
        if data.startswith(b'\xff\xd8\xff') and len(data) <= 8*1024**2:
            return Response(data, media_type='image/jpeg')
    except monitor.READ_ERRORS:
        pass
    raise HTTPException(503, '机内快照暂时不可用')


class Control(BaseModel):
    model_config = ConfigDict(extra='forbid')
    ticket: str = Field(pattern='^[A-Za-z0-9_-]{32}$')
    target: Literal['light', 'exhaust']
    action: Literal['on', 'off']


@router.post('/control')
def control(command: Control, request: Request):
    """Single-use, short-lived observation + existing PrintLab session/CSRF.

    The bound local adapter owns physical interlocks.
    A timeout has an uncertain outcome. Do not retry the write or report success.
    """
    global _blocked_until, _last_command, _pending
    _session(request, write=True)
    if not _gate.acquire(blocking=False):
        raise HTTPException(409, '正在等待上一条设备指令')
    try:
        expires, expected = _tickets.pop(command.ticket, (0, None))
        if time.monotonic() >= expires or time.monotonic() < _blocked_until:
            raise HTTPException(409, '读数已过期，请刷新后核对')
        try:
            raw, model = monitor.read_printer()
            switches = monitor.read_controls(raw, model)
        except monitor.READ_ERRORS:
            raise HTTPException(503, '设备状态暂时无法核对') from None
        if (not switches or not monitor.fresh(raw) or time.monotonic() >= expires
                or monitor.fingerprint(raw, switches) != expected):
            raise HTTPException(409, '任务或开关状态已变化，请重新核对')
        target, action = command.target, command.action
        if target not in switches or not switches[target]['enabled'] or switches[target]['state'] == action:
            raise HTTPException(409, '当前状态不支持此操作')
        if target != 'light' and action == 'on' and raw['state'] != 'RUNNING':
            raise HTTPException(409, '仅在打印中可以开启')
        _tickets.clear()
        try:
            result = monitor_bridge.send(raw, target, action)
            if result.get('ok') is not True or result.get('simulated') is not False:
                raise ValueError('unconfirmed')
            # Acknowledgement is not telemetry. The UI re-reads the switches.
            _pending = (target, action, time.monotonic()+15)
            return dict(accepted=True, confirmed=result.get('confirmed') is True)
        except monitor.READ_ERRORS:
            _blocked_until = time.monotonic()+15
            raise HTTPException(502, '操作结果未知，请核对设备。不会自动重试。') from None
        finally:
            _last_command = time.monotonic()
    finally:
        _gate.release()
