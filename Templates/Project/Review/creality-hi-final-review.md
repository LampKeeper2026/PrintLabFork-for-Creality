# Creality Hi 最終製造レビュー

- **プロジェクト ID / 名称:** {{project_name}}
- **リビジョン:** `vNNN`
- **対象プリンター:** Creality Hi（`260 × 260 × 300 mm`、`0.4 mm` ノズル、Klipper）
- **ビルドプレート:** `Epoxy Resin Plate`（印刷前にプレート清掃・脱脂・空置を確認）
- **給紙経路:** `外部スプール` / `CFS スロット #` *(注意：TPU 95A は外部スプール専用・CFS 厳禁)*

## 1. SolidCraft CAD チェック
- [ ] 全ボディが閉じたソリッドで、`inspect.interference {}` の意図しない干渉が 0 件
- [ ] 重要クリアランスを Creality Hi 公差基準で検証済み（摺動 `+0.20–0.30 mm`、M ボルト穴の拡大補正など）
- [ ] 最小肉厚を確認済み（外殻 `≥ 1.2 mm` / 構造部 `≥ 1.6 mm`）
- [ ] 荷重部に弱い Z 層間せん断がかからない造形向きで、六角ナットポケットは `+Z` 上向き
- [ ] 必要に応じて底面 `0.3 mm` 面取り / 角反り対策 `R ≥ 4 mm` フィレットを適用済み
- [ ] 主要ユーザーパラメータ変更後のリビルド確認に合格

## 2. PrintLab リビジョン・外観確認
- [ ] `printlab solidcraft import` でリビジョン凍結済み（`Exports/vNNN/build.json` の `verified: true`）
- [ ] `Preview/vNNN/cover.png` / `front.png` / `right.png` / `top.png` を目視確認済み
- [ ] 該当する場合は市販金物を `printlab shop` と同期済み

## 3. Creality Print 7.x / 8.x `.3mf` 監査
- **プロセスロール (`--role`):** `petg_structural` / `petg_precision` / `petg_enclosure` / `pla_jig` / `pla_fast` / `tpu_flexible` / `abs_enclosure`
- **フィラメントプリセット:** `<メーカー> <シリーズ> <色> @Creality Hi 0.4 nozzle`
- **穴収縮補正 (`xy_hole_compensation`):** `+0.05 mm`（PETG/TPU） / `+0.08 mm`（PLA 治具）
- **シーム (`seam_position:seam_slope_type`):** `aligned:none` / `aligned:external` / `aligned:all` / `back:none` *(Creality Print 有効 Enum のみ)*
- **サポート:** なし（推奨）または `tree(auto)` + `tree_slim`（PETG Z=`0.22`/XY=`0.40`、PLA Z=`0.20`/XY=`0.35`）
- [ ] `printlab creality audit-3mf` が `total_errors = 0`・`total_warnings = 0`
- [ ] CAD と 3MF の体積誤差が `≤ 0.5%`
- [ ] ビルドプレート中央 `(130.0, 130.0)` 配置、`Z_min = 0.0`、端余白 `≥ 10 mm`、パーツ間隔 `≥ 8 mm`（ブリム／サポート時は `≥ 10 mm`）
- [ ] ビルドプレートプレビュー `*.layout.png` を目視確認済み

## 4. テストピース・実物検収
- [ ] テストピースを印刷しノギス実測済み（目標値 vs 実測 mm を下記に記録）
- [ ] 実物の嵌合・サポート剥離・強度・外観を確認してから `passed` に更新

### 実測メモ・次回変更点
- 実測嵌合／ノギス記録：
- 次リビジョン差分（`needs_changes` の場合）：
