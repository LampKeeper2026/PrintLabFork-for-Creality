"""Unit and regression tests for print_eta accuracy and WS 9999 multi-frame merge.

All network I/O is simulated; no physical printer is contacted.
"""
from __future__ import annotations

import json
import struct

import pytest

from printlab import core, creality_hi, monitor, print_eta


def test_parse_duration_and_filename_variants():
    assert print_eta.parse_filename_duration_s('Print_DiagClamp_Rear_A_1_PETG_7h21m19s.gcode') == 26479.0
    assert print_eta.parse_filename_duration_s('P16_Bottom_Vent6_PLA_50m49s.gcode') == 3049.0
    assert print_eta.parse_filename_duration_s('BigPlate_PETG_1d2h3m4s.gcode') == 93784.0
    assert print_eta.parse_filename_duration_s('plain_model.gcode') is None

    tail = (
        b'; filament used [mm] = 40000.25, 22112.00\n'
        b'; total layers count = 88\n'
        b'; estimated printing time (normal mode) = 7h 21m 19s\n'
    )
    assert print_eta.parse_estimated_time_s(tail) == 26479.0
    assert print_eta.parse_filament_total_mm(tail) == pytest.approx(62112.25)
    assert print_eta.parse_total_layers(tail) == 88
    assert print_eta.parse_estimated_time_s(b';TIME:3600\n') == 3600.0


def test_time_elapsed_filters_flush_candidate_duplicate():
    # Exact pattern observed in Creality Print 8.0.0.7738 output
    chunk = (
        b'G1 X10 Y10 E0.5\n'
        b';TIME_FLUSH_CANDIDATE: X15.914 Y89.501 Z0.2\n'
        b';TIME_ELAPSED:921.133789\n\n'
        b';LAYER_CHANGE\n;Z:0.4\n;HEIGHT:0.2\n;BEFORE_LAYER_CHANGE\n;0.4\nG92 E0\n'
        b';TIME_ELAPSED:976.660522\n'
    )
    knots = print_eta.parse_time_elapsed_markers(chunk, base_offset=255000)
    assert len(knots) == 1
    assert knots[0][1] == pytest.approx(976.660522)

    # Standalone TIME_FLUSH_CANDIDATE marker (no nearby layer change) is kept
    standalone = b';TIME_FLUSH_CANDIDATE: X10 Y10 Z1.0\n;TIME_ELAPSED:1500.5\n'
    assert print_eta.parse_time_elapsed_markers(standalone, base_offset=0) == [
        (standalone.index(b';TIME_ELAPSED:'), 1500.5)
    ]


def test_history_priors_filter_outliers_and_short_prints():
    jobs = []
    for i in range(6):
        jobs.append({
            'status': 'completed',
            'filename': f'part_{i}_PETG_2h0m0s.gcode',
            'print_duration': 7200.0 * 1.04,
        })
    for i in range(5):
        jobs.append({
            'status': 'completed',
            'filename': f'part_{i}_PLA_1h0m0s.gcode',
            'print_duration': 3600.0 * 1.06,
        })
    # Short print (<20 min) must be excluded
    jobs.append({'status': 'completed', 'filename': 'tiny_PETG_4m0s.gcode', 'print_duration': 420.0})
    # Huge outlier (>1.35x) must be excluded
    jobs.append({'status': 'completed', 'filename': 'glitch_PETG_2h0m0s.gcode', 'print_duration': 15000.0})
    # Cancelled job must be excluded
    jobs.append({'status': 'cancelled', 'filename': 'abort_PETG_2h0m0s.gcode', 'print_duration': 1200.0})

    priors, counts = print_eta.compute_priors_from_history(jobs)
    assert counts['PETG'] == 6
    assert counts['PLA'] == 5
    assert priors['PETG'] == pytest.approx(1.04, abs=1e-4)
    assert priors['PLA'] == pytest.approx(1.06, abs=1e-4)
    # TPU has <5 samples -> falls back to overall empirical median
    assert counts['TPU'] == 0
    assert priors['TPU'] == priors['DEFAULT']


