import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  Box,
  ChevronDown,
  ChevronUp,
  Crosshair,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  LoaderCircle,
  Move,
  RotateCcw,
  Wrench,
} from 'lucide-react';
import { requestJson } from './request-json';
import './assembly-locator.css';

const DETAILED_ASSEMBLY_GLB_URL = '/models/creality-hi-assembly.glb?v=6';

// Scale: 1 Three.js unit = 100 mm (so 800 mm stand = 8.0 units)
const MM = 0.01;

// =========================================================================
// Exact CAD dimensions (mm) synced directly to SolidCraft SSOT master:
//   - Creality_Hi_Full_Assembly_AllInOne_v005.sc
//     (Erector Stand REV 6.5 + ToolWall H1500 v009 + Enclosure Rev 2.1 + PoopChute v006 / P001 v007)
// Coordinate mapping from SolidCraft CAD (X right, +Y back, +Z up)
// to Three.js (x right, +y up, +z front): x = X, y = Z, z = -Y
// =========================================================================
const STAND_W = 800;
const STAND_D = 700;
const STAND_H = 679;
const PIPE_R = 14; // Ø28 mm YAZAKI Erector pipe (S IVO Ivory)
const LEG_X = 370; // outer pipe face = ±384, pad outer = ±400
const LEG_Z = 320; // outer pipe face = ±334, pad outer = ±350
const LOWER_RAIL_Y = 140; // Z = 126..154
const TOP_RAIL_Y = 650; // Z = 636..664
const BOARD_T = 12; // t12 mm plywood
const DECK_TOP_Y = STAND_H; // 679 mm

// Enclosure sits FLUSH RIGHT on the 800 mm tabletop: X = -168..+400 (center +116),
// leaving a 232 mm left workbench deck (X = -400..-168) for the external Poop bin.
const ENC_CX = 116;
const ENC_CZ = -5; // CAD Y = -318..+328 -> Three z = -328..+318 (center -5)
const ENC_W = 568; // 560 frame + 4mm Pladan x2
const ENC_D = 640; // 640 frame / 636 panels
const ENC_H = 620; // 2020 vertical post height
const ENC_HALF_W = ENC_W / 2; // 284
const ENC_HALF_D = ENC_D / 2; // 320
const VIB_FOOT_H = 20; // TPU 95A feet: y = 679..699
const ENC_FLOOR_BOT = DECK_TOP_Y + VIB_FOOT_H; // 699 mm
const ENC_BOT_Y = ENC_FLOOR_BOT + BOARD_T; // 711 mm (Z_enc = 0, plywood floor top)
const ENC_TOP_Y = ENC_BOT_Y + ENC_H; // 1331 mm (2020 frame top)
const ENC_ROOF_TOP = ENC_TOP_Y + 4; // 1335 mm (4mm top panel)
const PROFILE_S = 20; // 2020 extrusion
const FRAME_HALF_X = 270; // 560 / 2 - 10 (centerline of 2020 posts)
const FRAME_HALF_Z = 310; // 640 / 2 - 10

// Existing 200x80 side cutout center: CAD Y_enc = -20 -> Three z = ENC_CZ + 20 = +15;
// CAD Z_enc = 55..135 -> Three y = ENC_BOT_Y + 55..135 = 766..846 (center 806)
const SIDE_CUTOUT_Z = ENC_CZ + 20; // +15 mm
const SIDE_CUTOUT_Y = ENC_BOT_Y + 95; // 806 mm

const COLOR_HIGHLIGHT_SELECT = 0xff7a00;
const COLOR_HIGHLIGHT_HOVER = 0x20d160;
const COLOR_ENC_GHOST = 0x36ba80;
const COLOR_STAND_GHOST = 0xe68a2e;
const COLOR_JIG_GHOST = 0x3d9ad1;

const SUB_META = {
  enclosure: { code: 'a', label: 'a. エンクロージャー', ghost: COLOR_ENC_GHOST },
  stand: { code: 'b', label: 'b. デスク（イレクタースタンド）', ghost: COLOR_STAND_GHOST },
  jig: { code: 'c', label: 'c. 治具・カットガイド', ghost: COLOR_JIG_GHOST },
};

// Catalog of every known part mapped to its exact CAD position, camera viewpoint & SolidCraft filename.
const PART_SPECS = {
  P001: {
    defaultCode: 'a-1',
    group: 'enclosure',
    nameMatch: /poopchute/i,
    shortLabel: '左壁 Poop シュート (v007・薄肉1.2mm・PETGオレンジ)',
    location: 'エンクロージャー左側面 2020下梁直上 低床 200×80 開口（Y=20..100 / Z=22..102）＋左232mmデッキ外部ビン',
    cadFile: 'PoopChute_System_v006.sc',
    focus: { pos: [-16.5, 11.4, 11.2], target: [-2.0, 7.6, 0.2] },
    callout: [-2.4, 8.4, 0.2],
  },
  P007: {
    defaultCode: 'a-2',
    group: 'enclosure',
    nameMatch: /enc_01_brackets/i,
    shortLabel: '2020 コーナーブラケット (×20)',
    location: 'エンクロージャー 8隅 2020 アルミフレーム連結部',
    cadFile: 'Creality_Hi_Enclosure.sc',
    focus: { pos: [17.2, 15.6, 17.8], target: [1.16, 10.2, -0.05] },
    callout: [3.9, 13.3, 3.1],
  },
  P008: {
    defaultCode: 'a-3',
    group: 'enclosure',
    nameMatch: /enc_02_door_hardware/i,
    shortLabel: '前面扉 ヒンジ・キャッチ・ハンドル',
    location: 'エンクロージャー前面観音扉（左右 Lift-Off V2 ヒンジ・中央ハンドル・上部キャッチ）',
    cadFile: 'Hinge_LiftOff_V2.sc',
    focus: { pos: [8.8, 12.2, 19.6], target: [1.16, 10.2, 2.2] },
    callout: [-1.6, 11.6, 3.2],
  },
  P009: {
    defaultCode: 'a-4',
    group: 'enclosure',
    nameMatch: /enc_03_door_overlap/i,
    shortLabel: '前面扉 センター気密ストリップ (v002 側面立)',
    location: 'エンクロージャー前面観音扉 右扉エッジ（閉扉時 中央4mm隙間覆い・4分割連結）',
    cadFile: 'Creality_Hi_Full_Assembly_AllInOne_v005.sc',
    focus: { pos: [14.5, 12.0, 17.5], target: [6.4, 10.2, 3.8] },
    callout: [6.77, 10.8, 3.93],
  },
  P010: {
    defaultCode: 'a-5',
    group: 'enclosure',
    nameMatch: /enc_04_grommets/i,
    shortLabel: 'CFS・背上・TPU 給紙グロメット (v003・TPU95A黒・sup=0)',
    location: 'エンクロージャー天面後部（CFS スロット）・背面上部40×20・天面/右側面 TPU ガイド（※Rev 2.1 背面Ø50は底板同軸へ移行し余剰）',
    cadFile: 'Creality_Hi_Full_Assembly_AllInOne_v005.sc',
    focus: { pos: [14.0, 17.2, -17.6], target: [1.16, 10.6, -1.2] },
    callout: [1.16, 13.6, -2.2],
  },
  P011: {
    defaultCode: 'a-6',
    group: 'enclosure',
    nameMatch: /enc_05-07_intake/i,
    shortLabel: '右側面 吸気ルーバー＆シャッター',
    location: 'エンクロージャー右側面 既存 200×80 下部吸気口（※左側は P001 Poop シュートへ差し替え）',
    cadFile: 'Creality_Hi_Enclosure.sc',
    focus: { pos: [19.4, 11.6, 9.6], target: [3.2, 8.2, 0.2] },
    callout: [4.15, 8.6, 0.15],
  },
  P012: {
    defaultCode: 'a-7',
    group: 'enclosure',
    nameMatch: /enc_08-09_external_spool/i,
    shortLabel: '外部 TPU スプールスタンド（天面右側）',
    location: 'エンクロージャー天面・右側（CFS の右隣・X=+264..+358 mm）',
    cadFile: 'Creality_Hi_Enclosure.sc',
    focus: { pos: [18.8, 19.6, 11.8], target: [2.8, 14.2, -0.05] },
    callout: [3.15, 15.2, -0.05],
  },
  P013: {
    defaultCode: 'a-8',
    group: 'enclosure',
    nameMatch: /enc_10_cfs_stoppers/i,
    shortLabel: '天面 CFS ストッパー＆防振脚ピン',
    location: 'エンクロージャー天面左側 CFS 四隅 ＋ 底板 4 隅防振脚位置決めピン',
    cadFile: 'Creality_Hi_Enclosure.sc',
    focus: { pos: [12.4, 20.8, 14.2], target: [0.8, 13.6, -0.05] },
    callout: [0.6, 13.7, 1.55],
  },
  P014: {
    defaultCode: 'a-9',
    group: 'enclosure',
    nameMatch: /enc_11_vibration_feet/i,
    shortLabel: 'TPU 95A 防振脚パッド (×4)',
    location: 'エンクロージャー底板裏面 4 隅（角 33×33 対称・スタンド天板と囲い底板の間・外部スプール専用）',
    cadFile: 'Creality_Hi_Enclosure.sc',
    focus: { pos: [13.2, 9.6, 15.2], target: [1.16, 6.9, 0.0] },
    callout: [3.6, 6.95, 2.8],
  },
  P002: {
    defaultCode: 'b-1',
    group: 'stand',
    nameMatch: /stand_01_botseam/i,
    shortLabel: '下段合板前後継ぎ目パイプブリッジ (×3)',
    location: 'イレクタースタンド下段棚板（高さ 157 mm）前後継ぎ目（背面寄り L/C/R）',
    cadFile: 'Creality_Hi_Erector_Stand_800x700.sc',
    focus: { pos: [12.6, 6.4, -17.2], target: [0.0, 2.0, -2.25] },
    callout: [0.0, 2.0, -2.25],
  },
  P003: {
    defaultCode: 'b-2',
    group: 'stand',
    nameMatch: /stand_02_diagclamp_side/i,
    shortLabel: '側面 30° 筋交いクランプ (2セット×2)',
    location: 'イレクタースタンド左右側面 斜め 30.0° 筋交い締結部',
    cadFile: 'Creality_Hi_Erector_Stand_800x700.sc',
    focus: { pos: [-19.4, 6.6, 10.6], target: [-2.0, 3.9, 0.0] },
    callout: [-3.8, 4.4, 0.0],
  },
  P004: {
    defaultCode: 'b-3',
    group: 'stand',
    nameMatch: /stand_03_diagclamp_rear/i,
    shortLabel: '背面 23.4° 筋交いクランプ (2セット)',
    location: 'イレクタースタンド背面 斜め 23.4° 筋交い締結部',
    cadFile: 'Creality_Hi_Erector_Stand_800x700.sc',
    focus: { pos: [10.4, 7.2, -19.6], target: [0.0, 3.8, -2.0] },
    callout: [0.0, 3.9, -3.35],
  },
  P005: {
    defaultCode: 'b-4',
    group: 'stand',
    nameMatch: /stand_04_foot_adjuster/i,
    shortLabel: 'Φ60 ワイド M8 アジャスター脚 (×4)',
    location: 'イレクタースタンド 4 脚 接地部（床面・外被せカップ＋Φ60パッド）',
    cadFile: 'Creality_Hi_Erector_Stand_800x700.sc',
    focus: { pos: [15.4, 4.4, 16.4], target: [0.0, 1.4, 0.0] },
    callout: [3.75, 0.55, 3.25],
  },
  P006: {
    defaultCode: 'b-5',
    group: 'stand',
    nameMatch: /stand_05_saddle_double/i,
    shortLabel: 'Ø28 両サドル (×10・天板8＋下棚2)',
    location: 'イレクタースタンド天板裏（外枠4＋補助梁X=-129/+116×4）＆下段中央梁×2',
    cadFile: 'Creality_Hi_Erector_Stand_800x700.sc',
    focus: { pos: [14.6, 5.4, 17.2], target: [0.0, 6.0, 0.0] },
    callout: [1.16, 6.45, 1.4],
  },
  P022: {
    defaultCode: 'b-6',
    group: 'stand',
    nameMatch: /stand_06-08_toolwall/i,
    shortLabel: 'L字有孔ボード ツールウォール H1500 (v009・軽量構造最適化・全M5統一)',
    location: 'スタンド左・背面左（床面接地Φ28支柱1,491mm×3＋穴あき有孔ボード868/310穴＋軽量トラス梁/アーチM5クランプ×44点・PETG約495g）',
    cadFile: 'Creality_Hi_Stand_ToolWall_Option_H1500_Parts.sc',
    focus: { pos: [-21.5, 14.5, 17.5], target: [-3.6, 9.8, -0.4] },
    callout: [-4.25, 11.4, 0.5],
  },
  P015: {
    defaultCode: 'c-1',
    group: 'jig',
    nameMatch: /jig_12_door_punch/i,
    shortLabel: '前面扉・プラダン穴あけジグ (×7)',
    location: '加工対象：前面観音扉ヒンジ／ハンドル穴・プラダン外周端 8mm',
    cadFile: 'Plate12_Door_Punch_Jigs_Opt.sc',
    focus: { pos: [9.4, 12.2, 20.0], target: [1.16, 10.2, 2.2] },
    callout: [-1.5, 10.5, 3.3],
    jigTarget: 'door-punch',
  },
  P016: {
    defaultCode: 'c-2',
    group: 'jig',
    nameMatch: /jig_13_bottom_drill/i,
    shortLabel: '底板エッジ・防振脚ドリルジグ',
    location: '加工対象：エンクロージャー底板 556×636 角ザグリØ12／防振脚 33×33',
    cadFile: 'Bottom_StraightEdge_Jigs.sc',
    focus: { pos: [14.8, 12.6, 16.4], target: [1.16, 7.2, 0.0] },
    callout: [3.6, 7.1, 2.8],
    jigTarget: 'bottom-drill',
  },
  P017: {
    defaultCode: 'c-3',
    group: 'jig',
    nameMatch: /jig_14_door_cut/i,
    shortLabel: '前面扉 軽量カットジグ (×7)',
    location: '加工対象：前面観音扉 2mm PET 板 3 カット外周（276×616×2）',
    cadFile: 'DoorCutJig_Lite_x7.sc',
    focus: { pos: [9.0, 12.6, 20.6], target: [1.16, 10.2, 2.2] },
    callout: [1.16, 13.0, 3.35],
    jigTarget: 'door-cut',
  },
  P018: {
    defaultCode: 'c-4',
    group: 'jig',
    nameMatch: /jig_15_bottom_straight/i,
    shortLabel: '底板 鏡像 L 字・直辺ジグ',
    location: '加工対象：エンクロージャー底板 鏡像コーナー・直辺中間穴',
    cadFile: 'Bottom_StraightEdge_Jigs.sc',
    focus: { pos: [-12.2, 12.6, 16.4], target: [1.16, 7.2, 0.0] },
    callout: [-1.4, 7.1, 2.8],
    jigTarget: 'bottom-straight',
  },
  P019: {
    defaultCode: 'c-5',
    group: 'jig',
    nameMatch: /jig_16_bottom_vent6/i,
    shortLabel: '底板換気 6 穴テンプレート＋Ø6スリーブ',
    location: '加工対象：エンクロージャー底板中央 換気 Ø50×6 穴配列（ピッチ 65×70）',
    cadFile: 'Bottom_Vent6_MarkTemplate.sc',
    focus: { pos: [12.0, 14.4, 14.2], target: [1.16, 7.2, -0.05] },
    callout: [1.16, 7.2, -0.05],
    jigTarget: 'bottom-vent',
  },
  P020: {
    defaultCode: 'c-6',
    group: 'jig',
    nameMatch: /placutjig_fullsize/i,
    shortLabel: 'プラ板切断 フルサイズ 915×605 (v002)',
    location: '汎用ツール：915×605 mm プラ板切断ガイド（参考原板サイズ表示）',
    cadFile: 'PLACutJig_915x605_PET_OLFA205B_AL100.sc',
    focus: { pos: [21.5, 13.6, 20.5], target: [3.8, 7.4, 0.0] },
    callout: [8.8, 7.4, -0.4],
    jigTarget: 'fullsize-sheet',
  },
  P021: {
    defaultCode: 'c-7',
    group: 'jig',
    nameMatch: /jig_20-22_topframe/i,
    shortLabel: '天面 2020 Y=198/438位置決＆90°直角治具 (×8)',
    location: '加工対象：エンクロージャー天面 2020 クロスバー Y=198/438（ピッチ240）＆四隅 90° 直角出し',
    cadFile: 'TopFrame_2020_AlignJig_Set.sc',
    focus: { pos: [14.5, 22.0, 15.5], target: [1.16, 13.3, 0.0] },
    callout: [1.16, 13.6, 0.0],
    jigTarget: 'topframe-align',
  },
  P023: {
    defaultCode: 'c-8',
    group: 'jig',
    nameMatch: /jig_23_windowcut/i,
    shortLabel: '左右プラダン 200×80 窓切抜治具 (×2)',
    location: '加工対象：左側面 Poop v004 低床開口（Y=20..100）＋右側面吸気ルーバー（+33mm Y=53..133）200×80 窓切抜',
    cadFile: 'Plate23_WindowCut_200x80_Jig.sc',
    focus: { pos: [-16.5, 11.4, 11.5], target: [-1.68, 7.7, 0.2] },
    callout: [-1.85, 8.2, 0.2],
    jigTarget: 'window-cut',
  },
};

