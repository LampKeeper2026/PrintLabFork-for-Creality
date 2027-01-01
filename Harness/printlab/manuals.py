"""Companion Manuals, BOMs & 2D Drawings discovery and viewer API for PrintLab Studio."""
from __future__ import annotations

import csv
import datetime as dt
import hashlib
import io
import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse, Response

from . import core

router = APIRouter(prefix="/api/manuals", tags=["manuals"])

DEFAULT_MANUALS_ROOT = Path(r"L:\システム開発\CrealityHiエンクロージャーとテーブル")
ARCHIVE_FALLBACK_ROOT = Path(r"E:\マイドライブ\L_drive_archive\３D図面")

CATEGORIES: list[dict[str, str]] = [
    {"id": "overview", "label": "全体レビューシート", "short_label": "全体"},
    {"id": "stand", "label": "専用イレクタースタンド", "short_label": "スタンド"},
    {"id": "enclosure", "label": "エンクロージャー＆Poop", "short_label": "エンクロージャー"},
    {"id": "drawings", "label": "2D 製作図面", "short_label": "2D図面"},
    {"id": "jigs", "label": "加工ジグ・カットガイド", "short_label": "加工ジグ"},
]
CATEGORY_LABELS = {c["id"]: c["label"] for c in CATEGORIES}
CATEGORY_ORDER = {c["id"]: idx for idx, c in enumerate(CATEGORIES)}

SKIP_DIR_NAMES = {
    ".git",
    ".venv",
    "venv",
    "node_modules",
    "__pycache__",
    "90_Scripts_and_Assets",
    "01_CAD",
    "02_3DPrint_3MF",
    "dist",
    "build",
    "tmp",
}

ALLOWED_EXTS = {
    ".pdf": "pdf",
    ".png": "image",
    ".jpg": "image",
    ".jpeg": "image",
    ".webp": "image",
    ".md": "markdown",
    ".csv": "csv",
    ".dxf": "dxf",
}

ALL_STAND_PROJECTS = ["P002", "P003", "P004", "P005", "P006", "P022"]
ALL_ENCLOSURE_PROJECTS = ["P001", "P007", "P008", "P009", "P010", "P011", "P012", "P013", "P014"]
ALL_JIG_PROJECTS = ["P015", "P016", "P017", "P018", "P019", "P020", "P021", "P023"]
ALL_PROJECTS = [f"P{i:03d}" for i in range(1, 24)]