def test_layer1_regression_never_reports_44_hours():
    # Live numbers captured from Print_DiagClamp_Rear_A_1_PETG_7h21m19s.gcode
    # Byte progress was 0.68% (which gave 44h07m under the old naive formula!)
    rem_min, time_pct, meta = print_eta.compute_eta_from_state(
        state='RUNNING',
        slicer_total_s=26479.9,
        slicer_elapsed_s=976.7,
        slicer_elapsed_source='gcode_time_elapsed',
        print_duration_s=1021.9,
        file_progress_pct=0.68,
        filament_used_mm=1822.3,
        filament_total_mm=62112.25,
        ws_print_left_s=25457.0,
        speed_factor=1.0,
        pace_prior=1.036,
        history_samples=30,
    )
    assert meta['source'] == 'gcode_time_elapsed'
    assert time_pct == pytest.approx(3.7, abs=0.1)
    # Expected ~438 min (7h18m), matching real completed twin DiagClamp_Side_A_1 (7h34m total)
    assert 425.0 <= rem_min <= 450.0
    assert 27100.0 <= (1021.9 + rem_min * 60.0) <= 28100.0


def test_speed_factor_and_recent_window_pace():
    # Normal 100% speed
    rem_100, _, meta_100 = print_eta.compute_eta_from_state(
        state='RUNNING',
        slicer_total_s=10000.0,
        slicer_elapsed_s=5000.0,
        slicer_elapsed_source='gcode_time_elapsed',
        print_duration_s=5000.0,
        file_progress_pct=50.0,
        filament_used_mm=None,
        filament_total_mm=None,
        ws_print_left_s=None,
        speed_factor=1.0,
        pace_prior=1.0,
        history_samples=10,
        base_elapsed_s=5000.0,
        recent_delta_s=1000.0,
        recent_delta_base_s=1000.0,
    )
    # Silent 50% speed doubles remaining time
    rem_50, _, _ = print_eta.compute_eta_from_state(
        state='RUNNING',
        slicer_total_s=10000.0,
        slicer_elapsed_s=5000.0,
        slicer_elapsed_source='gcode_time_elapsed',
        print_duration_s=5000.0,
        file_progress_pct=50.0,
        filament_used_mm=None,
        filament_total_mm=None,
        ws_print_left_s=None,
        speed_factor=0.5,
        pace_prior=1.0,
        history_samples=10,
        base_elapsed_s=5000.0,
        recent_delta_s=1000.0,
        recent_delta_base_s=1000.0,
    )
    assert rem_100 == pytest.approx(5000.0 / 60.0, abs=0.2)
    assert rem_50 == pytest.approx(10000.0 / 60.0, abs=0.2)
    assert meta_100['pace_factor'] == pytest.approx(1.0, abs=0.01)


def test_fallback_hierarchy_and_broken_m73_ignored():
    # Startup hides division by zero
    rem_s, pct_s, meta_s = print_eta.compute_eta_from_state(
        state='RUNNING', slicer_total_s=7200.0, slicer_elapsed_s=0.0,
        slicer_elapsed_source='gcode_time_elapsed', print_duration_s=40.0,
        file_progress_pct=0.05, filament_used_mm=0.0, filament_total_mm=10000.0,
        ws_print_left_s=7160.0, speed_factor=1.0, pace_prior=1.04,
        history_samples=12, in_startup=True,
    )
    assert meta_s['source'] == 'gcode_startup'
    assert pct_s == 0.0
    assert rem_s == pytest.approx((7200.0 * 1.04) / 60.0, abs=0.2)

    # Filament fallback when TIME_ELAPSED unavailable
    rem_f, pct_f, meta_f = print_eta.compute_eta_from_state(
        state='RUNNING', slicer_total_s=10000.0, slicer_elapsed_s=None,
        slicer_elapsed_source=None, print_duration_s=2000.0,
        file_progress_pct=0.8, filament_used_mm=2000.0, filament_total_mm=10000.0,
        ws_print_left_s=8000.0, speed_factor=1.0, pace_prior=1.05, history_samples=8,
    )
    assert meta_f['source'] == 'filament_progress'
    assert pct_f == pytest.approx(20.0, abs=0.1)
    assert 130.0 <= rem_f <= 145.0

    # Last-resort byte progress is suppressed below 2% (never emits absurd 44h!)
    rem_none, _, meta_none = print_eta.compute_eta_from_state(
        state='RUNNING', slicer_total_s=None, slicer_elapsed_s=None,
        slicer_elapsed_source=None, print_duration_s=900.0,
        file_progress_pct=0.6, filament_used_mm=None, filament_total_mm=None,
        ws_print_left_s=None, speed_factor=1.0, pace_prior=1.035, history_samples=0,
    )
    assert rem_none is None and meta_none['source'] == 'unavailable'

    # Paused state clears ETA honestly
    rem_p, pct_p, _ = print_eta.compute_eta_from_state(
        state='PAUSED', slicer_total_s=10000.0, slicer_elapsed_s=5000.0,
        slicer_elapsed_source='gcode_time_elapsed', print_duration_s=5000.0,
        file_progress_pct=50.0, filament_used_mm=None, filament_total_mm=None,
        ws_print_left_s=None, speed_factor=1.0, pace_prior=1.04, history_samples=5,
    )
    assert rem_p is None and pct_p is None