const JIG_IDS = ['P015', 'P016', 'P017', 'P018', 'P019', 'P020', 'P021', 'P023'];

const QUICK_VIEWS = [
  { id: 'overview', label: '全体', pos: [21.5, 17.5, 25.5], target: [0.0, 8.4, 0.0] },
  { id: 'front', label: '扉', pos: [1.2, 11.2, 23.0], target: [1.16, 10.0, 1.8] },
  { id: 'rear', label: '背面', pos: [10.4, 13.4, -23.5], target: [-0.4, 9.2, -1.2] },
  { id: 'under', label: '底面', pos: [15.5, 4.4, 18.8], target: [0.2, 5.0, 0.0] },
];

const DEFAULT_CAD_FILE = 'Creality_Hi_Full_Assembly_AllInOne_v005.sc';

export function getWorkspaceCadFile(pid) {
  if (!pid) return null;
  return PART_SPECS[String(pid).toUpperCase()]?.cadFile || null;
}

function compareNatural(a, b) {
  const numA = /^P(\d+)$/i.test(a.id) ? Number(a.id.slice(1)) : Number.MAX_SAFE_INTEGER;
  const numB = /^P(\d+)$/i.test(b.id) ? Number(b.id.slice(1)) : Number.MAX_SAFE_INTEGER;
  if (numA !== numB) return numA - numB;
  return String(a.id || '').localeCompare(String(b.id || ''), undefined, { numeric: true });
}

function classifyGroup(p) {
  const name = String(p?.name || '');
  const slug = String(p?.slug || '');
  if (/^crealityhi_enclosure/i.test(name) || /^enc_/i.test(name) || slug.toLowerCase() === 'crealityhi_enclosure_poopchute') {
    return 'enclosure';
  }
  if (/^stand_/i.test(name)) return 'stand';
  if (/^jig_/i.test(name) || /^placutjig_/i.test(name)) return 'jig';
  const spec = PART_SPECS[String(p?.id || '').toUpperCase()];
  return spec?.group || null;
}

function resolveSpecKey(p) {
  const id = String(p?.id || '').toUpperCase();
  if (PART_SPECS[id]) return id;
  const name = String(p?.name || '');
  for (const [key, spec] of Object.entries(PART_SPECS)) {
    if (spec.nameMatch && spec.nameMatch.test(name)) return key;
  }
  return null;
}

function normalizeHexColor(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const m = /^#?([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/.exec(s);
  return m ? `#${m[1].toUpperCase()}` : null;
}

function pickFilamentOverride(filamentOverrides, pid) {
  if (!filamentOverrides || !pid) return null;
  if (filamentOverrides instanceof Map) return filamentOverrides.get(pid) || null;
  if (typeof filamentOverrides === 'object') return filamentOverrides[pid] || null;
  return null;
}

function resolveFilamentInfo(project, override) {
  const pf = project?.filament || null;
  const ov = override || null;
  const rawHex =
    normalizeHexColor(ov?.primary_colour) ||
    normalizeHexColor(pf?.primary_colour) ||
    normalizeHexColor(ov?.plates?.[0]?.filament_colour) ||
    normalizeHexColor(pf?.plates?.[0]?.filament_colour) ||
    normalizeHexColor(ov?.by_material?.[0]?.colour) ||
    normalizeHexColor(pf?.by_material?.[0]?.colour) ||
    null;

  const rawType =
    ov?.primary_type ||
    pf?.primary_type ||
    ov?.plates?.[0]?.filament_type ||
    pf?.plates?.[0]?.filament_type ||
    ov?.by_material?.[0]?.type ||
    pf?.by_material?.[0]?.type ||
    '';
  const type = String(rawType || '').trim().toUpperCase();

  const allPlates = [
    ...(Array.isArray(ov?.plates) ? ov.plates : []),
    ...(Array.isArray(pf?.plates) ? pf.plates : []),
  ];
  const matchedPlate = (rawHex
    ? allPlates.find((pl) => normalizeHexColor(pl?.filament_colour) === rawHex && pl?.filament_name)
    : null) || allPlates.find((pl) => pl?.filament_name);
  const name = String(matchedPlate?.filament_name || ov?.filament_name || '').trim();

  if (!rawHex && !type && !name) return null;
  return { rawHex, type, name };
}

function normalizeFilamentVisual(rawHex, isDark) {
  if (!rawHex) return null;
  const color = new THREE.Color(rawHex);
  const srgb = {};
  color.getRGB(srgb, THREE.SRGBColorSpace);
  const lum = 0.2126 * srgb.r + 0.7152 * srgb.g + 0.0722 * srgb.b;
  const isVeryDark = lum < 0.20;
  const isVeryLight = lum > 0.88;

  const maxC = Math.max(srgb.r, srgb.g, srgb.b);
  const minC = Math.min(srgb.r, srgb.g, srgb.b);
  const delta = maxC - minC;
  let hue = 0;
  if (delta > 0.001) {
    if (maxC === srgb.r) hue = ((srgb.g - srgb.b) / delta) % 6;
    else if (maxC === srgb.g) hue = (srgb.b - srgb.r) / delta + 2;
    else hue = (srgb.r - srgb.g) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  const sat = maxC > 0.001 ? delta / maxC : 0;
  const isOrangeLike = sat > 0.38 && maxC > 0.45 && hue >= 12 && hue <= 52;

  if (isVeryDark) {
    color.set(isDark ? '#2c3138' : '#23272d');
  } else if (isVeryLight) {
    color.set(isDark ? '#e6ecf2' : '#f0f3f6');
  }

  return {
    color,
    isVeryDark,
    isVeryLight,
    isOrangeLike,
    idleEdgeHex: isVeryDark
      ? (isDark ? 0x768696 : 0x4b5563)
      : isVeryLight
        ? (isDark ? 0x52606d : 0x6b7785)
        : (isDark ? 0x101820 : 0x263238),
    idleEdgeOpacity: isVeryDark ? (isDark ? 0.62 : 0.52) : isVeryLight ? 0.40 : 0.28,
    selEdgeHex: isOrangeLike ? 0xffe4a8 : (isDark ? 0xff9429 : 0xd96400),
  };
}

function buildPartRegistry(projects, filamentOverrides = null) {
  const sorted = Array.isArray(projects) ? [...projects].sort(compareNatural) : [];
  const counters = { enclosure: 0, stand: 0, jig: 0 };
  const bySpecKey = new Map();
  const byProjectId = new Map();

  for (const p of sorted) {
    const grp = classifyGroup(p);
    const specKey = resolveSpecKey(p);
    if (!grp || !specKey) continue;
    counters[grp] += 1;
    const code = `${SUB_META[grp].code}-${counters[grp]}`;
    const filament = resolveFilamentInfo(p, pickFilamentOverride(filamentOverrides, p.id));
    const entry = {
      specKey,
      pid: p.id,
      name: p.name || specKey,
      code,
      group: grp,
      summary: p.summary || '',
      filament,
      spec: PART_SPECS[specKey],
    };
    bySpecKey.set(specKey, entry);
    byProjectId.set(p.id, entry);
  }

  for (const [specKey, spec] of Object.entries(PART_SPECS)) {
    if (!bySpecKey.has(specKey)) {
      const ov = pickFilamentOverride(filamentOverrides, specKey);
      bySpecKey.set(specKey, {
        specKey,
        pid: specKey,
        name: spec.shortLabel,
        code: spec.defaultCode,
        group: spec.group,
        summary: spec.location,
        filament: resolveFilamentInfo(null, ov),
        spec,
        ghostOnly: sorted.length > 0,
      });
    }
  }

  return { bySpecKey, byProjectId };
}

function disposeObjectTree(root) {
  root.traverse((obj) => {
    if (obj.geometry) {
      obj.geometry.dispose();
    }
    if (obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        for (const v of Object.values(m)) {
          if (v && v.isTexture) v.dispose();
        }
        m.dispose();
      }
    }
  });
}

function makePipe(p1, p2, radius, material, radialSegments = 12) {
  const start = new THREE.Vector3(p1[0] * MM, p1[1] * MM, p1[2] * MM);
  const end = new THREE.Vector3(p2[0] * MM, p2[1] * MM, p2[2] * MM);
  const dir = end.clone().sub(start);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(radius * MM, radius * MM, len, radialSegments);
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.copy(start).add(end).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  return mesh;
}

function makeBox(w, h, d, x, y, z, mat) {
  const geo = new THREE.BoxGeometry(w * MM, h * MM, d * MM);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x * MM, y * MM, z * MM);
  return mesh;
}

function createHitMaterial() {
  return new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0,
    depthWrite: false,
    colorWrite: false,
  });
}

function createZoneState(specKey, groupType, visualMeshes, hitMeshes, edgeLines = []) {
  return {
    specKey,
    groupType,
    visualMeshes,
    hitMeshes,
    edgeLines,
    baseColor: new THREE.Color(SUB_META[groupType]?.ghost ?? COLOR_ENC_GHOST),
    hasFilamentColor: false,
    isVeryDark: false,
    isVeryLight: false,
    isOrangeLike: groupType === 'stand',
    idleEdgeHex: 0x101820,
    idleEdgeOpacity: 0.26,
    selEdgeHex: groupType === 'stand' ? 0xffe4a8 : 0xff9429,
    lastVisualState: null,
  };
}

function applyPartColorsToRig(rig, partColorMap, theme) {
  const isDark = theme !== 'light';
  rig.zones.forEach((zone, specKey) => {
    const info = partColorMap?.get(specKey) || null;
    const rawHex = info?.rawHex || null;
    const visual = rawHex ? normalizeFilamentVisual(rawHex, isDark) : null;

    if (visual) {
      zone.baseColor.copy(visual.color);
      zone.hasFilamentColor = true;
      zone.isVeryDark = visual.isVeryDark;
      zone.isVeryLight = visual.isVeryLight;
      zone.isOrangeLike = visual.isOrangeLike;
      zone.idleEdgeHex = visual.idleEdgeHex;
      zone.idleEdgeOpacity = visual.idleEdgeOpacity;
      zone.selEdgeHex = visual.selEdgeHex;
    } else {
      zone.baseColor.setHex(SUB_META[zone.groupType]?.ghost ?? COLOR_ENC_GHOST);
      zone.hasFilamentColor = false;
      zone.isVeryDark = false;
      zone.isVeryLight = false;
      zone.isOrangeLike = zone.groupType === 'stand';
      zone.idleEdgeHex = isDark ? 0x101820 : 0x263238;
      zone.idleEdgeOpacity = 0.26;
      zone.selEdgeHex = zone.groupType === 'stand' ? 0xffe4a8 : (isDark ? 0xff9429 : 0xd96400);
    }

    const roughness = visual
      ? (visual.isVeryDark ? 0.46 : visual.isVeryLight ? 0.42 : 0.38)
      : (rig.isDetailed ? 0.36 : 0.42);
    const metalness = visual
      ? (visual.isVeryDark ? 0.06 : 0.08)
      : (rig.isDetailed ? 0.08 : 0.18);

    const seenMats = new Set();
    for (const vm of zone.visualMeshes) {
      const mat = vm?.material;
      if (!mat || seenMats.has(mat)) continue;
      seenMats.add(mat);
      mat.roughness = roughness;
      mat.metalness = metalness;
      mat.color.copy(zone.baseColor);
    }
  });
}

