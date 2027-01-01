---
name: printlab-solidcraft-creality-hi
description: >-
  End-to-end 3D-printed product design, parametric CAD engineering, iterative test-print
  refinement, and production .3mf packaging skill combining PrintLab (Creality Hi & SolidCraft
  Edition fork), SolidCraft (MCP + solidcraft-cli), and Creality Hi (260x260x300 mm, 0.4 mm
  nozzle, Epoxy Resin Plate, Creality Print 7.x/8.x, CFS / External Spool).
  Use whenever the user says "3D設計で進めて", asks to design, iterate, or remix a 3D-printed
  product or functional part using PrintLab + SolidCraft + Creality Hi, wants to convert an
  idea or existing STL/MakerWorld model into a verified Creality Hi .3mf with versioned design
  history and test-print feedback, or wants Creality Hi DFM tolerances, clearance calculations,
  and material/process selection.
  「3D設計で進めて」の合図や、PrintLab（Creality Hi カスタム版）＋SolidCraft＋Creality Hi を使った
  3Dプリント製品の企画・パラメトリックCAD設計・干渉/肉厚/穴径検証・試し刷り反復改善・
  Creality Print 7.x/8.x 向け警告ゼロ .3mf 出力・MakerWorld/既存STLの改造（リミックス）を行う際に必ず使用する。
license: PolyForm Noncommercial 1.0.0 for PrintLab workflow integration (personal/noncommercial); SolidCraft and creality-hi-3mf-builder may be used independently for commercial work.
---

# PrintLab + SolidCraft + Creality Hi — 3Dプリント製品設計スキル

**「3D設計で進めて」** の一言から、頭の中のアイデアや実測寸法を **PrintLab（Creality Hi 特化フォーク）**・**SolidCraft（パラメトリック CAD / MCP + CLI）**・**Creality Hi（260×260×300 mm / 0.4 mm ノズル / エポキシ樹脂プレート / Creality Print 7.x・8.x）** で一気通貫に形にし、試し刷りフィードバックで完成品まで追い込むための共通設計スキルです。

---

## 0. 商用ライセンス境界ガード（最重要）

| ツール | ライセンス | 用途ルール |
|---|---|---|
| **PrintLab** (`AFangTeam/PrintLab` / `LampKeeper2026/PrintLabFork-for-Creality`) | **PolyForm Noncommercial 1.0.0** | **個人・学習・研究・非商用 DIY のみ許可**。商用製品開発には AFangTeam の別途許諾が必要。 |
| **SolidCraft** (`tangency-labs/solidcraft`) | Apache-2.0 / MIT | 個人・商用ともに利用可。 |
| **creality-hi-3mf-builder**（グローバルスキル） | 自作ツール | 個人・商用ともに利用可。 |

> **商用案件（販売・業務利用）の場合は PrintLab ワークベンチを使わず**、`SolidCraft MCP` + `creality-hi-3mf-builder` 単体ルートに切り替えること。個人・研究・DIY 案件では本スキル全工程をフル活用する。

---

## 0.5 SolidCraft 正本（Single Source of Truth）原則（厳守）

