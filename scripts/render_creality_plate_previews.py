#!/usr/bin/env python3
"""Render realistic 3D build-plate preview PNGs for Creality Hi .3mf plates in PrintLab.

Uses PrintLab's existing `creality_hi.build_bed_glb()` (via PrintLab's venv Python) to
preserve exact (0..260, 0..260) mm placement and Z=0 grounding, then renders each plate
with Three.js (from Harness/studio/node_modules/three) inside headless Chromium via
Playwright (SwiftShader WebGL). Completely offline (no external CDN).

Usage:
  python scripts/render_creality_plate_previews.py                  # all projects P001..
  python scripts/render_creality_plate_previews.py --stale-only     # missing, older than .3mf, or non-960x560 (e.g. 2D top-down)
  python scripts/render_creality_plate_previews.py --projects P022  # specific project(s)
  python scripts/render_creality_plate_previews.py --projects P001 P021 P022
  python scripts/render_creality_plate_previews.py --out-dir <dir>  # test output dir (no overwrite)
"""
from __future__ import annotations

import argparse
import functools
import http.server
import json
import mimetypes
import os
import re
import socketserver
import struct
import subprocess
import sys
import tempfile
import threading
import zipfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
VENV_PYTHON = ROOT / "Runtime" / "venv" / "Scripts" / "python.exe"
THREE_DIR = ROOT / "Harness" / "studio" / "node_modules" / "three"
PROJECT_DIR = ROOT / "Project"

WIDTH = 960
HEIGHT = 560