function createDashedLoop(points, color, opacity = 0.85) {
  const vectors = points.map((p) => new THREE.Vector3(p[0] * MM, p[1] * MM, p[2] * MM));
  const geo = new THREE.BufferGeometry().setFromPoints(vectors);
  const mat = new THREE.LineDashedMaterial({
    color,
    dashSize: 0.22,
    gapSize: 0.14,
    transparent: true,
    opacity,
    depthTest: true,
  });
  const line = new THREE.Line(geo, mat);
  line.computeLineDistances();
  return line;
}

function createDashedSegments(pairs, color, opacity = 0.72) {
  const verts = [];
  for (const [a, b] of pairs) {
    verts.push(a[0] * MM, a[1] * MM, a[2] * MM, b[0] * MM, b[1] * MM, b[2] * MM);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  const mat = new THREE.LineDashedMaterial({
    color,
    dashSize: 0.18,
    gapSize: 0.12,
    transparent: true,
    opacity,
  });
  const segs = new THREE.LineSegments(geo, mat);
  segs.computeLineDistances();
  return segs;
}

function getThemePalette(theme) {
  const dark = theme !== 'light';
  return {
    dark,
    bg: dark ? 0x0f1519 : 0xeef2f0,
    gridMain: dark ? 0x2a3840 : 0xbac7bf,
    gridSub: dark ? 0x1a2328 : 0xd6dfda,
    floorDisc: dark ? 0x131b20 : 0xe4eae6,
    // YAZAKI Erector Pipe S IVO (Ivory) + Black S BL plastic joints!
    pipe: dark ? 0xd9d2c2 : 0xd4cbb8,
    joint: dark ? 0x222930 : 0x242a30,
    jointEdge: dark ? 0x52606d : 0x101418,
    plywood: dark ? 0xb89468 : 0xc4a47c,
    plywoodEdge: dark ? 0x7a5f40 : 0x8e7250,
    pegboard: dark ? 0xc29864 : 0xcda574,
    aluFrame: dark ? 0xb0bdc8 : 0x78848e,
    aluEdge: dark ? 0x4b5964 : 0x4a555e,
    hardware: dark ? 0xc8d2dc : 0x8f9aa4,
    // 4mm Black PP Pladan (translucent so internal printer stays clearly visible)
    panel: dark ? 0x26313a : 0x35424c,
    panelEdge: dark ? 0x506675 : 0x4d606d,
    doorPanel: dark ? 0x9ec8dc : 0xcce3ef,
    printerBody: dark ? 0x4b5560 : 0x525d68,
    printerBed: dark ? 0x262e36 : 0x333d47,
    printerAccent: dark ? 0x7b8996 : 0x6c7a86,
    cfsShell: dark ? 0xdce1e5 : 0xf0f2f3,
    cfsLid: dark ? 0x2c3944 : 0x435361,
    cfsWindow: dark ? 0x1b2329 : 0x28333b,
    spoolGhost: dark ? 0x1fb3d4 : 0x1a8ba8,
    tpuReel: dark ? 0x2f3840 : 0x38424b,
    ledHousing: dark ? 0x8e9ba6 : 0x78848e,
  };
}

function makeCADMaterials(palette) {
  return {
    pipe: new THREE.MeshStandardMaterial({ color: palette.pipe, roughness: 0.42, metalness: 0.12 }),
    joint: new THREE.MeshStandardMaterial({ color: palette.joint, roughness: 0.52, metalness: 0.16 }),
    hardware: new THREE.MeshStandardMaterial({ color: palette.hardware, roughness: 0.28, metalness: 0.82 }),
    plywood: new THREE.MeshStandardMaterial({
      color: palette.plywood,
      roughness: 0.82,
      metalness: 0.04,
    }),
    plywoodTop: new THREE.MeshStandardMaterial({
      color: palette.plywood,
      roughness: 0.78,
      metalness: 0.04,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    }),
    pegboard: new THREE.MeshStandardMaterial({
      color: palette.pegboard,
      roughness: 0.78,
      metalness: 0.03,
      side: THREE.DoubleSide,
    }),
    aluFrame: new THREE.MeshStandardMaterial({ color: palette.aluFrame, roughness: 0.32, metalness: 0.74 }),
    panel: new THREE.MeshPhysicalMaterial({
      color: palette.panel,
      roughness: 0.42,
      metalness: 0.05,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    doorPanel: new THREE.MeshPhysicalMaterial({
      color: palette.doorPanel,
      roughness: 0.18,
      metalness: 0.05,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    printerBody: new THREE.MeshStandardMaterial({ color: palette.printerBody, roughness: 0.48, metalness: 0.28 }),
    printerBed: new THREE.MeshStandardMaterial({ color: palette.printerBed, roughness: 0.62, metalness: 0.34 }),
    printerAccent: new THREE.MeshStandardMaterial({ color: palette.printerAccent, roughness: 0.36, metalness: 0.55 }),
    cfsShell: new THREE.MeshStandardMaterial({ color: palette.cfsShell, roughness: 0.40, metalness: 0.08 }),
    cfsLid: new THREE.MeshPhysicalMaterial({
      color: palette.cfsLid,
      roughness: 0.22,
      metalness: 0.05,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    cfsWindow: new THREE.MeshStandardMaterial({
      color: palette.cfsWindow,
      roughness: 0.16,
      metalness: 0.12,
    }),
    cfsSpool1: new THREE.MeshStandardMaterial({ color: 0x2b6cb0, roughness: 0.44, metalness: 0.10 }),
    cfsSpool2: new THREE.MeshStandardMaterial({ color: 0xd4dce2, roughness: 0.44, metalness: 0.08 }),
    cfsSpool3: new THREE.MeshStandardMaterial({ color: 0xd96b27, roughness: 0.44, metalness: 0.10 }),
    cfsSpool4: new THREE.MeshStandardMaterial({ color: 0x2f855a, roughness: 0.44, metalness: 0.10 }),
    tpuReel: new THREE.MeshStandardMaterial({ color: palette.tpuReel, roughness: 0.48, metalness: 0.14 }),
    spoolGhost: new THREE.MeshStandardMaterial({
      color: palette.spoolGhost,
      roughness: 0.42,
      metalness: 0.12,
    }),
    ledHousing: new THREE.MeshStandardMaterial({ color: palette.ledHousing, roughness: 0.35, metalness: 0.68 }),
    ledDiffuser: new THREE.MeshStandardMaterial({
      color: 0xfff6e0,
      emissive: 0xffe4b5,
      emissiveIntensity: 0.72,
      roughness: 0.3,
    }),
    floorDisc: new THREE.MeshStandardMaterial({
      color: palette.floorDisc,
      roughness: 0.95,
      metalness: 0.0,
    }),
    jointEdge: new THREE.LineBasicMaterial({ color: palette.jointEdge, transparent: true, opacity: 0.32 }),
    aluEdge: new THREE.LineBasicMaterial({ color: palette.aluEdge, transparent: true, opacity: 0.24 }),
    plywoodEdge: new THREE.LineBasicMaterial({ color: palette.plywoodEdge, transparent: true, opacity: 0.58 }),
    panelEdge: new THREE.LineBasicMaterial({ color: palette.panelEdge, transparent: true, opacity: 0.35 }),
  };
}

function addNonPickableEdges(mesh, thresholdDeg, lineMat) {
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, thresholdDeg), lineMat);
  edges.raycast = () => {};
  mesh.add(edges);
  return edges;
}

function buildAssemblyBaseRig(scene, palette) {
  const root = new THREE.Group();
  root.name = 'creality-hi-master-assembly';
  scene.add(root);

  const zones = new Map();
  const pickTargets = [];
  const jigOverlays = new Map();
  const mats = makeCADMaterials(palette);

  // Floor & CAD grid
  const floorDisc = new THREE.Mesh(new THREE.CircleGeometry(11.5, 48), mats.floorDisc);
  floorDisc.rotation.x = -Math.PI / 2;
  floorDisc.position.y = -0.02;
  floorDisc.receiveShadow = true;
  root.add(floorDisc);

  const grid = new THREE.GridHelper(22, 22, palette.gridMain, palette.gridSub);
  grid.position.y = -0.01;
  root.add(grid);

  // =========================================================================
  // JIG & CUT GUIDE PROJECTION OVERLAYS (aligned to right-seated enclosure!)
  // =========================================================================
  const encMidY = ENC_BOT_Y + ENC_H / 2;
  const doorH = 616;
  const doorZ = ENC_CZ + ENC_HALF_D + 1;

  const makeJigOverlay = (key, builder) => {
    const g = new THREE.Group();
    g.visible = false;
    builder(g);
    root.add(g);
    jigOverlays.set(key, g);
  };

  const jigMatFill = () => new THREE.MeshBasicMaterial({
    color: COLOR_JIG_GHOST,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  makeJigOverlay('P015', (g) => {
    const plate = makeBox(556, doorH, 4, ENC_CX, encMidY, doorZ + 30, jigMatFill());
    g.add(plate);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x3d9ad1, side: THREE.DoubleSide });
    const dots = [
      [ENC_CX - 250, ENC_BOT_Y + 108], [ENC_CX + 250, ENC_BOT_Y + 108],
      [ENC_CX - 250, ENC_TOP_Y - 108], [ENC_CX + 250, ENC_TOP_Y - 108],
      [ENC_CX - 26, encMidY], [ENC_CX + 26, encMidY],
    ];
    for (const [dx, dy] of dots) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(14 * MM, 22 * MM, 20), ringMat);
      ring.position.set(dx * MM, dy * MM, (doorZ + 34) * MM);
      g.add(ring);
    }
    g.add(createDashedSegments([
      [[ENC_CX - 250, ENC_BOT_Y + 108, doorZ + 4], [ENC_CX - 250, ENC_BOT_Y + 108, doorZ + 34]],
      [[ENC_CX + 250, ENC_TOP_Y - 108, doorZ + 4], [ENC_CX + 250, ENC_TOP_Y - 108, doorZ + 34]],
      [[ENC_CX - 26, encMidY, doorZ + 4], [ENC_CX - 26, encMidY, doorZ + 34]],
      [[ENC_CX + 26, encMidY, doorZ + 4], [ENC_CX + 26, encMidY, doorZ + 34]],
    ], 0x3d9ad1));
  });

  makeJigOverlay('P016', (g) => {
    const loop = createDashedLoop([
      [ENC_CX - 278, ENC_BOT_Y + 6, ENC_CZ - 318],
      [ENC_CX + 278, ENC_BOT_Y + 6, ENC_CZ - 318],
      [ENC_CX + 278, ENC_BOT_Y + 6, ENC_CZ + 318],
      [ENC_CX - 278, ENC_BOT_Y + 6, ENC_CZ + 318],
      [ENC_CX - 278, ENC_BOT_Y + 6, ENC_CZ - 318],
    ], 0x3d9ad1, 0.95);
    g.add(loop);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x3d9ad1, side: THREE.DoubleSide });
    for (const [px, pz] of [[-129, 281], [361, 281], [-129, -289], [361, -289]]) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(22 * MM, 36 * MM, 24), ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(px * MM, (ENC_BOT_Y + 8) * MM, pz * MM);
      g.add(ring);
    }
  });

  makeJigOverlay('P017', (g) => {
    g.add(createDashedLoop([
      [ENC_CX - 278, ENC_BOT_Y + 4, doorZ + 42],
      [ENC_CX + 278, ENC_BOT_Y + 4, doorZ + 42],
      [ENC_CX + 278, ENC_TOP_Y - 4, doorZ + 42],
      [ENC_CX - 278, ENC_TOP_Y - 4, doorZ + 42],
      [ENC_CX - 278, ENC_BOT_Y + 4, doorZ + 42],
    ], 0x3d9ad1, 1.0));
    g.add(createDashedSegments([
      [[ENC_CX, ENC_BOT_Y + 4, doorZ + 42], [ENC_CX, ENC_TOP_Y - 4, doorZ + 42]],
      [[ENC_CX - 278, ENC_BOT_Y + 4, doorZ + 4], [ENC_CX - 278, ENC_BOT_Y + 4, doorZ + 42]],
      [[ENC_CX + 278, ENC_TOP_Y - 4, doorZ + 4], [ENC_CX + 278, ENC_TOP_Y - 4, doorZ + 42]],
    ], 0x3d9ad1, 0.85));
    g.add(makeBox(556, doorH, 3, ENC_CX, encMidY, doorZ + 42, jigMatFill()));
  });

  makeJigOverlay('P018', (g) => {
    const cornerMat = new THREE.MeshBasicMaterial({ color: 0x3d9ad1, transparent: true, opacity: 0.42 });
    const l1 = makeBox(190, 12, 32, ENC_CX - 183, ENC_BOT_Y + 8, ENC_CZ + 302, cornerMat);
    const l2 = makeBox(32, 12, 190, ENC_CX - 262, ENC_BOT_Y + 8, ENC_CZ + 223, cornerMat);
    const r1 = makeBox(190, 12, 32, ENC_CX + 183, ENC_BOT_Y + 8, ENC_CZ - 302, cornerMat);
    const r2 = makeBox(32, 12, 190, ENC_CX + 262, ENC_BOT_Y + 8, ENC_CZ - 223, cornerMat);
    g.add(l1, l2, r1, r2);
  });

  makeJigOverlay('P019', (g) => {
    const plate = makeBox(210, 8, 140, ENC_CX, ENC_BOT_Y + 8, ENC_CZ, jigMatFill());
    g.add(plate);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x3d9ad1, side: THREE.DoubleSide });
    for (const dx of [-65, 0, 65]) {
      for (const dz of [-35, 35]) {
        const ring = new THREE.Mesh(new THREE.RingGeometry(18 * MM, 26 * MM, 20), ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.set((ENC_CX + dx) * MM, (ENC_BOT_Y + 14) * MM, (ENC_CZ + dz) * MM);
        g.add(ring);
      }
    }
  });

  makeJigOverlay('P020', (g) => {
    const sheetX = 880;
    const sheetY = 740;
    const sheet = makeBox(6, 605, 915, sheetX, sheetY, 0, jigMatFill());
    g.add(sheet);
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(sheet.geometry),
      new THREE.LineBasicMaterial({ color: 0x3d9ad1, transparent: true, opacity: 0.92 }),
    );
    edges.position.copy(sheet.position);
    g.add(edges);
    g.add(createDashedSegments([
      [[ENC_CX + ENC_HALF_W, 740, -240], [sheetX, 740, -240]],
      [[ENC_CX + ENC_HALF_W, 740, 240], [sheetX, 740, 240]],
    ], 0x3d9ad1, 0.7));
  });

  makeJigOverlay('P021', (g) => {
    const yTop = ENC_TOP_Y + 12;
    g.add(createDashedLoop([
      [ENC_CX - 280, yTop, ENC_CZ - 318],
      [ENC_CX + 280, yTop, ENC_CZ - 318],
      [ENC_CX + 280, yTop, ENC_CZ + 318],
      [ENC_CX - 280, yTop, ENC_CZ + 318],
      [ENC_CX - 280, yTop, ENC_CZ - 318],
    ], 0x3d9ad1, 0.95));
    // Two top 2020 crossbars at Y=198 & Y=438 from front (CAD y = -120 & +120 -> Three z = +120 & -120)
    g.add(makeBox(520, 14, 24, ENC_CX, yTop, 120, jigMatFill()));
    g.add(makeBox(520, 14, 24, ENC_CX, yTop, -120, jigMatFill()));
  });

  makeJigOverlay('P023', (g) => {
    // Left Poop low-floor 200x80 cutout (Y=20..100 -> Z=733..813, CAD y=-120..+80 -> Three z=-80..+120)
    g.add(makeBox(10, 80, 200, ENC_CX - ENC_HALF_W - 8, ENC_BOT_Y + 62, 20, jigMatFill()));
    // Right louver 200x80 cutout (+33mm higher -> Z=766..846)
    g.add(makeBox(10, 80, 200, ENC_CX + ENC_HALF_W + 8, ENC_BOT_Y + 95, 20, jigMatFill()));
  });

  const modelGroup = new THREE.Group();
  modelGroup.name = 'assembly-geometry-group';
  root.add(modelGroup);

  return { root, modelGroup, zones, pickTargets, jigOverlays, envMeshes: [], mats, grid, isDetailed: false };
}