- **モデルの正本（正解）は常に SolidCraft（`.sc`）** とする。`.3mf`・`Exports/`・`Preview/`・PrintLab プロジェクト（`Print/CrealityHi/`・`project.json`・`build.json`・各 `.md`）はすべて SolidCraft から派生する成果物であり、**整合性エラーが見つかった場合は SolidCraft を無断で改変せず、`.3mf` と PrintLab 側を SolidCraft に合わせて修正・再生成・同期する**こと。
- **複数 `.sc` 間で差分がある場合のガード**: 統合アセンブリ `.sc` と個別造形用部品 `.sc`（例：面取り付・更新日時差）に形状・体積差がある場合は、どちらかを無断で上書きせず、双方の寸法・体積・更新日時・面取り有無・エラー有無を数値提示してユーザーへ正本を確認する。
- **整合性監査の必須 6 チェック**:
  1. **`solidcraft-live` 未保存差分の確認**: ライブ接続時は `inspect_design` で `dirty` とディスク `.sc` とのタイムライン／ボディ数差分を確認する（市販金物など非 3DP ボディの混在も区別する）。
  2. **`.sc` ⇄ `.3mf` 体積突合とタイムライン健全性**: `solidcraft-cli eval` で B-rep 体積・エラー 0 を確認し、`.3mf` 各パーツ体積と突合する（許容誤差 `≤ 0.5%`）。
  3. **ワークスペース `.3mf` ⇄ PrintLab `.3mf` の SHA-256・番号重複・登録漏れ確認**: 改番（例：プレート番号衝突解消）の反映漏れ、新規プレートの PrintLab プロジェクト未登録、孤立・欠落ファイルを 0 件にする。
  4. **不変リビジョンと無損失検証**: 向き最適化や `.3mf` 再出力時は過去リビジョンを上書きせず新リビジョン（`v002` 等）として凍結し、体積差 `≤ 0.01%`・`.layout.png`・`Preview/vNNN/`・`decisions.md` を同期する。
  5. **PrintLab Studio `3D ASSEMBLY LOCATOR` の同期**: 統合アセンブリ `.sc`（例：`Creality_Hi_Full_Assembly_AllInOne_v004.sc`）を更新した場合は、個別 `.3mf` だけでなく `scripts/build_assembly_locator_glb.py --allinone-sc ...` で `Harness/studio/public/models/creality-hi-assembly.glb` を再生成し、`AssemblyLocator.jsx`（新規 `P0xx` ゾーン・治具リスト・注記）と `dist/` ビルドまで一括同期して目視確認する。
  6. **フィラメント色・材質変更時の全画面同期チェック**:
     - `.3mf` の色正本は `Metadata/project_settings.config`（`filament_colour` / `default_filament_colour`）と `3D/3dmodel.model`（`<basematerials displaycolor>`）の両方を一致させる（既存 `.3mf` の色・フィラメント更新時は `build_creality_3mf.py update` が双方を自動同期する）。
     - 材質・色変更時は新リビジョン（`vNNN`）で `.3mf`（ファイル名サフィックス `_PETG` / `_TPU` 等も整合）を再生成し、`scripts/render_creality_plate_previews.py --projects <PID>` で `Print/CrealityHi/*.layout.png` の 3D プレートプレビューを再描画する（`Preview/vNNN/` 4面 PNG・`tags.json`・`decisions.md` も同期）。
     - PrintLab 右側 `3D ASSEMBLY LOCATOR`（`AssemblyLocator.jsx`）が `.3mf` 由来の `project.filament.primary_colour` を自動反映することを確認する。**未選択時および選択時（`isSel`）の両方**で実色（例: 黒 TPU `#1E1E1E` は黒、白 PETG `#FFFFFF` は白）が表示され、ハードコード固定色や選択時オレンジ塗り潰しになっていないこと、および HUD/コールアウトのカラースウォッチが最新 `.3mf` と一致することを目視確認する（`Harness/studio/src/` を変更した場合は `npm run build` で `dist/` 同期）。
     - `/api/overview` の対象プロジェクト `filament.primary_colour` が最新 `.3mf` と一致していることを確認する。

---

## 1. 基本ワークスペースとツール位置

- **PrintLab（Creality Hi & SolidCraft 特化フォーク）**:
  - 既存チェックアウト（`AGENTS.md`・`Harness/printlab/creality_hi.py`・`Harness/printlab/solidcraft_bridge.py` があるルート）を優先利用する。
  - ローカル既定パス例: `L:\システム開発\3Dプリンタ製品設計スキル生成\PrintLab`
  - Windows CLI: `powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1`
  - macOS CLI: `./Harness/bin/printlab`
  - GitHub フォーク: `https://github.com/LampKeeper2026/PrintLabFork-for-Creality`
- **SolidCraft**:
  - ライブ接続（画面を見ながら対話設計）: MCP `solidcraft-live` / `solidcraft`（`solidcraft --control 27878`）
  - ヘッドレス検証・エクスポート・4面レンダリング: `solidcraft-cli`（`printlab solidcraft ...` が自動呼び出し、**Blender 不要**）
- **Creality Hi / Creality Print 7.x・8.x**:
  - `.3mf` 生成・監査: `printlab creality build-3mf` / `printlab creality audit-3mf`（複雑なマルチパーツ配置やフィラメント新規登録はグローバルスキル `creality-hi-3mf-builder` も併用）

---

