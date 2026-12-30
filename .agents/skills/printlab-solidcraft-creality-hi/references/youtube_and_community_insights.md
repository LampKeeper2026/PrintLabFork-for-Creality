# YouTube・インターネット実践知見ダイジェスト（PrintLab + SolidCraft + Creality Hi）

本スキルおよび PrintLab Creality Hi カスタム版の設計にあたり参照・統合した主要動画・リポジトリ・技術資料の要点です。

---

## 1. PrintLab 設計思想とマルチロール協調

- **AFangTeam / 阿方 EricFang（公式デモ動画）**: `https://www.youtube.com/watch?v=q7G8J5Tz0aQ`（*"当ChatGPT接上3d打印机…… / When ChatGPT Meets a 3D Printer..."*）
  - 会話主導の「アイデア → 設計 → スライス比較 → 材料確認 → 印刷 → 実物フィードバック」を 1 つのローカルワークベンチに統合。
  - 実例: iPhone 兔笼ハンドル（カスタム機構設計）、HomePod mini スタンド改造（既存品の機能改良）。
- **Alex Hitt（技術アーキテクチャ解説）**: `https://www.youtube.com/watch?v=jvmkkIi8I7w`（*"PrintLab GitHub Overview: How a Local AI 3D-Printing Workbench Coordinates Design to Dispatch"*）
  - ファイルバック型ローカル協調（`brief.md`, `decisions.md`, `Exports/vNNN`, `Preview/vNNN`, `Review/`, `Sessions/`）。
  - 3 ロール（Sarah: 材料・設備知識 / Mike: ツール・ワークフロー保守 / Task Group: 製品ごとの専用進行）。
  - 重要な境界原則: **AI が勝手に実機印刷を始めない・人間の幾何学/現物確認を中核に置く・PolyForm Noncommercial 1.0.0 の非商用境界を明示する**。

---

## 2. 会話ベース 3D 設計ワークフロー（SolidCraft + PrintLab + 共通スキル）

- **全人類DIYが好きになればいい / もち（実践ガイド動画）**: `https://www.youtube.com/watch?v=SDKXkoQcGa4`（*"【3Dプリンター】会話だけでド素人でも設計できるし、頭の中の理想を現実に出力できる。"*）
  - 実証された 3 ステップ導入パターン:
    1. AI エージェントと **SolidCraft MCP** を接続し、20 mm 立方体スモークテストで疎通確認。
    2. **PrintLab** を導入し、公式テスト実行と多方向ビュー（上下左右）での干渉・外観チェック体制を構築。
    3. PrintLab の材料・印刷条件をもとに SolidCraft で設計し、変更履歴と試し刷り結果を記録する共通スキルを作成し、**「3D設計で進めて」** で即呼び出せるように `AGENTS.md` に登録。
  - 実戦ノウハウ:
    - **相手部品の数字（アルミフレーム寸法・有孔ボードの丸穴/長穴ピッチ等）だけは正確に伝え**、作りたい外観や動きはラフな言葉から対話で詰める（「根元の荷重を受けきれないから強くして」「上下対称にして」等）。
    - **MakerWorld 等の公開データ改造（Track C）**: 既製品の収納本体は活かしつつ、自宅の異なる 2 種類の有孔ボード穴形状に合わせてソケット部だけ AI＋CAD でカスタム量産。
    - 最初は標準プリセット（`0.20 mm Standard`）から始め、高速機でも品質重視で速度を落とし気味（外壁 120–180 mm/s）に抑えるのが実戦的。

---

## 3. SolidCraft パラメトリック CAD & MCP ベストプラクティス

- **tangency-labs/solidcraft**（`docs/mcp.md`, `solidcraft-cli` 組み込み `solidcraft-modeling` / `solidcraft-checking` スキル）および YouTube 解説（`cGO-I_8BxRw`, `KVTZZct0J7w`, `KTGyh5PnwmQ`）
  - **タイムライン順**: ベース構造 → 外側フィレット → シェル化 → 内部ボス/リブ → 貫通穴/カット → 仕上げ面取り。
  - **数値検証ファースト**: `inspect.interference {}`・`inspect.holes`・`inspect.thickness`・`measure {}` を必ず通し、パラメータ変更リビルドも確認する。
  - **Blender 不要の自動プレビュー**: `solidcraft-cli snapshot --view iso|front|right|top --no-grid --no-axes` により、ローカル GPU/CPU で高速・正確に 4 面 PNG を出力できる。
  - **3D プリント向け形状テク**: 底面 `0.3 mm` 面取り（象の足対策）、底面外角 `R ≥ 4 mm`（反り対策）、水平穴ティアドロップ、粗目プリントネジ（`0.2–0.3 mm` フランク隙間）。

---

## 4. Creality Hi ハードウェア・スライサー・LAN 通信知見

- **Creality Print 7.x / 8.0 実機検証 & GitHub Issue #634**:
  - `CrealityPrint.exe` は現行公開ビルドで CLI スライス引数を受け取っても GUI 起動にフォールバックする既知挙動があるため、**ネイティブ `.3mf` 生成＋厳密検証（`printlab creality build-3mf` / `creality-hi-3mf-builder`）→ Creality Print で目視スライス・送信**（または任意で OrcaSlicer CLI のオフライン試算併用）が最も確実。
  - `CrealityPrint_Slicer.dll` の厳密 Enum 検証により `seam_slope_type` は `"none"` / `"external"` / `"all"` のみ有効と判明。
- **Creality Hi ネットワーク / Klipper 構成**（`CrealityOfficial/Hi_Klipper`, `ha_creality_ws`, `creality-flightdeck`）:
  - ポート `4408`: 内蔵 Fluidd Web UI（Moonraker バックエンド）
  - ポート `7125`: Moonraker API（解放環境）
  - ポート `9999`: Creality OS ネイティブ WebSocket（`{"ModeCode": "heart_beat"}`、`state`, `printFileName`, `printProgress`, `layer`, `TotalLayer`, `nozzleTemp`, `bedTemp0`, `cfsConnect`）
  - ポート `80`: ローカル HTTP ファイルアップロード / Web
- **Creality Hi / CFS 運用動画**（`qF8r0LySPmk`, `lZqL9uZdrUk`, `9fVp_0rMRTs`）:
  - 稼働クリアランスは `0.20 mm` が基本スイートスポット、ブリッジは `15–25 mm/s`・ファン `100%`。
  - CFS は乾燥フィラメント厳守・多色時はプレート複数個同時配置でパージ廃棄を大幅削減・TPU は外部スプール専用。