function attachDetailedGlbToRig(rig, gltfScene) {
  const { mats, zones, pickTargets, envMeshes, modelGroup } = rig;

  const envMaterialMap = {
    env_pipe: { mat: mats.pipe, owner: 'stand' },
    env_joint: { mat: mats.joint, edges: [32, mats.jointEdge], owner: 'stand' },
    env_stand_hardware: { mat: mats.hardware, owner: 'stand' },
    env_plywood_shelf: { mat: mats.plywood, edges: [35, mats.plywoodEdge], owner: 'stand' },
    env_plywood_top: { mat: mats.plywoodTop, edges: [35, mats.plywoodEdge], owner: 'stand' },
    env_pegboard: { mat: mats.pegboard, edges: [35, mats.plywoodEdge], owner: 'toolwall' },
    env_toolwall_pipe: { mat: mats.pipe, owner: 'toolwall' },
    env_toolwall_hardware: { mat: mats.hardware, owner: 'toolwall' },
    env_enc_bottom: { mat: mats.plywood, edges: [35, mats.plywoodEdge], owner: 'enclosure' },
    env_enc_hardware: { mat: mats.hardware, owner: 'enclosure' },
    env_hardware: { mat: mats.hardware, owner: 'enclosure' },
    env_alu_frame: { mat: mats.aluFrame, edges: [32, mats.aluEdge], owner: 'enclosure' },
    env_panel: { mat: mats.panel, edges: [32, mats.panelEdge], owner: 'enclosure' },
    env_door: { mat: mats.doorPanel, edges: [32, mats.aluEdge], owner: 'enclosure' },
    env_printer_body: { mat: mats.printerBody, owner: 'enclosure' },
    env_printer_accent: { mat: mats.printerAccent, owner: 'enclosure' },
    env_printer_bed: { mat: mats.printerBed, owner: 'enclosure' },
    env_screen: { mat: mats.cfsWindow, owner: 'enclosure' },
    env_cfs_shell: { mat: mats.cfsShell, owner: 'enclosure' },
    env_cfs_lid: { mat: mats.cfsLid, edges: [32, mats.panelEdge], owner: 'enclosure' },
    env_cfs_spool_1: { mat: mats.cfsSpool1, owner: 'enclosure' },
    env_cfs_spool_2: { mat: mats.cfsSpool2, owner: 'enclosure' },
    env_cfs_spool_3: { mat: mats.cfsSpool3, owner: 'enclosure' },
    env_cfs_spool_4: { mat: mats.cfsSpool4, owner: 'enclosure' },
    env_tpu_reel: { mat: mats.tpuReel, owner: 'enclosure' },
    env_tpu_filament: { mat: mats.spoolGhost, owner: 'enclosure' },
    env_led_housing: { mat: mats.ledHousing, owner: 'enclosure' },
    env_led_diffuser: { mat: mats.ledDiffuser, owner: 'enclosure' },
  };

  gltfScene.traverse((obj) => {
    if (!obj.isMesh) return;
    const nodeName = obj.name || obj.parent?.name || '';
    const zoneMatch = /^zone_(P\d{3})$/i.exec(nodeName);
    if (zoneMatch) {
      const specKey = zoneMatch[1].toUpperCase();
      const groupType = PART_SPECS[specKey]?.group || 'enclosure';
      const baseHex = SUB_META[groupType]?.ghost ?? COLOR_ENC_GHOST;
      const zoneMat = new THREE.MeshStandardMaterial({
        color: baseHex,
        emissive: baseHex,
        emissiveIntensity: 0.08,
        roughness: 0.36,
        metalness: 0.08,
      });
      if (obj.material) {
        (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach((m) => m.dispose());
      }
      obj.material = zoneMat;
      obj.userData.specKey = specKey;

      const edgeMat = new THREE.LineBasicMaterial({
        color: 0x101820,
        transparent: true,
        opacity: 0.28,
      });
      const edgeLine = addNonPickableEdges(obj, 28, edgeMat);

      let zone = zones.get(specKey);
      if (!zone) {
        zone = createZoneState(specKey, groupType, [obj], [], [edgeLine]);
        zones.set(specKey, zone);
      } else {
        zone.visualMeshes.push(obj);
        zone.edgeLines.push(edgeLine);
      }
      pickTargets.push(obj);
      return;
    }

    const envCfg = envMaterialMap[nodeName];
    if (envCfg) {
      if (obj.material) {
        (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach((m) => m.dispose());
      }
      obj.material = envCfg.mat;
      const edgeLine = envCfg.edges ? addNonPickableEdges(obj, envCfg.edges[0], envCfg.edges[1]) : null;
      envMeshes.push({ mesh: obj, edgeLine, owner: envCfg.owner });
    }
  });

  modelGroup.add(gltfScene);
  rig.isDetailed = true;
}

function buildProceduralFallbackIntoRig(rig) {
  const { modelGroup: root, zones, pickTargets, mats } = rig;

  const registerZone = (specKey, groupType, visualMeshes, hitMeshes, edgeLines = []) => {
    const resolvedEdges = [...edgeLines];
    if (resolvedEdges.length === 0) {
      const edgeMat = new THREE.LineBasicMaterial({
        color: 0x101820,
        transparent: true,
        opacity: 0.26,
      });
      for (const v of visualMeshes) {
        resolvedEdges.push(addNonPickableEdges(v, 28, edgeMat));
      }
    }
    const zone = createZoneState(specKey, groupType, visualMeshes, hitMeshes, resolvedEdges);
    zones.set(specKey, zone);
    for (const h of hitMeshes) {
      h.userData.specKey = specKey;
      pickTargets.push(h);
    }
    for (const v of visualMeshes) {
      v.userData.specKey = specKey;
      pickTargets.push(v);
    }
  };

  const makeZoneMat = (colorHex) => new THREE.MeshStandardMaterial({
    color: colorHex,
    emissive: colorHex,
    emissiveIntensity: 0.14,
    roughness: 0.42,
    metalness: 0.18,
    transparent: true,
    opacity: 0.56,
  });

  // =========================================================================
  // 1. ERECTOR STAND DESK — REV 6.5 (Fallback simplified geometry)
  // =========================================================================
  const standGroup = new THREE.Group();
  root.add(standGroup);

  const corners = [
    [-LEG_X, -LEG_Z],
    [LEG_X, -LEG_Z],
    [-LEG_X, LEG_Z],
    [LEG_X, LEG_Z],
  ];
  // 4 Vertical Legs (H-600, Z=30..630)
  for (const [cx, cz] of corners) {
    standGroup.add(makePipe([cx, 30, cz], [cx, 630, cz], PIPE_R, mats.pipe, 14));
  }
  // Top perimeter pipes (y = 650)
  standGroup.add(makePipe([-350, TOP_RAIL_Y, -LEG_Z], [350, TOP_RAIL_Y, -LEG_Z], PIPE_R, mats.pipe));
  standGroup.add(makePipe([-350, TOP_RAIL_Y, LEG_Z], [350, TOP_RAIL_Y, LEG_Z], PIPE_R, mats.pipe));
  standGroup.add(makePipe([-LEG_X, TOP_RAIL_Y, -300], [-LEG_X, TOP_RAIL_Y, 300], PIPE_R, mats.pipe));
  standGroup.add(makePipe([LEG_X, TOP_RAIL_Y, -300], [LEG_X, TOP_RAIL_Y, 300], PIPE_R, mats.pipe));
  // 2 Top Auxiliary Depth Pipes at X = -129 (under Enc Left Feet) & X = +116 (under Enc Center)!
  standGroup.add(makePipe([-129, TOP_RAIL_Y, -300], [-129, TOP_RAIL_Y, 300], PIPE_R, mats.pipe));
  standGroup.add(makePipe([116, TOP_RAIL_Y, -300], [116, TOP_RAIL_Y, 300], PIPE_R, mats.pipe));

  // Lower perimeter & cross pipes (y = 140): Front (+320), MidX (+45), SeamX (-225), Back (-320)
  standGroup.add(makePipe([-350, LOWER_RAIL_Y, -LEG_Z], [350, LOWER_RAIL_Y, -LEG_Z], PIPE_R, mats.pipe));
  standGroup.add(makePipe([-350, LOWER_RAIL_Y, LEG_Z], [350, LOWER_RAIL_Y, LEG_Z], PIPE_R, mats.pipe));
  standGroup.add(makePipe([-LEG_X, LOWER_RAIL_Y, -300], [-LEG_X, LOWER_RAIL_Y, 300], PIPE_R, mats.pipe));
  standGroup.add(makePipe([LEG_X, LOWER_RAIL_Y, -300], [LEG_X, LOWER_RAIL_Y, 300], PIPE_R, mats.pipe));
  standGroup.add(makePipe([-350, LOWER_RAIL_Y, 45], [350, LOWER_RAIL_Y, 45], PIPE_R, mats.pipe));
  standGroup.add(makePipe([-350, LOWER_RAIL_Y, -225], [350, LOWER_RAIL_Y, -225], PIPE_R, mats.pipe));

  // Black plastic YAZAKI joints (J-4 top corners, J-12B lower corners, J-7B T-joints)
  for (const [cx, cz] of corners) {
    standGroup.add(makeBox(42, 42, 42, cx, TOP_RAIL_Y - 2, cz, mats.joint));
    standGroup.add(makeBox(42, 46, 42, cx, LOWER_RAIL_Y, cz, mats.joint));
  }
  for (const tx of [-129, 116]) {
    standGroup.add(makeBox(46, 36, 42, tx, TOP_RAIL_Y, LEG_Z, mats.joint));
    standGroup.add(makeBox(46, 36, 42, tx, TOP_RAIL_Y, -LEG_Z, mats.joint));
  }
  for (const lz of [45, -225]) {
    standGroup.add(makeBox(42, 36, 46, -LEG_X, LOWER_RAIL_Y, lz, mats.joint));
    standGroup.add(makeBox(42, 36, 46, LEG_X, LOWER_RAIL_Y, lz, mats.joint));
  }

  // Lower shelf plywood (REV 6.5: Main 700x557 front + Rear 700x107 back, seam at z = -225!)
  const shelfY = 163.5; // Z = 157.5..169.5
  standGroup.add(makeBox(700, BOARD_T, 557, 0, shelfY, 53.5, mats.plywood));
  standGroup.add(makeBox(700, BOARD_T, 107, 0, shelfY, -278.7, mats.plywood));

  // Tabletop plywood (800 x 700 x 12 mm, Z = 667.2..679.2)
  const tabletop = makeBox(STAND_W, BOARD_T, STAND_D, 0, DECK_TOP_Y - BOARD_T / 2, 0, mats.plywoodTop);
  standGroup.add(tabletop);
  const tabletopEdges = new THREE.LineSegments(
    new THREE.EdgesGeometry(tabletop.geometry),
    mats.plywoodEdge,
  );
  tabletopEdges.position.copy(tabletop.position);
  standGroup.add(tabletopEdges);

  // --- P005: Stand_04_Foot_Adjuster_M8 (4 wide Ø60 leveling feet) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_STAND_GHOST);
    for (const [cx, cz] of corners) {
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(30 * MM, 30 * MM, 12.5 * MM, 16), mat);
      pad.position.set(cx * MM, 6.25 * MM, cz * MM);
      standGroup.add(pad);
      visual.push(pad);
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(18 * MM, 18 * MM, 32 * MM, 14), mat);
      cup.position.set(cx * MM, 36 * MM, cz * MM);
      standGroup.add(cup);
      visual.push(cup);
      const hb = new THREE.Mesh(new THREE.CylinderGeometry(42 * MM, 42 * MM, 68 * MM, 10), createHitMaterial());
      hb.position.set(cx * MM, 34 * MM, cz * MM);
      standGroup.add(hb);
      hit.push(hb);
    }
    registerZone('P005', 'stand', visual, hit);
  }

  // --- P002: Stand_01_BotSeam_PipeBridge (L/C/R x3 across front/rear lower shelf seam at z = -225) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_STAND_GHOST);
    for (const px of [-220, 0, 220]) {
      const bridge = makeBox(56, 20.3, 84, px, 147, -225, mat);
      standGroup.add(bridge);
      visual.push(bridge);
      const hb = makeBox(92, 62, 120, px, 147, -225, createHitMaterial());
      standGroup.add(hb);
      hit.push(hb);
    }
    registerZone('P002', 'stand', visual, hit);
  }

  // --- P003: Stand_02_DiagClamp_Side (Left & Right 30.0° diagonal braces + 4 clamps) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_STAND_GHOST);
    for (const sx of [-LEG_X, LEG_X]) {
      // CAD Y = -294 (front, Three z=+294) low Z=207 -> CAD Y = +294 (rear, Three z=-294) high Z=563
      const brace = makePipe([sx, 207, 294], [sx, 563, -294], 14, mat, 10);
      standGroup.add(brace);
      visual.push(brace);
      const c1 = makeBox(36, 80, 108, sx, 219, 294, mat);
      const c2 = makeBox(36, 80, 108, sx, 551, -294, mat);
      standGroup.add(c1, c2);
      visual.push(c1, c2);
      const hb = makePipe([sx, 200, 300], [sx, 570, -300], 46, createHitMaterial(), 8);
      standGroup.add(hb);
      hit.push(hb);
    }
    registerZone('P003', 'stand', visual, hit);
  }

  // --- P004: Stand_03_DiagClamp_Rear (Rear 23.4° diagonal brace + 2 clamp sets) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_STAND_GHOST);
    // CAD BL Low (-341, Z=202) -> BR High (+341, Z=518) at rear z = -LEG_Z (-320)
    const b1 = makePipe([-341, 202, -LEG_Z], [341, 518, -LEG_Z], 14, mat, 10);
    standGroup.add(b1);
    visual.push(b1);
    const cl1 = makeBox(110, 75, 36, -343, 216, -LEG_Z, mat);
    const cl2 = makeBox(110, 75, 36, 343, 504, -LEG_Z, mat);
    standGroup.add(cl1, cl2);
    visual.push(cl1, cl2);
    const hb = makePipe([-350, 196, -LEG_Z], [350, 524, -LEG_Z], 54, createHitMaterial(), 8);
    standGroup.add(hb);
    hit.push(hb);
    registerZone('P004', 'stand', visual, hit);
  }

  // --- P006: Stand_05_Saddle_Double_28 (8 under tabletop + 2 under lower shelf MidX) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_STAND_GHOST);
    const topSaddles = [
      [-LEG_X, -180], [-LEG_X, 180],
      [LEG_X, -180], [LEG_X, 180],
      [-129, -140], [-129, 140],
      [116, -140], [116, 140],
    ];
    for (const [sx, sz] of topSaddles) {
      const saddle = makeBox(58, 35, 18, sx, TOP_RAIL_Y, sz, mat);
      standGroup.add(saddle);
      visual.push(saddle);
      const hb = makeBox(90, 62, 56, sx, TOP_RAIL_Y, sz, createHitMaterial());
      standGroup.add(hb);
      hit.push(hb);
    }
    for (const sx of [-180, 180]) {
      const saddle = makeBox(18, 35, 58, sx, LOWER_RAIL_Y, 45, mat);
      standGroup.add(saddle);
      visual.push(saddle);
      const hb = makeBox(56, 62, 90, sx, LOWER_RAIL_Y, 45, createHitMaterial());
      standGroup.add(hb);
      hit.push(hb);
    }
    registerZone('P006', 'stand', visual, hit);
  }

  // =========================================================================
  // 2. CREALITY HI ENCLOSURE (568 x 640 x 620 mm, FLUSH RIGHT on Stand!)
  // =========================================================================
  const encGroup = new THREE.Group();
  root.add(encGroup);

  const encMidY = ENC_BOT_Y + ENC_H / 2; // 1021 mm
  // Enclosure 12mm plywood base board (556 x 636 x 12, seated atop TPU feet y=699..711)
  encGroup.add(makeBox(556, BOARD_T, 636, ENC_CX, ENC_FLOOR_BOT + BOARD_T / 2, ENC_CZ, mats.plywood));

  // 4 vertical 2020 extrusions (L=620)
  for (const [dx, dz] of [
    [-FRAME_HALF_X, -FRAME_HALF_Z],
    [FRAME_HALF_X, -FRAME_HALF_Z],
    [-FRAME_HALF_X, FRAME_HALF_Z],
    [FRAME_HALF_X, FRAME_HALF_Z],
  ]) {
    encGroup.add(makeBox(PROFILE_S, ENC_H, PROFILE_S, ENC_CX + dx, encMidY, ENC_CZ + dz, mats.aluFrame));
  }
  // 4 bottom & 4 top 2020 rails (L520 X, L600 Y)
  for (const ry of [ENC_BOT_Y + PROFILE_S / 2, ENC_TOP_Y - PROFILE_S / 2]) {
    encGroup.add(makeBox(520, PROFILE_S, PROFILE_S, ENC_CX, ry, ENC_CZ - FRAME_HALF_Z, mats.aluFrame));
    encGroup.add(makeBox(520, PROFILE_S, PROFILE_S, ENC_CX, ry, ENC_CZ + FRAME_HALF_Z, mats.aluFrame));
    encGroup.add(makeBox(PROFILE_S, PROFILE_S, 600, ENC_CX - FRAME_HALF_X, ry, ENC_CZ, mats.aluFrame));
    encGroup.add(makeBox(PROFILE_S, PROFILE_S, 600, ENC_CX + FRAME_HALF_X, ry, ENC_CZ, mats.aluFrame));
  }
  // Top CFS / Spool crossbars (Y_top = 198 & 438 -> centered in Z)
  for (const dz of [-120, 120]) {
    encGroup.add(makeBox(520, PROFILE_S, PROFILE_S, ENC_CX, ENC_TOP_Y - PROFILE_S / 2, ENC_CZ + dz, mats.aluFrame));
  }

  // 4mm Black PP Pladan panels (Left, Right, Back, Top)
  encGroup.add(makeBox(4, 616, 636, ENC_CX - ENC_HALF_W + 2, encMidY, ENC_CZ, mats.panel));
  encGroup.add(makeBox(4, 616, 636, ENC_CX + ENC_HALF_W - 2, encMidY, ENC_CZ, mats.panel));
  encGroup.add(makeBox(556, 616, 4, ENC_CX, encMidY, ENC_CZ - ENC_HALF_D + 2, mats.panel));
  encGroup.add(makeBox(556, 4, 636, ENC_CX, ENC_ROOF_TOP - 2, ENC_CZ, mats.panel));

  // Front double doors (2mm clear PET, 276 x 616 each, 4mm center gap)
  const doorW = 276;
  const doorH = 616;
  const doorZ = ENC_CZ + ENC_HALF_D + 1; // +316
  const leftDoor = makeBox(doorW, doorH, 2.5, ENC_CX - doorW / 2 - 2, encMidY, doorZ, mats.doorPanel);
  const rightDoor = makeBox(doorW, doorH, 2.5, ENC_CX + doorW / 2 + 2, encMidY, doorZ, mats.doorPanel);
  encGroup.add(leftDoor, rightDoor);
  const doorEdgeMat = mats.aluEdge;
  for (const d of [leftDoor, rightDoor]) {
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(d.geometry), doorEdgeMat);
    e.position.copy(d.position);
    encGroup.add(e);
  }

  // =========================================================================
  // 3. CREALITY HI PRINTER SILHOUETTE (inside enclosure at ENC_CX=+116)
  // =========================================================================
  const printerGroup = new THREE.Group();
  root.add(printerGroup);
  const prBaseY = ENC_BOT_Y + 8; // 8mm printer rubber feet on plywood floor
  // Base chassis (370 x 64 x 392)
  printerGroup.add(makeBox(370, 64, 392, ENC_CX, prBaseY + 32, ENC_CZ, mats.printerBody));
  // Heated bed plate (270 x 12 x 270)
  printerGroup.add(makeBox(270, 12, 270, ENC_CX, prBaseY + 94, ENC_CZ, mats.printerBed));
  // Dual Z gantry arch (outer span 409mm: X = ENC_CX ± 187, left edge -88.5)
  printerGroup.add(makeBox(35, 405, 60, ENC_CX - 187, prBaseY + 266, ENC_CZ - 15, mats.printerBody));
  printerGroup.add(makeBox(35, 405, 60, ENC_CX + 187, prBaseY + 266, ENC_CZ - 15, mats.printerBody));
  // Top arch beam
  printerGroup.add(makeBox(409, 30, 52, ENC_CX, prBaseY + 455, ENC_CZ - 15, mats.printerAccent));
  // X-axis rail & toolhead
  printerGroup.add(makeBox(339, 34, 32, ENC_CX, prBaseY + 256, ENC_CZ - 7, mats.printerAccent));
  printerGroup.add(makeBox(64, 96, 44, ENC_CX, prBaseY + 236, ENC_CZ + 31, mats.printerBody));
  // Front-right touchscreen
  const lcd = makeBox(72, 48, 10, ENC_CX + 146, prBaseY + 36, ENC_CZ + 201, mats.cfsWindow);
  lcd.rotation.x = -0.32;
  printerGroup.add(lcd);

  // =========================================================================
  // 4. CFS DRY-BOX ON TOP-LEFT OF ENCLOSURE ROOF (exact Ref_Enc_CFS_Unit!)
  //    CAD X = -132..+247 (w=379, cx=+57.5), Y = -153..+161 (d=314, cz=-4), Z = 1336..1612 (h=276)
  // =========================================================================
  const cfsGroup = new THREE.Group();
  root.add(cfsGroup);
  const cfsCx = 57.5;
  const cfsCz = -4;
  const cfsW = 379;
  const cfsD = 314;
  const cfsH = 276;
  const cfsBaseY = ENC_ROOF_TOP + 1;
  // Lower white base + clear smoked lid
  cfsGroup.add(makeBox(cfsW, 74, cfsD, cfsCx, cfsBaseY + 37, cfsCz, mats.cfsShell));
  cfsGroup.add(makeBox(cfsW - 4, cfsH - 74, cfsD - 4, cfsCx, cfsBaseY + 74 + (cfsH - 74) / 2, cfsCz, mats.panel));
  cfsGroup.add(makeBox(64, 24, 6, cfsCx, cfsBaseY + 38, cfsCz + cfsD / 2 + 1, mats.cfsWindow));
  const spoolColors = [0x2b6cb0, 0x8a959e, 0xa0522d, 0x2f855a];
  for (let i = 0; i < 4; i++) {
    const sx = cfsCx - 118 + i * 78;
    const smat = new THREE.MeshStandardMaterial({ color: spoolColors[i], roughness: 0.45, metalness: 0.1 });
    const spool = new THREE.Mesh(new THREE.CylinderGeometry(86 * MM, 86 * MM, 56 * MM, 20), smat);
    spool.rotation.z = Math.PI / 2;
    spool.position.set(sx * MM, (cfsBaseY + 168) * MM, cfsCz * MM);
    cfsGroup.add(spool);
  }

  // =========================================================================
  // 5. PRINTABLE PART HIGHLIGHT ZONES (P001, P007-P014)
  // =========================================================================

  // --- P001: CrealityHi_Enclosure_PoopChute v002 (Drop-In Existing 200x80 Cutout!) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    const leftWallX = ENC_CX - ENC_HALF_W; // -168 mm (Panel_Left outer face)
    // Outer flange & hood (X = -188..-168, Y = 753..856, Z = -95..+125)
    const outerHood = makeBox(20, 103, 220, leftWallX - 10, ENC_BOT_Y + 93.5, SIDE_CUTOUT_Z, mat);
    // Inner chute clamp & 40-deg slide mouth (X = -164..-122, Y = 753..856, Z = -95..+125)
    const innerClamp = makeBox(42, 103, 164, leftWallX + 25, ENC_BOT_Y + 93.5, SIDE_CUTOUT_Z, mat);
    // 2-stage stackable vertical catch deflector (Z_enc = 145..349 -> y = 856..1060)
    const deflector = makeBox(28, 204, 163, leftWallX + 18, ENC_BOT_Y + 247, SIDE_CUTOUT_Z, mat);
    // 1-hand removable External Poop Bin sitting directly on Stand's 232mm left deck (y = 679..804, X = -294..-174)
    const bin = makeBox(120, 125, 212, leftWallX - 66, DECK_TOP_Y + 62.5, SIDE_CUTOUT_Z, mat);
    // Ergonomic 45-deg pull handle on left side of bin
    const handle = makeBox(8, 20, 72, leftWallX - 130, DECK_TOP_Y + 107, SIDE_CUTOUT_Z, mat);
    encGroup.add(outerHood, innerClamp, deflector, bin, handle);
    visual.push(outerHood, innerClamp, deflector, bin, handle);
    const hb = makeBox(220, 395, 240, leftWallX - 42, DECK_TOP_Y + 195, SIDE_CUTOUT_Z, createHitMaterial());
    encGroup.add(hb);
    hit.push(hb);
    registerZone('P001', 'enclosure', visual, hit);
  }

  // --- P007: Enc_01_Brackets_2020 (20 corner gussets on 2020 frame) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    for (const dx of [-FRAME_HALF_X, FRAME_HALF_X]) {
      for (const dz of [-FRAME_HALF_Z, FRAME_HALF_Z]) {
        for (const sy of [ENC_BOT_Y + 24, ENC_TOP_Y - 24]) {
          const b = makeBox(46, 46, 46, ENC_CX + dx, sy, ENC_CZ + dz, mat);
          encGroup.add(b);
          visual.push(b);
          const hb = makeBox(84, 84, 84, ENC_CX + dx, sy, ENC_CZ + dz, createHitMaterial());
          encGroup.add(hb);
          hit.push(hb);
        }
      }
    }
    registerZone('P007', 'enclosure', visual, hit);
  }

  // --- P008: Enc_02_Door_Hardware (4 lift-off V2 hinges, 2 handles, top catch) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    for (const dx of [-FRAME_HALF_X, FRAME_HALF_X]) {
      for (const hy of [ENC_BOT_Y + 108, ENC_TOP_Y - 108]) {
        const hinge = makeBox(32, 46, 22, ENC_CX + dx, hy, doorZ + 10, mat);
        encGroup.add(hinge);
        visual.push(hinge);
        const hb = makeBox(68, 86, 56, ENC_CX + dx, hy, doorZ + 12, createHitMaterial());
        encGroup.add(hb);
        hit.push(hb);
      }
    }
    for (const dx of [-26, 26]) {
      const handle = makeBox(16, 120, 30, ENC_CX + dx, encMidY, doorZ + 18, mat);
      encGroup.add(handle);
      visual.push(handle);
      const hb = makeBox(46, 146, 56, ENC_CX + dx, encMidY, doorZ + 20, createHitMaterial());
      encGroup.add(hb);
      hit.push(hb);
    }
    const catchTop = makeBox(64, 24, 22, ENC_CX, ENC_TOP_Y - 22, doorZ + 8, mat);
    encGroup.add(catchTop);
    visual.push(catchTop);
    const hbCatch = makeBox(96, 56, 52, ENC_CX, ENC_TOP_Y - 22, doorZ + 10, createHitMaterial());
    encGroup.add(hbCatch);
    hit.push(hbCatch);
    registerZone('P008', 'enclosure', visual, hit);
  }

  // --- P009: Enc_03_Door_Overlap (center vertical seal strip) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    const strip = makeBox(20, doorH - 12, 10, ENC_CX, encMidY, doorZ + 8, mat);
    encGroup.add(strip);
    visual.push(strip);
    const hb = makeBox(52, doorH, 42, ENC_CX, encMidY, doorZ + 10, createHitMaterial());
    encGroup.add(hb);
    hit.push(hb);
    registerZone('P009', 'enclosure', visual, hit);
  }

  // --- P010: Enc_04_Grommets_Guides (top CFS slot, rear power/PTFE, top & right TPU guides) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    const backZ = ENC_CZ - ENC_HALF_D - 4;
    const spots = [
      // Top roof rear CFS slot grommet (90x30)
      { w: 96, h: 18, d: 38, x: ENC_CX - 58, y: ENC_ROOF_TOP + 6, z: ENC_CZ - 215 },
      // Top TPU guide near SpoolStand
      { w: 30, h: 20, d: 30, x: ENC_CX + 195, y: ENC_ROOF_TOP + 6, z: ENC_CZ + 40 },
      // Right upper TPU guide
      { w: 20, h: 30, d: 30, x: ENC_CX + ENC_HALF_W + 6, y: ENC_BOT_Y + 518, z: ENC_CZ + 40 },
      // Rear lower D50 cable grommet
      { w: 62, h: 62, d: 24, x: ENC_CX - 160, y: ENC_BOT_Y + 75, z: backZ },
      // Rear upper 40x20 slot grommet
      { w: 50, h: 30, d: 24, x: ENC_CX + 120, y: ENC_BOT_Y + 540, z: backZ },
    ];
    for (const s of spots) {
      const m = makeBox(s.w, s.h, s.d, s.x, s.y, s.z, mat);
      encGroup.add(m);
      visual.push(m);
      const hb = makeBox(s.w + 46, s.h + 46, s.d + 46, s.x, s.y, s.z, createHitMaterial());
      encGroup.add(hb);
      hit.push(hb);
    }
    registerZone('P010', 'enclosure', visual, hit);
  }

  // --- P011: Enc_05-07_Intake_Louvers (Right lower horizontal 220x100 intake louver + shutter;
  //     Left 200x80 opening is occupied by P001 Poop Chute v002!) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    const rx = ENC_CX + ENC_HALF_W + 5; // +405
    const frame = makeBox(14, 100, 220, rx, SIDE_CUTOUT_Y, SIDE_CUTOUT_Z, mat);
    encGroup.add(frame);
    visual.push(frame);
    for (const dy of [-24, 0, 24]) {
      const slat = makeBox(18, 10, 196, rx + 3, SIDE_CUTOUT_Y + dy, SIDE_CUTOUT_Z, mat);
      slat.rotation.z = 0.25;
      encGroup.add(slat);
      visual.push(slat);
    }
    const hb = makeBox(66, 146, 250, rx, SIDE_CUTOUT_Y, SIDE_CUTOUT_Z, createHitMaterial());
    encGroup.add(hb);
    hit.push(hb);
    registerZone('P011', 'enclosure', visual, hit);
  }

  // --- P012: Enc_08-09_External_SpoolHolder (TOP-RIGHT of roof next to CFS! Ref_Enc_SpoolStand) ---
  //    CAD X = +264..+358 (cx=311, w=94), Y = -124..+132 (cz=-4, d=256), Z = 1336..1486 (h=150)
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    const spX = 311;
    const spZ = -4;
    const spBaseY = ENC_ROOF_TOP + 1;
    // A-frame base + twin uprights + center shaft
    const base = makeBox(94, 16, 240, spX, spBaseY + 8, spZ, mat);
    const legF = makeBox(24, 142, 46, spX - 30, spBaseY + 75, spZ, mat);
    const legR = makeBox(24, 142, 46, spX + 30, spBaseY + 75, spZ, mat);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(12 * MM, 12 * MM, 102 * MM, 14), mat);
    shaft.rotation.z = Math.PI / 2;
    shaft.position.set(spX * MM, (spBaseY + 136) * MM, spZ * MM);
    encGroup.add(base, legF, legR, shaft);
    visual.push(base, legF, legR, shaft);
    // Translucent external TPU spool on the top-right stand
    const ghostSpool = new THREE.Mesh(new THREE.CylinderGeometry(96 * MM, 96 * MM, 62 * MM, 22), mats.spoolGhost);
    ghostSpool.rotation.z = Math.PI / 2;
    ghostSpool.position.set(spX * MM, (spBaseY + 136) * MM, spZ * MM);
    encGroup.add(ghostSpool);
    const hb = makeBox(140, 220, 260, spX, spBaseY + 115, spZ, createHitMaterial());
    encGroup.add(hb);
    hit.push(hb);
    registerZone('P012', 'enclosure', visual, hit);
  }

  // --- P013: Enc_10_CFS_Stoppers_FootPins (4 roof CFS corner stoppers + 4 bottom TPU foot pins) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    for (const sx of [cfsCx - cfsW / 2 - 4, cfsCx + cfsW / 2 + 4]) {
      for (const sz of [cfsCz - cfsD / 2 - 4, cfsCz + cfsD / 2 + 4]) {
        const stopper = makeBox(38, 22, 38, sx, ENC_ROOF_TOP + 11, sz, mat);
        encGroup.add(stopper);
        visual.push(stopper);
        const hb = makeBox(76, 62, 76, sx, ENC_ROOF_TOP + 14, sz, createHitMaterial());
        encGroup.add(hb);
        hit.push(hb);
      }
    }
    // 4 locating pins at enclosure bottom 4 corners
    for (const [px, pz] of [[-129, 281], [361, 281], [-129, -289], [361, -289]]) {
      const pin = new THREE.Mesh(new THREE.CylinderGeometry(8 * MM, 8 * MM, 24 * MM, 10), mat);
      pin.position.set(px * MM, (ENC_FLOOR_BOT + 4) * MM, pz * MM);
      encGroup.add(pin);
      visual.push(pin);
    }
    registerZone('P013', 'enclosure', visual, hit);
  }

  // --- P014: Enc_11_Vibration_Feet_TPU (4 TPU 95A feet UNDER enclosure plywood floor, y=679..699!) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    // Exact CAD Ref_Enc_VibFoot_* coordinates: X = -129/+361, Three z = +281/-289 (33x33 corner symmetric!)
    for (const [px, pz] of [[-129, 281], [361, 281], [-129, -289], [361, -289]]) {
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(22 * MM, 22 * MM, 20 * MM, 16), mat);
      pad.position.set(px * MM, (DECK_TOP_Y + 10) * MM, pz * MM);
      encGroup.add(pad);
      visual.push(pad);
      const hb = new THREE.Mesh(new THREE.CylinderGeometry(48 * MM, 48 * MM, 46 * MM, 10), createHitMaterial());
      hb.position.set(px * MM, (DECK_TOP_Y + 12) * MM, pz * MM);
      encGroup.add(hb);
      hit.push(hb);
    }
    registerZone('P014', 'enclosure', visual, hit);
  }
}

