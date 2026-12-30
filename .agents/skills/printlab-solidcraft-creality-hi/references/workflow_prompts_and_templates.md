# 対話プロンプト・テンプレート集（PrintLab + SolidCraft + Creality Hi）

---

## 1. チャットからの定番起動フレーズ

### 新規製品をゼロから設計する（Track A）
```text
3D設計で進めて。
作りたいもの: <用途・ざっくりしたイメージ>
相手部品の実測寸法: <幅/厚み/穴径/ピッチ mm>
使用素材希望: <PETG オレンジ / PLA+ 白 / TPU 黒 など（お任せも可）>
市販金物: <M5 ボルト等があれば>
まずは要件と設計パラメータを整理し、PrintLab にプロジェクトを作成して SolidCraft で初版 (v001) を作って。
```

### 試し刷り結果から v002 へ追い込む
```text
3D設計で進めて（P001 の続き）。
v001 を Creality Hi で試し刷りした結果:
- 嵌合: <0.15mm きつい / 少し緩い など>
- 実測: <ノギス測定値 mm>
- 外観/強度: <根元をもう少し厚くしたい 等>
レビュー記録を残して、SolidCraft のパラメータを調整した v002 と新しい Creality Hi 用 .3mf を作って。
```

### MakerWorld 等の既存モデルを自分の環境向けに改造する（Track C）
```text
3D設計で進めて（既存データ改造）。
原本ファイル: <ダウンロードフォルダまたは STL/STEP/3MF のパス>
改造したい箇所: <例: 背面のフックを有孔ボード 25mm ピッチ・丸穴 Ø5mm に合わせる>
PrintLab に原本をアーカイブした上で、SolidCraft で改造版 v001 と Creality Hi 用 .3mf を作って。
```

---

## 2. プロジェクトブリーフ雛形 (`brief.md`)

```markdown
# <プロジェクト名>

## 1. 目的・使用環境
- 用途:
- 荷重・温度・屋外/屋内条件:
- 商用/非商用区分: 個人・非商用 DIY（PrintLab 利用可）

## 2. 相手部品の実測寸法（mm・確定値と仮定値を明記）
- 対象物 A: `XX.X mm`（ノギス実測 / メーカー公称）
- 締結金物: M5 六角穴付ボルト + ナット（クリアランス穴 `Ø5.4 mm`）

## 3. Creality Hi 製造前提
- プリンタ: Creality Hi (`260 × 260 × 300 mm` / `0.4 mm` ノズル)
- ビルドプレート: `Epoxy Resin Plate`
- 想定素材・給紙: `ELEGOO RAPID PETG Orange`（CFS / 外部スプール）
- 印刷ロール: `petg_structural`（4壁・40% gyroid・免サポート優先）

## 4. 合格基準（Acceptance Criteria）
- [ ] SolidCraft `inspect.interference {}` 干渉 0 件・全ボディ closed solid
- [ ] PrintLab `vNNN` 4 面プレビュー（cover/front/right/top）目視 OK
- [ ] `printlab creality audit-3mf` エラー 0・警告 0・CAD 体積誤差 ≤ 0.5%
- [ ] 実機試し刷りで手締め・嵌合・強度 OK
```

---

## 3. 試し刷り・現物チェック記録テンプレート（`printlab review` 用）

```text
【v001 試し刷り復盤】
- 素材 / ロール: ELEGOO RAPID PETG Orange / petg_structural (0.20mm, 4壁, 40%)
- 造形品質: 反りなし / 糸引き軽微 / サポート剥離良好
- ノギス実測:
  - 外幅: 目標 40.00 mm → 実測 39.95 mm (差 -0.05 mm)
  - M5 貫通穴: 目標 5.40 mm → ボルトスムーズ通過
  - 相手クランプ溝: 目標 24.25 mm → 実測ややきつい（+0.15 mm 拡張要）
- 次版 (v002) 変更点: SolidCraft パラメータ `clamp_clearance` を `0.25` → `0.40` に変更して再構築
```

---

## 4. よく使う CLI チートシート（Windows PowerShell）

```powershell
$PL = "powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1"

# 環境診断 & フィラメント確認
iex "$PL creality doctor"
iex "$PL creality filaments"
iex "$PL solidcraft check"

# 新規プロジェクト作成 & コンテキスト確認
iex "$PL new `"Part Name`" --kind functional --brief `"Requirements...`""
iex "$PL context P001"

# SolidCraft .sc を v001 として凍結（STL/STEP/3MF/GLB + 4面 PNG + 体積検証）
iex "$PL solidcraft import P001 --revision v001 --design .\part_v001.sc --note `"Initial design`""

# Creality Hi ネイティブ .3mf 生成＆厳密監査＆レイアウトPNG出力
iex "$PL creality build-3mf P001 --revision v001 --role petg_structural --filament `"ELEGOO RAPID PETG Orange @Creality Hi 0.4 nozzle`" --support off --seam aligned:none"

# Creality Print で開いて目視スライス・手動送信
iex "$PL creality open .\Project\P001-Part-Name\Print\CrealityHi\P001_v001_petg_structural_CrealityHi.3mf"

# 試し刷り復盤 & セッション引き継ぎ
iex "$PL review P001 --outcome needs_changes --note `"Increase clearance by 0.15mm`""
iex "$PL handoff P001 --note `"v001 test printed; next update clearance in SolidCraft for v002`""
```
