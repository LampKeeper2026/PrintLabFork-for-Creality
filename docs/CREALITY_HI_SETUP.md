# Creality Hi Setup & Operations Guide (PrintLab Creality Hi Edition)

This guide covers configuring and operating **Creality Hi** (`260 × 260 × 300 mm`, `0.4 mm` hardened steel nozzle, **Epoxy Resin Plate**, Klipper firmware, optional **CFS** multi-color unit) with PrintLab and **Creality Print 7.x / 8.x+**.

---

## 1. Hardware Specifications (Verified Defaults)

| Parameter | Creality Hi Specification |
| --- | --- |
| Build volume | `260 × 260 × 300 mm` (`X: 0..260`, `Y: 0..260`, `Z: 0..300`) |
| Bed center | `(130.0, 130.0) mm` |
| Kinematics | Bed-slinger (`bed_y`), Klipper (`START_PRINT` / `END_PRINT`) |
| Default nozzle | `0.4 mm` (supported: `0.2 / 0.4 / 0.6 / 0.8 mm`) |
| Default build plate | `Epoxy Resin Plate` (also supports `Textured PEI Plate`, `High Temp Plate`, `Cool Plate`, `Engineering Plate`) |
| Multi-material | Optional **CFS** (4 slots/unit, up to 4 units = 16 slots) + external spool holder |
| LAN ports | HTTP upload `80`, Fluidd Web UI `4408`, Moonraker API `7125` (when exposed), Creality OS WebSocket `9999`, Camera `8000` |

> **Critical CFS vs. External Spool rule:** Load **TPU 95A / flexible filaments ONLY on the external spool holder**—never through the CFS Bowden hub. Rigid filaments (PLA, RAPID PLA+, PETG, RAPID PETG, PLA-Silk, ABS+) work on both CFS and external spool (enclosure required for ABS+).

---

## 2. Quick Initialization

Run from the repository root in Windows PowerShell (or `./Harness/bin/printlab` on macOS):

```powershell
# 1. Diagnose Creality Print 7.x/8.x, user filaments, SolidCraft CLI, and OrcaSlicer
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 creality doctor

# 2. Initialize workspace device card & backend for Creality Hi
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 creality init-device `
  --bed-type "Epoxy Resin Plate" `
  --nozzle 0.4 `
  --cfs-units 1
# Add `--host 192.168.x.y` if you want read-only Fluidd (4408) / WebSocket (9999) live telemetry.

# 3. List locally installed Creality Print custom filament presets
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 creality filaments

# 4. List built-in material/process roles
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 creality roles
```

---

## 3. Native Creality Print 7.x / 8.x `.3mf` Generation & Strict Audit

Creality Print 7.x / 8.0 (`CrealityPrint.exe`) currently launches the desktop GUI rather than running headless CLI slicing (upstream issue `#634`). PrintLab Creality Hi Edition solves this cleanly by generating **100% native, warning-free Creality Print 7.x / 8.x `.3mf` project packages** directly from your verified SolidCraft or CAD revision:

- **6 mandatory Creality Print metadata files** (`[Content_Types].xml`, `_rels/.rels`, `Metadata/project_settings.config`, `Metadata/model_settings.config`, `Metadata/slice_info.config`, `Metadata/creality.config`) + 520×520 px top-down `Metadata/thumbnail.png`
- **Automatic `(130.0, 130.0)` bed centering** & `Z_min = 0.0` grounding
- **Edge margin check** (`≥ 10 mm` recommended, `≥ 6 mm` hard minimum) and **inter-part clearance** (`≥ 8 mm`, `≥ 10 mm` with brim/tree supports)
- **Strict `CrealityPrint_Slicer.dll` enum enforcement** — e.g. `seam_slope_type` MUST be `"none"`, `"external"`, or `"all"` (rejects OrcaSlicer-only `"contour"` / `"contour_and_hole"` which cause warning dialogs and silent resets)
- **CAD-to-3MF volume cross-check** (`≤ 0.5%` tolerance against `Exports/vNNN/cad_volumes.json`)

```powershell
# Build & auto-audit a Creality Hi .3mf directly from project P001's current revision
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 creality build-3mf P001 `
  --role petg_structural `
  --filament "ELEGOO RAPID PETG Orange @Creality Hi 0.4 nozzle" `
  --support off `
  --seam aligned:none `
  --xy-hole 0.05

# Re-audit any .3mf file standalone
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 creality audit-3mf path\to\plate.3mf

# Open the audited .3mf in Creality Print for visual slice preview & manual sending
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 creality open path\to\plate.3mf
```

---

## 4. Built-in Creality Hi Process Roles (`--role`)

| Role | Target Use | Layer / Walls / Infill | `xy_hole` | Seam (`pos:slope`) |
| --- | --- | --- | --- | --- |
| `petg_structural` | Brackets, clamps, hinges, load-bearing parts | `0.20 mm` / 4 walls / 40% gyroid | `+0.05 mm` | `aligned:none` |
| `petg_precision` | Bearings, pins, bushings, sliding fits | `0.16 mm` / 4 walls / 40% gyroid | `+0.05 mm` | `aligned:all` |
| `petg_enclosure` | Louvers, covers, large thin-walled panels | `0.20 mm` / 3 walls / 25% gyroid | `+0.05 mm` | `aligned:none` |
| `pla_jig` | Drill guides and high-rigidity alignment jigs | `0.20 mm` / 4 walls / 30% gyroid | `+0.08 mm` | `aligned:all` |
| `pla_fast` | Rapid test coupons and fit checks | `0.20 mm` / 3 walls / 20% gyroid | `+0.06 mm` | `aligned:none` |
| `tpu_flexible` | Anti-vibration feet, gaskets (external spool ONLY) | `0.20 mm` / 3 walls / 20% gyroid, 40-50 mm/s | `+0.05 mm` | `back:none` |
| `abs_enclosure` | Heat-resistant parts (enclosed printer only) | `0.20 mm` / 4 walls / 35% gyroid | `+0.08 mm` | `aligned:none` |

All roles enforce `elefant_foot_compensation: 0.15`, `reduce_crossing_wall: 1`, `staggered_inner_seams: 1`, and tuned `tree_slim` support gaps (`0.22 mm` Z / `0.40 mm` XY for PETG; `0.20 mm` Z / `0.35 mm` XY for PLA) when `--support on` is selected.

---

## 5. LAN Read-Only Telemetry (Fluidd `4408` / WebSocket `9999`)

If your Creality Hi is on the local network:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 creality status --host 192.168.x.y
```

- PrintLab queries Moonraker/Fluidd HTTP (`4408` / `7125`) and falls back to Creality OS native WebSocket (`9999`) strictly **read-only**.
- No credentials or IP addresses are ever committed to Git (`Runtime/` is gitignored).
- Physical printing always requires confirming a clean, clear Epoxy Resin Plate and manually approving/sending in Creality Print (or Fluidd).