# Curated metadata keyed by normalized filename (lowercase) for crisp Japanese titles,
# ordering, and accurate PrintLab project mapping.
KNOWN_META: dict[str, dict[str, Any]] = {
    "crealityhi_complete_master_manual_allinone.pdf": {
        "id": "overview-master-allinone",
        "title": "統合マスターマニュアル 全33P（しおり付・最新版）",
        "subtitle": "スタンドREV 6.5・ToolWall v009(約495g)・囲いRev 2.1・Poop v004・2D図面1〜7・治具P12〜P23・切断ジグ",
        "category": "overview",
        "order": 5,
        "featured": True,
        "related_projects": ALL_PROJECTS,
    },
    "crealityhi_project_overview_1page_review.pdf": {
        "id": "overview-1page-review",
        "title": "プロジェクト全体 1ページレビューシート",
        "subtitle": "スタンド・エンクロージャー・Poop・各種ジグの全体構成サマリー",
        "category": "overview",
        "order": 10,
        "featured": True,
        "related_projects": ALL_PROJECTS,
    },
    "readme.md": {
        "id": "overview-readme",
        "title": "ワークスペース構成ガイド (README)",
        "subtitle": "フォルダ構成・最新ファイル一覧・全33プレート設計ルール",
        "category": "overview",
        "order": 20,
        "featured": True,
        "related_projects": ALL_PROJECTS,
    },
    "creality_hi_stand_and_jigs_handoff.md": {
        "id": "overview-handoff-stand-jigs",
        "title": "スタンド＆ジグ設計ハンドオフ仕様書（初期スナップショット）",
        "subtitle": "2026-12-31 08:10時点の設計経緯（最新正本は統合マスターPDF）",
        "category": "overview",
        "order": 30,
        "related_projects": ALL_STAND_PROJECTS + ["P020"],
    },
    "erector_stand_plan.md": {
        "id": "stand-design-plan",
        "title": "イレクタースタンド設計計画メモ（旧 REV 6.4 記録）",
        "subtitle": "REV 6.4 時点の設計履歴（最新REV 6.5は統合マスターPDF P.3〜7）",
        "category": "stand",
        "order": 30,
        "related_projects": ALL_STAND_PROJECTS,
    },
    "creality_hi_stand_toolwall_h1500_option_manual.pdf": {
        "id": "stand-toolwall-h1500-manual",
        "title": "L字ツールウォール H1500 オプションマニュアル（v009 軽量版・全2P）",
        "subtitle": "床接地・全M5統一・ボルトレスあり溝・Plate 6〜8 PETG 約495g（従来比-54%）",
        "category": "stand",
        "order": 15,
        "featured": True,
        "related_projects": ["P022"] + [p for p in ALL_STAND_PROJECTS if p != "P022"],
    },
    "placutjig_915x605_design_guide.md": {
        "id": "jigs-placut-design-guide",
        "title": "PET板 (915×605×t2) 安全カッティングジグ 設計ガイド（汎用15点版）",
        "subtitle": "LION AL-100＋OLFA 205B Rev 3.0 設計仕様・定量検証レポート",
        "category": "jigs",
        "order": 40,
        "related_projects": ["P020"],
    },
    "creality_hi_erector_stand_800x700_bom_manual.pdf": {
        "id": "stand-bom-manual",
        "title": "専用イレクタースタンド (800×700) BOM＆組立マニュアル",
        "subtitle": "イレクターパイプ・ジョイント・合板・3DP部品の完全組立ガイド",
        "category": "stand",
        "order": 10,
        "featured": True,
        "related_projects": ALL_STAND_PROJECTS,
    },
    "合板カット依頼書_ホームセンター提出用_910x1260_3カット.pdf": {
        "id": "stand-plywood-cut-order",
        "title": "合板カット依頼書（ホームセンター提出用 910×1260 / 3カット）",
        "subtitle": "天板・下段棚板・エンクロージャー底板の合板カット寸法図",
        "category": "stand",
        "order": 20,
        "featured": True,
        "related_projects": ALL_STAND_PROJECTS + ["P014", "P016", "P018", "P019"],
    },
    "creality_hi_enclosure_assembly_manual.pdf": {
        "id": "enclosure-assembly-manual",
        "title": "Creality Hi エンクロージャー完全組立マニュアル",
        "subtitle": "2020フレーム・プラダン・Poop Chute v004・Rev 2.1真下電源・扉M5統一・電装",
        "category": "enclosure",
        "order": 10,
        "featured": True,
        "related_projects": ALL_ENCLOSURE_PROJECTS,
    },
    "panel_left_poopchute_cutout_spec.md": {
        "id": "enclosure-poopchute-spec",
        "title": "左パネル Poop Chute v004 開口・クランプ仕様書",
        "subtitle": "低床 200×80mm 開口 (X=238..438, Y=20..100 / Z=22..102)・追加穴ゼロ",
        "category": "enclosure",
        "order": 20,
        "featured": True,
        "related_projects": ["P001", "P011", "P023"],
    },
    "creality_hi_enclosure_bom.csv": {
        "id": "enclosure-bom-csv",
        "title": "エンクロージャー部品表 (BOM / CSV)",
        "subtitle": "非ヒーター・Rev 2.1真下電源・t2 PET扉・Poop v004 対応 部品一覧",
        "category": "enclosure",
        "order": 30,
        "featured": True,
        "related_projects": ALL_ENCLOSURE_PROJECTS,
    },
    "creality_hi_panels_2d_drawings_complete_jp.pdf": {
        "id": "drawings-panels-complete-jp",
        "title": "エンクロージャー 2D 製作図面 完全版（日英バイリンガル・全7シート）",
        "subtitle": "全パネル6種＋アルミヒータープレート＋材料取り（ネスティング）図面",
        "category": "drawings",
        "order": 10,
        "featured": True,
        "related_projects": ALL_ENCLOSURE_PROJECTS + ALL_JIG_PROJECTS,
    },
    "creality_hi_panels_2d_drawings.pdf": {
        "id": "drawings-panels-standard",
        "title": "エンクロージャー パネル 2D 製作図面集",
        "subtitle": "Left / Right / Back / Top / Bottom / Doors 製作寸法図",
        "category": "drawings",
        "order": 15,
        "featured": True,
        "related_projects": ALL_ENCLOSURE_PROJECTS + ALL_JIG_PROJECTS,
    },
    "creality_hi_jigs_usage_guide.pdf": {
        "id": "jigs-usage-guide",
        "title": "加工ジグ完全使用ガイド（Plate 12〜16・20〜23 統合最新版）",
        "subtitle": "扉ポンチ・底板穴あけ・6穴換気・天面位置決め・200×80窓枠（最新座標対応）",
        "category": "jigs",
        "order": 10,
        "featured": True,
        "related_projects": ALL_JIG_PROJECTS + ["P008", "P014"],
    },
    "door_cut_jig_bom_and_3cut_guide.pdf": {
        "id": "jigs-door-cut-guide",
        "title": "フロント扉 2mm PET カットジグ BOM＆3カット手順書",
        "subtitle": "Plate 14・LION AL-100・OLFA Pカッター 205B +10mm オフセット加工手順",
        "category": "jigs",
        "order": 20,
        "featured": True,
        "related_projects": ["P017", "P008", "P009"],
    },
    "placutjig_915x605_bom_assembly_manual.pdf": {
        "id": "jigs-placut-915x605-manual",
        "title": "フルサイズ PET板カットジグ (915×605×t2) BOM＆組立マニュアル",
        "subtitle": "80〜915mm対応 15点汎用ネジ式カットジグ（Rev 3.0）の部品表と組立手順",
        "category": "jigs",
        "order": 30,
        "featured": True,
        "related_projects": ["P020"],
    },
}