def test_tracker_range_caching_and_broken_m73(tmp_path, monkeypatch):
    monkeypatch.setattr(core, 'ROOT', tmp_path)
    # Build a synthetic G-code file with 97% done while M73 falsely claims P35 R286!
    gcode_body = (
        b'; total layer number: 10\n'
        b'M73 P0 R441\n'
        + b' ' * 1000
        + b';LAYER_CHANGE\n;Z:0.2\nG92 E0\n;TIME_ELAPSED:60.0\n'
        + b'G1 X10 Y10 E1\n' * 10000
        + b';LAYER_CHANGE\n;Z:1.8\nG92 E0\n;TIME_ELAPSED:25792.4\n'
        + b'M73 P35 R286\n'
        + b'G1 X20 Y20 E1\n' * 500
        + b';TIME_ELAPSED:26479.8\n'
        b'; filament used [mm] = 62112.25\n'
        b'; estimated printing time (normal mode) = 7h 21m 19s\n'
    )
    calls = []

    class FakeResp:
        def __init__(self, status_code, content=b'', payload=None):
            self.status_code = status_code
            self.content = content
            self._payload = payload

        def json(self):
            return self._payload

    def fake_get(url, headers=None, **kw):
        calls.append((url, headers))
        if '/server/history/list' in url:
            return FakeResp(200, payload={'result': {'jobs': []}})
        rng = (headers or {}).get('Range', '')
        if rng.startswith('bytes='):
            a_s, b_s = rng[6:].split('-')
            a, b = int(a_s), int(b_s)
            return FakeResp(206, content=gcode_body[a:b + 1])
        return FakeResp(404)

    monkeypatch.setattr(print_eta.httpx, 'get', fake_get)
    tracker = print_eta.PrintEtaTracker()
    pos_near_end = gcode_body.index(b'M73 P35 R286')
    mr = {
        'print_stats': {'print_duration': 26500.0, 'filament_used': 60500.0},
        'virtual_sdcard': {
            'file_size': len(gcode_body),
            'file_position': pos_near_end,
            'progress': pos_near_end / len(gcode_body),
            'cur_print_data': {'metadata': {'modified': 1234.0, 'filament_type': 'PETG'}, 'start_time': 100.0},
        },
        'display_status': {'progress': 0.35},  # Broken M73!
        'gcode_move': {'speed_factor': 1.0},
    }
    rem, pct, meta = tracker.estimate(
        base_url='http://192.0.2.10:4408',
        state='RUNNING',
        filename='Rear_PETG_7h21m19s.gcode',
        moonraker_data=mr,
        ws_print_left_s=10.0,
        ws_print_job_s=26500.0,
        filament_type='PETG',
    )
    assert meta['source'] == 'gcode_time_elapsed'
    # Must reflect ~97.4% done and ~11-13 min left, NEVER M73's 35% / 286 min!
    assert 96.0 <= pct <= 98.5
    assert 9.0 <= rem <= 16.0

    # Second poll inside the same bracket must make ZERO extra HTTP requests!
    before_calls = len(calls)
    rem2, pct2, _ = tracker.estimate(
        base_url='http://192.0.2.10:4408',
        state='RUNNING',
        filename='Rear_PETG_7h21m19s.gcode',
        moonraker_data={
            **mr,
            'print_stats': {'print_duration': 26505.0, 'filament_used': 60520.0},
            'virtual_sdcard': {**mr['virtual_sdcard'], 'file_position': pos_near_end + 40},
        },
        filament_type='PETG',
    )
    assert len(calls) == before_calls
    assert pct2 >= pct and rem2 <= rem