## 2. 起動チェック（セッション開始時に必ず実施）

```powershell
$PL = "powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1"

# 1. Creality Print / SolidCraft CLI / カスタムフィラメント / 任意 LAN 状態を確認
iex "$PL creality doctor"

# 2. 登録済み Creality Hi カスタムフィラメントを確認（色・材質・温度・CFS 可否）
iex "$PL creality filaments"

# 3. 既存プロジェクト継続時は context を必ず読む（新規は new）
iex "$PL context P001"
```

- SolidCraft がライブ起動中なら `inspect_design {"measure":false,"sketches":false}` で接続と `dirty`（未保存変更）有無を確認する。
- **未確認の寸法や現物仕様を推測で決めない**。特に「相手部品の実測値（パイプ径・板厚・有孔ボード穴径/ピッチ・ネジ規格・ケーブル径）」は必ずユーザーに確認するか、明確な仮定値として `brief.md` に記録する。

---

## 3. トラック選定（PrintLab 3 トラック × SolidCraft × Creality Hi）

| トラック | 適用ケース | 進め方 |
|---|---|---|
| **Track A: 機能パーツ（パラメトリック CAD 主体）** | ブラケット・治具・クランプ・スタンド・収納・機構部品など寸法と強度が主役 | AI コンセプト画像選びは省略。実測寸法・荷重方向・クリアランスを確定し、即 SolidCraft でパラメトリック設計 → 数値検証 → 4面確認へ進む。 |
| **Track B: 外観・造形重視 / リミックス** | ケース・グリップ・インテリア雑貨など見た目と機能を両立したい場合 | 参考画像や形状方向性を先に合意した上で、保護すべき機械インターフェース（ネジ穴・嵌合面）を SolidCraft で厳密に固定して造形する。 |
| **Track C: 既存モデル改変（MakerWorld / Printables / STL・STEP）** | 公開モデルの取り付け部だけ自分の有孔ボード・棚・機器に合わせて改造したい場合 | まず `printlab archive-models --source <dir>` で原本を SHA-256 保存（作者・ライセンス保持）。変換・改造対象を SolidCraft に読み込み、取り付けソケット等をパラメトリック再設計する。 |

---

## 4. 一気通貫 6 ステップ設計ワークフロー

### Step 1: 要件ヒアリングと PrintLab プロジェクト登録
1. ユーザーから以下を具体化（曖昧な要望は歓迎しつつ、相手部品の「数値」だけは明確化する）:
   - **目的・設置場所・荷重方向**（どこに力がかかるか → 積層方向の決定に直結）
   - **相手部品の実測寸法**（ノギス実測 mm・ネジ規格・市販金具）
   - **希望素材・色・給紙方式**（`creality filaments` の実在リストから提案。**TPU 95A は外部スプール専用・CFS 厳禁**）
   - **市販金物（ボルト・ナット・ベアリング・ゴムテープ等）** があれば `printlab shop` にも登録する。
