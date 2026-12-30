# SolidCraft + PrintLab + Creality Hi Design Workflow

This guide explains how to design, iterate, audit, and manufacture 3D-printed products end-to-end using **SolidCraft** (open-source Rust parametric B-rep CAD with native MCP + CLI), **PrintLab (Creality Hi Edition)**, and **Creality Hi**.

---

## 1. Why SolidCraft + PrintLab + Creality Hi?

- **Conversational parametric CAD (`SolidCraft MCP` + `solidcraft-cli`)**: Describe what you want in natural language (e.g., *"3D設計で進めて"*), define dimensions and clearances as parametric variables, run quantitative checks (`inspect.interference`, `inspect.holes`, `inspect.thickness`, `measure`), and watch the geometry update live—without writing raw OpenSCAD boilerplate.
- **Blender-free headless previews**: `printlab solidcraft import` renders `cover.png`, `front.png`, `right.png`, and `top.png` directly via `solidcraft-cli snapshot`, alongside `model.stl`, `model.step`, `model.3mf`, `model.glb`, and `cad_volumes.json`.
- **Structured PrintLab memory & revision tracking**: Every design iteration (`v001`, `v002`, ...) is frozen with SHA-256 hashes, `brief.md`, `decisions.md`, test-print physical reviews (`printlab review`), and session handoffs (`printlab handoff`).
- **Creality Hi native production `.3mf`**: `printlab creality build-3mf` packages your revision into a warning-free Creality Print 7.x/8.x `.3mf` centered at `(130, 130)` with strict enum validation and CAD-vs-3MF volume cross-check (`≤ 0.5%`).

---

## 2. One-Time SolidCraft Verification

```powershell
# Verify SolidCraft CLI and built-in AI modeling skills
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 solidcraft check
```

To watch live modeling in the SolidCraft desktop app:
1. Open **SolidCraft** → **Preferences → Assistant** → enable AI agent connection (`solidcraft --control 27878` or `solidcraft-cli mcp setup --live`).
2. Smoke test with your agent: *"Check SolidCraft MCP connection and create a 20 mm test cube in a new tab."*

---

## 3. End-to-End Product Design Loop (`3D設計で進めて`)

### Step 1: Project Initialization & Material Context
```powershell
$PL = "powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1"
iex "$PL new `"Desk Cable Clip`" --kind functional --brief `"Clamp onto 24.0 mm desk edge, hold 3x 4.5 mm USB-C cables, PETG`""
iex "$PL creality filaments"
iex "$PL context P001"
```

### Step 2: Parametric CAD Modeling & Numeric Verification in SolidCraft
Follow SolidCraft's built-in `solidcraft-modeling` + `solidcraft-checking` Build-Check-Fix loop:
1. Declare key dimensions and clearances as user parameters (e.g., `desk_t = 24.0`, `clearance = 0.25`, `wall = 2.4`, `m5_hole = 5.4`).
2. Model bodies in parametric `run_script` / MCP calls (fillet outer edges before shelling, build internal bosses after shelling, add `0.3 mm` base chamfers for elephant's foot relief and `R ≥ 4 mm` base corners against warping).
3. Run numeric checks **before** exporting:
   - `inspect.interference {}` → `count: 0` (or explicit `exclude_pairs` with reason)
   - `inspect.holes` / `body_topology` → verify every fastener hole & nut pocket
   - `inspect.thickness` → verify walls ≥ `1.2 mm` (3 perimeters at 0.4 mm nozzle) / ≥ `1.6 mm` structural
   - `measure {}` → verify fit inside Creality Hi `260 × 260 × 300 mm`
   - Parameter rebuild test → tweak key parameter, verify rebuild succeeds, restore before saving `.sc`.

### Step 3: Freeze Revision in PrintLab (`v001`, `v002`, ...)
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 solidcraft import P001 `
  --revision v001 `
  --design "path\to\clip_v001.sc" `
  --quality fine `
  --note "Initial parametric clip for 24 mm desk edge (+0.25 mm clearance)"
```
Inspect `Preview/v001/{cover,front,right,top}.png` visually and verify dimensions in `Preview/v001/dimensions.json`.

### Step 4: Build & Audit Creality Hi Native `.3mf`
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 creality build-3mf P001 `
  --revision v001 `
  --role petg_structural `
  --filament "ELEGOO RAPID PETG Orange @Creality Hi 0.4 nozzle" `
  --support off `
  --seam aligned:none
```
Inspect the generated `*.layout.png` top-down bed image and verify `audit.ok == true` (`total_errors == 0`, `total_warnings == 0`).

### Step 5: Test Print, Physical Feedback & Next Revision
1. Open the `.3mf` in Creality Print (`printlab creality open ...`), check preview, confirm clean Epoxy Resin Plate, and print a small shared-parameter test coupon first for tight fits!
2. Record caliper measurements and fit feedback in PrintLab:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 review P001 --outcome needs_changes --note "Desk clamp gap 0.25 mm felt tight by ~0.15 mm; increase clearance to 0.40 mm in v002"
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 handoff P001 --note "v001 test printed in ELEGOO RAPID PETG Orange; next step update clearance=0.40 in SolidCraft and import v002."
```
3. Update the single SolidCraft parameter (`clearance = 0.40`), re-verify, import `v002`, and rebuild the Creality Hi `.3mf`!

---

## 4. Creality Hi Parametric Clearance & DFM Cheat Sheet (0.4 mm Nozzle)

| Feature | Recommended SolidCraft Design Value | Notes |
| --- | --- | --- |
| Press / interference fit | `+0.05 – +0.10 mm` radial | Test with a small coupon first |
| Snug / slip fit | `+0.15 – +0.20 mm` per side | Good for caps, inserts, alignment pegs |
| Sliding / hinged fit | `+0.25 – +0.30 mm` per side | Prefer separate Lift-Off parts over Print-in-Place hinges |
| Print-in-Place moving gap | `0.30 – 0.40 mm` total | Use `petg_precision` (0.16 mm) if PiP is unavoidable |
| M3 / M4 / M5 / M6 clearance holes | `Ø3.4 / Ø4.4 / Ø5.4–5.5 / Ø6.5 mm` | Keep `xy_hole_compensation` conservative (`+0.05` PETG / `+0.08` PLA jig) |
| M3 / M5 brass heat-set insert | `Ø4.2 mm` (M3) / `Ø6.4 mm` (M5) | Confirm against exact insert datasheet; ≥ 1.6 mm radial boss wall |
| Base elephant's foot chamfer | `0.3 mm × 45°` | Eliminates bottom lip interference |
| Bottom corner anti-warp fillet | `R ≥ 4 mm` | Reduces thermal corner lift on large flat bases |
| Support-free overhang limit | `≤ 45°` from vertical | Horizontal holes: teardrop top or oversize |
| Minimum structural wall | `≥ 1.6 mm` (4 × 0.4 mm walls) | Non-structural shells: `≥ 1.2 mm` (3 walls) |

---

## 5. License Reminder

- **SolidCraft**: Open-source (Apache-2.0 / MIT) — usable for both personal and commercial CAD design.
- **PrintLab**: **PolyForm Noncommercial 1.0.0** — permitted for personal, hobby, study, research, and noncommercial use. Commercial usage of PrintLab requires separate authorization from AFangTeam (`LICENSE.md` / `NOTICE.txt`).