DRAWING_ITEM_META: dict[str, dict[str, Any]] = {
    "drawing_1_panel_left.png": {
        "title": "2D図面 Sheet 1: 左パネル (Panel_Left 636×616 t4mm)",
        "subtitle": "Poop Chute v004 低床開口 (X=238..438, Y=20..100 / Z=22..102)＋固定穴 12箇所",
        "order": 21,
        "related_projects": ["P001", "P007", "P011", "P023"],
    },
    "drawing_2_panel_right.png": {
        "title": "2D図面 Sheet 2: 右パネル (Panel_Right 636×616 t4mm)",
        "subtitle": "右側ルーバー開口 (X=198..398, Y=53..133)＋Ø18 TPU ガイド穴",
        "order": 22,
        "related_projects": ["P007", "P010", "P011", "P023"],
    },
    "drawing_3_panel_back.png": {
        "title": "2D図面 Sheet 3: 背面パネル (Panel_Back 556×616 t4mm / Rev 2.1)",
        "subtitle": "上部 40×20 R10 スロットのみ（背面Ø50電源穴廃止・底面移行・壁ベタ付可）",
        "order": 23,
        "related_projects": ["P007", "P010"],
    },
    "drawing_4_panel_top.png": {
        "title": "2D図面 Sheet 4: 天板パネル (Panel_Top 556×636 t4mm)",
        "subtitle": "クロスバー穴 (Y=198/438)＋90×30 CFS スロット＋Ø18 TPU 穴",
        "order": 24,
        "related_projects": ["P007", "P010", "P012", "P013", "P021"],
    },
    "drawing_5_panel_bottom.png": {
        "title": "2D図面 Sheet 5: 底板パネル (Panel_Bottom 556×636 t12mm 合板 / Rev 2.1)",
        "subtitle": "防振脚 4隅33×33対称＋Ø50 換気×6＋Ø50 電源真下貫通 (X=216, Y=560)＋M5座ぐり12穴",
        "order": 25,
        "related_projects": ["P007", "P014", "P016", "P018", "P019"],
    },
    "drawing_6_front_doors.png": {
        "title": "2D図面 Sheet 6: フロント両開き扉 (276×616 t2mm PET ×2)",
        "subtitle": "ヒンジ穴 (X=28)＋ハンドル穴 (X=252)＋中央 4mm 隙間",
        "order": 26,
        "related_projects": ["P008", "P009", "P015", "P017"],
    },
    "drawing_7_stock_nesting.png": {
        "title": "2D図面 Sheet 7: 原板カット板取り図（黒プラダン 910×1820・透明PET 900×600）",
        "subtitle": "非ヒーター構成（アルミ断熱板削除済）・Plate 14 / Plate 23 連携",
        "order": 27,
        "related_projects": ALL_ENCLOSURE_PROJECTS + ["P017", "P020", "P023"],
    },
    "drawing_7_heaterplate_and_nesting.png": {
        "title": "2D図面 Sheet 7: ヒーター取付アルミ板＆材料取りネスティング（旧版）",
        "subtitle": "旧構成アーカイブ（非ヒーター構成の最新板取りは Drawing_7_Stock_Nesting.png）",
        "order": 28,
        "related_projects": ["P007", "P008", "P017", "P020"],
    },
}

