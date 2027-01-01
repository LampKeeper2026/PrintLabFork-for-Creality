"""Creality Hi (260x260x300 mm, 0.4 mm nozzle, Epoxy Resin Plate) integration.

Provides Creality Print 7.x / 8.x+ environment & user-filament preset discovery,
warning-free native .3mf project building with (130, 130) bed centering, strict
Creality Print enum & geometry auditing, Klipper G-code startup checks, and
read-only LAN telemetry over Fluidd/Moonraker (4408/7125) or Creality OS
WebSocket (9999). Never initiates or auto-starts a physical print.
"""
from __future__ import annotations

import base64
import datetime as dt
import hashlib
import json
import math
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

import httpx

from . import core, workspace

NS_3MF = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02'
NS_PROD = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06'
NS = {'m': NS_3MF, 'p': NS_PROD}

BED_W = 260.0
BED_D = 260.0
BED_H = 300.0
BED_CX = 130.0
BED_CY = 130.0
DEFAULT_BED_TYPE = 'Epoxy Resin Plate'
SUPPORTED_BED_TYPES = (
    'Epoxy Resin Plate',
    'Textured PEI Plate',
    'High Temp Plate',
    'Cool Plate',
    'Engineering Plate',
)
SUPPORTED_NOZZLES = ('0.2', '0.4', '0.6', '0.8')

CREALITY_HI_SPEC: dict[str, Any] = {
    'model': 'Creality Hi',
    'printable_area': ['0x0', '260x0', '260x260', '0x260'],
    'printable_height': 300.0,
    'bed_center_mm': [BED_CX, BED_CY],
    'default_nozzle_mm': 0.4,
    'supported_nozzles_mm': [0.2, 0.4, 0.6, 0.8],
    'default_bed_type': DEFAULT_BED_TYPE,
    'supported_bed_types': list(SUPPORTED_BED_TYPES),
    'gcode_flavor': 'klipper',
    'kinematics': 'bed_y',
    'single_extruder_multi_material': True,
    'cfs_slots_per_unit': 4,
    'max_cfs_units': 4,
    'lan_ports': {
        'http_upload': 80,
        'fluidd_webui': 4408,
        'moonraker_api': 7125,
        'creality_ws': 9999,
        'camera_stream': 8000,
    },
}

# Verified against CrealityPrint_Slicer.dll (7.x / 8.0).
# OrcaSlicer-only values like seam_slope_type="contour" trigger reset warnings.
ALLOWED_ENUMS: dict[str, set[str]] = {
    'seam_slope_type': {'none', 'external', 'all'},
    'seam_position': {'nearest', 'aligned', 'back', 'random'},
    'brim_type': {'auto_brim', 'no_brim', 'outer_only', 'inner_only', 'outer_and_inner', 'painted'},
    'support_type': {'normal(auto)', 'tree(auto)', 'normal(manual)', 'tree(manual)'},
    'support_style': {
        'default', 'grid', 'snug', 'tree_slim', 'tree_strong', 'tree_hybrid', 'tree_organic',
    },
    'sparse_infill_pattern': {
        'gyroid', 'grid', 'cubic', 'adaptivecubic', 'alignedrectilinear', 'rectilinear',
        'triangles', 'honeycomb', '3dhoneycomb', 'lightning', 'crosshatch', 'monotonic',
        'monotonicline', 'concentric', 'zig-zag', 'supportcubic', 'octagramspiral', 'hilbertcurve',
    },
    'wall_generator': {'classic', 'arachne'},
    'curr_bed_type': set(SUPPORTED_BED_TYPES),
}

FILAMENT_LIST_KEYS = frozenset({
    'filament_settings_id', 'filament_type', 'filament_vendor', 'filament_colour',
    'default_filament_colour', 'nozzle_temperature', 'nozzle_temperature_initial_layer',
    'nozzle_temperature_range_low', 'nozzle_temperature_range_high',
    'textured_plate_temp', 'textured_plate_temp_initial_layer',
    'epoxy_resin_plate_temp', 'epoxy_resin_plate_temp_initial_layer',
    'hot_plate_temp', 'hot_plate_temp_initial_layer',
    'cool_plate_temp', 'cool_plate_temp_initial_layer',
    'eng_plate_temp', 'eng_plate_temp_initial_layer',
    'filament_max_volumetric_speed', 'filament_flow_ratio',
    'fan_min_speed', 'fan_max_speed', 'close_fan_the_first_x_layers',
    'full_fan_speed_layer', 'fan_cooling_layer_time', 'slow_down_layer_time',
    'slow_down_min_speed', 'slow_down_for_layer_cooling',
    'reduce_fan_stop_start_freq', 'overhang_fan_speed', 'overhang_fan_threshold',
    'additional_cooling_fan_speed', 'filament_retraction_length',
    'filament_retraction_speed', 'filament_deretraction_speed',
    'filament_retraction_minimum_travel', 'filament_retract_when_changing_layer',
    'filament_wipe', 'filament_wipe_distance', 'filament_z_hop',
    'filament_density', 'filament_cost', 'filament_diameter',
    'enable_pressure_advance', 'pressure_advance', 'chamber_temperature',
    'filament_soluble', 'filament_is_support', 'filament_minimal_purge_on_wipe_tower',
    'filament_shrink', 'filament_start_gcode', 'filament_end_gcode',
    'nozzle_diameter', 'compatible_printers', 'printable_area',
    'different_settings_to_system',
})

MUST_BE_LIST_KEYS = frozenset({
    'printable_area', 'nozzle_diameter', 'filament_settings_id', 'filament_type',
    'filament_colour', 'nozzle_temperature', 'nozzle_temperature_initial_layer',
    'filament_max_volumetric_speed', 'different_settings_to_system',
})

META_STRIP_KEYS = frozenset({
    'type', 'name', 'inherits', 'from', 'setting_id', 'instantiation',
    'is_custom_defined', 'base_id', 'version', 'description', 'filament_id',
})

MANDATORY_3MF_ENTRIES = (
    '[Content_Types].xml',
    '_rels/.rels',
    '3D/3dmodel.model',
    'Metadata/project_settings.config',
    'Metadata/model_settings.config',
    'Metadata/slice_info.config',
    'Metadata/creality.config',
)

CONTENT_TYPES_XML = """<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
 <Default Extension="png" ContentType="image/png"/>
 <Default Extension="gcode" ContentType="text/x.gcode"/>
 <Default Extension="config" ContentType="application/xml"/>
</Types>
"""

RELS_XML = """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
 <Relationship Target="/Metadata/thumbnail.png" Id="rel-2" Type="http://schemas.microsoft.com/package/2006/relationships/metadata/thumbnail"/>
</Relationships>
"""

SLICE_INFO_XML = """<?xml version="1.0" encoding="UTF-8"?>
<config>
  <header>
    <header_item key="X-CX-Client-Type" value="creality_print"/>
    <header_item key="X-CX-Client-Version" value="07.00.01.4212"/>
  </header>
</config>
"""

MATERIAL_DEFAULTS: dict[str, dict[str, Any]] = {
    'PETG': {
        'filament_type': ['PETG'],
        'filament_vendor': ['Generic'],
        'filament_colour': ['#FF7A00'],
        'default_filament_colour': ['#FF7A00'],
        'nozzle_temperature': ['250'],
        'nozzle_temperature_initial_layer': ['255'],
        'epoxy_resin_plate_temp': ['70'],
        'epoxy_resin_plate_temp_initial_layer': ['75'],
        'hot_plate_temp': ['70'],
        'hot_plate_temp_initial_layer': ['75'],
        'textured_plate_temp': ['70'],
        'textured_plate_temp_initial_layer': ['75'],
        'filament_max_volumetric_speed': ['20'],
        'filament_density': ['1.27'],
        'filament_diameter': ['1.75'],
        'enable_pressure_advance': ['1'],
        'pressure_advance': ['0.04'],
    },
    'PLA': {
        'filament_type': ['PLA'],
        'filament_vendor': ['Generic'],
        'filament_colour': ['#FFFFFF'],
        'default_filament_colour': ['#FFFFFF'],
        'nozzle_temperature': ['215'],
        'nozzle_temperature_initial_layer': ['220'],
        'epoxy_resin_plate_temp': ['55'],
        'epoxy_resin_plate_temp_initial_layer': ['60'],
        'hot_plate_temp': ['55'],
        'hot_plate_temp_initial_layer': ['60'],
        'textured_plate_temp': ['55'],
        'textured_plate_temp_initial_layer': ['60'],
        'filament_max_volumetric_speed': ['22'],
        'filament_density': ['1.24'],
        'filament_diameter': ['1.75'],
        'enable_pressure_advance': ['1'],
        'pressure_advance': ['0.035'],
    },
    'TPU': {
        'filament_type': ['TPU'],
        'filament_vendor': ['Generic'],
        'filament_colour': ['#1E1E1E'],
        'default_filament_colour': ['#1E1E1E'],
        'nozzle_temperature': ['230'],
        'nozzle_temperature_initial_layer': ['230'],
        'epoxy_resin_plate_temp': ['45'],
        'epoxy_resin_plate_temp_initial_layer': ['45'],
        'hot_plate_temp': ['45'],
        'hot_plate_temp_initial_layer': ['45'],
        'textured_plate_temp': ['45'],
        'textured_plate_temp_initial_layer': ['45'],
        'filament_max_volumetric_speed': ['3.0'],
        'filament_density': ['1.21'],
        'filament_diameter': ['1.75'],
        'enable_pressure_advance': ['1'],
        'pressure_advance': ['0.04'],
    },
    'ABS': {
        'filament_type': ['ABS'],
        'filament_vendor': ['Generic'],
        'filament_colour': ['#F1C40F'],
        'default_filament_colour': ['#F1C40F'],
        'nozzle_temperature': ['250'],
        'nozzle_temperature_initial_layer': ['255'],
        'epoxy_resin_plate_temp': ['95'],
        'epoxy_resin_plate_temp_initial_layer': ['100'],
        'hot_plate_temp': ['95'],
        'hot_plate_temp_initial_layer': ['100'],
        'textured_plate_temp': ['95'],
        'textured_plate_temp_initial_layer': ['100'],
        'filament_max_volumetric_speed': ['15'],
        'filament_density': ['1.04'],
        'filament_diameter': ['1.75'],
        'enable_pressure_advance': ['1'],
        'pressure_advance': ['0.035'],
    },
}


def tree_support_overrides(enable: bool, layer_height: str, material: str) -> dict[str, str]:
    """Creality Hi tuned tree_slim support gap parameters (PETG vs PLA/other)."""
    mat = str(material or '').upper()
    if 'PETG' in mat:
        z_dist = '0.20' if layer_height == '0.16' else '0.22'
        xy_dist = '0.4'
        if_spacing = '0.25'
        sup_speed = '120'
        if_speed = '60'
    else:
        z_dist = '0.18' if layer_height == '0.16' else '0.2'
        xy_dist = '0.35'
        if_spacing = '0.2'
        sup_speed = '150'
        if_speed = '80'
    return {
        'enable_support': '1' if enable else '0',
        'support_type': 'tree(auto)',
        'support_style': 'tree_slim',
        'support_on_build_plate_only': '1',
        'support_remove_small_overhang': '1',
        'support_threshold_angle': '30',
        'support_top_z_distance': z_dist,
        'support_bottom_z_distance': z_dist,
        'support_interface_top_layers': '2',
        'support_interface_spacing': if_spacing,
        'support_object_xy_distance': xy_dist,
        'support_speed': sup_speed,
        'support_interface_speed': if_speed,
        'tree_support_branch_angle': '45',
        'tree_support_branch_diameter': '2',
        'tree_support_branch_distance': '3',
        'tree_support_tip_diameter': '0.8',
        'tree_support_wall_count': '1',
        'tree_support_auto_brim': '1',
        'tree_support_brim_width': '3',
    }


