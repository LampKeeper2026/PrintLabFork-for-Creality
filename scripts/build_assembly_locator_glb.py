"""Build unified high-detail SolidCraft CAD assembly GLB for PrintLab AssemblyLocator.

Primary mode (SolidCraft Single Source of Truth):
  --allinone-sc <Creality_Hi_Full_Assembly_AllInOne_v004.sc>
  (or --allinone-3mf <exported_allinone.3mf>)

Exports directly from the unified SolidCraft master assembly containing:
  - Erector Stand REV 6.5 (with Rev 2.1 coaxial Ø50 tabletop power hole)
  - ToolWall H1500 Option (P022 v008: floor-grounded Ø28 posts, 868+310-hole pegboards, M5 hardware)
  - Enclosure Rev 2.1 (coaxial Ø50 bottom power hole, rear Ø50 plugged, no heater, Creality Hi, CFS)
  - PoopChute v004 (low-floor Y=20..100 / Z=22..102, 32-deg liner, 3 flaps, external bin)

Coordinate mapping (matches AssemblyLocator.jsx):
  SolidCraft CAD (X right, +Y back, +Z up, mm) -> Three.js (x right, +y up, +z front, 1 unit = 100mm):
    three_x =  X * 0.01
    three_y =  Z * 0.01
    three_z = -Y * 0.01

Each printable part group is exported as a named mesh node (`zone_P001`..`zone_P014`, `zone_P022`),
and structural/reference assemblies as `env_*` (including `env_pegboard`), with 38-degree crease
normals so flat CAD faces stay razor-sharp while cylinders and fillets shade smoothly.
"""
from __future__ import annotations

import argparse
import math
import subprocess
import tempfile
import zipfile
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

import numpy as np
import trimesh