DXF_RELATED_PROJECTS: dict[str, tuple[str, int, list[str]]] = {
    "1_panel_left": ("DXF 1:1 加工データ: 左パネル (Panel_Left 636×616 / Poop v004 低床)", 41, ["P001", "P007", "P011", "P023"]),
    "2_panel_right": ("DXF 1:1 加工データ: 右パネル (Panel_Right 636×616)", 42, ["P007", "P010", "P011", "P023"]),
    "3_panel_back": ("DXF 1:1 加工データ: 背面パネル (Panel_Back 556×616 / Rev 2.1)", 43, ["P007", "P010"]),
    "4_panel_top": ("DXF 1:1 加工データ: 天板パネル (Panel_Top 556×636 / Y=198・438)", 44, ["P007", "P010", "P012", "P013", "P021"]),
    "5_panel_bottom": ("DXF 1:1 加工データ: 底板パネル (Panel_Bottom 556×636 / Rev 2.1 +電源Ø50)", 45, ["P007", "P014", "P016", "P018", "P019"]),
    "6a_door_left": ("DXF 1:1 加工データ: フロント左扉 (276×616)", 46, ["P008", "P009", "P015", "P017"]),
    "6b_door_right": ("DXF 1:1 加工データ: フロント右扉 (276×616)", 47, ["P008", "P009", "P015", "P017"]),
    "7_heater_mount_plate": ("DXF 1:1 加工データ: ヒーター取付アルミ板 (113×80 t5mm)", 48, ["P007"]),
}


def configured_roots() -> list[Path]:
    """Return configured companion manual root directories from Runtime/config.json with workspace fallback."""
    cfg = core.config()
    raw = cfg.get("manuals_roots")
    candidates: list[str] = []
    if isinstance(raw, str) and raw.strip():
        candidates = [raw.strip()]
    elif isinstance(raw, list):
        candidates = [str(item).strip() for item in raw if isinstance(item, str) and item.strip()]
    if not candidates:
        env_root = os.environ.get("PRINTLAB_MANUALS_ROOT", "").strip()
        if env_root:
            candidates = [env_root]
        elif DEFAULT_MANUALS_ROOT.is_dir():
            candidates = [str(DEFAULT_MANUALS_ROOT)]
        elif ARCHIVE_FALLBACK_ROOT.is_dir():
            candidates = [str(ARCHIVE_FALLBACK_ROOT)]
        else:
            candidates = [str(DEFAULT_MANUALS_ROOT)]

    roots: list[Path] = []
    seen: set[str] = set()
    for item in candidates:
        p = Path(item).expanduser()
        try:
            resolved = p.resolve()
        except OSError:
            resolved = p
        key = str(resolved).lower()
        if key not in seen:
            seen.add(key)
            roots.append(resolved)
    return roots


def _stable_id(rel_posix: str, fallback_prefix: str = "doc") -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", rel_posix.lower()).strip("-")
    digest = hashlib.sha1(rel_posix.encode("utf-8")).hexdigest()[:8]
    if slug:
        return f"{slug[:48]}-{digest}"
    return f"{fallback_prefix}-{digest}"