PROCESS_ROLES: dict[str, dict[str, Any]] = {
    'petg_structural': {
        'base_process': '0.20mm Standard @Creality Hi 0.4 nozzle',
        'default_filament': 'ELEGOO RAPID PETG Orange @Creality Hi 0.4 nozzle',
        'material': 'PETG',
        'summary': 'Brackets, clamps, hinges, and load-bearing structural parts (4 walls, 40% gyroid)',
        'overrides': {
            'layer_height': '0.2', 'initial_layer_print_height': '0.2',
            'wall_loops': '4', 'top_shell_layers': '5', 'bottom_shell_layers': '4',
            'sparse_infill_density': '40%', 'sparse_infill_pattern': 'gyroid',
            'outer_wall_speed': '140', 'inner_wall_speed': '240', 'sparse_infill_speed': '240',
            'internal_solid_infill_speed': '210', 'top_surface_speed': '140',
            'initial_layer_speed': '35', 'initial_layer_infill_speed': '65',
            'xy_hole_compensation': '0.05', 'xy_contour_compensation': '0',
            'elefant_foot_compensation': '0.15',
            'seam_position': 'aligned', 'seam_slope_type': 'none', 'staggered_inner_seams': '1',
            'brim_type': 'no_brim', 'brim_width': '4', 'brim_object_gap': '0.15',
            'reduce_crossing_wall': '1',
            **tree_support_overrides(False, '0.2', 'PETG'),
        },
    },
    'petg_precision': {
        'base_process': '0.16mm Standard @Creality Hi 0.4 nozzle',
        'default_filament': 'ELEGOO RAPID PETG Orange @Creality Hi 0.4 nozzle',
        'material': 'PETG',
        'summary': 'Bearings, pins, sleeves, and precision sliding fits (0.16 mm, 4 walls, scarf seam)',
        'overrides': {
            'layer_height': '0.16', 'initial_layer_print_height': '0.2',
            'wall_loops': '4', 'top_shell_layers': '5', 'bottom_shell_layers': '4',
            'sparse_infill_density': '40%', 'sparse_infill_pattern': 'gyroid',
            'outer_wall_speed': '120', 'inner_wall_speed': '200', 'sparse_infill_speed': '200',
            'internal_solid_infill_speed': '180', 'top_surface_speed': '130',
            'initial_layer_speed': '35', 'initial_layer_infill_speed': '65',
            'xy_hole_compensation': '0.05', 'xy_contour_compensation': '0',
            'elefant_foot_compensation': '0.15',
            'seam_position': 'aligned', 'seam_slope_type': 'all', 'staggered_inner_seams': '1',
            'brim_type': 'outer_only', 'brim_width': '3', 'brim_object_gap': '0.15',
            'reduce_crossing_wall': '1',
            **tree_support_overrides(False, '0.16', 'PETG'),
        },
    },
    'petg_enclosure': {
        'base_process': '0.20mm Standard @Creality Hi 0.4 nozzle',
        'default_filament': 'ELEGOO RAPID PETG Orange @Creality Hi 0.4 nozzle',
        'material': 'PETG',
        'summary': 'Louvers, covers, and large thin-walled enclosure panels (3 walls, 25% gyroid)',
        'overrides': {
            'layer_height': '0.2', 'initial_layer_print_height': '0.2',
            'wall_loops': '3', 'top_shell_layers': '4', 'bottom_shell_layers': '4',
            'sparse_infill_density': '25%', 'sparse_infill_pattern': 'gyroid',
            'outer_wall_speed': '150', 'inner_wall_speed': '250', 'sparse_infill_speed': '250',
            'internal_solid_infill_speed': '220', 'top_surface_speed': '150',
            'initial_layer_speed': '35', 'initial_layer_infill_speed': '65',
            'xy_hole_compensation': '0.05', 'xy_contour_compensation': '0',
            'elefant_foot_compensation': '0.15',
            'seam_position': 'aligned', 'seam_slope_type': 'none', 'staggered_inner_seams': '1',
            'brim_type': 'no_brim', 'brim_width': '5', 'brim_object_gap': '0.15',
            'reduce_crossing_wall': '1',
            **tree_support_overrides(False, '0.2', 'PETG'),
        },
    },
    'pla_jig': {
        'base_process': '0.20mm Standard @Creality Hi 0.4 nozzle',
        'default_filament': 'ELEGOO RAPID PLA+ White @Creality Hi 0.4 nozzle',
        'material': 'PLA',
        'summary': 'Drill guides and rigid alignment jigs (4 walls, 30% gyroid, +0.08 mm hole comp)',
        'overrides': {
            'layer_height': '0.2', 'initial_layer_print_height': '0.2',
            'wall_loops': '4', 'top_shell_layers': '5', 'bottom_shell_layers': '4',
            'sparse_infill_density': '30%', 'sparse_infill_pattern': 'gyroid',
            'outer_wall_speed': '180', 'inner_wall_speed': '300', 'sparse_infill_speed': '270',
            'internal_solid_infill_speed': '240', 'top_surface_speed': '180',
            'initial_layer_speed': '45', 'initial_layer_infill_speed': '80',
            'xy_hole_compensation': '0.08', 'xy_contour_compensation': '0',
            'elefant_foot_compensation': '0.15',
            'seam_position': 'aligned', 'seam_slope_type': 'all', 'staggered_inner_seams': '1',
            'brim_type': 'outer_only', 'brim_width': '3', 'brim_object_gap': '0.15',
            'reduce_crossing_wall': '1',
            **tree_support_overrides(False, '0.2', 'PLA'),
        },
    },
    'pla_fast': {
        'base_process': '0.20mm Standard @Creality Hi 0.4 nozzle',
        'default_filament': 'ELEGOO RAPID PLA+ White @Creality Hi 0.4 nozzle',
        'material': 'PLA',
        'summary': 'Rapid test coupons and general prototypes (3 walls, 20% gyroid)',
        'overrides': {
            'layer_height': '0.2', 'initial_layer_print_height': '0.2',
            'wall_loops': '3', 'top_shell_layers': '4', 'bottom_shell_layers': '4',
            'sparse_infill_density': '20%', 'sparse_infill_pattern': 'gyroid',
            'outer_wall_speed': '200', 'inner_wall_speed': '300', 'sparse_infill_speed': '270',
            'internal_solid_infill_speed': '250', 'top_surface_speed': '200',
            'initial_layer_speed': '50', 'initial_layer_infill_speed': '90',
            'xy_hole_compensation': '0.06', 'xy_contour_compensation': '0',
            'elefant_foot_compensation': '0.15',
            'seam_position': 'aligned', 'seam_slope_type': 'none', 'staggered_inner_seams': '1',
            'brim_type': 'no_brim', 'brim_width': '3', 'brim_object_gap': '0.15',
            'reduce_crossing_wall': '1',
            **tree_support_overrides(False, '0.2', 'PLA'),
        },
    },
    'tpu_flexible': {
        'base_process': '0.20mm Standard @Creality Hi 0.4 nozzle',
        'default_filament': 'TINMORRY TPU 95A Black @Creality Hi 0.4 nozzle',
        'material': 'TPU',
        'summary': 'Vibration pads, gaskets, bumpers — external spool ONLY (never CFS)',
        'overrides': {
            'layer_height': '0.2', 'initial_layer_print_height': '0.2',
            'wall_loops': '3', 'top_shell_layers': '4', 'bottom_shell_layers': '4',
            'sparse_infill_density': '20%', 'sparse_infill_pattern': 'gyroid',
            'outer_wall_speed': '40', 'inner_wall_speed': '50', 'sparse_infill_speed': '50',
            'internal_solid_infill_speed': '45', 'top_surface_speed': '40',
            'initial_layer_speed': '25', 'initial_layer_infill_speed': '30',
            'default_acceleration': '2000', 'outer_wall_acceleration': '1500',
            'xy_hole_compensation': '0.05', 'xy_contour_compensation': '0',
            'elefant_foot_compensation': '0.15',
            'seam_position': 'back', 'seam_slope_type': 'none', 'staggered_inner_seams': '1',
            'brim_type': 'no_brim', 'brim_width': '0', 'brim_object_gap': '0.15',
            'reduce_crossing_wall': '1',
            'enable_support': '0',
        },
    },
    'abs_enclosure': {
        'base_process': '0.20mm Standard @Creality Hi 0.4 nozzle',
        'default_filament': 'eSUN ABS+ Yellow @Creality Hi 0.4 nozzle',
        'material': 'ABS',
        'summary': 'Heat-resistant functional parts (requires closed enclosure)',
        'overrides': {
            'layer_height': '0.2', 'initial_layer_print_height': '0.2',
            'wall_loops': '4', 'top_shell_layers': '5', 'bottom_shell_layers': '4',
            'sparse_infill_density': '35%', 'sparse_infill_pattern': 'gyroid',
            'outer_wall_speed': '120', 'inner_wall_speed': '200', 'sparse_infill_speed': '200',
            'internal_solid_infill_speed': '180', 'top_surface_speed': '120',
            'initial_layer_speed': '30', 'initial_layer_infill_speed': '50',
            'xy_hole_compensation': '0.08', 'xy_contour_compensation': '0',
            'elefant_foot_compensation': '0.15',
            'seam_position': 'aligned', 'seam_slope_type': 'none', 'staggered_inner_seams': '1',
            'brim_type': 'outer_only', 'brim_width': '5', 'brim_object_gap': '0.15',
            'reduce_crossing_wall': '1',
            **tree_support_overrides(False, '0.2', 'ABS'),
        },
    },
}


def _version_tuple(text: str) -> tuple[int, ...]:
    nums = [int(m) for m in re.findall(r'\d+', text)]
    return tuple(nums) if nums else (0,)


def normalize_printable_area(raw: Any) -> list[str]:
    """Normalize Creality Print comma-separated or list printable_area into ['0x0', ...]."""
    if isinstance(raw, list):
        return [str(p).strip() for p in raw if str(p).strip()]
    if isinstance(raw, str) and raw.strip():
        return [part.strip() for part in raw.split(',') if part.strip()]
    return list(CREALITY_HI_SPEC['printable_area'])


def is_creality_hi_model(value: Any) -> bool:
    name = str(value or '').strip().upper()
    name = re.sub(r'^CREALITY\s+', '', name)
    return name in {'HI', 'HI COMBO', 'CREALITY HI', 'CREALITY_HI', 'CREALITY HI COMBO'}