NS = {"m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}
MM = 0.01

ENC_OFFSET = np.array([116.0, 4.0, 711.2], dtype=np.float64)
POOP_OFFSET = np.array([-280.0, -20.0, 0.0], dtype=np.float64) + ENC_OFFSET
DEFLECTOR_STACK_DZ = np.array([0.0, 0.0, 102.0], dtype=np.float64)

# Hidden / obsolete bodies present in AllInOne_v004.sc (visible=false in SolidCraft)
HIDDEN_ALLINONE_EXACT = {
    "Ref_Enc_VibFoot_FL",
    "Ref_Enc_VibFoot_FR",
    "Ref_Enc_VibFoot_BL",
    "Ref_Enc_VibFoot_BR",
    "Ref_Enc_Box_568x646x636",
    "Ref_Enc_CFS_Unit",
    "Ref_Enc_SpoolStand",
    "DrillJig_Door_Hinge",
    "DrillJig_Door_Handle",
    "DrillJig_Bottom_Edge8",
    "DrillJig_Bottom_Foot33",
    "DrillJig_Bottom_Forstner12",
    "Bottom_Sleeve_5p6",
    "Rear_Cable_Grommet_Outer",
    "Rear_Cable_Grommet_Inner",
    "Intake_Louver_Left_Outer",
    "Intake_Louver_Left_Inner",
    "Intake_Louver_Left_Shutter",
    "Bracket_2020_3DP",
    "PunchJig_6mm_Universal",
    "PunchJig_6mm_PladanEdge10",
    "PunchSleeve_8p5",
    "PunchSleeve_9p3",
    "PunchSleeve_10p0",
    # Obsolete v003 PoopChute bodies (v004 visible bodies carry " (2)" suffix)
    "P1_Outer_Hood",
    "P2_Slide_Liner",
    "P3_Inner_Chute_Clamp",
    "P4_Thermal_Flap_L",
    "P4_Thermal_Flap_C",
    "P4_Thermal_Flap_R",
    "P6_Cutout_Spacer_L",
    "P6_Cutout_Spacer_R",
    "P7_External_Poop_Bin",
}


def classify_allinone(name: str) -> str | None:
    if name in HIDDEN_ALLINONE_EXACT:
        return None
    if (
        name.startswith("Ref_Enc")
        or name.startswith("DrillJig_")
        or name.startswith("PunchJig_")
        or name.startswith("PunchSleeve_")
        or name.startswith("Bottom_Sleeve_")
        or name.startswith("Intake_Louver_Left")
        or name.startswith("Rear_Cable_Grommet")
    ):
        return None

    # P001: PoopChute v004 (visible " (2)" instances)
    if name.startswith((
        "P1_Outer_Hood",
        "P2_Slide_Liner",
        "P3_Inner_Chute_Clamp",
        "P4_Thermal_Flap_",
        "P6_Cutout_Spacer_",
        "P7_External_Poop_Bin",
    )):
        return "zone_P001"

    # P002..P006: Erector Stand 3DP parts
    if name.startswith("Print_BotSeam_PipeBridge"):
        return "zone_P002"
    if name.startswith("Print_DiagClamp_Side"):
        return "zone_P003"
    if name.startswith("Print_DiagClamp_Rear"):
        return "zone_P004"
    if name.startswith("Print_Foot_"):
        return "zone_P005"
    if name.startswith("Print_Saddle_Double"):
        return "zone_P006"

    # P022: ToolWall H1500 Option (v008)
    if name.startswith((
        "TW_BeamClamp_",
        "TW_Post_Socket_",
        "TW_Pipe_TopCap_",
        "TW_Pipe_FloorCap_",
        "TW_PegClamp_",
        "TW_Corner_L_Clip_",
    )):
        return "zone_P022"
    if name.startswith("TW_Pegboard_"):
        return "env_pegboard"
    if name.startswith(("TW_Pipe_Post", "TW_Pipe_FloorExt")):
        return "env_toolwall_pipe"
    if name.startswith(("TW_ClampBolt_", "TW_ClampNut_", "TW_ClampWasher_", "TW_PegBolt_", "TW_PegNut_", "TW_PegWasher_")):
        return "env_toolwall_hardware"

    # P007..P014: Enclosure 3DP parts
    if name.startswith("Bracket_"):
        return "zone_P007"
    if name.startswith(("Hinge_", "Handle_")) or name == "Door_Catch_Top":
        return "zone_P008"
    if name.startswith("Door_Overlap_"):
        return "zone_P009"
    if name.startswith((
        "TPU_Top_Guide",
        "TPU_Side_Guide",
        "Top_CFS_Slot_Grommet",
        "Back_Upper_Slot_Grommet",
    )):
        return "zone_P010"
    if name.startswith("Intake_Louver_Right"):
        return "zone_P011"
    if name.startswith(("SpoolStand_", "SpoolHolder_")):
        return "zone_P012"
    if name.startswith(("CFS_Stopper_", "Vib_Foot_Pin_")):
        return "zone_P013"
    if name.startswith("Vib_Foot_"):
        return "zone_P014"

    # Structural / environment / reference assemblies
    if name.startswith("Pipe_"):
        return "env_pipe"
    if name.startswith(("Joint_", "Saddle_28_")):
        return "env_joint"
    if name.startswith("Board_Tabletop"):
        return "env_plywood_top"
    if name.startswith("Board_LowerShelf"):
        return "env_plywood_shelf"
    if name == "Panel_Bottom":
        return "env_enc_bottom"
    if name.startswith("Frame_"):
        return "env_alu_frame"
    if name.startswith("Panel_"):
        return "env_panel"
    if name in ("Door_Left", "Door_Right"):
        return "env_door"
    if name.startswith("Hardware_"):
        return "env_stand_hardware"
    if name.startswith(("Bolt_", "Nut_", "Washer_", "Bearing_", "Body")):
        return "env_enc_hardware"
    if name in ("Hi_Base", "Hi_BedCarriage", "Hi_Toolhead") or name.startswith("Hi_Foot_"):
        return "env_printer_body"
    if name in ("Hi_TopArch", "Hi_XBeam"):
        return "env_printer_accent"
    if name == "Hi_Bed":
        return "env_printer_bed"
    if name in ("Hi_Screen", "CFS_Display"):
        return "env_screen"
    if name == "CFS_Lower" or name.startswith("CFS_Foot_"):
        return "env_cfs_shell"
    if name == "CFS_Lid":
        return "env_cfs_lid"
    if name == "CFS_Spool_1_Blue":
        return "env_cfs_spool_1"
    if name == "CFS_Spool_2_White":
        return "env_cfs_spool_2"
    if name == "CFS_Spool_3_Orange":
        return "env_cfs_spool_3"
    if name == "CFS_Spool_4_Green":
        return "env_cfs_spool_4"
    if name.startswith("TPU_Reel_"):
        return "env_tpu_reel"
    if name in ("TPU_Filament_Roll", "TPU_Filament_Line"):
        return "env_tpu_filament"
    if name.endswith("_Housing") and name.startswith("LED_Bar_"):
        return "env_led_housing"
    if name.endswith("_Diffuser") and name.startswith("LED_Bar_"):
        return "env_led_diffuser"

    raise ValueError(f"Unclassified ALL-IN-ONE body: {name}")


def classify_stand(name: str) -> str | None:
    if name.startswith("Ref_Enc"):
        return None
    if name.startswith("Print_BotSeam_PipeBridge"):
        return "zone_P002"
    if name.startswith("Print_DiagClamp_Side"):
        return "zone_P003"
    if name.startswith("Print_DiagClamp_Rear"):
        return "zone_P004"
    if name.startswith("Print_Foot_"):
        return "zone_P005"
    if name.startswith("Print_Saddle_Double"):
        return "zone_P006"
    if name.startswith("Pipe_"):
        return "env_pipe"
    if name.startswith(("Joint_", "Saddle_28_")):
        return "env_joint"
    if name.startswith("Board_Tabletop"):
        return "env_plywood_top"
    if name.startswith("Board_LowerShelf"):
        return "env_plywood_shelf"
    if name.startswith("Hardware_"):
        return "env_hardware"
    raise ValueError(f"Unclassified STAND body: {name}")


def classify_enc(name: str) -> str | None:
    if (
        name.startswith(("DrillJig_", "PunchJig_", "PunchSleeve_", "Bottom_Sleeve_", "Intake_Louver_Left"))
        or name == "Bracket_2020_3DP"
    ):
        return None
    return classify_allinone(name)


def load_3mf_objects(path: Path) -> list[tuple[str, np.ndarray, np.ndarray]]:
    out = []
    with zipfile.ZipFile(path, "r") as zf:
        root = ET.fromstring(zf.read("3D/3dmodel.model"))
    for obj in root.findall(".//m:object", NS):
        name = obj.attrib.get("name", "")
        verts_el = obj.find(".//m:vertices", NS)
        tris_el = obj.find(".//m:triangles", NS)
        if verts_el is None or tris_el is None:
            continue
        verts = np.array(
            [[float(v.attrib["x"]), float(v.attrib["y"]), float(v.attrib["z"])] for v in verts_el],
            dtype=np.float64,
        )
        tris = np.array(
            [[int(t.attrib["v1"]), int(t.attrib["v2"]), int(t.attrib["v3"])] for t in tris_el],
            dtype=np.int32,
        )
        if len(verts) == 0 or len(tris) == 0:
            continue
        out.append((name, verts, tris))
    return out


def fit_clean_pipe_cylinder(verts: np.ndarray, sections: int = 28) -> tuple[np.ndarray, np.ndarray]:
    """Replace an over-tessellated straight CAD pipe with an exact 28-segment cylinder."""
    center = verts.mean(axis=0)
    centered = verts - center
    cov = np.cov(centered.T)
    eigvals, eigvecs = np.linalg.eigh(cov)
    axis = eigvecs[:, np.argmax(eigvals)]
    axis = axis / np.linalg.norm(axis)

    proj = centered @ axis
    t_min, t_max = float(proj.min()), float(proj.max())
    height = t_max - t_min
    radial = centered - np.outer(proj, axis)
    radius = float(np.percentile(np.linalg.norm(radial, axis=1), 98))

    cyl = trimesh.creation.cylinder(radius=radius, height=height, sections=sections)
    z_axis = np.array([0.0, 0.0, 1.0])
    dot = float(np.clip(np.dot(z_axis, axis), -1.0, 1.0))
    if abs(dot) < 0.999999:
        rot_axis = np.cross(z_axis, axis)
        rot_axis /= np.linalg.norm(rot_axis)
        angle = math.acos(dot)
        R = trimesh.transformations.rotation_matrix(angle, rot_axis)[:3, :3]
    elif dot < 0:
        R = trimesh.transformations.rotation_matrix(math.pi, [1, 0, 0])[:3, :3]
    else:
        R = np.eye(3)

    mid = center + axis * ((t_min + t_max) * 0.5)
    v = (cyl.vertices @ R.T) + mid
    return v.astype(np.float64), cyl.faces.astype(np.int32)


def cad_to_three(verts_mm: np.ndarray) -> np.ndarray:
    """SolidCraft (X, Y, Z) mm -> Three.js (X, Z, -Y) * 0.01."""
    out = np.empty_like(verts_mm, dtype=np.float32)
    out[:, 0] = (verts_mm[:, 0] * MM).astype(np.float32)
    out[:, 1] = (verts_mm[:, 2] * MM).astype(np.float32)
    out[:, 2] = (-verts_mm[:, 1] * MM).astype(np.float32)
    return out


def build_creased_mesh(
    parts: list[tuple[np.ndarray, np.ndarray]],
    crease_deg: float = 38.0,
) -> trimesh.Trimesh:
    """Combine multiple (verts, faces) arrays and compute crisp crease-angle split normals."""
    all_v = []
    all_f = []
    offset = 0
    for v, f in parts:
        all_v.append(v)
        all_f.append(f + offset)
        offset += len(v)
    verts = np.vstack(all_v).astype(np.float32)
    faces = np.vstack(all_f).astype(np.int32)

    quant = np.round(verts * 10000.0).astype(np.int64)
    dtype = np.dtype([("x", np.int64), ("y", np.int64), ("z", np.int64)])
    qview = np.ascontiguousarray(quant).view(dtype).ravel()
    _, unique_idx, inv = np.unique(qview, return_index=True, return_inverse=True)
    uverts = verts[unique_idx]
    ufaces = inv[faces].astype(np.int32)

    v0 = uverts[ufaces[:, 0]]
    v1 = uverts[ufaces[:, 1]]
    v2 = uverts[ufaces[:, 2]]
    cross = np.cross(v1 - v0, v2 - v0)
    areas2 = np.linalg.norm(cross, axis=1)
    valid = areas2 > 1e-10
    ufaces = ufaces[valid]
    fnorm = cross[valid] / areas2[valid, None]

    cos_thresh = math.cos(math.radians(crease_deg))

    n_faces = len(ufaces)
    v_to_faces: dict[int, list[int]] = defaultdict(list)
    for fi in range(n_faces):
        a, b, c = int(ufaces[fi, 0]), int(ufaces[fi, 1]), int(ufaces[fi, 2])
        v_to_faces[a].append(fi)
        v_to_faces[b].append(fi)
        v_to_faces[c].append(fi)

    corner_normals = np.empty((n_faces * 3, 3), dtype=np.float32)
    corner_verts = uverts[ufaces.ravel()]

    for fi in range(n_faces):
        nf = fnorm[fi]
        base_ci = fi * 3
        for ci in range(3):
            vi = int(ufaces[fi, ci])
            inc = v_to_faces[vi]
            if len(inc) == 1:
                corner_normals[base_ci + ci] = nf
            else:
                inc_n = fnorm[inc]
                dots = inc_n @ nf
                smooth_n = inc_n[dots >= cos_thresh].sum(axis=0)
                nlen = float(np.linalg.norm(smooth_n))
                corner_normals[base_ci + ci] = smooth_n / nlen if nlen > 1e-8 else nf

    q_pos = np.round(corner_verts * 10000.0).astype(np.int64)
    q_nrm = np.round(corner_normals * 1000.0).astype(np.int64)
    combined = np.hstack([q_pos, q_nrm])
    dt6 = np.dtype([(f"c{i}", np.int64) for i in range(6)])
    cview = np.ascontiguousarray(combined).view(dt6).ravel()
    _, c_uidx, c_inv = np.unique(cview, return_index=True, return_inverse=True)

    final_verts = corner_verts[c_uidx]
    final_normals = corner_normals[c_uidx]
    final_faces = c_inv.reshape(n_faces, 3).astype(np.int32)

    return trimesh.Trimesh(
        vertices=final_verts,
        faces=final_faces,
        vertex_normals=final_normals,
        process=False,
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--allinone-sc", type=Path, help="Unified SolidCraft .sc master assembly (preferred SSOT)")
    parser.add_argument("--allinone-3mf", type=Path, help="Pre-exported 3MF from AllInOne .sc")
    parser.add_argument("--chord", type=float, default=0.35, help="Chord tolerance mm when exporting .sc")
    parser.add_argument("--stand-3mf", type=Path)
    parser.add_argument("--enc-3mf", type=Path)
    parser.add_argument("--poop-3mf", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    buckets: dict[str, list[tuple[np.ndarray, np.ndarray]]] = defaultdict(list)

    if args.allinone_sc or args.allinone_3mf:
        tmp_dir = None
        try:
            if args.allinone_3mf:
                src_3mf = args.allinone_3mf
            else:
                tmp_dir = tempfile.TemporaryDirectory(prefix="locator_sc_")
                src_3mf = Path(tmp_dir.name) / "allinone.3mf"
                cmd = [
                    "solidcraft-cli", "run",
                    "--in", str(args.allinone_sc),
                    "--out", str(src_3mf),
                    "--chord", str(args.chord),
                    "--flat-faces", "compact",
                    "--curved-faces", "chord",
                    "--quiet",
                ]
                subprocess.run(cmd, check=True)
            objs = load_3mf_objects(src_3mf)
            kept = 0
            skipped = 0
            for name, verts, tris in objs:
                group = classify_allinone(name)
                if group is None:
                    skipped += 1
                    continue
                kept += 1
                if group in ("env_pipe", "env_toolwall_pipe"):
                    verts, tris = fit_clean_pipe_cylinder(verts, sections=28)
                buckets[group].append((cad_to_three(verts), tris))
            print(f"AllInOne source: kept={kept}, hidden/skipped={skipped}")
            expected_zones = {f"zone_P{i:03d}" for i in range(1, 15)} | {"zone_P022"}
        finally:
            if tmp_dir is not None:
                tmp_dir.cleanup()
    else:
        if not (args.stand_3mf and args.enc_3mf and args.poop_3mf):
            raise SystemExit("Provide either --allinone-sc/--allinone-3mf OR all three --stand-3mf/--enc-3mf/--poop-3mf")
        for name, verts, tris in load_3mf_objects(args.stand_3mf):
            group = classify_stand(name)
            if group is None:
                continue
            if name.startswith("Pipe_"):
                verts, tris = fit_clean_pipe_cylinder(verts, sections=28)
            buckets[group].append((cad_to_three(verts), tris))
        for name, verts, tris in load_3mf_objects(args.enc_3mf):
            group = classify_enc(name)
            if group is None:
                continue
            buckets[group].append((cad_to_three(verts + ENC_OFFSET), tris))
        for name, verts, tris in load_3mf_objects(args.poop_3mf):
            buckets["zone_P001"].append((cad_to_three(verts + POOP_OFFSET), tris))
            if name == "P5_Deflector_Tile":
                buckets["zone_P001"].append((cad_to_three(verts + POOP_OFFSET + DEFLECTOR_STACK_DZ), tris))
        expected_zones = {f"zone_P{i:03d}" for i in range(1, 15)}

    missing = expected_zones - set(buckets.keys())
    if missing:
        raise RuntimeError(f"Missing printable part zones: {sorted(missing)}")

    scene = trimesh.Scene()
    total_tris = 0
    total_verts = 0

    for node_name in sorted(buckets.keys()):
        mesh = build_creased_mesh(buckets[node_name], crease_deg=38.0)
        total_tris += len(mesh.faces)
        total_verts += len(mesh.vertices)
        scene.add_geometry(mesh, node_name=node_name, geom_name=node_name)
        print(f"  {node_name:22s}: {len(mesh.faces):6,d} tris, {len(mesh.vertices):6,d} verts")

    args.out.parent.mkdir(parents=True, exist_ok=True)
    glb_bytes = scene.export(file_type="glb")
    args.out.write_bytes(glb_bytes)
    print(f"\nWrote {args.out} ({len(glb_bytes)/1024/1024:.2f} MB) | {len(buckets)} nodes | {total_tris:,} tris | {total_verts:,} verts")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