HTML_TEMPLATE = r"""<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body { margin: 0; padding: 0; width: __W__px; height: __H__px; overflow: hidden; background: #141920; }
  canvas { display: block; width: __W__px; height: __H__px; }
</style>
<script type="importmap">
{
  "imports": {
    "three": "/three/build/three.module.js",
    "three/addons/": "/three/examples/jsm/"
  }
}
</script>
</head>
<body>
<script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

const W = __W__, H = __H__;
const BED = 0.260; // 260 mm in meters
const CX = BED / 2, CZ = -BED / 2;

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  alpha: false,
  preserveDrawingBuffer: true,
});
renderer.setSize(W, H, false);
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();

// Studio gradient backdrop texture matching PrintLab dark stage (soft contrast behind dark plate)
function makeBackdropTex() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 512;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(256, 220, 20, 256, 256, 380);
  g.addColorStop(0, '#3a4552');
  g.addColorStop(0.55, '#252c35');
  g.addColorStop(1, '#1a2027');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 512);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
scene.background = makeBackdropTex();

// Authentic Creality Hi 260x260 Epoxy Resin Plate texture
function makeBedTexture(bedLabel, filamentType) {
  const S = 1024;
  const c = document.createElement('canvas');
  c.width = S; c.height = S;
  const ctx = c.getContext('2d');

  // Matte dark charcoal slate gradient
  const grad = ctx.createLinearGradient(0, 0, S, S);
  grad.addColorStop(0, '#2e343c');
  grad.addColorStop(0.45, '#22272e');
  grad.addColorStop(1, '#191d23');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, S, S);

  // Subtle Epoxy/PEI micro-grain
  let seed = 4219;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  for (let i = 0; i < 16000; i++) {
    const x = Math.floor(rand() * S);
    const y = Math.floor(rand() * S);
    const v = rand() > 0.5 ? 'rgba(255,255,255,0.032)' : 'rgba(0,0,0,0.075)';
    ctx.fillStyle = v;
    ctx.fillRect(x, y, 2, 2);
  }

  const mm2px = (mm) => (mm / 260) * S;

  // 10 mm minor & 50 mm major grid lines
  for (let mm = 0; mm <= 260; mm += 10) {
    const p = mm2px(mm);
    const major = (mm % 50 === 0) || mm === 0 || mm === 260;
    ctx.strokeStyle = major ? 'rgba(218, 228, 236, 0.25)' : 'rgba(186, 200, 212, 0.085)';
    ctx.lineWidth = major ? 2 : 1;
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, S); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, S - p); ctx.lineTo(S, S - p); ctx.stroke();
  }

  // Subtle 10 mm safe print margin border in PrintLab emerald-teal
  ctx.save();
  ctx.strokeStyle = 'rgba(54, 186, 128, 0.58)';
  ctx.lineWidth = 3;
  ctx.setLineDash([12, 8]);
  const m = mm2px(10);
  ctx.strokeRect(m, m, S - 2 * m, S - 2 * m);
  ctx.restore();

  // Outer crisp border
  ctx.strokeStyle = 'rgba(220, 230, 238, 0.45)';
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, S - 4, S - 4);

  // Center crosshair at (130, 130)
  ctx.strokeStyle = 'rgba(72, 212, 152, 0.72)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(S / 2 - 22, S / 2); ctx.lineTo(S / 2 + 22, S / 2);
  ctx.moveTo(S / 2, S / 2 - 22); ctx.lineTo(S / 2, S / 2 + 22);
  ctx.stroke();

  // Axis ticks along front (y=0 -> bottom of canvas) and left (x=0)
  ctx.fillStyle = 'rgba(212, 222, 230, 0.52)';
  ctx.font = '600 18px system-ui, Segoe UI, sans-serif';
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'center';
  for (const mm of [50, 100, 150, 200]) {
    ctx.fillText(String(mm), mm2px(mm), S - 10);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const mm of [50, 100, 150, 200]) {
    ctx.fillText(String(mm), 12, S - mm2px(mm));
  }

  // Front edge subtle Creality Hi markings
  ctx.fillStyle = 'rgba(235, 242, 248, 0.80)';
  ctx.font = '700 22px system-ui, Segoe UI, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText('CREALITY Hi', 26, S - 46);
  ctx.fillStyle = 'rgba(210, 222, 232, 0.56)';
  ctx.font = '600 16px system-ui, Segoe UI, sans-serif';
  ctx.fillText(bedLabel || 'EPOXY RESIN PLATE', 26, S - 24);

  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(235, 242, 248, 0.68)';
  ctx.font = '600 18px system-ui, Segoe UI, sans-serif';
  ctx.fillText('260 × 260 mm', S - 26, S - 36);
  if (filamentType) {
    ctx.fillStyle = 'rgba(72, 212, 152, 0.85)';
    ctx.font = '600 15px system-ui, Segoe UI, sans-serif';
    ctx.fillText(filamentType, S - 26, S - 16);
  }

  // Corner origin triangle near (0,0) -> bottom-left of canvas
  ctx.fillStyle = 'rgba(72, 212, 152, 0.85)';
  ctx.beginPath();
  ctx.moveTo(8, S - 8); ctx.lineTo(24, S - 8); ctx.lineTo(8, S - 24);
  ctx.closePath(); ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// Build plate slab + subtle aluminum/steel base lip + front Creality Hi pull tab
const plateGroup = new THREE.Group();
const slabThick = 0.0032; // 3.2 mm
const bedTopMat = new THREE.MeshStandardMaterial({
  map: makeBedTexture('EPOXY RESIN PLATE', ''),
  roughness: 0.78,
  metalness: 0.14,
});
const bedSideMat = new THREE.MeshStandardMaterial({
  color: 0x3b434d,
  roughness: 0.45,
  metalness: 0.65,
});
const bedGeo = new THREE.BoxGeometry(BED, slabThick, BED);
const bedMesh = new THREE.Mesh(bedGeo, [
  bedSideMat, bedSideMat,
  bedTopMat, bedSideMat,
  bedSideMat, bedSideMat,
]);
// Top face at Y = -0.00025 m so part bottoms at Y = 0 have zero coplanar z-fighting
bedMesh.position.set(CX, -slabThick / 2 - 0.00025, CZ);
bedMesh.receiveShadow = true;
bedMesh.castShadow = false;
plateGroup.add(bedMesh);

// Magnetic heated-bed carrier slightly wider underneath for realistic layered depth
const carrierMat = new THREE.MeshStandardMaterial({
  color: 0x161a1f,
  roughness: 0.6,
  metalness: 0.55,
});
const carrier = new THREE.Mesh(new THREE.BoxGeometry(BED + 0.008, 0.0055, BED + 0.008), carrierMat);
carrier.position.set(CX, -slabThick - 0.0030, CZ);
carrier.receiveShadow = true;
plateGroup.add(carrier);

// Front pull-tab shape (authentic Creality Hi PEI/Epoxy sheet front lip)
const tabShape = new THREE.Shape();
tabShape.moveTo(-0.072, 0);
tabShape.lineTo(0.072, 0);
tabShape.quadraticCurveTo(0.072, 0.014, 0.056, 0.016);
tabShape.lineTo(-0.056, 0.016);
tabShape.quadraticCurveTo(-0.072, 0.014, -0.072, 0);
const tabGeo = new THREE.ExtrudeGeometry(tabShape, { depth: 0.0020, bevelEnabled: false });
tabGeo.rotateX(Math.PI / 2);
const tabMesh = new THREE.Mesh(tabGeo, new THREE.MeshStandardMaterial({
  color: 0x262c34,
  roughness: 0.62,
  metalness: 0.32,
}));
tabMesh.position.set(CX, -0.0004, 0);
tabMesh.receiveShadow = true;
plateGroup.add(tabMesh);

// Subtle soft shadow-catching studio floor beneath the plate
const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(1.8, 1.8),
  new THREE.MeshBasicMaterial({ color: 0x0b0e12, transparent: true, opacity: 0.35 })
);
floor.rotation.x = -Math.PI / 2;
floor.position.set(CX, -0.010, CZ);
plateGroup.add(floor);

// Subtle radial fake contact shadow card under the plate slab
function makePlateShadowTex() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);
  ctx.fillStyle = 'rgba(0,0,0,0.52)';
  ctx.filter = 'blur(16px)';
  ctx.fillRect(36, 36, 184, 184);
  const t = new THREE.CanvasTexture(c);
  return t;
}
const shadowCard = new THREE.Mesh(
  new THREE.PlaneGeometry(BED + 0.095, BED + 0.095),
  new THREE.MeshBasicMaterial({ map: makePlateShadowTex(), transparent: true, depthWrite: false })
);
shadowCard.rotation.x = -Math.PI / 2;
shadowCard.position.set(CX, -0.0092, CZ + 0.004);
plateGroup.add(shadowCard);

scene.add(plateGroup);

// Crisp 3-point lighting with properly meter-scaled shadow biases (zero acne!)
scene.add(new THREE.HemisphereLight(0xf3f7ff, 0x4b5663, 1.32));

const key = new THREE.DirectionalLight(0xfff8ee, 1.95);
key.position.set(CX + 0.24, 0.44, CZ + 0.32);
key.target.position.set(CX, 0, CZ);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.camera.near = 0.05;
key.shadow.camera.far = 1.4;
key.shadow.camera.left = -0.22;
key.shadow.camera.right = 0.22;
key.shadow.camera.top = 0.22;
key.shadow.camera.bottom = -0.22;
key.shadow.bias = -0.00035;
key.shadow.normalBias = 0.0014;
key.shadow.radius = 2.4;
scene.add(key);
scene.add(key.target);

const fill = new THREE.DirectionalLight(0xd4e7ff, 0.95);
fill.position.set(CX - 0.36, 0.24, CZ + 0.14);
scene.add(fill);

const rim = new THREE.DirectionalLight(0xdbf2ea, 1.05);
rim.position.set(CX - 0.12, 0.28, CZ - 0.42);
scene.add(rim);

const camera = new THREE.PerspectiveCamera(27, W / H, 0.01, 5.0);
const loader = new GLTFLoader();

let currentModel = null;
let currentEdgeGroup = null;

function disposeObj(obj) {
  if (!obj) return;
  obj.traverse((n) => {
    if (n.geometry) n.geometry.dispose();
    if (n.material) {
      const mats = Array.isArray(n.material) ? n.material : [n.material];
      mats.forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); });
    }
  });
}

function normalizeFilamentColor(hex) {
  const raw = (hex || '#FF7A00').trim();
  const c = new THREE.Color(raw);
  const srgb = {};
  c.getRGB(srgb, THREE.SRGBColorSpace);
  const lum = 0.2126 * srgb.r + 0.7152 * srgb.g + 0.0722 * srgb.b;
  const isVeryDark = lum < 0.20;
  const isVeryLight = lum > 0.88;
  if (isVeryDark) {
    // Rich charcoal-black TPU/PETG: unmistakably black while still showing crisp geometry on dark plate
    c.set('#30353c');
  } else if (isVeryLight) {
    // Soft neutral white so highlights retain shading detail
    c.set('#e4eaf0');
  }
  return { color: c, isVeryDark, isVeryLight };
}

function fitCameraToPlateAndModel(modelBox) {
  // Include full 260x260 plate + front pull tab + full height of printed parts
  const fitBox = new THREE.Box3(
    new THREE.Vector3(-0.006, -0.009, -BED - 0.006),
    new THREE.Vector3(BED + 0.006, Math.max(0.016, modelBox ? modelBox.max.y : 0.016), 0.017)
  );
  const target = fitBox.getCenter(new THREE.Vector3());
  // 3/4 front-right elevated view showing both 3D height and full plate layout
  const dir = new THREE.Vector3(0.42, 0.76, 0.88).normalize();
  const worldUp = new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(worldUp, dir).normalize();
  const up = new THREE.Vector3().crossVectors(dir, right).normalize();

  const corners = [];
  for (const x of [fitBox.min.x, fitBox.max.x]) {
    for (const y of [fitBox.min.y, fitBox.max.y]) {
      for (const z of [fitBox.min.z, fitBox.max.z]) {
        corners.push(new THREE.Vector3(x, y, z));
      }
    }
  }

  let dist = 0.62;
  const desiredSpan = 0.88; // fill ~88% of viewport width or height in NDC (-1..+1 -> half-span 0.88)
  for (let iter = 0; iter < 6; iter++) {
    camera.position.copy(target).addScaledVector(dir, dist);
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const c of corners) {
      const p = c.clone().project(camera);
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const cxNdc = (minX + maxX) * 0.5;
    const cyNdc = (minY + maxY) * 0.5;
    const halfSpan = Math.max((maxX - minX) * 0.5, (maxY - minY) * 0.5);
    const vScale = dist * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    const hScale = vScale * camera.aspect;
    // Shift target in camera plane so projected bbox centers at (0, 0)
    target.addScaledVector(right, cxNdc * hScale);
    target.addScaledVector(up, cyNdc * vScale);
    dist *= Math.max(0.5, Math.min(2.0, halfSpan / desiredSpan));
  }
  camera.position.copy(target).addScaledVector(dir, dist);
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
}

window.renderPlate = async function({ glbUrl, colorHex, bedType, filamentType }) {
  if (currentModel) { scene.remove(currentModel); disposeObj(currentModel); currentModel = null; }
  if (currentEdgeGroup) { scene.remove(currentEdgeGroup); disposeObj(currentEdgeGroup); currentEdgeGroup = null; }

  // Update bed plate label texture cleanly
  if (bedTopMat.map) bedTopMat.map.dispose();
  bedTopMat.map = makeBedTexture((bedType || 'EPOXY RESIN PLATE').toUpperCase(), filamentType || '');
  bedTopMat.needsUpdate = true;

  const gltf = await loader.loadAsync(glbUrl);
  const model = gltf.scene;
  const { color, isVeryDark, isVeryLight } = normalizeFilamentColor(colorHex);
  const edgeGroup = new THREE.Group();

  let totalTris = 0;
  model.traverse((obj) => {
    if (!obj.isMesh) return;
    const rawGeo = obj.geometry;
    const triCount = (rawGeo.index ? rawGeo.index.count : rawGeo.attributes.position.count) / 3;
    totalTris += triCount;

    // Preserve razor-sharp CAD flat faces AND smooth cylinders:
    // use toCreasedNormals (32 deg) for moderate meshes, crisp flatShading for massive (>350k tri) meshes.
    const useFlat = triCount > 350000;
    if (!useFlat) {
      try {
        const creased = toCreasedNormals(rawGeo, THREE.MathUtils.degToRad(32));
        obj.geometry = creased;
        rawGeo.dispose();
      } catch {
        obj.geometry.computeVertexNormals();
      }
    }

    obj.material = new THREE.MeshStandardMaterial({
      color: color.clone(),
      roughness: isVeryDark ? 0.36 : isVeryLight ? 0.44 : 0.39,
      metalness: isVeryDark ? 0.16 : 0.04,
      flatShading: useFlat,
    });
    obj.castShadow = true;
    obj.receiveShadow = true;

    // Subtle crisp crease edges on moderate-poly meshes for sharp CAD readability
    if (triCount <= 220000) {
      const edges = new THREE.EdgesGeometry(obj.geometry, 35);
      const edgeColor = isVeryDark ? 0x82909e : isVeryLight ? 0x62717e : 0x3b1f09;
      const edgeOpacity = isVeryDark ? 0.45 : isVeryLight ? 0.25 : 0.14;
      const lines = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({
        color: edgeColor,
        transparent: true,
        opacity: edgeOpacity,
        depthWrite: false,
      }));
      obj.updateWorldMatrix(true, false);
      lines.applyMatrix4(obj.matrixWorld);
      edgeGroup.add(lines);
    }
  });

  currentModel = model;
  currentEdgeGroup = edgeGroup;
  scene.add(model);
  scene.add(edgeGroup);

  const box = new THREE.Box3().setFromObject(model, true);
  fitCameraToPlateAndModel(box);

  renderer.render(scene, camera);
  return {
    tris: Math.round(totalTris),
    minY: +box.min.y.toFixed(5),
    maxY: +box.max.y.toFixed(5),
    dataUrl: renderer.domElement.toDataURL('image/png'),
  };
};

window.__READY__ = true;
</script>
</body>
</html>
"""