def _classify_item(rel_posix: str, path: Path) -> dict[str, Any]:
    name_low = path.name.lower()
    rel_low = rel_posix.lower()
    ext = path.suffix.lower()
    kind = ALLOWED_EXTS[ext]

    if name_low in KNOWN_META:
        meta = dict(KNOWN_META[name_low])
        meta["kind"] = kind
        return meta

    if name_low in DRAWING_ITEM_META:
        meta = dict(DRAWING_ITEM_META[name_low])
        meta["id"] = _stable_id(rel_posix, "drawing")
        meta["category"] = "drawings"
        meta["kind"] = kind
        return meta

    if ext == ".dxf":
        for prefix, (title, order, related) in DXF_RELATED_PROJECTS.items():
            if name_low.startswith(prefix):
                return {
                    "id": _stable_id(rel_posix, "dxf"),
                    "title": title,
                    "subtitle": f"CAD 1:1 レーザー・手加工用 DXF ({path.name})",
                    "category": "drawings",
                    "order": order,
                    "kind": "dxf",
                    "related_projects": related,
                }
        return {
            "id": _stable_id(rel_posix, "dxf"),
            "title": f"DXF 図面: {path.stem}",
            "subtitle": f"1:1 CAD 図面データ ({path.name})",
            "category": "drawings",
            "order": 55,
            "kind": "dxf",
            "related_projects": ALL_ENCLOSURE_PROJECTS,
        }

    # Heuristic classification for dynamically added or timestamped legacy files
    if "01_erector_stand" in rel_low or "erector" in name_low or "合板" in path.name:
        category = "stand"
        related = list(ALL_STAND_PROJECTS)
        order = 60
    elif "placut" in name_low or "03_placutjig" in rel_low:
        category = "jigs"
        related = ["P020"]
        order = 60
    elif "jig" in name_low or "door_cut" in name_low:
        category = "jigs"
        related = list(ALL_JIG_PROJECTS)
        order = 70 if re.search(r"_\d{4}\.pdf$", name_low) else 50
    elif "/png/" in f"/{rel_low}" or "/dxf/" in f"/{rel_low}" or "drawing" in name_low or "2d_drawings" in name_low:
        category = "drawings"
        related = list(ALL_ENCLOSURE_PROJECTS)
        order = 60
    elif "02_enclosure" in rel_low or "enclosure" in name_low or "poop" in name_low:
        category = "enclosure"
        related = list(ALL_ENCLOSURE_PROJECTS)
        order = 60
    else:
        category = "overview"
        related = list(ALL_PROJECTS)
        order = 60

    subtitle = rel_posix
    if re.search(r"_(1625|1928)\.pdf$", name_low):
        subtitle = f"旧リビジョン参考版 ({path.name})"
        order = 85

    return {
        "id": _stable_id(rel_posix, category),
        "title": path.stem.replace("_", " "),
        "subtitle": subtitle,
        "category": category,
        "order": order,
        "kind": kind,
        "related_projects": related,
    }


def _should_include_file(root: Path, path: Path) -> bool:
    ext = path.suffix.lower()
    if ext not in ALLOWED_EXTS:
        return False
    if path.name.startswith(".") or path.name.startswith("~$"):
        return False
    if path.is_symlink():
        return False
    rel_parts = path.relative_to(root).parts
    if any(part in SKIP_DIR_NAMES or part.startswith(".") for part in rel_parts[:-1]):
        return False
    # Avoid sweeping arbitrary screenshots/previews outside Drawings/Manuals folders
    if ext in {".png", ".jpg", ".jpeg", ".webp"}:
        rel_low = "/".join(rel_parts).lower()
        if "png/" not in rel_low and "drawing" not in path.name.lower() and "03_manual" not in rel_low:
            return False
    return True