def _ws_text_frame(obj: dict) -> bytes:
    payload = json.dumps(obj).encode('utf-8')
    n = len(payload)
    if n < 126:
        return bytes([0x81, n]) + payload
    return bytes([0x81, 126]) + struct.pack('!H', n) + payload


def test_probe_ws_9999_skips_connection_count_and_merges_snapshot(monkeypatch):
    stream = (
        b'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
        + _ws_text_frame({'connectionCount': 2})
        + _ws_text_frame({
            'state': 1,
            'printJobTime': 1208,
            'printLeftTime': 25270,
            'layer': 2,
            'TotalLayer': 88,
            'cfsConnect': 1,
            'curFeedratePct': 100,
        })
    )

    class FakeSock:
        def __init__(self, data: bytes):
            self._buf = bytearray(data)

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def settimeout(self, _t):
            pass

        def sendall(self, _data):
            pass

        def recv(self, n):
            if not self._buf:
                return b''
            chunk = bytes(self._buf[:n])
            del self._buf[:n]
            return chunk

    monkeypatch.setattr(creality_hi.socket, 'create_connection', lambda *a, **k: FakeSock(stream))
    data = creality_hi._probe_ws_9999('192.0.2.10', 9999, timeout=1.0)
    assert data is not None
    assert data['connectionCount'] == 2
    assert data['printLeftTime'] == 25270
    assert data['printJobTime'] == 1208
    assert data['TotalLayer'] == 88
    assert data['cfsConnect'] == 1


def test_monitor_snapshot_exposes_eta_fields(tmp_path, monkeypatch):
    monkeypatch.setattr(core, 'ROOT', tmp_path)
    core.write_json(tmp_path / 'Runtime/config.json', {
        'printer_backend': 'creality_hi',
        'creality_hi_host': '192.0.2.10',
    })

    class FakeResp:
        status_code = 200
        def json(self):
            return {
                'result': {
                    'status': {
                        'extruder': {'temperature': 250.0, 'target': 250.0},
                        'heater_bed': {'temperature': 70.0, 'target': 70.0},
                        'print_stats': {'state': 'printing', 'filename': 'Part_PETG_7h21m19s.gcode', 'print_duration': 1020.0},
                        'virtual_sdcard': {'progress': 0.0068, 'file_position': 270000, 'file_size': 39877568, 'layer': 2, 'layer_count': 88},
                        'gcode_move': {'speed_factor': 1.0},
                    }
                }
            }

    monkeypatch.setattr(creality_hi.httpx, 'get', lambda *a, **k: FakeResp())
    monkeypatch.setattr(print_eta.httpx, 'get', lambda *a, **k: FakeResp())
    monkeypatch.setattr(creality_hi, '_probe_ws_9999', lambda *a, **k: None)
    print_eta.get_default_tracker().reset()

    snap, _ = monitor.snapshot()
    assert snap['state'] == 'RUNNING'
    assert snap['file_progress'] == pytest.approx(0.7, abs=0.1)
    assert snap['elapsed'] == pytest.approx(17.0, abs=0.1)
    assert snap['eta'] is not None
    assert snap['eta']['source'] == 'slicer_remaining'
    # ~7h21m * 1.036 - 17m ~= 440 min (NEVER 44h!)
    assert 420.0 <= snap['remaining'] <= 460.0