def find_preview_target(plate_path: Path, plate_dir: Path) -> Path:
    """Match PrintLab creality_hi.list_project_plates preview lookup convention."""
    direct = [
        plate_dir / f"{plate_path.stem}.layout.png",
        plate_dir / f"{plate_path.stem}.png",
    ]
    m = re.match(r"^(\d+)[_-]", plate_path.stem)
    if m:
        num = m.group(1)
        direct.extend([
            plate_dir / f"plate{num}_layout.png",
            plate_dir / f"plate{int(num)}_layout.png",
            plate_dir / f"Plate{num}_layout.png",
        ])
    for cand in direct:
        if cand.is_file():
            return cand
    if m:
        token = m.group(1)
        for p in sorted(plate_dir.glob("*.png")):
            if f"plate{token}" in p.stem.lower() or p.stem.lower().startswith(token + "_"):
                return p
    return plate_dir / f"{plate_path.stem}.layout.png"


def read_3mf_meta(path: Path) -> dict[str, str]:
    def first(val: Any, default: str = "") -> str:
        if isinstance(val, list):
            return str(val[0]) if val else default
        return str(val) if val is not None else default

    meta = {"color": "#FF7A00", "filament_type": "", "bed_type": "Epoxy Resin Plate"}
    try:
        with zipfile.ZipFile(path, "r") as zf:
            if "Metadata/project_settings.config" in zf.namelist():
                ps = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))
                meta["color"] = first(ps.get("filament_colour"), "#FF7A00")
                meta["filament_type"] = first(ps.get("filament_type"), "")
                meta["bed_type"] = first(ps.get("curr_bed_type"), "Epoxy Resin Plate")
    except Exception:
        pass
    return meta