2. PrintLab プロジェクトを作成（または既存 ID を継続）し、`brief.md` と `decisions.md` を更新する:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 new "<製品名>" --kind functional --brief "<要件と実測寸法>"
   ```

### Step 2: SolidCraft パラメトリック設計（Build → Check → Fix ループ）
1. 設計開始前に SolidCraft の組み込みガイド（`skill_reference {"skill":"solidcraft-modeling"}` / `solidcraft-checking`）の規約に従い、**合否チェック項目と期待数値** を先に書き出す:
   - 外形寸法（Creality Hi 最大 `260 × 260 × 300 mm`、余白込み実用 `240 × 240 × 290 mm` 以内か）
   - 穴径・ピッチ・ザグリ・ナットポケット寸法
   - 最小肉厚（0.4 mm ノズル基準: 外殻 `≥ 1.2 mm` / 構造 `≥ 1.6–2.4 mm`）
   - クリアランス（詳細表は [creality_hi_dfm_guide.md](./references/creality_hi_dfm_guide.md)）
2. **すべての重要寸法とクリアランスをユーザーパラメータ化** する（試し刷り後に数値 1 つ書き換えるだけでタイムライン全体を再構築するため）:
   - 例: `clearance = 0.25`, `wall_t = 2.4`, `m5_hole = 5.4`, `base_chamfer = 0.3`
3. **Creality Hi 向け DFM 設計ルール（必須チェック）**:
   - **造形向きと異方性**: 曲げ・引張荷重は XY 連続繊維（層と平行）で受ける。Z 軸引き剥がし方向に薄い爪・ヒンジを立てない。
   - **サポート完全不要優先**: 45°超のオーバーハングは面取り・分割・向き変更で回避。ヒンジや可動部は Print-in-Place を避け、**別体 Lift-Off / クランプ構造** を優先する。
   - **水平穴**: 水平貫通穴は天井が垂れるためティアドロップ形状にするか `+0.2–0.3 mm` 大きめに設計する。
   - **六角ナットポケット**: 造形時の垂れ防止のため **上向き (`+Z`)** に寝かせる。
   - **象の足＆反り対策**: プレート接地外周に **`0.3 mm × 45°` 底面面取り**、大型フラット底面の外角に **`R ≥ 4 mm` フィレット** を入れて角反りを抑える。
   - **タイムライン順序**: 外側フィレット → シェル化 → 内部ボス・リブ → 貫通穴・カット → 仕上げ面取り。
4. **数値検証（スクリーンショットだけで合格にしない）**:
   - `inspect.interference {}` → 意図しない干渉 **0 件**（意図的重なりは `exclude_pairs` で理由明記）
   - `inspect.holes` / `body_topology` → 全穴径と位置を数値確認
   - `inspect.thickness` → 薄肉切れなし
   - `measure {}` → 全体 bbox と体積（`volume_mm3`）を取得
   - パラメータ変更リビルド検証 → 主要パラメータを変更→再計測→元に戻して `.sc` 保存。

### Step 3: PrintLab へ不変リビジョン凍結＆4面ビジュアル確認
SolidCraft の `.sc`（または `.json` コマンドスクリプト）を PrintLab の不変リビジョン（`v001`, `v002`, ...）へ凍結する（**Blender 不要**で `solidcraft-cli snapshot` が `cover/front/right/top.png` を自動生成）:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 solidcraft import P001 `
  --revision v001 `
  --design "path\to\part_v001.sc" `
  --quality fine `
  --note "初版設計: クリアランス 0.25mm、45度以下免サポート設計"
```

- 生成された `Preview/v001/{cover,front,right,top}.png` を必ず `read_file` で目視確認し、対称性・見た目・干渉・印刷向きに違和感がないかユーザーへ共有する。
- ユーザーから「根元をもっと太く」「上下対称に」「見た目がダサいから面取りして」といった定性フィードバックが来たら、まず **正本である SolidCraft（`.sc`）側** でパラメータ＆形状を改善し、**新しいリビジョン `v002`** として凍結する（過去リビジョンは絶対上書きしない）。

### Step 4: 試し刷りテストピース（重要嵌合がある場合）
大型品やタイトな嵌合（クランプ・有孔ボードフック・ギア・ネジ・圧入ソケット）は、いきなり本品全体を刷らず **同一 SolidCraft マスターパラメータから切り出した小型テストクーポン（10〜20 分で印刷可能）** を先に作成・印刷してノギス実測＆現物合わせする。
- テスト結果で確定した `clearance` を同じ `.sc` マスターへ戻して本品リビジョンを構築する。

### Step 5: Creality Hi ネイティブ `.3mf` 生成・厳密監査・レイアウト目視確認
PrintLab の検証済みリビジョンから **Creality Print 7.x / 8.x 警告ゼロ `.3mf`** を生成する:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 creality build-3mf P001 `
  --revision v001 `
  --role petg_structural `
  --filament "ELEGOO RAPID PETG Orange @Creality Hi 0.4 nozzle" `
  --support off `
  --seam aligned:none `
  --xy-hole 0.05
