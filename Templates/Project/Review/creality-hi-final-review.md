# Creality Hi Final Manufacturing Review

- **Project ID / Name:** {{project_name}}
- **Revision:** `vNNN`
- **Target Printer:** Creality Hi (`260 × 260 × 300 mm`, `0.4 mm` nozzle, Klipper)
- **Build Plate:** `Epoxy Resin Plate` (confirm physical plate is clean and oil-free before print)
- **Feeding Route:** `External Spool` / `CFS Slot #` *(Note: TPU 95A MUST use External Spool)*

## 1. SolidCraft CAD Checks
- [ ] All bodies are closed, watertight solids (`inspect.interference {}` has 0 unintended overlaps)
- [ ] Critical clearances verified against Creality Hi tolerance table (`+0.20–0.30 mm` sliding, M-bolt holes oversized)
- [ ] Minimum wall thickness verified (`≥ 1.2 mm` shell / `≥ 1.6 mm` structural)
- [ ] Print orientation avoids weak Z-layer shear on load-bearing tabs; nut pockets face `+Z`
- [ ] Base `0.3 mm` chamfer / `R ≥ 4 mm` anti-warp fillets applied where appropriate
- [ ] Parameter rebuild check passed after changing key user parameter(s)

## 2. PrintLab Revision & Visual Verification
- [ ] Frozen in PrintLab via `printlab solidcraft import` (`Exports/vNNN/build.json` `verified: true`)
- [ ] Visually inspected `Preview/vNNN/cover.png`, `front.png`, `right.png`, `top.png`
- [ ] Non-printed fasteners/hardware synced in `printlab shop` if applicable

## 3. Creality Print 7.x / 8.x `.3mf` Audit
- **Process Role (`--role`):** `petg_structural` / `petg_precision` / `petg_enclosure` / `pla_jig` / `pla_fast` / `tpu_flexible` / `abs_enclosure`
- **Filament Preset:** `<Vendor> <Series> <Color> @Creality Hi 0.4 nozzle`
- **Hole Compensation (`xy_hole_compensation`):** `+0.05 mm` (PETG/TPU) / `+0.08 mm` (PLA jig)
- **Seam (`seam_position:seam_slope_type`):** `aligned:none` / `aligned:external` / `aligned:all` / `back:none` *(strict Creality Print enum only)*
- **Supports:** OFF (preferred) or `tree(auto)` + `tree_slim` (PETG Z=`0.22`/XY=`0.40`, PLA Z=`0.20`/XY=`0.35`)
- [ ] `printlab creality audit-3mf` returned `total_errors = 0`, `total_warnings = 0`
- [ ] CAD-to-3MF volume diff `≤ 0.5%`
- [ ] Bed centered around `(130.0, 130.0)`, `Z_min = 0.0`, edge margin `≥ 10 mm`, part gap `≥ 8 mm` (or `≥ 10 mm` with brim/supports)
- [ ] Top-down `*.layout.png` visually confirmed

## 4. Test Piece & Physical Acceptance
- [ ] Test coupon printed & caliper-checked (record actual mm vs target mm below)
- [ ] Physical fit, support removal, strength, and appearance confirmed by operator before marking `passed`

### Notes & Measurements
- Measured fit / caliper notes:
- Next revision delta (if `needs_changes`):