function applyThemeToScene(scene, rig, theme) {
  const p = getThemePalette(theme);
  scene.background = new THREE.Color(p.bg);
  rig.mats.pipe.color.setHex(p.pipe);
  rig.mats.joint.color.setHex(p.joint);
  rig.mats.hardware.color.setHex(p.hardware);
  rig.mats.plywood.color.setHex(p.plywood);
  rig.mats.plywoodTop.color.setHex(p.plywood);
  rig.mats.aluFrame.color.setHex(p.aluFrame);
  rig.mats.panel.color.setHex(p.panel);
  rig.mats.doorPanel.color.setHex(p.doorPanel);
  rig.mats.printerBody.color.setHex(p.printerBody);
  rig.mats.printerBed.color.setHex(p.printerBed);
  rig.mats.printerAccent.color.setHex(p.printerAccent);
  rig.mats.cfsShell.color.setHex(p.cfsShell);
  rig.mats.cfsLid.color.setHex(p.cfsLid);
  rig.mats.cfsWindow.color.setHex(p.cfsWindow);
  rig.mats.spoolGhost.color.setHex(p.spoolGhost);
  rig.mats.tpuReel.color.setHex(p.tpuReel);
  rig.mats.ledHousing.color.setHex(p.ledHousing);
  rig.mats.floorDisc.color.setHex(p.floorDisc);
  rig.mats.jointEdge.color.setHex(p.jointEdge);
  rig.mats.aluEdge.color.setHex(p.aluEdge);
  rig.mats.plywoodEdge.color.setHex(p.plywoodEdge);
  rig.mats.panelEdge.color.setHex(p.panelEdge);
  if (rig.grid) {
    const newGrid = new THREE.GridHelper(22, 22, p.gridMain, p.gridSub);
    newGrid.position.y = -0.01;
    rig.root.remove(rig.grid);
    rig.grid.geometry.dispose();
    (Array.isArray(rig.grid.material) ? rig.grid.material : [rig.grid.material]).forEach((m) => m.dispose());
    rig.root.add(newGrid);
    rig.grid = newGrid;
  }
}