def _discover_catalog() -> tuple[list[dict[str, Any]], dict[str, Path]]:
    roots = configured_roots()
    items: list[dict[str, Any]] = []
    path_index: dict[str, Path] = {}
    seen_ids: set[str] = set()
    seen_rel: set[str] = set()

    for root in roots:
        if not root.is_dir() or root.is_symlink():
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(
                d for d in dirnames
                if d not in SKIP_DIR_NAMES and not d.startswith(".") and not (Path(dirpath) / d).is_symlink()
            )
            for filename in sorted(filenames):
                full_path = Path(dirpath) / filename
                if not _should_include_file(root, full_path):
                    continue
                try:
                    resolved = full_path.resolve()
                    if not resolved.is_relative_to(root.resolve()) or not resolved.is_file():
                        continue
                    stat = resolved.stat()
                except OSError:
                    continue

                rel_posix = full_path.relative_to(root).as_posix()
                rel_key = rel_posix.lower()
                if rel_key in seen_rel:
                    continue
                seen_rel.add(rel_key)

                meta = _classify_item(rel_posix, resolved)
                item_id = meta["id"]
                if item_id in seen_ids:
                    item_id = _stable_id(rel_posix, meta["category"])
                seen_ids.add(item_id)

                kind = meta["kind"]
                category = meta["category"]
                updated_at = dt.datetime.fromtimestamp(stat.st_mtime, tz=dt.timezone.utc).isoformat()
                item = {
                    "id": item_id,
                    "title": meta["title"],
                    "subtitle": meta.get("subtitle") or rel_posix,
                    "filename": resolved.name,
                    "relative_path": rel_posix,
                    "category": category,
                    "category_label": CATEGORY_LABELS.get(category, category),
                    "kind": kind,
                    "size": stat.st_size,
                    "updated_at": updated_at,
                    "exists": True,
                    "featured": bool(meta.get("featured", False)),
                    "related_projects": list(meta.get("related_projects") or []),
                    "url": f"/api/manuals/file/{item_id}",
                    "download_url": f"/api/manuals/file/{item_id}?download=1",
                    "markdown_url": f"/api/manuals/markdown/{item_id}" if kind in {"markdown", "csv", "dxf"} else None,
                    "_order": int(meta.get("order", 50)),
                }
                items.append(item)
                path_index[item_id] = resolved

    items.sort(
        key=lambda x: (
            CATEGORY_ORDER.get(x["category"], 99),
            x["_order"],
            x["filename"].lower(),
        )
    )
    for item in items:
        item.pop("_order", None)
    return items, path_index


def _content_disposition(disposition: str, filename: str) -> str:
    ascii_name = re.sub(r"[^A-Za-z0-9._-]+", "_", filename).strip("_") or "document"
    if not Path(ascii_name).suffix and Path(filename).suffix:
        ascii_name += Path(filename).suffix.lower()
    encoded = quote(filename, safe="")
    return f'{disposition}; filename="{ascii_name}"; filename*=UTF-8\'\'{encoded}'


def _summarize_dxf(text: str) -> dict[str, Any]:
    lines = [ln.strip() for ln in text.splitlines()]
    in_entities = False
    entity_counts: dict[str, int] = {}
    layers: set[str] = set()
    xs: list[float] = []
    ys: list[float] = []

    i = 0
    n = len(lines)
    while i + 1 < n:
        code = lines[i]
        val = lines[i + 1]
        if code == "2" and val.upper() == "ENTITIES":
            in_entities = True
        elif code == "0" and val.upper() == "ENDSEC" and in_entities:
            in_entities = False
        elif in_entities:
            if code == "0" and val and val.upper() not in {"SEQEND", "VERTEX"}:
                entity_counts[val.upper()] = entity_counts.get(val.upper(), 0) + 1
            elif code == "8" and val:
                layers.add(val)
            elif code in {"10", "11"}:
                try:
                    xs.append(float(val))
                except ValueError:
                    pass
            elif code in {"20", "21"}:
                try:
                    ys.append(float(val))
                except ValueError:
                    pass
        i += 2

    bbox = None
    if xs and ys:
        bbox = {
            "min_x": round(min(xs), 2),
            "max_x": round(max(xs), 2),
            "min_y": round(min(ys), 2),
            "max_y": round(max(ys), 2),
            "width_mm": round(max(xs) - min(xs), 2),
            "height_mm": round(max(ys) - min(ys), 2),
        }
    return {
        "entity_total": sum(entity_counts.values()),
        "entity_counts": dict(sorted(entity_counts.items())),
        "layers": sorted(layers),
        "bbox": bbox,
        "line_count": n,
    }


def _parse_csv_preview(text: str) -> dict[str, Any]:
    reader = csv.reader(io.StringIO(text))
    rows = [row for row in reader if any(cell.strip() for cell in row)]
    headers = rows[0] if rows else []
    body = rows[1:] if len(rows) > 1 else []
    return {
        "headers": headers,
        "rows": body,
        "row_count": len(body),
    }