def build_glbs_with_venv(tasks: list[dict[str, str]], tmp_dir: Path) -> None:
    """Use PrintLab venv Python (with trimesh) to export exact bed-coordinate GLBs."""
    if not VENV_PYTHON.is_file():
        raise FileNotFoundError(f"PrintLab venv Python not found: {VENV_PYTHON}")
    helper = (
        "import json, sys, pathlib\n"
        f"sys.path.insert(0, {str(ROOT / 'Harness')!r})\n"
        "from printlab import creality_hi\n"
        "manifest = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'))\n"
        "for item in manifest:\n"
        "    glb = creality_hi.build_bed_glb(pathlib.Path(item['src']), item['color'])\n"
        "    pathlib.Path(item['glb']).write_bytes(glb)\n"
        "    print(f\"GLB OK: {item['name']} ({len(glb):,} B)\", flush=True)\n"
    )
    manifest_path = tmp_dir / "glb_manifest.json"
    manifest_path.write_text(json.dumps(tasks, ensure_ascii=False, indent=2), encoding="utf-8")
    res = subprocess.run(
        [str(VENV_PYTHON), "-X", "utf8", "-c", helper, str(manifest_path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if res.stdout:
        print(res.stdout, end="")
    if res.returncode != 0:
        raise RuntimeError(f"GLB conversion failed:\n{res.stderr}")


def png_dimensions(path: Path) -> tuple[int, int] | None:
    """Return (width, height) from a PNG header without loading Pillow."""
    try:
        with path.open("rb") as fh:
            hdr = fh.read(24)
        if len(hdr) == 24 and hdr[:8] == b"\x89PNG\r\n\x1a\n":
            w, h = struct.unpack(">II", hdr[16:24])
            return int(w), int(h)
    except OSError:
        return None
    return None


def needs_rerender(src_3mf: Path, target_png: Path) -> bool:
    """Return True when the preview PNG is missing, stale, or not a 960x560 3D render."""
    if not target_png.is_file():
        return True
    dims = png_dimensions(target_png)
    if dims != (WIDTH, HEIGHT):
        return True
    try:
        return src_3mf.stat().st_mtime > target_png.stat().st_mtime
    except OSError:
        return True


def collect_plates(
    project_filters: list[str] | None,
    out_dir: Path | None,
    *,
    stale_only: bool = False,
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for pdir in sorted(PROJECT_DIR.glob("P*")):
        pid = pdir.name.split("-", 1)[0]
        if project_filters and pid not in project_filters and pdir.name not in project_filters:
            continue
        plate_dir = pdir / "Print" / "CrealityHi"
        if not plate_dir.is_dir():
            continue
        for path in sorted(plate_dir.glob("*.3mf")):
            target = (out_dir / f"{pid}__{path.stem}.png") if out_dir else find_preview_target(path, plate_dir)
            if stale_only and not out_dir and not needs_rerender(path, target):
                continue
            meta = read_3mf_meta(path)
            items.append({
                "pid": pid,
                "name": path.name,
                "src": str(path),
                "target": str(target),
                "glb_name": f"{pid}__{path.stem}.glb",
                **meta,
            })
    return items


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        pass


def start_server(serve_dir: Path, html_path: Path) -> tuple[socketserver.TCPServer, int]:
    mimetypes.add_type("application/javascript", ".js")
    mimetypes.add_type("model/gltf-binary", ".glb")

    class Router(QuietHandler):
        def translate_path(self, path: str) -> str:
            clean = path.split("?", 1)[0].split("#", 1)[0]
            if clean in ("/", "/index.html"):
                return str(html_path)
            if clean.startswith("/three/"):
                rel = clean[len("/three/"):]
                return str(THREE_DIR / rel)
            if clean.startswith("/glb/"):
                rel = clean[len("/glb/"):]
                return str(serve_dir / rel)
            return str(html_path)

    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", 0), Router)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def main() -> int:
    parser = argparse.ArgumentParser(description="Render 3D Creality Hi build-plate preview PNGs.")
    parser.add_argument("--projects", nargs="*", help="Filter project IDs (e.g. P001 P022).")
    parser.add_argument("--stale-only", action="store_true", help="Only render plates whose preview is missing, older than the .3mf, or not 960x560.")
    parser.add_argument("--out-dir", help="Write PNGs into this folder instead of overwriting project previews.")
    args = parser.parse_args()

    if not THREE_DIR.is_dir():
        print(f"ERROR: Three.js not found at {THREE_DIR}", file=sys.stderr)
        return 1

    out_dir = Path(args.out_dir).resolve() if args.out_dir else None
    if out_dir:
        out_dir.mkdir(parents=True, exist_ok=True)

    items = collect_plates(args.projects, out_dir, stale_only=args.stale_only)
    if not items:
        print("No Creality Hi .3mf plates matched.")
        return 0

    print(f"Preparing {len(items)} plate(s)...")
    import base64
    from playwright.sync_api import sync_playwright

    with tempfile.TemporaryDirectory(prefix="printlab_plate_render_") as tmp:
        tmp_dir = Path(tmp)
        for item in items:
            item["glb"] = str(tmp_dir / item["glb_name"])

        build_glbs_with_venv(items, tmp_dir)

        html = HTML_TEMPLATE.replace("__W__", str(WIDTH)).replace("__H__", str(HEIGHT))
        html_path = tmp_dir / "render.html"
        html_path.write_text(html, encoding="utf-8")

        httpd, port = start_server(tmp_dir, html_path)
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(
                    headless=True,
                    args=[
                        "--use-gl=angle",
                        "--use-angle=swiftshader",
                        "--enable-unsafe-swiftshader",
                        "--ignore-gpu-blocklist",
                    ],
                )
                page = browser.new_page(viewport={"width": WIDTH, "height": HEIGHT}, device_scale_factor=1)
                page.on("pageerror", lambda e: print(f"[PAGE ERROR] {e}", file=sys.stderr))
                page.on("console", lambda m: print(f"[CONSOLE {m.type}] {m.text}", file=sys.stderr) if m.type == "error" else None)
                page.goto(f"http://127.0.0.1:{port}/", wait_until="domcontentloaded")
                page.wait_for_function("window.__READY__ === true", timeout=30000)

                for idx, item in enumerate(items, 1):
                    res = page.evaluate(
                        """async (opts) => await window.renderPlate(opts)""",
                        {
                            "glbUrl": f"/glb/{item['glb_name']}",
                            "colorHex": item["color"],
                            "bedType": item["bed_type"],
                            "filamentType": item["filament_type"],
                        },
                    )
                    header, b64 = res["dataUrl"].split(",", 1)
                    raw = base64.b64decode(b64)
                    target = Path(item["target"])
                    target.parent.mkdir(parents=True, exist_ok=True)
                    tmp_png = target.with_suffix(".tmp.png")
                    tmp_png.write_bytes(raw)
                    os.replace(tmp_png, target)
                    print(
                        f"[{idx:02d}/{len(items):02d}] {item['pid']} {target.name} "
                        f"({len(raw):,} B, tris={res['tris']:,}, y={res['minY']*1000:.2f}..{res['maxY']*1000:.1f}mm)"
                    )
                browser.close()
        finally:
            httpd.shutdown()
            httpd.server_close()

    print("Done.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