function SvgFallback({ activeEntry, registry, onSelect }) {
  const isSelected = (k) => activeEntry?.specKey === k;
  const fillFor = (k, fallback) => registry.bySpecKey.get(k)?.filament?.rawHex || fallback;
  return (
    <div className="aloc-fallback" role="img" aria-label="Creality Hi エンクロージャーとデスクの模式図">
      <svg viewBox="0 0 360 320" className="aloc-fallback-svg">
        {/* Stand 800x679 */}
        <rect x="80" y="184" width="200" height="104" fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="3" />
        <line x1="80" y1="262" x2="280" y2="262" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2" />
        <line x1="80" y1="262" x2="280" y2="190" stroke={fillFor('P004', '#e68a2e')} strokeOpacity={isSelected('P004') ? 1 : 0.45} strokeWidth={isSelected('P004') ? 3.5 : 2.5} strokeDasharray="6 4" onClick={() => { const e = registry.bySpecKey.get('P004'); if (e && !e.ghostOnly) onSelect?.(e.pid); }} />
        {/* Enclosure FLUSH RIGHT on Stand (leaving 232mm left deck!) */}
        <rect x="138" y="72" width="142" height="108" fill="currentColor" fillOpacity="0.06" stroke="#36ba80" strokeOpacity="0.7" strokeWidth="2.5" />
        {/* CFS top-left + Spool top-right */}
        <rect x="148" y="34" width="90" height="36" rx="4" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeOpacity="0.45" strokeWidth="2" />
        <rect x="246" y="46" width="26" height="24" rx="3" fill={fillFor('P012', '#36ba80')} fillOpacity={isSelected('P012') ? 0.95 : 0.65} stroke={isSelected('P012') ? '#FF7A00' : 'currentColor'} strokeOpacity={isSelected('P012') ? 1 : 0.35} strokeWidth={isSelected('P012') ? 2.5 : 1} onClick={() => { const e = registry.bySpecKey.get('P012'); if (e && !e.ghostOnly) onSelect?.(e.pid); }} />
        {/* Poop Chute P001 v002 + External Bin on Left Deck */}
        <rect x="106" y="148" width="32" height="34" rx="3" fill={fillFor('P001', '#36ba80')} fillOpacity={isSelected('P001') ? 0.95 : 0.7} stroke={isSelected('P001') ? '#FF7A00' : 'currentColor'} strokeOpacity={isSelected('P001') ? 1 : 0.35} strokeWidth={isSelected('P001') ? 2.5 : 1} onClick={() => { const e = registry.bySpecKey.get('P001'); if (e && !e.ghostOnly) onSelect?.(e.pid); }} />
        {/* Printer inside */}
        <rect x="174" y="138" width="68" height="36" rx="3" fill="currentColor" fillOpacity="0.22" />
        <text x="180" y="308" textAnchor="middle" fill="currentColor" fillOpacity="0.65" fontSize="11">WebGL を利用できない環境のため模式図で表示中</text>
      </svg>
    </div>
  );
}