def find_creality_print_install(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Locate latest installed Creality Print 7.x / 8.x+ and its profiles directory."""
    cfg = cfg if cfg is not None else core.config()
    custom = cfg.get('creality_print_path')
    candidates: list[Path] = []
    if custom:
        p = Path(custom)
        candidates.append(p.parent if p.is_file() else p)
    if sys.platform == 'win32':
        programs = Path(os.environ.get('ProgramFiles', 'C:/Program Files'))
        base = programs / 'Creality'
        if base.is_dir():
            found = sorted(
                (d for d in base.glob('Creality Print*') if d.is_dir()),
                key=lambda d: _version_tuple(d.name),
                reverse=True,
            )
            candidates.extend(found)
    elif sys.platform == 'darwin':
        for root in (Path('/Applications'), Path.home() / 'Applications'):
            if root.is_dir():
                found = sorted(
                    (d for d in root.glob('Creality Print*.app') if d.is_dir()),
                    key=lambda d: _version_tuple(d.name),
                    reverse=True,
                )
                candidates.extend(found)
    for folder in candidates:
        if sys.platform == 'win32':
            exe = folder / 'CrealityPrint.exe'
            profiles = folder / 'resources/profiles/Creality'
            version_file = folder / 'resources/profiles/Creality.json'
        else:
            exe = folder / 'Contents/MacOS/CrealityPrint'
            profiles = folder / 'Contents/Resources/profiles/Creality'
            version_file = folder / 'Contents/Resources/profiles/Creality.json'
        if exe.is_file() or profiles.is_dir():
            preset_version = None
            if version_file.is_file():
                try:
                    preset_version = json.loads(version_file.read_text(encoding='utf-8')).get('version')
                except (OSError, ValueError):
                    pass
            return {
                'found': True,
                'install_dir': str(folder),
                'exe_path': str(exe) if exe.is_file() else None,
                'profiles_root': str(profiles.parent) if profiles.is_dir() else None,
                'creality_profiles_dir': str(profiles) if profiles.is_dir() else None,
                'version_label': folder.name,
                'preset_version': preset_version,
            }
    return {
        'found': False,
        'install_dir': None,
        'exe_path': None,
        'profiles_root': None,
        'creality_profiles_dir': None,
        'version_label': None,
        'preset_version': None,
    }


def _extract_creality_uid(ver_dir: Path) -> str | None:
    conf = ver_dir / 'Creality.conf'
    if conf.is_file():
        raw = conf.read_text(encoding='utf-8', errors='replace')
        cleaned = re.sub(r'#\s*MD5 checksum.*$', '', raw, flags=re.S)
        try:
            data = json.loads(cleaned)
            uid = (data.get('app') or {}).get('preset_folder') or (data.get('cloud') or {}).get('user_id')
            if uid and str(uid).strip():
                return str(uid).strip()
        except ValueError:
            # Windows paths in Creality.conf occasionally contain unescaped sequences;
            # fall back to strict key regex extraction.
            for key in ('preset_folder', 'user_id'):
                m = re.search(rf'"{key}"\s*:\s*"([^"]+)"', cleaned)
                if m and m.group(1).strip():
                    return m.group(1).strip()
    user_info = ver_dir / 'user_info.json'
    if user_info.is_file():
        try:
            uid = json.loads(user_info.read_text(encoding='utf-8', errors='replace')).get('userId')
            if uid and str(uid).strip():
                return str(uid).strip()
        except ValueError:
            pass
    return None


def find_creality_appdata(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Locate latest Creality Print AppData directory and active user preset folder."""
    cfg = cfg if cfg is not None else core.config()
    if cfg.get('creality_appdata_path'):
        ver_dir = Path(cfg['creality_appdata_path'])
        if ver_dir.is_dir():
            uid = _extract_creality_uid(ver_dir)
            return {
                'found': True,
                'version_dir': str(ver_dir),
                'version': ver_dir.name,
                'active_uid': uid,
                'user_dirs': _candidate_user_dirs(ver_dir, uid),
            }
    if sys.platform == 'win32':
        appdata = os.environ.get('APPDATA')
        root = Path(appdata) / 'Creality/Creality Print' if appdata else Path()
    elif sys.platform == 'darwin':
        root = Path.home() / 'Library/Application Support/Creality/Creality Print'
    else:
        root = Path.home() / '.config/Creality/Creality Print'
    if not root.is_dir():
        return {'found': False, 'version_dir': None, 'version': None, 'active_uid': None, 'user_dirs': []}
    versions = sorted(
        (d for d in root.iterdir() if d.is_dir() and re.match(r'^\d+\.\d+', d.name)),
        key=lambda d: _version_tuple(d.name),
        reverse=True,
    )
    if not versions:
        return {'found': False, 'version_dir': None, 'version': None, 'active_uid': None, 'user_dirs': []}
    ver_dir = versions[0]
    uid = _extract_creality_uid(ver_dir)
    return {
        'found': True,
        'version_dir': str(ver_dir),
        'version': ver_dir.name,
        'active_uid': uid,
        'user_dirs': _candidate_user_dirs(ver_dir, uid),
    }


def _candidate_user_dirs(ver_dir: Path, active_uid: str | None) -> list[str]:
    user_root = ver_dir / 'user'
    if not user_root.is_dir():
        return []
    ordered: list[Path] = []
    if active_uid and (user_root / active_uid).is_dir():
        ordered.append(user_root / active_uid)
    for child in sorted(user_root.iterdir()):
        if child.is_dir() and child.name != 'default' and child not in ordered:
            ordered.append(child)
    if (user_root / 'default').is_dir() and (user_root / 'default') not in ordered:
        ordered.append(user_root / 'default')
    return [str(p) for p in ordered]


def _resolve_profile_chain(data: dict[str, Any], system_dir: Path | None, seen: set[str] | None = None) -> dict[str, Any]:
    seen = seen or set()
    parent_name = data.get('inherits')
    merged: dict[str, Any] = {}
    if parent_name and isinstance(parent_name, str) and system_dir and system_dir.is_dir() and parent_name not in seen:
        seen.add(parent_name)
        candidate = system_dir / f'{parent_name}.json'
        if not candidate.is_file():
            for p in system_dir.glob('*.json'):
                try:
                    row = json.loads(p.read_text(encoding='utf-8'))
                except (OSError, ValueError):
                    continue
                if row.get('name') == parent_name:
                    candidate = p
                    break
        if candidate.is_file():
            try:
                parent_data = json.loads(candidate.read_text(encoding='utf-8'))
                merged = _resolve_profile_chain(parent_data, system_dir, seen)
            except (OSError, ValueError):
                pass
    merged.update(data)
    return merged


def _first_scalar(value: Any, default: Any = None) -> Any:
    if isinstance(value, list):
        return value[0] if value else default
    return value if value is not None else default


def list_user_filaments(cfg: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """List Creality Hi custom user filament presets from Creality Print AppData and local catalog."""
    cfg = cfg if cfg is not None else core.config()
    install = find_creality_print_install(cfg)
    appdata = find_creality_appdata(cfg)
    sys_fil_dir = Path(install['creality_profiles_dir']) / 'filament' if install.get('creality_profiles_dir') else None
    seen_names: set[str] = set()
    rows: list[dict[str, Any]] = []

    def add_preset(raw: dict[str, Any], source_path: str, origin: str) -> None:
        name = str(raw.get('name') or '').strip()
        if not name or name in seen_names:
            return
        resolved = _resolve_profile_chain(raw, sys_fil_dir)
        compatible = resolved.get('compatible_printers') or []
        if compatible and not any('creality hi' in str(c).lower() for c in compatible) and 'creality hi' not in name.lower():
            return
        seen_names.add(name)
        mat = str(_first_scalar(resolved.get('filament_type'), 'PLA')).strip()
        vendor = str(_first_scalar(resolved.get('filament_vendor'), '')).strip() or name.split(' ')[0]
        color = str(_first_scalar(resolved.get('default_filament_colour') or resolved.get('filament_colour'), '#CCCCCC')).strip()
        if color and not color.startswith('#'):
            color = '#' + color
        nozzle_temp = _first_scalar(resolved.get('nozzle_temperature'))
        nozzle_init = _first_scalar(resolved.get('nozzle_temperature_initial_layer'), nozzle_temp)
        bed_temp = _first_scalar(
            resolved.get('epoxy_resin_plate_temp')
            or resolved.get('textured_plate_temp')
            or resolved.get('hot_plate_temp')
        )
        bed_init = _first_scalar(
            resolved.get('epoxy_resin_plate_temp_initial_layer')
            or resolved.get('textured_plate_temp_initial_layer')
            or resolved.get('hot_plate_temp_initial_layer'),
            bed_temp,
        )
        mvs = _first_scalar(resolved.get('filament_max_volumetric_speed'))
        pa = _first_scalar(resolved.get('pressure_advance'))
        cost = _first_scalar(resolved.get('filament_cost'))
        density = _first_scalar(resolved.get('filament_density'))
        cfs_compatible = 'TPU' not in mat.upper() and 'FLEX' not in mat.upper()
        rows.append({
            'id': 'cp-' + hashlib.sha1(name.encode('utf-8')).hexdigest()[:10],
            'name': name,
            'brand': vendor,
            'material': mat,
            'subtype': name.replace('@Creality Hi 0.4 nozzle', '').strip(),
            'color_name': name.replace('@Creality Hi 0.4 nozzle', '').strip(),
            'rgba': color.lstrip('#').upper(),
            'color_hex': color.upper(),
            'nozzle_temp': nozzle_temp,
            'nozzle_temp_initial': nozzle_init,
            'bed_temp': bed_temp,
            'bed_temp_initial': bed_init,
            'max_volumetric_speed': mvs,
            'pressure_advance': pa,
            'cost_per_kg': cost,
            'density': density,
            'cfs_compatible': cfs_compatible,
            'feeding_note': 'CFS / External spool OK' if cfs_compatible else 'External spool ONLY (do not load TPU into CFS)',
            'data_origin': origin,
            'source_path': source_path,
            'resolved': resolved,
        })

    for user_dir in appdata.get('user_dirs', []):
        fil_dir = Path(user_dir) / 'filament'
        if not fil_dir.is_dir():
            continue
        for p in sorted(fil_dir.glob('*.json')):
            if p.is_symlink():
                continue
            try:
                raw = json.loads(p.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                continue
            if isinstance(raw, dict):
                raw.setdefault('name', p.stem)
                add_preset(raw, str(p), 'creality_print_user_preset')

    local_catalog = core.ROOT / 'Library/Materials/creality-filaments.json'
    if local_catalog.is_file() and not local_catalog.is_symlink():
        try:
            catalog = json.loads(local_catalog.read_text(encoding='utf-8'))
            entries = catalog.get('filaments', catalog) if isinstance(catalog, dict) else catalog
            if isinstance(entries, list):
                for entry in entries:
                    if isinstance(entry, dict) and entry.get('name'):
                        add_preset(entry, str(local_catalog), 'local_creality_catalog')
        except (OSError, ValueError):
            pass

    return rows


def inventory(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return PrintLab-compatible read-only filament inventory backed by Creality Print presets."""
    presets = list_user_filaments(cfg)
    items = []
    for row in presets:
        items.append({
            'id': row['id'],
            'name': row['name'],
            'brand': row['brand'],
            'material': row['material'],
            'subtype': row['subtype'],
            'color_name': row['color_name'],
            'rgba': row['rgba'],
            'english_label': f"{row['brand']} {row['material']} — {row['subtype']}",
            'label_weight': 1000,
            'remaining_weight': None,
            'remaining_percent': None,
            'estimated_remaining_weight': None,
            'estimated_remaining_percent': None,
            'quantity_basis': 'preset_catalog_only',
            'measured': False,
            'actual_remaining_weight': None,
            'actual_remaining_percent': None,
            'quantity_note': 'Creality Print ローカルフィラメント定義（実残量は未計量）。TPU は外部スプール専用。',
            'cfs_compatible': row['cfs_compatible'],
            'nozzle_temp': row['nozzle_temp'],
            'bed_temp': row['bed_temp'],
            'max_volumetric_speed': row['max_volumetric_speed'],
            'pressure_advance': row['pressure_advance'],
            'data_origin': row['data_origin'],
            'possible_duplicate_ids': [],
            'identity_note': None,
        })
    return {
        'state': 'online' if items else 'unavailable',
        'kind': 'creality_print_presets',
        'items': items,
        'updated_at': core.now() if items else None,
        'quantity_note': 'Creality Print 登録済みフィラメント定義を表示しています。実際の残量グラムは現物計量で確認してください。',
    }


def _find_filament_preset(name: str | None, role_key: str, cfg: dict[str, Any] | None = None) -> tuple[str, dict[str, Any]]:
    role = PROCESS_ROLES[role_key]
    target = name or role['default_filament']
    presets = list_user_filaments(cfg)
    for row in presets:
        if row['name'] == target or row['name'].lower() == target.lower():
            return row['name'], row['resolved']
    for row in presets:
        if target.lower() in row['name'].lower():
            return row['name'], row['resolved']
    # Fallback to clean material defaults if preset is not locally installed.
    mat = role['material'].upper()
    fallback = dict(MATERIAL_DEFAULTS.get(mat, MATERIAL_DEFAULTS['PETG']))
    fallback['filament_settings_id'] = [target]
    return target, fallback


def _load_system_machine_and_process(role_key: str, cfg: dict[str, Any] | None = None) -> tuple[dict[str, Any], dict[str, Any]]:
    install = find_creality_print_install(cfg)
    role = PROCESS_ROLES[role_key]
    machine: dict[str, Any] = {
        'printer_model': 'Creality Hi',
        'printer_settings_id': 'Creality Hi 0.4 nozzle',
        'printer_variant': '0.4',
        'nozzle_diameter': ['0.4'],
        'printable_area': list(CREALITY_HI_SPEC['printable_area']),
        'printable_height': '300',
        'gcode_flavor': 'klipper',
        'curr_bed_type': DEFAULT_BED_TYPE,
        'machine_start_gcode': (
            'M140 S0\nM104 S0\n'
            'START_PRINT EXTRUDER_TEMP=[nozzle_temperature_initial_layer] '
            'BED_TEMP=[bed_temperature_initial_layer_single]\n'
            'T[initial_no_support_extruder]\n'
            'M104 S[nozzle_temperature_initial_layer]\n'
        ),
        'machine_end_gcode': 'G1 X0 Y180 F8000\nEND_PRINT',
        'layer_change_gcode': ';AFTER_LAYER_CHANGE\n;[layer_z]',
        'before_layer_change_gcode': ';BEFORE_LAYER_CHANGE\n;[layer_z]\nG92 E0\n',
        'change_filament_gcode': 'G1 X260 Y180 F30000',
        'time_lapse_gcode': '',
    }
    process: dict[str, Any] = {
        'print_settings_id': role['base_process'],
        'wall_generator': 'classic',
    }
    creality_dir = Path(install['creality_profiles_dir']) if install.get('creality_profiles_dir') else None
    if creality_dir and creality_dir.is_dir():
        m_file = creality_dir / 'machine/Creality Hi 0.4 nozzle.json'
        if m_file.is_file():
            try:
                resolved_m = _resolve_profile_chain(json.loads(m_file.read_text(encoding='utf-8')), m_file.parent)
                machine.update(resolved_m)
                machine['printable_area'] = normalize_printable_area(machine.get('printable_area'))
            except (OSError, ValueError):
                pass
        p_file = creality_dir / 'process' / f"{role['base_process']}.json"
        if p_file.is_file():
            try:
                resolved_p = _resolve_profile_chain(json.loads(p_file.read_text(encoding='utf-8')), p_file.parent)
                process.update(resolved_p)
            except (OSError, ValueError):
                pass
    return machine, process


def _normalize_project_settings(raw: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, val in raw.items():
        if key in META_STRIP_KEYS:
            continue
        if key == 'printable_area':
            out[key] = normalize_printable_area(val)
            continue
        if key == 'different_settings_to_system':
            if isinstance(val, list) and len(val) == 3:
                out[key] = [str(x) for x in val]
            else:
                out[key] = ['', '', '']
            continue
        if key in FILAMENT_LIST_KEYS:
            if isinstance(val, list):
                out[key] = [str(x) for x in val] if val else ['']
            else:
                out[key] = [str(val)]
        else:
            if isinstance(val, list):
                out[key] = str(val[0]) if val else ''
            elif isinstance(val, bool):
                out[key] = '1' if val else '0'
            else:
                out[key] = str(val)
    density = str(out.get('sparse_infill_density', '25%')).strip()
    if density and not density.endswith('%'):
        out['sparse_infill_density'] = density + '%'
    out['from'] = 'project'
    out['version'] = '2.0.0'
    out['printer_model'] = 'Creality Hi'
    out['printer_settings_id'] = 'Creality Hi 0.4 nozzle'
    out['printer_variant'] = '0.4'
    out['nozzle_diameter'] = ['0.4']
    out['printable_area'] = list(CREALITY_HI_SPEC['printable_area'])
    out['printable_height'] = '300'
    out.setdefault('different_settings_to_system', ['', '', ''])
    return out


def _make_creality_config_xml() -> str:
    today = dt.date.today().isoformat()
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<config>
    <metadata key="Company" value="Creality"/>
    <metadata key="Application" value="Creality_Print"/>
    <metadata key="AppVersion" value="7.0.1.4212"/>
    <metadata key="AppStage" value="Release"/>
    <metadata key="FileVersion" value="1.0"/>
    <metadata key="FileType" value="Undefined"/>
    <metadata key="CreationDate" value="{today}"/>
</config>
"""


def _load_parts_from_mesh(path: Path) -> list[dict[str, Any]]:
    import numpy as np
    import trimesh

    loaded = trimesh.load(str(path), force='scene', allow_remote=False)
    parts: list[dict[str, Any]] = []
    if isinstance(loaded, trimesh.Scene):
        nodes = list(loaded.graph.nodes_geometry)
        for idx, node_name in enumerate(nodes):
            matrix, geom_id = loaded.graph[node_name]
            geom = loaded.geometry.get(geom_id)
            if not isinstance(geom, trimesh.Trimesh) or not len(geom.faces):
                continue
            m = geom.copy()
            if path.suffix.lower() == '.3mf':
                try:
                    m.convert_units('mm', guess=False)
                except (ValueError, KeyError):
                    pass
            m.apply_transform(matrix)
            raw_label = str(node_name or geom_id or '')
            if raw_label.lower().endswith(('.stl', '.3mf', '.obj')):
                raw_label = Path(raw_label).stem
            if len(nodes) == 1 and (not raw_label or raw_label.lower().startswith(('geometry_', 'mesh'))):
                raw_label = path.stem
            clean_name = re.sub(r'[^\w\-]+', '_', raw_label).strip('_')
            parts.append({'name': clean_name or f'{path.stem}_{idx + 1}', 'mesh': m})
    elif isinstance(loaded, trimesh.Trimesh) and len(loaded.faces):
        m = loaded.copy()
        if path.suffix.lower() == '.3mf':
            try:
                m.convert_units('mm', guess=False)
            except (ValueError, KeyError):
                pass
        parts.append({'name': re.sub(r'[^\w\-]+', '_', path.stem).strip('_') or 'Part_1', 'mesh': m})
    if not parts:
        raise core.WorkflowError(f'No usable 3D mesh geometry found in {path}')
    for part in parts:
        verts = np.asarray(part['mesh'].vertices, dtype=float)
        if not np.isfinite(verts).all():
            raise core.WorkflowError(f"Non-finite vertices in part {part['name']}")
    return parts


def _normalize_and_pack_parts(parts: list[dict[str, Any]], gap_mm: float, margin_mm: float) -> list[dict[str, Any]]:
    """Center each part at local XY=(0,0), Z_min=0, shelf-pack, and center group on (130, 130)."""
    import numpy as np

    normalized = []
    for part in parts:
        m = part['mesh'].copy()
        bounds = m.bounds
        cx = (bounds[0][0] + bounds[1][0]) / 2.0
        cy = (bounds[0][1] + bounds[1][1]) / 2.0
        zmin = bounds[0][2]
        m.apply_translation([-cx, -cy, -zmin])
        ext = m.extents
        normalized.append({
            'name': part['name'],
            'mesh': m,
            'dx': float(ext[0]),
            'dy': float(ext[1]),
            'dz': float(ext[2]),
            'volume_mm3': float(abs(m.volume)),
        })

    # Shelf packing sorted by descending Y depth for compact placement.
    usable_w = BED_W - 2.0 * margin_mm
    ordered = sorted(normalized, key=lambda r: (-r['dy'], -r['dx']))
    x_cursor = 0.0
    y_cursor = 0.0
    row_h = 0.0
    placed = []
    for item in ordered:
        if x_cursor > 0 and x_cursor + item['dx'] > usable_w:
            x_cursor = 0.0
            y_cursor += row_h + gap_mm
            row_h = 0.0
        px = x_cursor + item['dx'] / 2.0
        py = y_cursor + item['dy'] / 2.0
        placed.append({**item, 'px': px, 'py': py})
        x_cursor += item['dx'] + gap_mm
        row_h = max(row_h, item['dy'])

    min_x = min(p['px'] - p['dx'] / 2.0 for p in placed)
    max_x = max(p['px'] + p['dx'] / 2.0 for p in placed)
    min_y = min(p['py'] - p['dy'] / 2.0 for p in placed)
    max_y = max(p['py'] + p['dy'] / 2.0 for p in placed)
    group_cx = (min_x + max_x) / 2.0
    group_cy = (min_y + max_y) / 2.0
    shift_x = BED_CX - group_cx
    shift_y = BED_CY - group_cy
    for p in placed:
        p['cx'] = round(p['px'] + shift_x, 4)
        p['cy'] = round(p['py'] + shift_y, 4)
        verts = np.asarray(p['mesh'].vertices, dtype=float)
        p['world_min'] = [float(verts[:, 0].min() + p['cx']), float(verts[:, 1].min() + p['cy']), float(verts[:, 2].min())]
        p['world_max'] = [float(verts[:, 0].max() + p['cx']), float(verts[:, 1].max() + p['cy']), float(verts[:, 2].max())]
    return placed


def _render_layout_preview(placed: list[dict[str, Any]], color_hex: str, plate_name: str, out_path: Path | None = None) -> bytes:
    from io import BytesIO
    from PIL import Image, ImageDraw

    scale = 2  # 2 px/mm => 520x520 px for 260x260 mm Creality Hi bed
    size = int(BED_W * scale)
    img = Image.new('RGB', (size, size), (24, 28, 34))
    draw = ImageDraw.Draw(img)

    # 10 mm engineering grid & 10 mm safety margin border
    for mm in range(0, int(BED_W) + 1, 10):
        px = mm * scale
        col = (46, 54, 64) if mm % 50 == 0 else (33, 39, 47)
        draw.line([(px, 0), (px, size)], fill=col, width=1)
        draw.line([(0, px), (size, px)], fill=col, width=1)
    m = 10 * scale
    draw.rectangle([m, m, size - m, size - m], outline=(82, 118, 98), width=1)
    cx, cy = int(BED_CX * scale), int(BED_CY * scale)
    draw.line([(cx - 10, cy), (cx + 10, cy)], fill=(120, 210, 160), width=1)
    draw.line([(cx, cy - 10), (cx, cy + 10)], fill=(120, 210, 160), width=1)

    hex_clean = color_hex.lstrip('#')
    if len(hex_clean) >= 6:
        fill_rgb = tuple(int(hex_clean[i:i + 2], 16) for i in (0, 2, 4))
    else:
        fill_rgb = (255, 122, 0)

    for p in placed:
        x0 = int(p['world_min'][0] * scale)
        x1 = int(p['world_max'][0] * scale)
        # Flip Y so +Y is toward back of bed (top of image)
        y0 = int((BED_D - p['world_max'][1]) * scale)
        y1 = int((BED_D - p['world_min'][1]) * scale)
        draw.rectangle([x0, y0, x1, y1], fill=fill_rgb, outline=(245, 245, 245), width=2)
        draw.text((x0 + 4, y0 + 4), p['name'][:22], fill=(18, 22, 26))

    draw.text((8, 6), f'Creality Hi 260x260 | {plate_name[:34]}', fill=(215, 225, 232))
    buf = BytesIO()
    img.save(buf, format='PNG')
    png = buf.getvalue()
    if out_path is not None:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(png)
    return png


def _build_3dmodel_xml(placed: list[dict[str, Any]], color_hex: str) -> str:
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        f'<model unit="millimeter" xml:lang="en-US" xmlns="{NS_3MF}">',
        ' <metadata name="Application">Creality_Print V7.0.1.4212 Release</metadata>',
        ' <metadata name="BambuStudio:3mfVersion">1</metadata>',
        ' <resources>',
        '  <basematerials id="1">',
    ]
    for p in placed:
        safe_name = p['name'].replace('&', '&amp;').replace('"', '&quot;')
        lines.append(f'   <base name="{safe_name}" displaycolor="{color_hex}"/>')
    lines.append('  </basematerials>')
    for idx, p in enumerate(placed):
        oid = idx + 2
        safe_name = p['name'].replace('&', '&amp;').replace('"', '&quot;')
        lines.append(f'  <object id="{oid}" type="model" name="{safe_name}" pid="1" pindex="{idx}">')
        lines.append('   <mesh>')
        lines.append('    <vertices>')
        for v in p['mesh'].vertices:
            lines.append(f'     <vertex x="{v[0]:.6f}" y="{v[1]:.6f}" z="{v[2]:.6f}"/>')
        lines.append('    </vertices>')
        lines.append('    <triangles>')
        for f in p['mesh'].faces:
            lines.append(f'     <triangle v1="{int(f[0])}" v2="{int(f[1])}" v3="{int(f[2])}"/>')
        lines.append('    </triangles>')
        lines.append('   </mesh>')
        lines.append('  </object>')
    lines.append(' </resources>')
    lines.append(' <build>')
    for idx, p in enumerate(placed):
        oid = idx + 2
        lines.append(f'  <item objectid="{oid}" transform="1 0 0 0 1 0 0 0 1 {p["cx"]:.4f} {p["cy"]:.4f} 0" printable="1"/>')
    lines.append(' </build>')
    lines.append('</model>')
    return '\n'.join(lines) + '\n'


def _build_model_settings_xml(placed: list[dict[str, Any]], plate_name: str) -> str:
    safe_plate = plate_name.replace('&', '&amp;').replace('"', '&quot;')
    lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<config>']
    for idx, p in enumerate(placed):
        oid = idx + 2
        safe_name = p['name'].replace('&', '&amp;').replace('"', '&quot;')
        lines.append(f'  <object id="{oid}">')
        lines.append(f'    <metadata key="name" value="{safe_name}"/>')
        lines.append('    <metadata key="extruder" value="1"/>')
        lines.append('  </object>')
    lines.extend([
        '  <plate>',
        '    <metadata key="plater_id" value="1"/>',
        f'    <metadata key="plater_name" value="{safe_plate}"/>',
        '    <metadata key="locked" value="false"/>',
        '    <metadata key="thumbnail_file" value="Metadata/thumbnail.png"/>',
    ])
    for idx, _p in enumerate(placed):
        oid = idx + 2
        lines.extend([
            '    <model_instance>',
            f'      <metadata key="object_id" value="{oid}"/>',
            '      <metadata key="instance_id" value="0"/>',
            f'      <metadata key="identify_id" value="{100 + idx}"/>',
            '    </model_instance>',
        ])
    lines.extend(['  </plate>', '</config>'])
    return '\n'.join(lines) + '\n'


def build_3mf(
    input_paths: list[Path],
    output_path: Path,
    *,
    filament: str | None = None,
    role: str = 'petg_structural',
    bed_type: str = DEFAULT_BED_TYPE,
    support: str | None = None,
    seam: str | None = None,
    xy_hole: float | None = None,
    gap_mm: float = 9.0,
    margin_mm: float = 10.0,
    plate_name: str | None = None,
    preview_path: Path | None = None,
    process_overrides: dict[str, Any] | None = None,
    cad_volumes: dict[str, float] | None = None,
    cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Generate and strictly audit a native Creality Print 7.x/8.x .3mf project for Creality Hi."""
    if role not in PROCESS_ROLES:
        raise core.WorkflowError(f'Unknown Creality Hi process role: {role}. Choices: {", ".join(sorted(PROCESS_ROLES))}')
    if bed_type not in SUPPORTED_BED_TYPES:
        raise core.WorkflowError(f'Unsupported Creality Hi bed type: {bed_type}')
    parts: list[dict[str, Any]] = []
    for src in input_paths:
        parts.extend(_load_parts_from_mesh(Path(src)))
    placed = _normalize_and_pack_parts(parts, gap_mm=gap_mm, margin_mm=margin_mm)

    machine, process = _load_system_machine_and_process(role, cfg)
    fil_name, fil_data = _find_filament_preset(filament, role, cfg)
    role_spec = PROCESS_ROLES[role]

    merged: dict[str, Any] = {}
    merged.update(machine)
    merged.update(process)
    merged.update(fil_data)
    merged.update(role_spec['overrides'])
    merged['curr_bed_type'] = bed_type
    merged['filament_settings_id'] = [fil_name]
    merged['print_settings_id'] = role_spec['base_process']

    if support in {'on', 'off'}:
        layer_h = str(merged.get('layer_height', '0.2'))
        merged.update(tree_support_overrides(support == 'on', layer_h, role_spec['material']))
    if seam:
        if ':' in seam:
            s_pos, s_slope = seam.split(':', 1)
        else:
            s_pos, s_slope = seam, merged.get('seam_slope_type', 'none')
        if s_pos not in ALLOWED_ENUMS['seam_position']:
            raise core.WorkflowError(f'Invalid seam_position: {s_pos}')
        if s_slope not in ALLOWED_ENUMS['seam_slope_type']:
            raise core.WorkflowError(
                f'Invalid Creality Print seam_slope_type "{s_slope}"; allowed: none, external, all (OrcaSlicer contour* values trigger warnings)'
            )
        merged['seam_position'] = s_pos
        merged['seam_slope_type'] = s_slope
    if xy_hole is not None:
        merged['xy_hole_compensation'] = f'{float(xy_hole):.3f}'.rstrip('0').rstrip('.') or '0'
    if process_overrides:
        merged.update(process_overrides)

    color_hex = str(_first_scalar(merged.get('default_filament_colour') or merged.get('filament_colour'), '#FF7A00')).strip()
    if not color_hex.startswith('#'):
        color_hex = '#' + color_hex
    merged['filament_colour'] = [color_hex]
    merged['default_filament_colour'] = [color_hex]

    settings = _normalize_project_settings(merged)
    name = plate_name or output_path.stem
    thumb_bytes = _render_layout_preview(placed, color_hex, name, preview_path)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output_path, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr('[Content_Types].xml', CONTENT_TYPES_XML)
        zf.writestr('_rels/.rels', RELS_XML)
        zf.writestr('3D/3dmodel.model', _build_3dmodel_xml(placed, color_hex))
        zf.writestr('Metadata/project_settings.config', json.dumps(settings, ensure_ascii=False, indent=2) + '\n')
        zf.writestr('Metadata/model_settings.config', _build_model_settings_xml(placed, name))
        zf.writestr('Metadata/slice_info.config', SLICE_INFO_XML)
        zf.writestr('Metadata/creality.config', _make_creality_config_xml())
        zf.writestr('Metadata/thumbnail.png', thumb_bytes)

    audit_result = audit_3mf(output_path, cad_volumes=cad_volumes, min_margin_mm=min(margin_mm, 6.0), min_gap_mm=min(gap_mm, 8.0))
    if not audit_result['ok']:
        raise core.WorkflowError('Creality Hi 3MF audit failed: ' + '; '.join(audit_result['errors']))
    return {
        'path': str(output_path),
        'sha256': core.digest(output_path),
        'plate_name': name,
        'printer_model': 'Creality Hi',
        'bed_type': bed_type,
        'role': role,
        'filament': fil_name,
        'color_hex': color_hex,
        'parts': [{'name': p['name'], 'center_xy': [p['cx'], p['cy']],
                   'dimensions_mm': [round(p['dx'], 3), round(p['dy'], 3), round(p['dz'], 3)],
                   'volume_mm3': round(p['volume_mm3'], 3)} for p in placed],
        'preview_path': str(preview_path) if preview_path else None,
        'audit': audit_result,
        'sliced': False,
        'purpose': 'Native Creality Print 7.x/8.x editable project for Creality Hi; review in Creality Print before printing',
    }


def _parse_transform(tf_str: str | None) -> tuple[float, ...]:
    if not tf_str:
        return (1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0)
    vals = [float(x) for x in tf_str.strip().split()]
    if len(vals) != 12:
        raise ValueError(f'Expected 12 transform floats, got {len(vals)}')
    return tuple(vals)


def _apply_transform(pt: tuple[float, float, float], m: tuple[float, ...]) -> tuple[float, float, float]:
    x, y, z = pt
    return (
        x * m[0] + y * m[3] + z * m[6] + m[9],
        x * m[1] + y * m[4] + z * m[7] + m[10],
        x * m[2] + y * m[5] + z * m[8] + m[11],
    )


def _signed_volume_mm3(verts: list[tuple[float, float, float]], tris: list[tuple[int, int, int]]) -> float:
    vol6 = 0.0
    for i0, i1, i2 in tris:
        x0, y0, z0 = verts[i0]
        x1, y1, z1 = verts[i1]
        x2, y2, z2 = verts[i2]
        vol6 += x0 * (y1 * z2 - y2 * z1) - y0 * (x1 * z2 - x2 * z1) + z0 * (x1 * y2 - x2 * y1)
    return abs(vol6) / 6.0


def audit_3mf(
    path: Path,
    *,
    cad_volumes: dict[str, float] | None = None,
    min_margin_mm: float = 6.0,
    min_gap_mm: float = 8.0,
    max_volume_diff_pct: float = 0.5,
) -> dict[str, Any]:
    """Audit a Creality Print 7.x/8.x .3mf for Creality Hi compliance (0 errors, 0 warnings target)."""
    path = Path(path)
    errors: list[str] = []
    warnings: list[str] = []
    part_reports: list[dict[str, Any]] = []

    if not path.is_file():
        return {'ok': False, 'path': str(path), 'errors': ['File not found'], 'warnings': [], 'parts': []}

    try:
        with zipfile.ZipFile(path) as zf:
            bad = zf.testzip()
            if bad is not None:
                errors.append(f'Corrupt ZIP entry: {bad}')
            names = set(zf.namelist())
            for req in MANDATORY_3MF_ENTRIES:
                if req not in names:
                    errors.append(f'Missing mandatory Creality Print entry: {req}')

            settings: dict[str, Any] = {}
            if 'Metadata/project_settings.config' in names:
                try:
                    settings = json.loads(zf.read('Metadata/project_settings.config').decode('utf-8'))
                except (ValueError, UnicodeDecodeError) as exc:
                    errors.append(f'Invalid project_settings.config JSON: {exc}')

            if settings:
                if not is_creality_hi_model(settings.get('printer_model')):
                    errors.append(f"printer_model must be Creality Hi, got {settings.get('printer_model')!r}")
                area = normalize_printable_area(settings.get('printable_area'))
                if area != CREALITY_HI_SPEC['printable_area']:
                    errors.append(f'printable_area must be 260x260 Creality Hi bed, got {area}')
                if str(settings.get('printable_height')) != '300':
                    errors.append(f"printable_height must be '300', got {settings.get('printable_height')!r}")
                for key in MUST_BE_LIST_KEYS:
                    if key in settings and not isinstance(settings[key], list):
                        errors.append(f'{key} must be a list in project_settings.config')
                for key, allowed in ALLOWED_ENUMS.items():
                    if key in settings:
                        val = settings[key]
                        if isinstance(val, list):
                            val = val[0] if val else ''
                        if str(val) not in allowed:
                            errors.append(f'Invalid Creality Print enum {key}={val!r}; allowed: {sorted(allowed)}')
                density = settings.get('sparse_infill_density')
                if density is not None and not str(density).strip().endswith('%'):
                    errors.append(f'sparse_infill_density must include % suffix, got {density!r}')

            for xml_entry in ('[Content_Types].xml', '_rels/.rels', 'Metadata/model_settings.config',
                              'Metadata/slice_info.config', 'Metadata/creality.config'):
                if xml_entry in names:
                    try:
                        ET.fromstring(zf.read(xml_entry))
                    except ET.ParseError as exc:
                        errors.append(f'Malformed XML in {xml_entry}: {exc}')

            if '3D/3dmodel.model' in names:
                try:
                    root = ET.fromstring(zf.read('3D/3dmodel.model'))
                    objects = {obj.attrib.get('id'): obj for obj in root.findall('.//m:resources/m:object', NS)}
                    items = root.findall('.//m:build/m:item', NS)
                    if not items:
                        errors.append('No <item> entries in 3D/3dmodel.model <build>')
                    sub_cache: dict[str, dict[str, ET.Element]] = {}

                    def _compose_tf(outer: tuple[float, ...], inner: tuple[float, ...]) -> tuple[float, ...]:
                        # 3MF affine transforms apply row-vector v' = v * M_inner * M_outer
                        m1 = [inner[0:3], inner[3:6], inner[6:9], inner[9:12]]
                        m2 = [outer[0:3], outer[3:6], outer[6:9], outer[9:12]]
                        out: list[float] = []
                        for r in range(3):
                            for c in range(3):
                                out.append(m1[r][0]*m2[0][c] + m1[r][1]*m2[1][c] + m1[r][2]*m2[2][c])
                        for c in range(3):
                            out.append(m1[3][0]*m2[0][c] + m1[3][1]*m2[1][c] + m1[3][2]*m2[2][c] + m2[3][c])
                        return tuple(out)

                    resolved_meshes: list[tuple[str, str, ET.Element, tuple[float, ...]]] = []
                    for item in items:
                        oid = item.attrib.get('objectid')
                        obj = objects.get(oid)
                        if obj is None:
                            errors.append(f'Build item references missing objectid={oid}')
                            continue
                        tf = _parse_transform(item.attrib.get('transform'))
                        mesh = obj.find('m:mesh', NS)
                        if mesh is not None:
                            resolved_meshes.append((oid or '', obj.attrib.get('name', f'object_{oid}'), mesh, tf))
                            continue
                        for comp in obj.findall('m:components/m:component', NS):
                            cpath = comp.attrib.get(f'{{{NS_PROD}}}path', '').lstrip('/')
                            coid = comp.attrib.get('objectid')
                            ctf = _compose_tf(tf, _parse_transform(comp.attrib.get('transform')))
                            if cpath and cpath in names:
                                if cpath not in sub_cache:
                                    sroot = ET.fromstring(zf.read(cpath))
                                    sub_cache[cpath] = {o.attrib.get('id'): o for o in sroot.findall('.//m:resources/m:object', NS)}
                                sub_obj = sub_cache[cpath].get(coid)
                            else:
                                sub_obj = objects.get(coid)
                            if sub_obj is None:
                                continue
                            smesh = sub_obj.find('m:mesh', NS)
                            if smesh is not None:
                                cname = sub_obj.attrib.get('name') or obj.attrib.get('name') or f'object_{oid}_{coid}'
                                resolved_meshes.append((f'{oid}:{coid}', cname, smesh, ctf))

                    bboxes: list[tuple[str, float, float, float, float, float, float]] = []
                    for oid, pname, mesh, tf in resolved_meshes:
                        verts = [
                            _apply_transform(
                                (float(v.attrib['x']), float(v.attrib['y']), float(v.attrib['z'])),
                                tf,
                            )
                            for v in mesh.findall('m:vertices/m:vertex', NS)
                        ]
                        tris = [
                            (int(t.attrib['v1']), int(t.attrib['v2']), int(t.attrib['v3']))
                            for t in mesh.findall('m:triangles/m:triangle', NS)
                        ]
                        if not verts or not tris:
                            errors.append(f'Object id={oid} has empty mesh')
                            continue
                        xs, ys, zs = [v[0] for v in verts], [v[1] for v in verts], [v[2] for v in verts]
                        xmin, xmax = min(xs), max(xs)
                        ymin, ymax = min(ys), max(ys)
                        zmin, zmax = min(zs), max(zs)
                        vol = _signed_volume_mm3(verts, tris)
                        if vol <= 0:
                            errors.append(f'Part {pname} has non-positive volume')
                        if abs(zmin) > 0.05:
                            errors.append(f'Part {pname} is not grounded at Z=0 (Z_min={zmin:.3f} mm)')
                        if xmin < 0 or xmax > BED_W or ymin < 0 or ymax > BED_D or zmax > BED_H:
                            errors.append(f'Part {pname} exceeds Creality Hi 260x260x300 build volume')
                        else:
                            edge_margin = min(xmin, BED_W - xmax, ymin, BED_D - ymax)
                            if edge_margin < min_margin_mm:
                                errors.append(f'Part {pname} margin {edge_margin:.2f} mm < {min_margin_mm:.1f} mm')
                            elif edge_margin < 10.0:
                                warnings.append(f'Part {pname} edge margin is tight ({edge_margin:.2f} mm < 10 mm)')
                        entry = {
                            'name': pname,
                            'object_id': oid,
                            'bounds_mm': {'x': [round(xmin, 3), round(xmax, 3)],
                                          'y': [round(ymin, 3), round(ymax, 3)],
                                          'z': [round(zmin, 3), round(zmax, 3)]},
                            'volume_mm3': round(vol, 3),
                        }
                        if cad_volumes and pname in cad_volumes and cad_volumes[pname] > 0:
                            diff_pct = abs(vol - cad_volumes[pname]) / cad_volumes[pname] * 100.0
                            entry['cad_volume_mm3'] = round(cad_volumes[pname], 3)
                            entry['volume_diff_pct'] = round(diff_pct, 4)
                            if diff_pct > max_volume_diff_pct:
                                errors.append(
                                    f'Part {pname} mesh vs CAD volume diff {diff_pct:.2f}% > {max_volume_diff_pct:.2f}%'
                                )
                        part_reports.append(entry)
                        bboxes.append((pname, xmin, xmax, ymin, ymax, zmin, zmax))

                    if bboxes:
                        gx = (min(b[1] for b in bboxes) + max(b[2] for b in bboxes)) / 2.0
                        gy = (min(b[3] for b in bboxes) + max(b[4] for b in bboxes)) / 2.0
                        if abs(gx - BED_CX) > 1.5 or abs(gy - BED_CY) > 1.5:
                            warnings.append(
                                f'Plate layout center ({gx:.2f}, {gy:.2f}) deviates from Creality Hi center (130.0, 130.0)'
                            )
                        for i in range(len(bboxes)):
                            for j in range(i + 1, len(bboxes)):
                                n1, x1a, x1b, y1a, y1b, _, _ = bboxes[i]
                                n2, x2a, x2b, y2a, y2b, _, _ = bboxes[j]
                                dx = max(0.0, max(x1a - x2b, x2a - x1b))
                                dy = max(0.0, max(y1a - y2b, y2a - y1b))
                                gap = math.hypot(dx, dy)
                                if dx == 0.0 and dy == 0.0:
                                    errors.append(f'Parts {n1} and {n2} overlap on the build plate')
                                elif gap < min_gap_mm:
                                    warnings.append(f'Gap between {n1} and {n2} is {gap:.2f} mm (< {min_gap_mm:.1f} mm)')
                except (ET.ParseError, ValueError) as exc:
                    errors.append(f'Failed parsing 3D/3dmodel.model: {exc}')
    except (zipfile.BadZipFile, OSError) as exc:
        errors.append(f'Cannot read 3MF archive: {exc}')

    return {
        'ok': not errors,
        'path': str(path),
        'total_errors': len(errors),
        'total_warnings': len(warnings),
        'errors': errors,
        'warnings': warnings,
        'parts': part_reports,
    }


def audit_klipper_gcode(gcode: str, settings: dict[str, Any]) -> dict[str, Any]:
    """Offline Klipper G-code startup & enum safety audit for Creality Hi."""
    issues: list[str] = []
    if not is_creality_hi_model(settings.get('printer_model')):
        issues.append('Machine profile must target Creality Hi')
    for key, allowed in ALLOWED_ENUMS.items():
        if key in settings:
            val = _first_scalar(settings[key], '')
            if str(val) not in allowed:
                issues.append(f'Unsupported Creality Print enum {key}={val!r}')
    lines = gcode.splitlines()
    boundary = next(
        (i for i, line in enumerate(lines, 1)
         if line.strip().startswith(('; CHANGE_LAYER', ';BEFORE_LAYER_CHANGE', ';AFTER_LAYER_CHANGE', ';LAYER_CHANGE'))),
        None,
    )
    if boundary is None:
        issues.append('Missing Klipper/Creality layer boundary marker before extrusion')
    prefix = '\n'.join(lines[:boundary]) if boundary else gcode[:10000]
    has_start_macro = bool(re.search(r'\bSTART_PRINT\b', prefix, re.I))
    m_temps = [float(m.group(1)) for m in re.finditer(r'\bM10[49]\b[^;\n]*\bS(\d+(?:\.\d+)?)', prefix, re.I)]
    macro_temps = [float(m.group(1)) for m in re.finditer(r'EXTRUDER_TEMP\s*=\s*(\d+(?:\.\d+)?)', prefix, re.I)]
    declared_init = _first_scalar(settings.get('nozzle_temperature_initial_layer'))
    try:
        declared_f = float(declared_init) if declared_init is not None else None
    except (TypeError, ValueError):
        declared_f = None
    observed = [t for t in (*macro_temps, *m_temps) if t > 0]
    if not has_start_macro and not m_temps:
        issues.append('Missing Creality Hi START_PRINT macro or M104/M109 nozzle heat command')
    if declared_f is not None and declared_f > 0 and observed and declared_f not in observed:
        issues.append(f'Declared initial nozzle temp {declared_f:g}C not found in startup commands ({observed})')
    return {
        'ok': not issues,
        'issues': issues,
        'first_layer_line': boundary,
        'has_start_print_macro': has_start_macro,
        'observed_startup_nozzle_temps': observed,
        'scope': 'Offline Creality Hi Klipper command & enum check; physical extrusion remains unverified',
    }


def _validate_host(host: str) -> str:
    h = str(host or '').strip()
    if not h or any(c in h for c in ' /\\?#@:\r\n\t') or len(h) > 253:
        raise core.WorkflowError('Invalid Creality Hi LAN host/IP')
    return h


def _probe_ws_9999(host: str, port: int = 9999, timeout: float = 2.5) -> dict[str, Any] | None:
    """Minimal pure-Python RFC 6455 read-only single-frame probe for Creality OS port 9999."""
    key = base64.b64encode(os.urandom(16)).decode('ascii')
    request = (
        f'GET / HTTP/1.1\r\n'
        f'Host: {host}:{port}\r\n'
        f'Upgrade: websocket\r\n'
        f'Connection: Upgrade\r\n'
        f'Sec-WebSocket-Key: {key}\r\n'
        f'Sec-WebSocket-Version: 13\r\n\r\n'
    ).encode('ascii')
    with socket.create_connection((host, port), timeout=timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(request)
        header_buf = b''
        while b'\r\n\r\n' not in header_buf and len(header_buf) < 8192:
            chunk = sock.recv(1024)
            if not chunk:
                return None
            header_buf += chunk
        if b' 101 ' not in header_buf.split(b'\r\n', 1)[0]:
            return None
        # Send standard read-only heartbeat frame (masked client text frame)
        hb = json.dumps({'ModeCode': 'heart_beat', 'msg': str(int(time.time()))}).encode('utf-8')
        mask = os.urandom(4)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(hb))
        length = len(hb)
        if length < 126:
            frame = bytes([0x81, 0x80 | length]) + mask + masked
        else:
            frame = bytes([0x81, 0x80 | 126]) + struct.pack('!H', length) + mask + masked
        sock.sendall(frame)
        # Merge incoming JSON frames until the full telemetry snapshot arrives
        # (Creality OS emits {"connectionCount": N} BEFORE the real status frame).
        rest = header_buf.split(b'\r\n\r\n', 1)[1]
        merged: dict[str, Any] = {}
        snapshot_keys = {'state', 'deviceState', 'printLeftTime', 'printJobTime', 'TotalLayer', 'cfsConnect', 'nozzleTemp'}
        deadline = time.time() + timeout
        frames_seen = 0
        while time.time() < deadline and frames_seen < 12:
            if len(rest) < 2:
                chunk = sock.recv(4096)
                if not chunk:
                    break
                rest += chunk
                continue
            b1, b2 = rest[0], rest[1]
            opcode = b1 & 0x0F
            plen = b2 & 0x7F
            idx = 2
            if plen == 126:
                if len(rest) < 4:
                    rest += sock.recv(4096)
                    continue
                plen = struct.unpack('!H', rest[2:4])[0]
                idx = 4
            elif plen == 127:
                if len(rest) < 10:
                    rest += sock.recv(4096)
                    continue
                plen = struct.unpack('!Q', rest[2:10])[0]
                idx = 10
            while len(rest) < idx + plen:
                chunk = sock.recv(4096)
                if not chunk:
                    break
                rest += chunk
            payload = rest[idx:idx + plen]
            rest = rest[idx + plen:]
            if opcode == 1:
                try:
                    data = json.loads(payload.decode('utf-8', errors='replace'))
                except ValueError:
                    continue
                if not isinstance(data, dict) or data.get('ModeCode') == 'heart_beat':
                    continue
                frames_seen += 1
                merged.update(data)
                if ('printLeftTime' in merged or 'printJobTime' in merged or 'TotalLayer' in merged) and (
                    'state' in merged or 'deviceState' in merged
                ):
                    return merged
                if len(merged.keys() & snapshot_keys) >= 4:
                    return merged
            elif opcode == 8:
                break
            elif opcode == 9:
                # Ping -> skip without failing
                continue
        if merged.keys() & snapshot_keys:
            return merged
    return None


def probe_lan(
    host: str,
    *,
    fluidd_port: int = 4408,
    moonraker_port: int = 7125,
    ws_port: int = 9999,
    timeout: float = 2.5,
) -> dict[str, Any]:
    """Read-only Creality Hi LAN probe via Fluidd/Moonraker HTTP and Creality WS 9999."""
    host = _validate_host(host)
    observed_at = core.now()
    moonraker_data: dict[str, Any] | None = None
    active_http_url: str | None = None
    for port in (fluidd_port, moonraker_port):
        base = f'http://{host}:{port}'
        try:
            r = httpx.get(
                f'{base}/printer/objects/query?heater_bed&extruder&print_stats&virtual_sdcard&display_status&toolhead&gcode_move&exclude_object',
                timeout=timeout,
                trust_env=False,
                follow_redirects=False,
            )
            if r.status_code == 200:
                payload = r.json()
                status = (payload.get('result') or {}).get('status')
                if isinstance(status, dict):
                    moonraker_data = status
                    active_http_url = base
                    break
        except (httpx.HTTPError, ValueError):
            continue

    ws_data: dict[str, Any] | None = None
    try:
        ws_data = _probe_ws_9999(host, ws_port, timeout=timeout)
    except OSError:
        ws_data = None

    if moonraker_data is None and ws_data is None:
        return {
            'state': 'offline',
            'connected': False,
            'host': host,
            'model': 'Creality Hi',
            'updated_at': observed_at,
            'fluidd_url': f'http://{host}:{fluidd_port}/',
            'message': f'Creality Hi ({host}) に到達できません。プリンタ電源と同一 LAN 接続を確認してください。',
            'printer': None,
        }

    # Normalize into PrintLab's device/monitor schema
    temperatures: dict[str, float | None] = {}
    state = 'IDLE'
    current_print = ''
    progress = None
    file_progress = None
    elapsed_time = None
    layer_num = None
    total_layers = None
    remaining_time = None
    eta_meta: dict[str, Any] | None = None
    position = None
    cfs_connected = None
    object_height_mm = None
    layer_height_mm = None
    filament_color = None
    filament_type = None
    exclude_objects: list[dict[str, Any]] = []
    ws_print_left_s: float | None = None
    ws_print_job_s: float | None = None

    if moonraker_data:
        ext = moonraker_data.get('extruder') or {}
        bed = moonraker_data.get('heater_bed') or {}
        ps = moonraker_data.get('print_stats') or {}
        vsd = moonraker_data.get('virtual_sdcard') or {}
        th = moonraker_data.get('toolhead') or {}
        gm = moonraker_data.get('gcode_move') or {}
        eo = moonraker_data.get('exclude_object') or {}
        temperatures['nozzle'] = ext.get('temperature')
        temperatures['nozzle_target'] = ext.get('target')
        temperatures['bed'] = bed.get('temperature')
        temperatures['bed_target'] = bed.get('target')
        raw_state = str(ps.get('state') or 'standby').lower()
        state = {
            'printing': 'RUNNING',
            'paused': 'PAUSED',
            'complete': 'FINISH',
            'cancelled': 'CANCELLED',
            'error': 'ERROR',
            'standby': 'IDLE',
        }.get(raw_state, 'IDLE')
        current_print = str(ps.get('filename') or '')
        if isinstance(vsd.get('progress'), (int, float)):
            file_progress = round(float(vsd['progress']) * 100.0, 1)
            progress = file_progress
        if isinstance(vsd.get('layer'), (int, float)):
            layer_num = int(vsd['layer'])
        if isinstance(vsd.get('layer_count'), (int, float)):
            total_layers = int(vsd['layer_count'])
        info = ps.get('info')
        if isinstance(info, dict):
            if layer_num is None and isinstance(info.get('current_layer'), (int, float)):
                layer_num = int(info['current_layer'])
            if total_layers is None and isinstance(info.get('total_layer'), (int, float)):
                total_layers = int(info['total_layer'])
        meta = (vsd.get('cur_print_data') or {}).get('metadata') or {}
        if isinstance(meta, dict):
            if isinstance(meta.get('object_height'), (int, float)) and meta['object_height'] > 0:
                object_height_mm = float(meta['object_height'])
            if isinstance(meta.get('layer_height'), (int, float)) and meta['layer_height'] > 0:
                layer_height_mm = float(meta['layer_height'])
            if total_layers is None and isinstance(meta.get('layer_count'), (int, float)):
                total_layers = int(meta['layer_count'])
            if isinstance(meta.get('filament_type'), str) and meta['filament_type'].strip():
                filament_type = meta['filament_type'].strip()
            cols = meta.get('default_filament_colour')
            if isinstance(cols, list) and cols and isinstance(cols[0], str):
                c0 = cols[0].strip()
                if re.fullmatch(r'#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?', c0):
                    filament_color = c0[:7].upper()
        duration = ps.get('print_duration')
        if isinstance(duration, (int, float)) and duration >= 0:
            elapsed_time = round(float(duration) / 60.0, 1)
        gpos = gm.get('gcode_position')
        tpos = th.get('position')
        if isinstance(gpos, list) and len(gpos) >= 3 and all(isinstance(v, (int, float)) for v in gpos[:3]):
            position = [float(gpos[0]), float(gpos[1]), max(0.0, float(gpos[2]))]
        elif isinstance(tpos, list) and len(tpos) >= 3 and all(isinstance(v, (int, float)) for v in tpos[:3]):
            position = [float(tpos[0]), float(tpos[1]), max(0.0, float(tpos[2]))]
        for obj in (eo.get('objects') or [])[:64]:
            if isinstance(obj, dict) and obj.get('name'):
                exclude_objects.append({
                    'name': str(obj['name']),
                    'center': obj.get('center'),
                    'polygon': obj.get('polygon') if isinstance(obj.get('polygon'), list) else [],
                })

    if ws_data:
        def _flt(key: str) -> float | None:
            try:
                return float(ws_data[key]) if key in ws_data and ws_data[key] not in (None, '') else None
            except (TypeError, ValueError):
                return None

        temperatures.setdefault('nozzle', _flt('nozzleTemp'))
        temperatures.setdefault('nozzle_target', _flt('targetNozzleTemp'))
        temperatures.setdefault('bed', _flt('bedTemp0'))
        temperatures.setdefault('bed_target', _flt('targetBedTemp0'))
        if ws_data.get('boxTemp') is not None:
            temperatures['chamber'] = _flt('boxTemp')
        ws_state = ws_data.get('state')
        if moonraker_data is None and ws_state is not None:
            state = {0: 'IDLE', 1: 'RUNNING', 2: 'FINISH', 3: 'FAILED', 4: 'PAUSED'}.get(int(ws_state), 'IDLE')
        current_print = current_print or str(ws_data.get('printFileName') or '')
        if progress is None:
            progress = _flt('printProgress') or _flt('dProgress')
        if layer_num is None and ws_data.get('layer') is not None:
            layer_num = ws_data.get('layer')
        if total_layers is None and ws_data.get('TotalLayer') is not None:
            total_layers = ws_data.get('TotalLayer')
        left = _flt('printLeftTime')
        if left is not None and left > 0:
            ws_print_left_s = left
        job_time = _flt('printJobTime')
        if job_time is not None and job_time >= 0:
            ws_print_job_s = job_time
            if elapsed_time is None:
                elapsed_time = round(job_time / 60.0, 1)
        if 'cfsConnect' in ws_data:
            cfs_connected = bool(ws_data.get('cfsConnect'))

    if state == 'RUNNING':
        from . import print_eta
        mr_for_eta = moonraker_data
        if mr_for_eta is None and ws_data and ws_data.get('curFeedratePct') not in (None, ''):
            try:
                pct = float(ws_data['curFeedratePct'])
                if pct > 0:
                    mr_for_eta = {'gcode_move': {'speed_factor': pct / 100.0}}
            except (TypeError, ValueError):
                mr_for_eta = None
        est_rem, time_pct, eta_meta = print_eta.get_default_tracker().estimate(
            base_url=active_http_url,
            state=state,
            filename=current_print,
            moonraker_data=mr_for_eta,
            ws_print_left_s=ws_print_left_s,
            ws_print_job_s=ws_print_job_s,
            filament_type=filament_type,
            allow_network=bool(active_http_url),
        )
        if est_rem is not None:
            remaining_time = est_rem
        elif ws_print_left_s is not None and ws_print_left_s > 0:
            remaining_time = round(ws_print_left_s / 60.0, 1)
        if time_pct is not None:
            progress = time_pct
    elif state in ('FINISH', 'COMPLETED'):
        progress = 100.0

    printer = {
        'id': 1,
        'name': f'Creality Hi ({host})',
        'model': 'Creality Hi',
        'connected': True,
        'state': state,
        'current_print': current_print,
        'progress': progress,
        'file_progress': file_progress,
        'elapsed_time': elapsed_time,
        'remaining_time': remaining_time,
        'eta': eta_meta,
        'layer_num': layer_num,
        'total_layers': total_layers,
        'object_height_mm': object_height_mm,
        'layer_height_mm': layer_height_mm,
        'filament_color': filament_color,
        'filament_type': filament_type,
        'exclude_objects': exclude_objects,
        'temperatures': temperatures,
        'nozzles': [{'nozzle_diameter': 0.4, 'nozzle_type': 'hardened_steel'}],
        'kinematics': 'bed_y',
        'printable_area': list(CREALITY_HI_SPEC['printable_area']),
        'printable_height': 300.0,
        'toolhead_position_mm': position,
        'last_status_update': time.time(),
        'cfs_connected': cfs_connected,
        'fluidd_url': active_http_url or f'http://{host}:{fluidd_port}/',
    }
    return {
        'state': 'online',
        'connected': True,
        'host': host,
        'model': 'Creality Hi',
        'updated_at': observed_at,
        'telemetry_age_seconds': 0.0,
        'telemetry_source': 'Creality Hi LAN (' + ('Fluidd/Moonraker' if moonraker_data else 'WebSocket 9999') + ')',
        'stale': False,
        'fluidd_url': printer['fluidd_url'],
        'message': 'Creality Hi に LAN 読み取り専用で接続しました。',
        'printer': printer,
    }


def init_device_card(
    expected_sha256: str | None = None,
    *,
    host: str | None = None,
    cfs_units: int = 0,
    bed_type: str = DEFAULT_BED_TYPE,
    nozzle_mm: float = 0.4,
    source: str = 'Creality Hi workspace initialization',
) -> dict[str, Any]:
    """Configure PrintLab workspace device card and Runtime/config.json for Creality Hi."""
    if bed_type not in SUPPORTED_BED_TYPES:
        raise core.WorkflowError(f'Unsupported bed_type: {bed_type}')
    if cfs_units < 0 or cfs_units > 4:
        raise core.WorkflowError('cfs_units must be between 0 and 4')
    if host:
        host = _validate_host(host)
    feeding = f'CFS x{cfs_units} + External spool (TPU uses external spool only)' if cfs_units else 'External spool'
    changes = {
        'model': 'Creality Hi',
        'name': 'Creality Hi',
        'user_confirmed': {
            'model': 'Creality Hi',
            'nozzle_diameter_mm': [float(nozzle_mm)],
            'nozzle_type': ['hardened_steel'],
            'build_plate_description': bed_type,
            'owned_build_plates': [bed_type],
            'printable_area': list(CREALITY_HI_SPEC['printable_area']),
            'printable_height': 300.0,
            'feeding_description': feeding,
            'ams_count': int(cfs_units),
            'preferred_network_mode': 'LAN (Fluidd 4408 / Creality WS 9999) + Creality Print 8.0',
            'external_spool_description': 'Rear/side external spool holder (required for TPU 95A)',
        },
    }
    current = workspace.document('device')
    sha = current['sha256'] if expected_sha256 is None else expected_sha256
    doc = workspace.update_device(changes, source, sha)

    # Also update Runtime/config.json with Creality Hi backend defaults cleanly.
    cfg_path = core.ROOT / 'Runtime/config.json'
    cfg = core.read_json(cfg_path, {})
    install = find_creality_print_install(cfg)
    cfg['printer_backend'] = 'creality_hi'
    cfg['creality_filaments_enabled'] = True
    if install.get('exe_path'):
        cfg['creality_print_path'] = install['exe_path']
    if install.get('profiles_root'):
        cfg['creality_profiles_path'] = install['profiles_root']
    if host:
        cfg['creality_hi_host'] = host
        cfg.setdefault('creality_hi_fluidd_port', 4408)
        cfg.setdefault('creality_hi_moonraker_port', 7125)
        cfg.setdefault('creality_hi_ws_port', 9999)
    core.write_json(cfg_path, cfg)

    # Write human-readable installed.md alongside device.json.
    installed_md = core.ROOT / 'Library/Devices/X2D/installed.md'
    installed_md.parent.mkdir(parents=True, exist_ok=True)
    installed_md.write_text(
        f'# Creality Hi (PrintLab Creality Hi Edition)\n\n'
        f'- **Model**: Creality Hi (260 × 260 × 300 mm, Bed-Slinger Klipper)\n'
        f'- **Nozzle**: {nozzle_mm} mm hardened steel\n'
        f'- **Build Plate**: {bed_type}\n'
        f'- **Feeding**: {feeding}\n'
        f'- **Creality Print**: {install.get("version_label") or "Not detected"}\n'
        f'- **LAN Host**: {host or "Not configured (manual Creality Print handoff)"}\n',
        encoding='utf-8',
    )
    return {
        'device': doc,
        'creality_print': install,
        'printer_backend': 'creality_hi',
        'host': host,
    }


CREALITY_MODEL_CODES: dict[str, str] = {
    'F018': 'Creality Hi',
    'F001': 'Creality K1',
    'F002': 'Creality K1 Max',
    'F005': 'Creality K1C',
    'F008': 'Creality K2 Plus',
    'F012': 'Creality Ender-3 V3',
    'F013': 'Creality Ender-3 V3 Plus',
}

# Minimal factual hardware specs fallback when Creality Print is not installed locally.
# No manufacturer JSON profile files are bundled in PrintLab.
_FALLBACK_CREALITY_SPECS: dict[str, tuple[float, float, float, str]] = {
    'Creality Hi': (260, 260, 300, 'bed_y'),
    'Creality K1': (220, 220, 250, 'corexy'),
    'Creality K1C': (220, 220, 250, 'corexy'),
    'Creality K1 SE': (220, 220, 250, 'corexy'),
    'Creality K1 Max': (300, 300, 300, 'corexy'),
    'Creality K2': (260, 260, 260, 'corexy'),
    'Creality K2 SE': (220, 215, 245, 'corexy'),
    'Creality K2 Pro': (300, 300, 300, 'corexy'),
    'Creality K2 Plus': (350, 350, 350, 'corexy'),
    'Creality Ender-3 V3': (220, 220, 250, 'bed_y'),
    'Creality Ender-3 V3 SE': (220, 220, 250, 'bed_y'),
    'Creality Ender-3 V3 KE': (220, 220, 240, 'bed_y'),
    'Creality Ender-3 V3 Plus': (300, 300, 330, 'bed_y'),
    'Creality Ender-3 V3 Mega': (420, 420, 420, 'bed_y'),
    'Creality Ender-3 V4': (220, 220, 235, 'bed_y'),
    'Creality Ender-3 S1': (220, 220, 270, 'bed_y'),
    'Creality Ender-3 S1 Pro': (220, 220, 270, 'bed_y'),
    'Creality Ender-3 S1 Plus': (300, 300, 300, 'bed_y'),
    'Creality Ender-3 V2': (220, 220, 250, 'bed_y'),
    'Creality Ender-5 S1': (220, 220, 300, 'corexy'),
    'Creality Ender-5 Plus': (350, 350, 400, 'corexy'),
    'Creality Ender-5 Max': (400, 400, 400, 'corexy'),
    'Creality CR-10 SE': (220, 220, 265, 'bed_y'),
    'Creality CR-10 Smart Pro': (300, 300, 400, 'bed_y'),
    'Creality CR-M4': (450, 450, 470, 'bed_y'),
    'Creality Sermoon D3': (300, 250, 300, 'corexy'),
    'Creality Sermoon D3 Pro': (290, 220, 300, 'corexy'),
    'Creality Sermoon M300': (300, 300, 200, 'corexy'),
}


def classify_creality_kinematics(model_name: str) -> str:
    """Classify a Creality printer model into bed_y, corexy, or belt."""
    s = str(model_name or '').upper()
    if 'CR-30' in s or 'PRINTMILL' in s:
        return 'belt'
    if any(k in s for k in ('K1', 'K2', 'K3', 'SERMOON', 'ENDER-5', 'GS-', 'Z2', 'MBOX')):
        return 'corexy'
    return 'bed_y'


def _area_dims(area_list: list[str]) -> tuple[float, float] | None:
    pts: list[tuple[float, float]] = []
    for p in area_list:
        parts = re.split(r'[xX,]', str(p).strip())
        if len(parts) == 2:
            try:
                pts.append((float(parts[0]), float(parts[1])))
            except ValueError:
                return None
    if len(pts) < 3:
        return None
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    w = max(xs) - min(xs)
    d = max(ys) - min(ys)
    return (w, d) if (w > 10 and d > 10) else None


def list_creality_models(cfg: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Dynamically enumerate all Creality printer models from local Creality Print installation (with factual fallback)."""
    cfg = cfg if cfg is not None else core.config()
    install = find_creality_print_install(cfg)
    mdir = Path(install['creality_profiles_dir']) / 'machine' if install.get('creality_profiles_dir') else None
    found: dict[str, dict[str, Any]] = {}
    if mdir and mdir.is_dir():
        for p in sorted(mdir.glob('*.json')):
            try:
                d = json.loads(p.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                continue
            if not isinstance(d, dict) or d.get('instantiation') != 'true':
                continue
            name = str(d.get('printer_model') or '').strip()
            if not name:
                continue
            area = normalize_printable_area(d.get('printable_area'))
            dims = _area_dims(area)
            raw_h = d.get('printable_height')
            try:
                h_mm = float(raw_h) if raw_h is not None else None
            except (TypeError, ValueError):
                h_mm = None
            raw_noz = d.get('nozzle_diameter')
            nozzles = set()
            for v in (raw_noz if isinstance(raw_noz, list) else [raw_noz]):
                if v is not None:
                    try:
                        nozzles.add(round(float(v), 2))
                    except (TypeError, ValueError):
                        pass
            entry = found.get(name)
            if entry is None:
                kin = classify_creality_kinematics(name)
                entry = {
                    'model': name,
                    'kinematics': kin,
                    'printable_area': area,
                    'width_mm': round(dims[0], 1) if dims else 220.0,
                    'depth_mm': round(dims[1], 1) if dims else 220.0,
                    'height_mm': round(h_mm, 1) if h_mm else 250.0,
                    'nozzles_mm': sorted(nozzles) or [0.4],
                    'source': 'creality_print',
                }
                found[name] = entry
            else:
                entry['nozzles_mm'] = sorted(set(entry['nozzles_mm']) | nozzles)
    if not found:
        for name, (w, d, h, kin) in _FALLBACK_CREALITY_SPECS.items():
            found[name] = {
                'model': name,
                'kinematics': kin,
                'printable_area': ['0x0', f'{int(w)}x0', f'{int(w)}x{int(d)}', f'0x{int(d)}'],
                'width_mm': float(w),
                'depth_mm': float(d),
                'height_mm': float(h),
                'nozzles_mm': [0.4],
                'source': 'builtin_spec',
            }
    return sorted(found.values(), key=lambda x: (0 if x['model'] == 'Creality Hi' else 1, x['model']))


def spec_for_model(model_name: str | None = None, cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return hardware specification dict for any Creality model (defaults to Creality Hi)."""
    cfg = cfg if cfg is not None else core.config()
    want = str(model_name or cfg.get('creality_printer_model') or 'Creality Hi').strip()
    want_l = want.lower()
    for row in list_creality_models(cfg):
        if row['model'].lower() == want_l:
            return {
                'model': row['model'],
                'printable_area': row['printable_area'],
                'printable_height': row['height_mm'],
                'bed_center_mm': [round(row['width_mm'] / 2.0, 2), round(row['depth_mm'] / 2.0, 2)],
                'default_nozzle_mm': 0.4 if 0.4 in row['nozzles_mm'] else row['nozzles_mm'][0],
                'supported_nozzles_mm': row['nozzles_mm'],
                'default_bed_type': DEFAULT_BED_TYPE,
                'supported_bed_types': list(SUPPORTED_BED_TYPES),
                'gcode_flavor': 'klipper',
                'kinematics': row['kinematics'],
                'lan_ports': CREALITY_HI_SPEC['lan_ports'],
            }
    # Check fallback map
    for name, (w, d, h, kin) in _FALLBACK_CREALITY_SPECS.items():
        if name.lower() == want_l:
            return {
                **CREALITY_HI_SPEC,
                'model': name,
                'printable_area': ['0x0', f'{int(w)}x0', f'{int(w)}x{int(d)}', f'0x{int(d)}'],
                'printable_height': float(h),
                'bed_center_mm': [w / 2.0, d / 2.0],
                'kinematics': kin,
            }
    return dict(CREALITY_HI_SPEC)


def detect_creality_print_devices(cfg: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Read Creality Print's local deviceInfo.json for LAN printer IP hints (sanitized, no tokens/MAC)."""
    appdata = find_creality_appdata(cfg)
    root = appdata.get('version_dir') or appdata.get('appdata_root')
    if not root:
        return []
    info_path = Path(root) / 'deviceInfo.json'
    if not info_path.is_file():
        return []
    try:
        raw = json.loads(info_path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return []
    devices: list[dict[str, Any]] = []
    seen: set[str] = set()

    def _walk(node: Any) -> None:
        if isinstance(node, list):
            for item in node:
                _walk(item)
            return
        if not isinstance(node, dict):
            return
        ip_raw = node.get('address') or node.get('ip') or node.get('devIp') or node.get('host')
        if isinstance(ip_raw, str) and ip_raw.strip():
            try:
                ip = _validate_host(ip_raw.strip())
            except core.WorkflowError:
                ip = ''
            if ip and ip not in seen:
                seen.add(ip)
                model_raw = str(node.get('model') or node.get('deviceType') or node.get('printer_model') or '').strip()
                name_raw = str(node.get('name') or node.get('deviceName') or '').strip()
                mapped = CREALITY_MODEL_CODES.get(model_raw.upper())
                if mapped:
                    label = mapped
                elif model_raw.upper() in {'HI', 'CREALITY HI'} or 'HI' in name_raw.upper():
                    label = 'Creality Hi'
                elif name_raw:
                    label = name_raw
                elif model_raw:
                    label = model_raw if model_raw.lower().startswith('creality') else f'Creality {model_raw}'
                else:
                    label = 'Creality Printer'
                devices.append({
                    'ip': ip,
                    'model': label,
                    'model_code': model_raw or None,
                    'name': name_raw or label,
                })
        for val in node.values():
            if isinstance(val, (dict, list)):
                _walk(val)

    _walk(raw)
    return devices


def launch_creality_print(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Launch Creality Print desktop app without starting any print."""
    install = find_creality_print_install(cfg)
    exe = install.get('exe_path')
    if not exe or not Path(exe).is_file():
        raise core.WorkflowError('Creality Print executable was not found on this machine')
    subprocess.Popen([exe], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return {
        'opened': True,
        'executed_print': False,
        'slicer': exe,
        'version_label': install.get('version_label') or 'Creality Print',
        'note': 'Creality Print を起動しました（自動印刷は実行されません）。',
    }


_PLATE_INDEX_CACHE: dict[str, tuple[int, int, dict[str, Any]]] = {}
_BED_GLB_CACHE: dict[tuple[str, int, int, str], bytes] = {}


def _norm_part_token(name: str) -> str:
    s = str(name or '').upper()
    s = re.sub(r'_ID_\d+_COPY_\d+$', '', s)
    s = re.sub(r'[^A-Z0-9]+', '_', s).strip('_')
    return s


def _index_project_plate(path: Path) -> dict[str, Any]:
    st = path.stat()
    key = str(path.resolve())
    cached = _PLATE_INDEX_CACHE.get(key)
    if cached and cached[0] == int(st.st_mtime_ns) and cached[1] == int(st.st_size):
        return cached[2]
    parts: set[str] = set()
    color = None
    max_z = None
    try:
        with zipfile.ZipFile(path, 'r') as zf:
            names = set(zf.namelist())
            if '3D/3dmodel.model' in names:
                root = ET.fromstring(zf.read('3D/3dmodel.model'))
                for obj in root.findall('.//m:resources/m:object', NS):
                    oname = obj.attrib.get('name', '')
                    tok = _norm_part_token(oname)
                    if tok:
                        parts.add(tok)
            if 'Metadata/model_settings.config' in names:
                ms_root = ET.fromstring(zf.read('Metadata/model_settings.config'))
                for meta_el in ms_root.findall('.//metadata[@key="name"]'):
                    mname = (meta_el.attrib.get('value') or '').strip()
                    if not mname or mname.isdigit():
                        continue
                    tok = _norm_part_token(mname)
                    if tok and len(tok) >= 4:
                        parts.add(tok)
            if 'Metadata/project_settings.config' in names:
                settings = json.loads(zf.read('Metadata/project_settings.config').decode('utf-8'))
                if isinstance(settings, dict):
                    fc = _first_scalar(settings.get('filament_colour'), '')
                    if isinstance(fc, str) and re.fullmatch(r'#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?', fc.strip()):
                        color = fc.strip()[:7].upper()
    except (zipfile.BadZipFile, OSError, ValueError, ET.ParseError):
        pass
    pdir = path.parents[2]
    pid = pdir.name.split('-', 1)[0]
    meta = core.read_json(pdir / 'project.json', {})
    digest = hashlib.sha256(f'{key}:{st.st_size}:{st.st_mtime_ns}'.encode('utf-8')).hexdigest()[:16]
    layout_png = None
    for cand in (path.parent / f'{path.stem}.layout.png', path.parent / f'{path.stem}.png'):
        if cand.is_file():
            layout_png = cand
            break
    info = {
        'pid': pid,
        'project_name': meta.get('name') or pid,
        'revision': meta.get('current_revision') or 'v001',
        'path': path,
        'name': path.name,
        'stem': path.stem,
        'digest': digest,
        'parts': parts,
        'color': color,
        'max_z': max_z,
        'layout_png': layout_png,
    }
    _PLATE_INDEX_CACHE[key] = (int(st.st_mtime_ns), int(st.st_size), info)
    return info


_GCODE_SUFFIX_RE = re.compile(
    r'(?:\.gcode|\.3mf|\.stl|\.step|\.obj)+$', re.I,
)
_GCODE_MAT_TIME_RE = re.compile(
    r'_(?:PLA|PETG|TPU|ABS|ASA|PC|PA|NYLON|PVA|HIPS|SUPPORT)(?:_(?:\d+d)?(?:\d+h)?(?:\d+m)?(?:\d+s)?)?$',
    re.I,
)
_PART_PREFIX_RE = re.compile(r'^(?:P\d+|TW|PRINT)_')
_PART_VERSION_RE = re.compile(r'_V\d+$')


def _strip_part_affixes(token: str) -> str:
    s = _PART_PREFIX_RE.sub('', token)
    s = _PART_VERSION_RE.sub('', s)
    return s.strip('_')


def _clean_gcode_base(filename: str) -> str:
    name = str(filename or '').strip()
    name = Path(name.replace('\\', '/')).name
    prev = None
    while prev != name:
        prev = name
        name = _GCODE_SUFFIX_RE.sub('', name)
    name = _GCODE_MAT_TIME_RE.sub('', name)
    prev = None
    while prev != name:
        prev = name
        name = _GCODE_SUFFIX_RE.sub('', name)
    return name.strip(' _-')


def index_all_project_plates() -> list[dict[str, Any]]:
    """Index all Print/CrealityHi/*.3mf plates across PrintLab projects."""
    project_root = core.ROOT / 'Project'
    if not project_root.is_dir():
        return []
    rows: list[dict[str, Any]] = []
    for path in sorted(project_root.glob('P*-*/Print/CrealityHi/*.3mf')):
        try:
            rows.append(_index_project_plate(path))
        except OSError:
            continue
    return rows


def match_history_filename(
    filename: str,
    plates: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """Conservatively match a Moonraker .gcode filename to a unique PrintLab project plate.

    Returns None when ambiguous across multiple projects or when similarity is weak.
    """
    base = _clean_gcode_base(filename)
    if not base or not re.search(r'[A-Za-z0-9]', base):
        return None
    # Skip filenames containing non-ASCII characters unless an exact part matches below;
    # prevents generic English suffixes (e.g. .step/.body/.frame) from causing false links.
    ftok = _norm_part_token(base)
    if not ftok or len(ftok) < 6:
        return None
    ftok_stripped = _strip_part_affixes(ftok)
    all_plates = index_all_project_plates() if plates is None else plates
    if not all_plates:
        return None

    best_by_project: dict[str, tuple[int, dict[str, Any]]] = {}
    for info in all_plates:
        score = 0
        for raw_pt in info.get('parts') or ():
            pt = str(raw_pt or '')
            if not pt:
                continue
            pt_stripped = _strip_part_affixes(pt)
            if ftok == pt:
                score = max(score, 120)
            elif ftok_stripped and pt_stripped and len(ftok_stripped) >= 8 and ftok_stripped == pt_stripped:
                score = max(score, 110)
            elif len(ftok) >= 10 and ftok.count('_') >= 2 and (pt.startswith(ftok + '_') or ftok.startswith(pt + '_')):
                score = max(score, 90)
            elif (
                len(ftok_stripped) >= 10
                and ftok_stripped.count('_') >= 2
                and len(pt_stripped) >= 10
                and (pt_stripped.startswith(ftok_stripped + '_') or ftok_stripped.startswith(pt_stripped + '_'))
            ):
                score = max(score, 85)
            elif len(ftok_stripped) >= 14 and ftok_stripped.count('_') >= 2 and ftok_stripped in pt_stripped:
                score = max(score, 75)
            elif len(pt_stripped) >= 14 and pt_stripped.count('_') >= 2 and pt_stripped in ftok_stripped:
                score = max(score, 70)
        if score <= 0:
            continue
        pid = info['pid']
        prev = best_by_project.get(pid)
        if prev is None or score > prev[0]:
            best_by_project[pid] = (score, info)

    if not best_by_project:
        return None
    ranked = sorted(best_by_project.values(), key=lambda pair: pair[0], reverse=True)
    if len(ranked) > 1 and ranked[0][0] == ranked[1][0]:
        return None
    return ranked[0][1]


def match_live_plate(raw: dict[str, Any]) -> dict[str, Any] | None:
    """Match a live Creality Hi Moonraker job to a PrintLab audited .3mf plate (exact exclude_object names or filename)."""
    project_root = core.ROOT / 'Project'
    if not project_root.is_dir():
        return None
    eo_tokens = {_norm_part_token(o.get('name', '')) for o in (raw.get('exclude_objects') or []) if isinstance(o, dict)}
    eo_tokens.discard('')
    fname_tok = _norm_part_token(re.sub(r'\.gcode$', '', str(raw.get('current_print') or ''), flags=re.I))

    candidates: list[tuple[int, dict[str, Any]]] = []
    for path in sorted(project_root.glob('P*-*/Print/CrealityHi/*.3mf')):
        try:
            info = _index_project_plate(path)
        except OSError:
            continue
        score = 0
        if eo_tokens and info['parts']:
            overlap = len(eo_tokens & info['parts'])
            if overlap:
                score = overlap * 100 + (50 if eo_tokens == info['parts'] else 0)
        if score == 0 and fname_tok and info['parts']:
            for pt in info['parts']:
                if len(pt) >= 6 and (pt in fname_tok or fname_tok in pt):
                    score = max(score, 40)
        if score == 0 and fname_tok:
            stem_tok = _norm_part_token(info['stem'])
            if len(stem_tok) >= 8 and (stem_tok in fname_tok or any(tok in fname_tok for tok in stem_tok.split('_') if len(tok) >= 6)):
                hits = sum(1 for tok in stem_tok.split('_') if len(tok) >= 5 and tok in fname_tok)
                if hits >= 2:
                    score = hits * 15
        if score > 0:
            candidates.append((score, info))
    if not candidates:
        return None
    candidates.sort(key=lambda pair: pair[0], reverse=True)
    return candidates[0][1]


def build_bed_glb(path: Path, color_hex: str | None = None) -> bytes:
    """Convert a Creality Hi .3mf plate into a Y-up meter-scale GLB preserving exact (0..260, 0..260) bed coordinates."""
    import numpy as np
    import trimesh

    st = path.stat()
    col = (color_hex or '#FF7A00').strip().upper()
    if not re.fullmatch(r'#[0-9A-F]{6}', col):
        col = '#FF7A00'
    key = (str(path.resolve()), int(st.st_mtime_ns), int(st.st_size), col)
    cached = _BED_GLB_CACHE.get(key)
    if cached is not None:
        return cached

    scene = trimesh.load(str(path), force='scene', process=False)
    meshes: list[trimesh.Trimesh] = []
    if isinstance(scene, trimesh.Scene):
        for node_name in scene.graph.nodes_geometry:
            tf, geom_name = scene.graph[node_name]
            geom = scene.geometry.get(geom_name)
            if geom is None or len(geom.faces) == 0:
                continue
            m = geom.copy()
            m.apply_transform(tf)
            meshes.append(m)
    elif isinstance(scene, trimesh.Trimesh):
        meshes.append(scene)
    if not meshes:
        raise core.WorkflowError('No mesh geometry found in .3mf plate')

    combined = trimesh.util.concatenate(meshes) if len(meshes) > 1 else meshes[0].copy()
    combined.apply_scale(0.001)
    combined.units = 'm'
    # Match PrintLab PrinterCabin.jsx Y-up convention: (x, y, z) -> (x, z, -y)
    combined.apply_transform(trimesh.transformations.rotation_matrix(-math.pi / 2.0, [1, 0, 0]))
    r, g, b = int(col[1:3], 16), int(col[3:5], 16), int(col[5:7], 16)
    rgba = np.array([r, g, b, 255], dtype=np.uint8)
    combined.visual = trimesh.visual.ColorVisuals(mesh=combined, face_colors=np.tile(rgba, (len(combined.faces), 1)))
    glb = combined.export(file_type='glb')
    if len(_BED_GLB_CACHE) > 8:
        _BED_GLB_CACHE.clear()
    _BED_GLB_CACHE[key] = glb
    return glb


def build_exclude_object_glb(exclude_objects: list[dict[str, Any]], height_mm: float, color_hex: str | None = None) -> bytes:
    """Fallback GLB for unmatched external prints: extrude Moonraker exclude_object footprints to object_height_mm."""
    import numpy as np
    import trimesh
    from shapely.geometry import Polygon

    h = max(1.0, min(300.0, float(height_mm or 10.0)))
    col = (color_hex or '#FF7A00').strip().upper()
    if not re.fullmatch(r'#[0-9A-F]{6}', col):
        col = '#FF7A00'
    meshes: list[trimesh.Trimesh] = []
    for obj in exclude_objects or []:
        poly_pts = obj.get('polygon') if isinstance(obj, dict) else None
        if not isinstance(poly_pts, list) or len(poly_pts) < 3:
            continue
        try:
            pts = [(float(p[0]), float(p[1])) for p in poly_pts if len(p) >= 2]
            poly = Polygon(pts)
            if not poly.is_valid:
                poly = poly.buffer(0)
            if poly.is_empty or poly.area < 1.0:
                continue
            ext = trimesh.creation.extrude_polygon(poly, height=h)
            meshes.append(ext)
        except Exception:
            continue
    if not meshes:
        raise core.WorkflowError('No valid exclude_object polygons available')
    combined = trimesh.util.concatenate(meshes) if len(meshes) > 1 else meshes[0].copy()
    combined.apply_scale(0.001)
    combined.units = 'm'
    combined.apply_transform(trimesh.transformations.rotation_matrix(-math.pi / 2.0, [1, 0, 0]))
    r, g, b = int(col[1:3], 16), int(col[3:5], 16), int(col[5:7], 16)
    rgba = np.array([r, g, b, 255], dtype=np.uint8)
    combined.visual = trimesh.visual.ColorVisuals(mesh=combined, face_colors=np.tile(rgba, (len(combined.faces), 1)))
    return combined.export(file_type='glb')


def _build_creality_live_job(raw: dict[str, Any]) -> dict[str, Any] | None:
    return None


_PLATE_AUDIT_CACHE: dict[tuple[str, int, int], dict[str, Any]] = {}


def _read_3mf_summary(path: Path) -> dict[str, Any]:
    meta: dict[str, Any] = {}
    try:
        with zipfile.ZipFile(path, 'r') as zf:
            if 'Metadata/project_settings.config' in zf.namelist():
                settings = json.loads(zf.read('Metadata/project_settings.config').decode('utf-8'))
                if isinstance(settings, dict):
                    meta['filament'] = _first_scalar(settings.get('filament_settings_id'), '')
                    meta['filament_type'] = _first_scalar(settings.get('filament_type'), '')
                    meta['filament_colour'] = _first_scalar(settings.get('filament_colour'), '')
                    meta['bed_type'] = _first_scalar(settings.get('curr_bed_type'), DEFAULT_BED_TYPE)
                    meta['layer_height'] = _first_scalar(settings.get('layer_height'), '')
                    meta['infill'] = _first_scalar(settings.get('sparse_infill_density'), '')
                    meta['enable_support'] = str(_first_scalar(settings.get('enable_support'), '0')) == '1'
                    meta['printer_model'] = _first_scalar(settings.get('printer_model'), 'Creality Hi')
    except (zipfile.BadZipFile, OSError, ValueError):
        pass
    return meta


def list_project_plates(project_dir: Path) -> list[dict[str, Any]]:
    """List Creality Hi .3mf plates under Project/<pid>/Print/CrealityHi with cached audit summaries."""
    plate_dir = Path(project_dir) / 'Print' / 'CrealityHi'
    if not plate_dir.is_dir():
        return []
    from . import filament_est
    pngs = sorted(plate_dir.glob('*.png'))
    plates: list[dict[str, Any]] = []
    for path in sorted(plate_dir.glob('*.3mf')):
        try:
            st = path.stat()
        except OSError:
            continue
        cache_key = (str(path.resolve()), int(st.st_mtime_ns), int(st.st_size))
        cached = _PLATE_AUDIT_CACHE.get(cache_key)
        if cached is None:
            audit_res = audit_3mf(path)
            meta = _read_3mf_summary(path)
            cached = {'audit': audit_res, 'meta': meta}
            _PLATE_AUDIT_CACHE[cache_key] = cached
        audit_res = cached['audit']
        meta = cached['meta']
        try:
            est = filament_est.estimate_plate(path, allow_compute=True) or {}
        except Exception:
            est = {}
        # Match preview image: <stem>.layout.png or plate<num>_layout.png
        preview_rel = None
        direct_candidates = [
            plate_dir / f'{path.stem}.layout.png',
            plate_dir / f'{path.stem}.png',
        ]
        m = re.match(r'^(\d+)[_-]', path.stem)
        if m:
            num = m.group(1)
            direct_candidates.extend([
                plate_dir / f'plate{num}_layout.png',
                plate_dir / f'plate{int(num)}_layout.png',
                plate_dir / f'Plate{num}_layout.png',
            ])
        for cand in direct_candidates:
            if cand.is_file():
                preview_rel = cand.relative_to(project_dir).as_posix()
                break
        if preview_rel is None and m:
            token = m.group(1)
            for p in pngs:
                if f'plate{token}' in p.stem.lower() or p.stem.lower().startswith(token + '_'):
                    preview_rel = p.relative_to(project_dir).as_posix()
                    break
        plates.append({
            'name': path.name,
            'stem': path.stem,
            'relative_path': path.relative_to(project_dir).as_posix(),
            'size': st.st_size,
            'updated_at': dt.datetime.fromtimestamp(st.st_mtime, dt.timezone.utc).isoformat(),
            'preview_relative_path': preview_rel,
            'ok': bool(audit_res.get('ok')),
            'total_errors': int(audit_res.get('total_errors', 0)),
            'total_warnings': int(audit_res.get('total_warnings', 0)),
            'errors': list(audit_res.get('errors') or []),
            'warnings': list(audit_res.get('warnings') or []),
            'part_count': len(audit_res.get('parts') or []),
            'parts': [p.get('name', '') for p in (audit_res.get('parts') or [])],
            'estimated_weight_grams': est.get('grams'),
            'total_estimated_weight_grams': est.get('total_grams'),
            'print_multiplier': est.get('multiplier', filament_est.parse_plate_multiplier(path.name)),
            'optional': bool(est.get('optional', filament_est.is_optional_plate(path.name))),
            'weight_method': est.get('method'),
            'solid_grams': est.get('solid_grams'),
            'shell_grams': est.get('shell_grams'),
            'core_grams': est.get('core_grams'),
            'wall_loops': est.get('wall_loops'),
            **meta,
        })
    return plates


def open_in_creality_print(path: Path, cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Open an audited .3mf in Creality Print for human review and manual printing (never auto-prints)."""
    target = Path(path).resolve()
    if not target.is_file() or target.suffix.lower() != '.3mf':
        raise core.WorkflowError('A valid .3mf file is required to open in Creality Print')
    audit_res = audit_3mf(target)
    if not audit_res['ok']:
        raise core.WorkflowError('Refusing to open unaudited/invalid Creality Hi 3MF: ' + '; '.join(audit_res['errors']))
    install = find_creality_print_install(cfg)
    exe = install.get('exe_path')
    if not exe or not Path(exe).is_file():
        raise core.WorkflowError('Creality Print executable was not found on this machine')
    subprocess.Popen([exe, str(target)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return {
        'opened': True,
        'executed_print': False,
        'slicer': exe,
        'version_label': install.get('version_label') or 'Creality Print',
        'path': str(target),
        'audit': audit_res,
        'note': 'Opened in Creality Print for visual inspection and manual slicing/sending; no print was started.',
    }


def doctor(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Read-only environment health check for Creality Hi + SolidCraft + PrintLab."""
    cfg = cfg if cfg is not None else core.config()
    install = find_creality_print_install(cfg)
    appdata = find_creality_appdata(cfg)
    filaments = list_user_filaments(cfg)
    detected_devices = detect_creality_print_devices(cfg)
    orca = shutil.which('orca-slicer') or shutil.which('orca-slicer.exe')
    if not orca and sys.platform == 'win32':
        cand = Path(os.environ.get('ProgramFiles', 'C:/Program Files')) / 'OrcaSlicer/orca-slicer.exe'
        if cand.is_file():
            orca = str(cand)
    from . import solidcraft_bridge
    sc = solidcraft_bridge.doctor(cfg)
    host = cfg.get('creality_hi_host')
    selected_model = str(cfg.get('creality_printer_model') or 'Creality Hi').strip()
    active_spec = spec_for_model(selected_model, cfg)
    all_models = list_creality_models(cfg)
    lan = probe_lan(
        host,
        fluidd_port=int(cfg.get('creality_hi_fluidd_port', 4408)),
        moonraker_port=int(cfg.get('creality_hi_moonraker_port', 7125)),
        ws_port=int(cfg.get('creality_hi_ws_port', 9999)),
    ) if host else {'state': 'unconfigured', 'message': 'creality_hi_host 未設定（Creality Print 手動受け渡しモード）'}
    return {
        'printer_backend': cfg.get('printer_backend'),
        'configured_host': host or '',
        'selected_model': selected_model,
        'detected_devices': detected_devices,
        'printer_spec': active_spec,
        'creality_models': all_models,
        'creality_model_count': len(all_models),
        'creality_print': install,
        'creality_appdata': {k: v for k, v in appdata.items() if k != 'user_dirs'},
        'user_filament_count': len(filaments),
        'orca_slicer_cli': {'available': bool(orca), 'path': orca},
        'solidcraft': sc,
        'lan': lan,
        'roles': {k: v['summary'] for k, v in PROCESS_ROLES.items()},
    }