```

- **必須ゲート確認**:
  1. `audit.ok == true`（`total_errors == 0`, `total_warnings == 0`）
  2. ビルドプレート中央 **`(130.0, 130.0)`** 配置・`Z_min = 0.0` 接地・端余白 `≥ 10 mm`・パーツ間隔 `≥ 8 mm`（ブリム/サポート時 `≥ 10 mm`）
  3. **`seam_slope_type` 厳密 Enum**（`"none"` / `"external"` / `"all"` のみ。OrcaSlicer 系の `"contour"` 等は禁止）
  4. **CAD vs 3MF 体積誤差 `≤ 0.5%`**（正本 SolidCraft の `cad_volumes.json` と自動照合。不整合時は `.3mf` と PrintLab 側を再生成・同期し、SolidCraft 側を逆修正しない）
  5. **ワークスペース `.3mf` と PrintLab `Print/CrealityHi/*.3mf` の SHA-256 完全一致**・プレート番号重複 0・未登録プレート 0
  6. 出力された `*.layout.png` を `read_file` で目視確認する。
- **複数パーツの反転・複製・精密座標指定・カスタムフィラメント新規登録** が必要な場合は、併用スキル `creality-hi-3mf-builder`（`build_creality_3mf.py build-manifest` / `manage_creality_filaments.py`）を使用する。
- **CFS 多色印刷時の最適化**: 1 個ずつ印刷するとパージ（poop）比率が跳ね上がるため、260×260 プレートに複数個まとめ配置し、Creality Print 側でフラッシュ係数を見直す。

### Step 6: 手動受け渡し・印刷・現物フィードバック記録
1. **自動印刷は絶対に行わない**。`printlab creality open <path.3mf>` で Creality Print 8.0 を開くか、正確な `.3mf` パス・使用フィラメント・プレート確認事項（**エポキシ樹脂プレート清掃・空確認**）をユーザーへ提示する。
2. 印刷完了後、ユーザーから現物チェック結果（嵌合・寸法ノギス実測・剛性・サポート剥離・外観）を聞き取り、必ず PrintLab に記録する:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 review P001 `
     --outcome needs_changes `
     --note "実測: 溝幅が 0.15mm きつい。v002 で clearance を 0.25 -> 0.40mm へ変更予定。"
   powershell -NoProfile -ExecutionPolicy Bypass -File .\Harness\bin\printlab.ps1 handoff P001 `
     --note "v001 試し刷り完了。次は SolidCraft パラメータ clearance=0.40 に更新し v002 を生成。"
   ```
3. 合格（`--outcome passed`）になるまで Step 2 → Step 6 を安全に反復する。汎用的な知見は `Context/lessons.md` に条件付きで追記する。

---

## 5. クイック基準表（Creality Hi 0.4 mm ノズル・エポキシ樹脂プレート）

### 用途別 `--role` と推奨フィラメント
| 用途 | `--role` | 推奨フィラメント例 | 給紙 | 備考 |
|---|---|---|---|---|
| 構造部品・ブラケット・クランプ・ヒンジ | `petg_structural` | `ELEGOO RAPID PETG Orange` | CFS / 外部 | 4壁・40% gyroid・`xy_hole=+0.05` |
| 軸受・ピン・摺動部・高精度嵌合 | `petg_precision` | `ELEGOO RAPID PETG Orange` | CFS / 外部 | 0.16mm・4壁・`seam=aligned:all` |
| ルーバー・カバー・大型薄肉パネル | `petg_enclosure` | `ELEGOO RAPID PETG White/Orange` | CFS / 外部 | 3壁・25% gyroid |
| ドリルガイド・穴あけ治具 | `pla_jig` | `ELEGOO RAPID PLA+ White` | CFS / 外部 | 4壁・30% gyroid・`xy_hole=+0.08` |
| 試作テストピース・一般小物 | `pla_fast` | `ELEGOO RAPID PLA+ White` | CFS / 外部 | 高速試作・`xy_hole=+0.06` |
| 防振脚・ガスケット・緩衝材 | `tpu_flexible` | `TINMORRY TPU 95A Black` | **外部のみ** | **CFS 厳禁**・40-50 mm/s・サポートOFF |
| 耐熱部品（エンクロージャー閉鎖必須） | `abs_enclosure` | `eSUN ABS+ Yellow` | 外部 / CFS | 囲い閉鎖＆ブリム 5 mm 必須 |

---

## リファレンス
- [Creality Hi + SolidCraft DFM・公差・クリアランス設計ハンドブック](./references/creality_hi_dfm_guide.md)
- [YouTube・コミュニティ事例からの実践知見ダイジェスト](./references/youtube_and_community_insights.md)
- [対話プロンプト・プロジェクトブリーフ・試し刷り復盤テンプレート](./references/workflow_prompts_and_templates.md)