export default function AssemblyLocator({
  projects = [],
  filamentOverrides = null,
  selectedId = null,
  hoveredId = null,
  hiddenIds = null,
  pinnedJigIds = null,
  onSelect,
  onHover,
  onTogglePart,
  onToggleGroup,
  onShowAll,
  theme = 'dark',
}) {
  const hostRef = useRef(null);
  const sceneRef = useRef(null);
  const rigRef = useRef(null);
  const cameraRef = useRef(null);
  const controlsRef = useRef(null);
  const camAnimRef = useRef(null);
  const calloutRef = useRef(null);
  const stateRef = useRef({ selectedKey: null, hoveredKey: null, hiddenKeys: new Set(), pinnedJigKeys: new Set(), theme });
  const registryRef = useRef(null);
  const partColorMapRef = useRef(new Map());
  const callbacksRef = useRef({ onSelect, onHover });

  const [webglFailed, setWebglFailed] = useState(false);
  const [modelLoading, setModelLoading] = useState(true);
  const [trayOpen, setTrayOpen] = useState(false);
  const [calloutPos, setCalloutPos] = useState(null);
  const [wsCadState, setWsCadState] = useState(() => ({ appAvailable: false, files: new Set() }));
  const [scOpening, setScOpening] = useState(false);
  const [scNotice, setScNotice] = useState(null);
  const scNoticeTimerRef = useRef(0);

  const showScNotice = useCallback((next) => {
    if (scNoticeTimerRef.current) {
      window.clearTimeout(scNoticeTimerRef.current);
      scNoticeTimerRef.current = 0;
    }
    setScNotice(next);
    if (next) {
      scNoticeTimerRef.current = window.setTimeout(() => {
        scNoticeTimerRef.current = 0;
        setScNotice(null);
      }, 4200);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    requestJson('/api/solidcraft/workspace-files')
      .then((data) => {
        if (!alive) return;
        const names = new Set(
          (Array.isArray(data?.files) ? data.files : [])
            .map((f) => String(f?.name || '').trim())
            .filter(Boolean),
        );
        setWsCadState({ appAvailable: Boolean(data?.app_available), files: names });
      })
      .catch(() => {
        if (!alive) return;
        setWsCadState({ appAvailable: false, files: new Set() });
      });
    return () => {
      alive = false;
      if (scNoticeTimerRef.current) {
        window.clearTimeout(scNoticeTimerRef.current);
        scNoticeTimerRef.current = 0;
      }
    };
  }, []);

  callbacksRef.current = { onSelect, onHover };

  const registry = useMemo(
    () => buildPartRegistry(projects, filamentOverrides),
    [projects, filamentOverrides],
  );
  registryRef.current = registry;

  const partColorMap = useMemo(() => {
    const map = new Map();
    registry.bySpecKey.forEach((entry, specKey) => {
      if (entry.filament) {
        map.set(specKey, entry.filament);
      }
    });
    return map;
  }, [registry]);
  partColorMapRef.current = partColorMap;

  const resolveKey = useCallback((idOrKey) => {
    if (!idOrKey) return null;
    const byPid = registry.byProjectId.get(idOrKey);
    if (byPid) return byPid.specKey;
    const upper = String(idOrKey).toUpperCase();
    if (PART_SPECS[upper]) return upper;
    return null;
  }, [registry]);

  const hiddenKeys = useMemo(() => {
    const out = new Set();
    if (hiddenIds) {
      for (const id of hiddenIds) {
        const k = resolveKey(id);
        if (k) out.add(k);
      }
    }
    return out;
  }, [hiddenIds, resolveKey]);

  const pinnedJigKeys = useMemo(() => {
    const out = new Set();
    if (pinnedJigIds) {
      for (const id of pinnedJigIds) {
        const k = resolveKey(id);
        if (k) out.add(k);
      }
    }
    return out;
  }, [pinnedJigIds, resolveKey]);

  const selectedKey = resolveKey(selectedId);
  const hoveredKey = resolveKey(hoveredId);
  const activeKey = hoveredKey || selectedKey;
  const activeEntry = activeKey ? registry.bySpecKey.get(activeKey) : null;

  stateRef.current = { selectedKey, hoveredKey, hiddenKeys, pinnedJigKeys, theme };

  const animateCameraTo = useCallback((posArr, targetArr) => {
    if (!cameraRef.current || !controlsRef.current) return;
    const aspect = cameraRef.current.aspect || 1;
    const aspectScale = aspect < 1.25 ? Math.min(1.62, 1.25 / Math.max(aspect, 0.55)) : 1.0;
    const toTarget = new THREE.Vector3(targetArr[0], targetArr[1], targetArr[2]);
    const offset = new THREE.Vector3(posArr[0], posArr[1], posArr[2]).sub(toTarget).multiplyScalar(aspectScale);
    const toPos = toTarget.clone().add(offset);
    const reduced = typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      camAnimRef.current = null;
      cameraRef.current.position.copy(toPos);
      controlsRef.current.target.copy(toTarget);
      controlsRef.current.update();
      return;
    }
    camAnimRef.current = {
      fromPos: cameraRef.current.position.clone(),
      toPos,
      fromTarget: controlsRef.current.target.clone(),
      toTarget,
      start: performance.now(),
      duration: 520,
    };
  }, []);

  const resetView = useCallback(() => {
    lastFocusedRef.current = null;
    animateCameraTo(QUICK_VIEWS[0].pos, QUICK_VIEWS[0].target);
  }, [animateCameraTo]);

  const lastFocusedRef = useRef(null);
  useEffect(() => {
    if (!selectedKey || selectedKey === lastFocusedRef.current) return;
    lastFocusedRef.current = selectedKey;
    const spec = PART_SPECS[selectedKey];
    if (spec?.focus) {
      animateCameraTo(spec.focus.pos, spec.focus.target);
    }
  }, [selectedKey, animateCameraTo]);

  useEffect(() => {
    if (sceneRef.current && rigRef.current) {
      applyThemeToScene(sceneRef.current, rigRef.current, theme);
    }
  }, [theme]);

  useEffect(() => {
    if (rigRef.current) {
      applyPartColorsToRig(rigRef.current, partColorMap, theme);
    }
  }, [partColorMap, theme]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return undefined;

    let renderer;
    let scene;
    let camera;
    let controls;
    let rig;
    let frame = 0;
    let disposed = false;

    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      renderer.domElement.className = 'aloc-canvas';
      renderer.domElement.setAttribute('aria-label', 'Creality Hi エンクロージャー＋スタンド 3D 部位ロケーター');
      renderer.domElement.setAttribute('role', 'img');
      renderer.domElement.tabIndex = 0;
      el.appendChild(renderer.domElement);

      scene = new THREE.Scene();
      const palette = getThemePalette(stateRef.current.theme);
      scene.background = new THREE.Color(palette.bg);

      camera = new THREE.PerspectiveCamera(34, 1, 0.03, 180);
      camera.position.set(...QUICK_VIEWS[0].pos);

      controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.enablePan = true;
      controls.screenSpacePanning = true;
      controls.mouseButtons = {
        LEFT: THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.PAN,
        RIGHT: THREE.MOUSE.PAN,
      };
      controls.minDistance = 0.8;
      controls.maxDistance = 58;
      controls.minPolarAngle = 0;
      controls.maxPolarAngle = Math.PI;
      controls.minAzimuthAngle = -Infinity;
      controls.maxAzimuthAngle = Infinity;
      controls.target.set(...QUICK_VIEWS[0].target);
      controls.update();

      const stopTween = () => { camAnimRef.current = null; };
      controls.addEventListener('start', stopTween);

      const hemi = new THREE.HemisphereLight(0xf6f9fc, 0x45525d, 1.15);
      scene.add(hemi);
      const key = new THREE.DirectionalLight(0xffffff, 1.8);
      key.position.set(14, 22, 16);
      scene.add(key);
      const fill = new THREE.DirectionalLight(0xd4e6f5, 0.88);
      fill.position.set(-16, 12, -10);
      scene.add(fill);
      const rim = new THREE.DirectionalLight(0xffe4c4, 0.55);
      rim.position.set(-8, 16, 18);
      scene.add(rim);
      const under = new THREE.DirectionalLight(0xc8dae6, 0.65);
      under.position.set(6, -12, 10);
      scene.add(under);

      rig = buildAssemblyBaseRig(scene, palette);
      sceneRef.current = scene;
      rigRef.current = rig;
      cameraRef.current = camera;
      controlsRef.current = controls;

      setModelLoading(true);
      const loader = new GLTFLoader();
      loader.load(
        DETAILED_ASSEMBLY_GLB_URL,
        (gltf) => {
          if (disposed) {
            disposeObjectTree(gltf.scene);
            return;
          }
          attachDetailedGlbToRig(rig, gltf.scene);
          applyPartColorsToRig(rig, partColorMapRef.current, stateRef.current.theme);
          setModelLoading(false);
        },
        undefined,
        () => {
          if (disposed) return;
          buildProceduralFallbackIntoRig(rig);
          applyPartColorsToRig(rig, partColorMapRef.current, stateRef.current.theme);
          setModelLoading(false);
        },
      );

      let initialFramed = false;
      const resize = () => {
        if (disposed || !el) return;
        const w = Math.max(el.clientWidth, 1);
        const h = Math.max(el.clientHeight, 1);
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        if (!initialFramed && !stateRef.current.selectedKey && w > 20) {
          initialFramed = true;
          const aspectScale = camera.aspect < 1.25 ? Math.min(1.62, 1.25 / Math.max(camera.aspect, 0.55)) : 1.0;
          const tgt = new THREE.Vector3(...QUICK_VIEWS[0].target);
          const off = new THREE.Vector3(...QUICK_VIEWS[0].pos).sub(tgt).multiplyScalar(aspectScale);
          camera.position.copy(tgt).add(off);
          controls.target.copy(tgt);
          controls.update();
        }
        renderer.render(scene, camera);
      };
      const observer = new ResizeObserver(resize);
      observer.observe(el);
      resize();

      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let downPos = { x: 0, y: 0 };
      let currentHitKey = null;

      const pickAtEvent = (ev) => {
        const rect = renderer.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObjects(rig.pickTargets, false);
        for (const h of hits) {
          if (!h.object?.visible) continue;
          const k = h.object?.userData?.specKey;
          if (k && !stateRef.current.hiddenKeys.has(k)) return k;
        }
        return null;
      };

      const onPointerDown = (ev) => {
        downPos = { x: ev.clientX, y: ev.clientY };
      };

      const onPointerMove = (ev) => {
        const keyHit = pickAtEvent(ev);
        if (keyHit !== currentHitKey) {
          currentHitKey = keyHit;
          renderer.domElement.style.cursor = keyHit ? 'pointer' : 'grab';
          const entry = keyHit ? registryRef.current?.bySpecKey.get(keyHit) : null;
          callbacksRef.current.onHover?.(entry && !entry.ghostOnly ? entry.pid : null);
        }
      };

      const onPointerLeave = () => {
        if (currentHitKey !== null) {
          currentHitKey = null;
          renderer.domElement.style.cursor = 'grab';
          callbacksRef.current.onHover?.(null);
        }
      };

      const onPointerUp = (ev) => {
        if (ev.button !== 0) return;
        const dist = Math.hypot(ev.clientX - downPos.x, ev.clientY - downPos.y);
        if (dist > 6) return;
        const keyHit = pickAtEvent(ev);
        if (!keyHit) return;
        const entry = registryRef.current?.bySpecKey.get(keyHit);
        if (entry && !entry.ghostOnly) {
          callbacksRef.current.onSelect?.(entry.pid);
        }
      };

      renderer.domElement.addEventListener('pointerdown', onPointerDown);
      renderer.domElement.addEventListener('pointermove', onPointerMove);
      renderer.domElement.addEventListener('pointerleave', onPointerLeave);
      renderer.domElement.addEventListener('pointerup', onPointerUp);

      const reducedMotion = typeof window !== 'undefined'
        && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const projVec = new THREE.Vector3();
      let lastCalloutHash = '';

      const tick = (now) => {
        if (disposed) return;

        const anim = camAnimRef.current;
        if (anim) {
          const t = Math.min(1, (now - anim.start) / anim.duration);
          const ease = 1 - Math.pow(1 - t, 3);
          camera.position.lerpVectors(anim.fromPos, anim.toPos, ease);
          controls.target.lerpVectors(anim.fromTarget, anim.toTarget, ease);
          if (t >= 1) camAnimRef.current = null;
        }

        controls.update();

        const { selectedKey: selK, hoveredKey: hovK, hiddenKeys: hidK, pinnedJigKeys: pinJ, theme: curTheme } = stateRef.current;
        const isDark = curTheme !== 'light';
        const pulse01 = reducedMotion ? 0.5 : (Math.sin(now * 0.0052) + 1) * 0.5;

        const encZoneKeys = [];
        const standZoneKeys = [];
        rig.zones.forEach((z, k) => {
          if (z.groupType === 'stand') standZoneKeys.push(k);
          else if (z.groupType === 'enclosure') encZoneKeys.push(k);
        });
        const allEncHidden = encZoneKeys.length > 0 && encZoneKeys.every((k) => hidK.has(k));
        const allStandHidden = standZoneKeys.length > 0 && standZoneKeys.every((k) => hidK.has(k));
        const toolWallHidden = hidK.has('P022');

        for (const entry of rig.envMeshes) {
          const vis = entry.owner === 'enclosure'
            ? !allEncHidden
            : entry.owner === 'stand'
              ? !allStandHidden
              : !allStandHidden && !toolWallHidden;
          entry.mesh.visible = vis;
          if (entry.edgeLine) entry.edgeLine.visible = vis;
        }

        rig.zones.forEach((zone, key) => {
          const isVis = !hidK.has(key);
          for (const vm of zone.visualMeshes) vm.visible = isVis;
          for (const el of zone.edgeLines) el.visible = isVis;
          if (!isVis) return;

          const isSel = key === selK;
          const isHov = key === hovK;
          const dimmed = Boolean(selK && !isSel && !isHov && !hidK.has(selK));
          const wantTransparent = rig.isDetailed ? dimmed : !isSel && !isHov;

          for (const vm of zone.visualMeshes) {
            const mat = vm?.material;
            if (!mat) continue;
            if (mat.transparent !== wantTransparent) {
              mat.transparent = wantTransparent;
              mat.depthWrite = !wantTransparent;
              mat.needsUpdate = true;
            }
            mat.color.copy(zone.baseColor);

            if (isSel) {
              if (zone.isVeryDark) {
                mat.emissive.setHex(0x2d3238);
                mat.emissiveIntensity = (isDark ? 0.16 : 0.10) + pulse01 * 0.18;
              } else if (zone.isVeryLight) {
                mat.emissive.copy(zone.baseColor);
                mat.emissiveIntensity = 0.05 + pulse01 * 0.06;
              } else {
                mat.emissive.copy(zone.baseColor);
                mat.emissiveIntensity = (isDark ? 0.08 : 0.05) + pulse01 * 0.10;
              }
              mat.opacity = rig.isDetailed ? 1.0 : 0.96;
            } else if (isHov) {
              if (zone.isVeryDark) {
                mat.emissive.setHex(0x2d353c);
                mat.emissiveIntensity = isDark ? 0.24 : 0.16;
              } else {
                mat.emissive.copy(zone.baseColor);
                mat.emissiveIntensity = isDark ? 0.12 : 0.08;
              }
              mat.opacity = rig.isDetailed ? 1.0 : 0.92;
            } else if (dimmed) {
              if (zone.hasFilamentColor) {
                mat.emissive.setHex(zone.isVeryDark && isDark ? 0x101318 : 0x000000);
                mat.emissiveIntensity = zone.isVeryDark && isDark ? 0.14 : 0.0;
              } else {
                mat.emissive.copy(zone.baseColor);
                mat.emissiveIntensity = 0.02;
              }
              mat.opacity = 0.24;
            } else {
              if (zone.hasFilamentColor) {
                mat.emissive.setHex(zone.isVeryDark && isDark ? 0x101318 : 0x000000);
                mat.emissiveIntensity = zone.isVeryDark && isDark ? 0.35 : 0.0;
              } else {
                mat.emissive.copy(zone.baseColor);
                mat.emissiveIntensity = rig.isDetailed ? (isDark ? 0.07 : 0.04) : (isDark ? 0.14 : 0.08);
              }
              mat.opacity = rig.isDetailed ? 1.0 : 0.62;
            }
          }

          for (const el of zone.edgeLines) {
            if (!el?.material) continue;
            if (isSel) {
              el.material.color.setHex(zone.selEdgeHex);
              el.material.opacity = 0.88 + pulse01 * 0.12;
            } else if (isHov) {
              el.material.color.setHex(COLOR_HIGHLIGHT_HOVER);
              el.material.opacity = 0.90;
            } else if (dimmed) {
              el.material.color.setHex(zone.idleEdgeHex);
              el.material.opacity = 0.10;
            } else {
              el.material.color.setHex(zone.idleEdgeHex);
              el.material.opacity = zone.idleEdgeOpacity;
            }
          }
        });

        rig.jigOverlays.forEach((grp, key) => {
          grp.visible = pinJ.has(key) || key === selK || key === hovK;
        });

        renderer.render(scene, camera);

        const activeK = hovK || selK;
        const activeIsHidden = activeK && hidK.has(activeK);
        if (activeK && !activeIsHidden && PART_SPECS[activeK]?.callout && el.clientWidth > 0 && el.clientHeight > 0) {
          const c = PART_SPECS[activeK].callout;
          projVec.set(c[0], c[1], c[2]).project(camera);
          const visible = projVec.z >= -1 && projVec.z <= 1;
          const x = Math.round(((projVec.x + 1) * 0.5) * el.clientWidth);
          const y = Math.round(((-projVec.y + 1) * 0.5) * el.clientHeight);
          const rawCalloutW = calloutRef.current?.offsetWidth || 0;
          const padX = 8;
          const maxHalf = Math.max(0, el.clientWidth * 0.5 - padX);
          const halfW = rawCalloutW > 0
            ? Math.min(maxHalf, rawCalloutW * 0.5 + padX)
            : Math.min(maxHalf, 82);
          const clampedX = Math.round(
            halfW >= maxHalf ? el.clientWidth * 0.5 : Math.max(halfW, Math.min(el.clientWidth - halfW, x)),
          );
          const clampedY = Math.max(54, Math.min(el.clientHeight - 44, y));
          const hash = `${activeK}:${visible ? 1 : 0}:${clampedX}:${clampedY}:${Math.round(rawCalloutW)}`;
          if (hash !== lastCalloutHash) {
            lastCalloutHash = hash;
            setCalloutPos(visible ? { x: clampedX, y: clampedY, key: activeK } : null);
          }
        } else if (lastCalloutHash !== '') {
          lastCalloutHash = '';
          setCalloutPos(null);
        }

        frame = requestAnimationFrame(tick);
      };

      frame = requestAnimationFrame(tick);

      return () => {
        disposed = true;
        cancelAnimationFrame(frame);
        observer.disconnect();
        controls.removeEventListener('start', stopTween);
        renderer.domElement.removeEventListener('pointerdown', onPointerDown);
        renderer.domElement.removeEventListener('pointermove', onPointerMove);
        renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
        renderer.domElement.removeEventListener('pointerup', onPointerUp);
        controls.dispose();
        disposeObjectTree(scene);
        renderer.dispose();
        renderer.domElement.remove();
        sceneRef.current = null;
        rigRef.current = null;
        cameraRef.current = null;
        controlsRef.current = null;
      };
    } catch {
      setWebglFailed(true);
      renderer?.dispose();
      return undefined;
    }
  }, []);

  const activeCadFile = activeEntry?.spec?.cadFile || DEFAULT_CAD_FILE;
  const activeCadOpenable = wsCadState.appAvailable && wsCadState.files.has(activeCadFile);
  const handleOpenActiveCad = useCallback(async () => {
    if (!activeCadFile || !activeCadOpenable || scOpening) return;
    setScOpening(true);
    showScNotice(null);
    try {
      const session = await requestJson('/api/prepared/session');
      const res = await requestJson('/api/solidcraft/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-PrintLab-CSRF': session.csrf_token },
        body: JSON.stringify({ workspace_file: activeCadFile, enable_control: true }),
      });
      showScNotice({
        type: 'ok',
        text: `SolidCraft で開きました: ${res?.name || activeCadFile}`,
      });
    } catch (e) {
      showScNotice({
        type: 'err',
        text: e?.message || 'SolidCraft の起動に失敗しました',
      });
    } finally {
      setScOpening(false);
    }
  }, [activeCadFile, activeCadOpenable, scOpening, showScNotice]);
  const activeGroup = activeEntry?.group || null;
  const jigEntries = useMemo(
    () => JIG_IDS.map((id) => registry.bySpecKey.get(id)).filter(Boolean),
    [registry],
  );

  const encGroupState = useMemo(() => {
    const keys = Object.keys(PART_SPECS).filter((k) => PART_SPECS[k].group === 'enclosure');
    const vis = keys.filter((k) => !hiddenKeys.has(k)).length;
    return vis === keys.length ? 'all' : vis === 0 ? 'none' : 'some';
  }, [hiddenKeys]);

  const standGroupState = useMemo(() => {
    const keys = Object.keys(PART_SPECS).filter((k) => PART_SPECS[k].group === 'stand');
    const vis = keys.filter((k) => !hiddenKeys.has(k)).length;
    return vis === keys.length ? 'all' : vis === 0 ? 'none' : 'some';
  }, [hiddenKeys]);

  const jigGroupState = useMemo(() => {
    const vis = JIG_IDS.filter((k) => pinnedJigKeys.has(k)).length;
    return vis === JIG_IDS.length ? 'all' : vis === 0 ? 'none' : 'some';
  }, [pinnedJigKeys]);

  const hasAnyVisOverride = hiddenKeys.size > 0 || pinnedJigKeys.size > 0;

  return (
    <section
      className={`aloc-root aloc-theme-${theme === 'light' ? 'light' : 'dark'}`}
      aria-label="Creality Hi エンクロージャー＋デスク 3D 部位ロケーター"
    >
      <header className="aloc-header">
        <div className="aloc-title-group">
          <span className="aloc-eyebrow">
            <Crosshair size={13} />
            3D ASSEMBLY LOCATOR
          </span>
          <h3>① CrealityHiエンクロージャー＋デスク</h3>
        </div>
        <div className="aloc-quick-views" role="group" aria-label="視点切替">
          {QUICK_VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              className="aloc-view-btn"
              onClick={() => animateCameraTo(v.pos, v.target)}
            >
              {v.label}
            </button>
          ))}
          <button
            type="button"
            className="aloc-icon-btn"
            onClick={resetView}
            title="視点をリセット"
            aria-label="視点をリセット"
          >
            <RotateCcw size={14} />
          </button>
        </div>
      </header>

      <div className="aloc-viewport">
        {webglFailed ? (
          <SvgFallback activeEntry={activeEntry} registry={registry} onSelect={onSelect} />
        ) : (
          <div ref={hostRef} className="aloc-canvas-host" />
        )}

        {!webglFailed && modelLoading && (
          <div className="aloc-loading-pill" role="status" aria-live="polite">
            <LoaderCircle className="aloc-spin" size={13} />
            <span>詳細 CAD モデル読込中...</span>
          </div>
        )}

        {activeCadOpenable ? (
          <button
            type="button"
            className="aloc-cad-badge is-clickable"
            disabled={scOpening}
            onClick={handleOpenActiveCad}
            title={`SolidCraft で開く: ${activeCadFile}`}
            aria-label={`SolidCraft で ${activeCadFile} を開く`}
          >
            {scOpening ? <LoaderCircle className="aloc-spin" size={13} /> : <FileCode2 size={13} />}
            <span>{activeCadFile}</span>
            <ExternalLink size={11} className="aloc-cad-ext" aria-hidden="true" />
          </button>
        ) : (
          <div className="aloc-cad-badge" title="対応 SolidCraft ファイル">
            <FileCode2 size={13} />
            <span>{activeCadFile}</span>
          </div>
        )}

        {scNotice && (
          <div
            className={`aloc-cad-toast is-${scNotice.type}`}
            role={scNotice.type === 'err' ? 'alert' : 'status'}
            aria-live="polite"
          >
            {scNotice.text}
          </div>
        )}

        <div className="aloc-legend" role="group" aria-label="グループ別 表示/非表示">
          <button
            type="button"
            className={`aloc-legend-btn state-${encGroupState}`}
            aria-pressed={encGroupState !== 'none'}
            title="a. エンクロージャー本体を一括表示/非表示"
            onClick={() => onToggleGroup?.('enclosure')}
          >
            <i className="is-enc" />
            <span>a. 本体</span>
            {encGroupState === 'none' ? <EyeOff size={10} /> : <Eye size={10} />}
          </button>
          <button
            type="button"
            className={`aloc-legend-btn state-${standGroupState}`}
            aria-pressed={standGroupState !== 'none'}
            title="b. デスク・ツールウォールを一括表示/非表示"
            onClick={() => onToggleGroup?.('stand')}
          >
            <i className="is-stand" />
            <span>b. デスク</span>
            {standGroupState === 'none' ? <EyeOff size={10} /> : <Eye size={10} />}
          </button>
          <button
            type="button"
            className={`aloc-legend-btn state-${jigGroupState}`}
            aria-pressed={jigGroupState !== 'none'}
            title="c. 治具・カットガイドを一括投影表示/非表示"
            onClick={() => onToggleGroup?.('jig')}
          >
            <i className="is-jig" />
            <span>c. 治具</span>
            {jigGroupState === 'none' ? <EyeOff size={10} /> : <Eye size={10} />}
          </button>
          {hasAnyVisOverride && (
            <button
              type="button"
              className="aloc-legend-reset"
              title="表示状態をリセット（a・b 全表示 / c 投影解除）"
              onClick={() => onShowAll?.()}
            >
              全表示
            </button>
          )}
        </div>

        {calloutPos && activeEntry && calloutPos.key === activeKey && (
          <div
            ref={calloutRef}
            className={`aloc-callout is-${activeKey === selectedKey ? 'selected' : 'hovered'} group-${activeGroup}`}
            style={{ left: `${calloutPos.x}px`, top: `${calloutPos.y}px` }}
          >
            <span className="aloc-callout-code">{activeEntry.code}</span>
            <span className="aloc-callout-id">{activeEntry.pid}</span>
            {activeEntry.filament && (
              <span className="aloc-callout-fil" title={activeEntry.filament.name || undefined}>
                {activeEntry.filament.rawHex && (
                  <i
                    className="aloc-swatch"
                    style={{ backgroundColor: activeEntry.filament.rawHex }}
                    aria-hidden="true"
                  />
                )}
                <span>
                  {[activeEntry.filament.type, activeEntry.filament.rawHex].filter(Boolean).join(' ')}
                </span>
              </span>
            )}
            <span className="aloc-callout-name">{activeEntry.spec.shortLabel}</span>
          </div>
        )}

        {!webglFailed && (
          <div className="aloc-controls-hint" aria-hidden="true">
            <Move size={11} /> ドラッグ回転 · ホイール拡大 · 中ボタン移動 · クリック選択
          </div>
        )}
      </div>

      <aside className={`aloc-jig-tray ${trayOpen ? 'is-open' : 'is-collapsed'}`} aria-label="治具・カットガイド一覧">
        <button
          type="button"
          className="aloc-jig-toggle"
          onClick={() => setTrayOpen((v) => !v)}
          aria-expanded={trayOpen}
        >
          <Wrench size={13} />
          <span>c. 治具・ガイド ({jigEntries.length})</span>
          <small className="aloc-jig-toggle-hint">
            {trayOpen ? '閉じる' : 'クリックで表示・投影プレビュー'}
          </small>
          {trayOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
        {trayOpen && (
          <div className="aloc-jig-list">
            {jigEntries.map((entry) => {
              const isSel = entry.specKey === selectedKey;
              const isHov = entry.specKey === hoveredKey;
              const isPinned = pinnedJigKeys.has(entry.specKey);
              return (
                <div
                  key={entry.specKey}
                  className={`aloc-jig-card-wrap ${isSel ? 'is-selected' : ''} ${isHov ? 'is-hovered' : ''} ${isPinned ? 'is-pinned' : ''}`}
                >
                  <button
                    type="button"
                    className="aloc-jig-card"
                    disabled={entry.ghostOnly}
                    onMouseEnter={() => !entry.ghostOnly && onHover?.(entry.pid)}
                    onMouseLeave={() => !entry.ghostOnly && onHover?.(null)}
                    onFocus={() => !entry.ghostOnly && onHover?.(entry.pid)}
                    onBlur={() => !entry.ghostOnly && onHover?.(null)}
                    onClick={() => !entry.ghostOnly && onSelect?.(entry.pid)}
                    title={entry.spec.location}
                  >
                    <span className="aloc-jig-code">{entry.code}</span>
                    <span className="aloc-jig-meta">
                      <strong>{entry.pid}</strong>
                      <small>{entry.spec.shortLabel}</small>
                    </span>
                  </button>
                  {!entry.ghostOnly && (
                    <button
                      type="button"
                      className={`aloc-jig-eye${isPinned ? ' is-on' : ''}`}
                      aria-pressed={isPinned}
                      aria-label={isPinned ? `${entry.pid} 投影を非表示` : `${entry.pid} 投影を表示`}
                      title={isPinned ? '投影を非表示' : '3D に固定投影'}
                      onClick={() => onTogglePart?.(entry.pid, 'jig')}
                    >
                      {isPinned ? <Eye size={12} /> : <EyeOff size={12} />}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </aside>

      <footer className="aloc-hud">
        {activeEntry ? (
          <div className="aloc-hud-active">
            <div className="aloc-hud-badges">
              <span className={`aloc-hud-code group-${activeGroup}`}>{activeEntry.code}</span>
              <span className="aloc-hud-pid">{activeEntry.pid}</span>
              {activeEntry.filament && (
                <span className="aloc-hud-fil" title={activeEntry.filament.name || undefined}>
                  {activeEntry.filament.rawHex && (
                    <i
                      className="aloc-swatch"
                      style={{ backgroundColor: activeEntry.filament.rawHex }}
                      aria-hidden="true"
                    />
                  )}
                  <span>
                    {[activeEntry.filament.type, activeEntry.filament.rawHex].filter(Boolean).join(' ')}
                  </span>
                </span>
              )}
              {selectedKey === activeKey && <span className="aloc-hud-state is-sel">選択中</span>}
              {hoveredKey === activeKey && selectedKey !== activeKey && (
                <span className="aloc-hud-state is-hov">ホバー中</span>
              )}
            </div>
            <strong className="aloc-hud-title">{activeEntry.spec.shortLabel}</strong>
            <p className="aloc-hud-location">
              <span>設置位置:</span> {activeEntry.spec.location}
            </p>
          </div>
        ) : (
          <div className="aloc-hud-idle">
            <Box size={15} />
            <div>
              <strong>左のツリーまたは 3D モデル上のパーツを選択してください</strong>
              <p>スタンド 800×700×679 mm（REV 6.5）＋ ツールウォール H1500（P022 v009・軽量版）／ 囲い 568×636×620 mm ＋ CFS・Poop v007（薄肉1.2mm）・Rev 2.1 電源Ø50</p>
            </div>
          </div>
        )}
      </footer>
    </section>
  );
}