@router.get("")
def list_manuals(
    category: str | None = Query(default=None),
    project_id: str | None = Query(default=None),
    q: str | None = Query(default=None),
):
    """Return catalog of all companion manuals, BOMs, and 2D drawings."""
    items, _ = _discover_catalog()
    roots = [str(r) for r in configured_roots()]

    counts_by_cat: dict[str, int] = {c["id"]: 0 for c in CATEGORIES}
    for item in items:
        counts_by_cat[item["category"]] = counts_by_cat.get(item["category"], 0) + 1

    categories = [
        {**c, "count": counts_by_cat.get(c["id"], 0)}
        for c in CATEGORIES
    ]

    filtered = items
    if category and category != "all":
        filtered = [item for item in filtered if item["category"] == category]
    if project_id:
        pid_norm = project_id.strip().upper()
        filtered = [item for item in filtered if pid_norm in item["related_projects"]]
    if q and q.strip():
        needle = q.strip().lower()
        filtered = [
            item for item in filtered
            if needle in f"{item['title']} {item['subtitle']} {item['filename']} {item['relative_path']}".lower()
        ]

    return {
        "roots": roots,
        "categories": categories,
        "items": filtered,
        "total": len(filtered),
        "catalog_total": len(items),
        "updated_at": core.now(),
    }


@router.get("/file/{item_id}")
def get_manual_file(item_id: str, download: bool = Query(default=False)):
    """Serve a cataloged manual PDF/PNG/MD/CSV/DXF safely (inline by default)."""
    items, path_index = _discover_catalog()
    target = path_index.get(item_id)
    if target is None or not target.is_file():
        raise HTTPException(status_code=404, detail="Manual item not found")

    item = next((x for x in items if x["id"] == item_id), None)
    kind = item["kind"] if item else ALLOWED_EXTS.get(target.suffix.lower(), "binary")
    ext = target.suffix.lower()

    media_map = {
        ".pdf": "application/pdf",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".md": "text/plain; charset=utf-8",
        ".csv": "text/csv; charset=utf-8",
        ".dxf": "application/dxf",
    }
    media_type = media_map.get(ext, "application/octet-stream")
    disposition = "attachment" if download or kind == "dxf" else "inline"
    headers = {
        "Content-Disposition": _content_disposition(disposition, target.name),
        "X-Frame-Options": "SAMEORIGIN",
        "Cache-Control": "no-cache",
    }
    if ext in {".md", ".csv"} and not download:
        headers["Content-Security-Policy"] = "default-src 'none'; sandbox"

    return FileResponse(path=target, media_type=media_type, headers=headers)


@router.get("/markdown/{item_id}")
def get_manual_markdown(item_id: str):
    """Return UTF-8 text content (plus structured CSV/DXF preview metadata) as JSON."""
    items, path_index = _discover_catalog()
    target = path_index.get(item_id)
    if target is None or not target.is_file():
        raise HTTPException(status_code=404, detail="Manual item not found")

    item = next((x for x in items if x["id"] == item_id), None)
    if item is None:
        raise HTTPException(status_code=404, detail="Manual item not found")

    if item["kind"] not in {"markdown", "csv", "dxf"}:
        raise HTTPException(status_code=400, detail="Item is not a text/markdown/csv/dxf document")

    raw_bytes = target.read_bytes()
    # Handle UTF-8 with or without BOM cleanly, with cp932 fallback for Windows CSVs
    content = ""
    for encoding in ("utf-8-sig", "utf-8", "cp932"):
        try:
            content = raw_bytes.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:
        content = raw_bytes.decode("utf-8", errors="replace")

    payload: dict[str, Any] = {
        "id": item["id"],
        "title": item["title"],
        "subtitle": item["subtitle"],
        "filename": item["filename"],
        "relative_path": item["relative_path"],
        "kind": item["kind"],
        "size": item["size"],
        "updated_at": item["updated_at"],
        "download_url": item["download_url"],
        "content": content if item["kind"] != "dxf" else "\n".join(content.splitlines()[:120]),
    }
    if item["kind"] == "csv":
        payload["csv"] = _parse_csv_preview(content)
    elif item["kind"] == "dxf":
        payload["dxf"] = _summarize_dxf(content)

    return payload
