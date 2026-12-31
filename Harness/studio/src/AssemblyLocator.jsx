import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  Box,
  ChevronDown,
  ChevronUp,
  Crosshair,
  FileCode2,
  Move,
  RotateCcw,
  Wrench,
} from 'lucide-react';
import './assembly-locator.css';

// Scale: 1 Three.js unit = 100 mm (so 800 mm stand = 8.0 units)
const MM = 0.01;

// Real-world reference dimensions (mm) from SolidCraft assemblies
const STAND_W = 800;
const STAND_D = 700;
const STAND_H = 700;
const PIPE_R = 14; // Ø28 mm Erector pipe
const LEG_X = 386; // outer face = ±400
const LEG_Z = 336; // outer face = ±350
const LOWER_RAIL_Y = 140;
const TOP_RAIL_Y = 666;
const BOARD_T = 18;
const DECK_TOP_Y = STAND_H; // 700 mm

const ENC_W = 600;
const ENC_D = 550;
const ENC_H = 650;
const ENC_HALF_W = ENC_W / 2; // 300
const ENC_HALF_D = ENC_D / 2; // 275
const ENC_BOT_Y = DECK_TOP_Y; // 700 mm
const ENC_TOP_Y = ENC_BOT_Y + ENC_H; // 1350 mm
const PROFILE_S = 20; // 2020 extrusion
const FRAME_X = ENC_HALF_W - PROFILE_S / 2; // 290
const FRAME_Z = ENC_HALF_D - PROFILE_S / 2; // 265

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

// Catalog of every known part mapped to its physical CAD position, camera viewpoint & SolidCraft filename.
// Note: filenames only — never include local drive paths.
const PART_SPECS = {
  P001: {
    defaultCode: 'a-1',
    group: 'enclosure',
    nameMatch: /poopchute/i,
    shortLabel: '左壁 Poop シュート',
    location: 'エンクロージャー左側面（中〜後寄り貫通＋外付けビン）',
    cadFile: 'PoopChute_System_v001.sc',
    focus: { pos: [-19.5, 12.6, 10.5], target: [-1.8, 9.3, -0.5] },
    callout: [-3.9, 10.8, -0.95],
  },
  P007: {
    defaultCode: 'a-2',
    group: 'enclosure',
    nameMatch: /enc_01_brackets/i,
    shortLabel: '2020 コーナーブラケット (×20)',
    location: 'エンクロージャー 8隅 2020 アルミフレーム連結部',
    cadFile: 'Creality_Hi_Enclosure.sc',
    focus: { pos: [15.8, 15.6, 17.2], target: [0.0, 10.2, 0.0] },
    callout: [3.05, 13.45, 2.75],
  },
  P008: {
    defaultCode: 'a-3',
    group: 'enclosure',
    nameMatch: /enc_02_door_hardware/i,
    shortLabel: '前面扉 ヒンジ・キャッチ・ハンドル',
    location: 'エンクロージャー前面観音扉（左右ヒンジ・中央ハンドル・上下キャッチ）',
    cadFile: 'Hinge_LiftOff_V2.sc',
    focus: { pos: [8.4, 12.4, 18.8], target: [0.0, 10.2, 2.0] },
    callout: [-2.95, 11.7, 2.95],
  },
  P009: {
    defaultCode: 'a-4',
    group: 'enclosure',
    nameMatch: /enc_03_door_overlap/i,
    shortLabel: '前面扉 センター気密ストリップ',
    location: 'エンクロージャー前面観音扉 中央合わせ目（縦全高）',
    cadFile: 'Creality_Hi_Enclosure.sc',
    focus: { pos: [5.8, 12.0, 17.6], target: [0.0, 10.2, 2.0] },
    callout: [0.15, 10.9, 2.95],
  },
  P010: {
    defaultCode: 'a-5',
    group: 'enclosure',
    nameMatch: /enc_04_grommets/i,
    shortLabel: 'CFS・背面配線・TPU 給紙グロメット',
    location: 'エンクロージャー天面後部（CFS）および背面上部・下部配線口',
    cadFile: 'Creality_Hi_Enclosure.sc',
    focus: { pos: [13.2, 17.2, -16.8], target: [0.0, 10.8, -1.0] },
    callout: [0.0, 13.7, -1.9],
  },
  P011: {
    defaultCode: 'a-6',
    group: 'enclosure',
    nameMatch: /enc_05-07_intake/i,
    shortLabel: '左右吸気ルーバー＆シャッター',
    location: 'エンクロージャー左右側面 下部吸気口',
    cadFile: 'Creality_Hi_Enclosure.sc',
    focus: { pos: [18.5, 12.2, 9.8], target: [1.6, 8.6, 0.5] },
    callout: [3.2, 8.45, 0.9],
  },
  P012: {
    defaultCode: 'a-7',
    group: 'enclosure',
    nameMatch: /enc_08-09_external_spool/i,
    shortLabel: '外部スプールホルダー',
    location: 'エンクロージャー右側面 外付けアーム',
    cadFile: 'Creality_Hi_Enclosure.sc',
    focus: { pos: [19.0, 14.4, 10.2], target: [2.2, 11.0, -0.3] },
    callout: [3.9, 11.95, -0.4],
  },
  P013: {
    defaultCode: 'a-8',
    group: 'enclosure',
    nameMatch: /enc_10_cfs_stoppers/i,
    shortLabel: '天面 CFS ストッパー＆防振脚ピン',
    location: 'エンクロージャー天面 CFS 四隅 ＋ 底面防振脚位置決めピン',
    cadFile: 'Creality_Hi_Enclosure.sc',
    focus: { pos: [12.8, 20.6, 13.6], target: [0.0, 13.0, 0.0] },
    callout: [1.95, 13.85, 1.25],
  },
  P014: {
    defaultCode: 'a-9',
    group: 'enclosure',
    nameMatch: /enc_11_vibration_feet/i,
    shortLabel: 'TPU 95A 防振脚パッド (×4)',
    location: 'エンクロージャー内部 Creality Hi 本体四隅の下（外部スプール専用）',
    cadFile: 'Creality_Hi_Enclosure.sc',
    focus: { pos: [12.8, 11.2, 14.2], target: [0.0, 7.6, 0.0] },
    callout: [1.5, 7.45, 1.4],
  },
  P002: {
    defaultCode: 'b-1',
    group: 'stand',
    nameMatch: /stand_01_botseam/i,
    shortLabel: '下段合板継ぎ目パイプブリッジ (×3)',
    location: 'イレクタースタンド下段棚板（高さ 154 mm）継ぎ目 L/C/R',
    cadFile: 'Creality_Hi_Erector_Stand_800x700.sc',
    focus: { pos: [13.6, 6.2, 16.8], target: [0.0, 2.0, 0.0] },
    callout: [0.0, 2.05, 0.2],
  },
  P003: {
    defaultCode: 'b-2',
    group: 'stand',
    nameMatch: /stand_02_diagclamp_side/i,
    shortLabel: '側面筋交いクランプ (2セット×2)',
    location: 'イレクタースタンド左右側面 斜め筋交い締結部',
    cadFile: 'Creality_Hi_Erector_Stand_800x700.sc',
    focus: { pos: [-19.4, 6.6, 10.6], target: [-2.0, 4.0, 0.0] },
    callout: [-3.9, 4.6, 0.0],
  },
  P004: {
    defaultCode: 'b-3',
    group: 'stand',
    nameMatch: /stand_03_diagclamp_rear/i,
    shortLabel: '背面筋交いクランプ (2セット)',
    location: 'イレクタースタンド背面 斜め筋交い締結部',
    cadFile: 'Creality_Hi_Erector_Stand_800x700.sc',
    focus: { pos: [10.4, 7.2, -19.6], target: [0.0, 4.0, -2.0] },
    callout: [0.0, 4.2, -3.55],
  },
  P005: {
    defaultCode: 'b-4',
    group: 'stand',
    nameMatch: /stand_04_foot_adjuster/i,
    shortLabel: 'M8 アジャスター脚カップ＆パッド (×4)',
    location: 'イレクタースタンド 4脚 接地部（床面）',
    cadFile: 'Creality_Hi_Erector_Stand_800x700.sc',
    focus: { pos: [15.4, 4.4, 16.4], target: [0.0, 1.4, 0.0] },
    callout: [3.95, 0.55, 3.4],
  },
  P006: {
    defaultCode: 'b-5',
    group: 'stand',
    nameMatch: /stand_05_saddle_double/i,
    shortLabel: 'Ø28 天板固定用両サドル (×10)',
    location: 'イレクタースタンド天板（高さ 680 mm）裏面パイプレール下',
    cadFile: 'Creality_Hi_Erector_Stand_800x700.sc',
    focus: { pos: [14.6, 5.6, 17.2], target: [0.0, 6.2, 0.0] },
    callout: [2.2, 6.55, 3.45],
  },
  P015: {
    defaultCode: 'c-1',
    group: 'jig',
    nameMatch: /jig_12_door_punch/i,
    shortLabel: '前面扉 穴あけ・ポンチジグ',
    location: '加工対象：前面観音扉ヒンジ／ハンドル穴・プラダン端 8mm',
    cadFile: 'Plate12_Door_Punch_Jigs_Opt.sc',
    focus: { pos: [8.8, 12.2, 19.2], target: [0.0, 10.2, 2.0] },
    callout: [-2.85, 10.5, 3.1],
    jigTarget: 'door-punch',
  },
  P016: {
    defaultCode: 'c-2',
    group: 'jig',
    nameMatch: /jig_13_bottom_drill/i,
    shortLabel: '底板エッジ・防振脚ドリルジグ',
    location: '加工対象：エンクロージャー底板エッジ／防振脚 Ø33 穴位置',
    cadFile: 'Bottom_StraightEdge_Jigs.sc',
    focus: { pos: [14.4, 12.6, 15.8], target: [0.0, 7.6, 0.0] },
    callout: [2.4, 7.1, 2.4],
    jigTarget: 'bottom-drill',
  },
  P017: {
    defaultCode: 'c-3',
    group: 'jig',
    nameMatch: /jig_14_door_cut/i,
    shortLabel: '前面扉 軽量カットジグ (×7)',
    location: '加工対象：前面観音扉プラ板 3 カット外周',
    cadFile: 'DoorCutJig_Lite_x7.sc',
    focus: { pos: [8.4, 12.6, 20.2], target: [0.0, 10.2, 2.0] },
    callout: [0.0, 13.1, 3.15],
    jigTarget: 'door-cut',
  },
  P018: {
    defaultCode: 'c-4',
    group: 'jig',
    nameMatch: /jig_15_bottom_straight/i,
    shortLabel: '底板 鏡像 L 字・直辺ジグ',
    location: '加工対象：エンクロージャー底板 直辺・コーナー基準線',
    cadFile: 'Bottom_StraightEdge_Jigs.sc',
    focus: { pos: [-14.2, 12.6, 16.0], target: [0.0, 7.6, 0.0] },
    callout: [-2.6, 7.1, 2.4],
    jigTarget: 'bottom-straight',
  },
  P019: {
    defaultCode: 'c-5',
    group: 'jig',
    nameMatch: /jig_16_bottom_vent6/i,
    shortLabel: '底板換気 6 穴テンプレート',
    location: '加工対象：エンクロージャー底板 換気 6 穴配列',
    cadFile: 'Bottom_Vent6_MarkTemplate.sc',
    focus: { pos: [11.4, 14.4, 14.2], target: [0.0, 7.4, -0.5] },
    callout: [0.0, 7.2, -1.6],
    jigTarget: 'bottom-vent',
  },
  P020: {
    defaultCode: 'c-6',
    group: 'jig',
    nameMatch: /placutjig_fullsize/i,
    shortLabel: 'プラ板切断 フルサイズ 915×605',
    location: '汎用ツール：915×605 mm プラ板切断ガイド（参考原板サイズ表示）',
    cadFile: 'PLACutJig_915x605_PET_OLFA205B_AL100.sc',
    focus: { pos: [20.5, 13.6, 20.5], target: [3.2, 7.4, 0.0] },
    callout: [8.4, 7.4, -0.6],
    jigTarget: 'fullsize-sheet',
  },
};

const JIG_IDS = ['P015', 'P016', 'P017', 'P018', 'P019', 'P020'];

const QUICK_VIEWS = [
  { id: 'overview', label: '全体', pos: [18.5, 15.6, 21.8], target: [0.0, 7.5, 0.0] },
  { id: 'front', label: '扉', pos: [0.2, 11.2, 20.8], target: [0.0, 10.0, 1.8] },
  { id: 'rear', label: '背面', pos: [9.8, 12.6, -20.8], target: [0.0, 8.6, -1.2] },
  { id: 'under', label: '底面', pos: [14.4, 4.4, 17.6], target: [0.0, 5.0, 0.0] },
];

const DEFAULT_CAD_FILE = 'Creality_Hi_Enclosure.sc';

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

function buildPartRegistry(projects) {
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
    const entry = {
      specKey,
      pid: p.id,
      name: p.name || specKey,
      code,
      group: grp,
      summary: p.summary || '',
      spec: PART_SPECS[specKey],
    };
    bySpecKey.set(specKey, entry);
    byProjectId.set(p.id, entry);
  }

  // Ensure every known spec still renders even when projects is empty or filtered
  for (const [specKey, spec] of Object.entries(PART_SPECS)) {
    if (!bySpecKey.has(specKey)) {
      bySpecKey.set(specKey, {
        specKey,
        pid: specKey,
        name: spec.shortLabel,
        code: spec.defaultCode,
        group: spec.group,
        summary: spec.location,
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
  };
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
    pipe: dark ? 0x3b444c : 0x454f57,
    plywood: dark ? 0x9b7e5b : 0xb99a74,
    plywoodEdge: dark ? 0x6f583c : 0x8e7250,
    aluFrame: dark ? 0x8f9ba5 : 0x6c7780,
    panel: dark ? 0xaec8d6 : 0xd8e8f0,
    doorPanel: dark ? 0x98c2d8 : 0xcce3ef,
    printerBody: dark ? 0x2e353d : 0x3c444d,
    printerBed: dark ? 0x222930 : 0x2d353d,
    printerAccent: dark ? 0x4d5963 : 0x616f7a,
    cfsShell: dark ? 0xd2d8db : 0xf0f2f3,
    cfsWindow: dark ? 0x1d252b : 0x2b363e,
    spoolGhost: dark ? 0x8a959e : 0x6f7b85,
  };
}

function buildAssemblyScene(scene, palette) {
  const root = new THREE.Group();
  root.name = 'creality-hi-master-assembly';
  scene.add(root);

  const zones = new Map();
  const pickTargets = [];
  const jigOverlays = new Map();

  const registerZone = (specKey, groupType, visualMeshes, hitMeshes, edgeLines = []) => {
    const zone = createZoneState(specKey, groupType, visualMeshes, hitMeshes, edgeLines);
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

  // Helper to create an isolated material per highlight zone so hover/select tint never leaks
  const makeZoneMat = (colorHex) => new THREE.MeshStandardMaterial({
    color: colorHex,
    emissive: colorHex,
    emissiveIntensity: 0.14,
    roughness: 0.42,
    metalness: 0.18,
    transparent: true,
    opacity: 0.56,
  });

  // Materials for structural skeleton (updated on theme change)
  const mats = {
    pipe: new THREE.MeshStandardMaterial({ color: palette.pipe, roughness: 0.5, metalness: 0.65 }),
    plywood: new THREE.MeshStandardMaterial({
      color: palette.plywood,
      roughness: 0.85,
      metalness: 0.05,
      transparent: true,
      opacity: 0.72,
    }),
    plywoodTop: new THREE.MeshStandardMaterial({
      color: palette.plywood,
      roughness: 0.8,
      metalness: 0.05,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
    }),
    aluFrame: new THREE.MeshStandardMaterial({ color: palette.aluFrame, roughness: 0.35, metalness: 0.75 }),
    panel: new THREE.MeshPhysicalMaterial({
      color: palette.panel,
      roughness: 0.25,
      metalness: 0.02,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    doorPanel: new THREE.MeshPhysicalMaterial({
      color: palette.doorPanel,
      roughness: 0.2,
      metalness: 0.05,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    printerBody: new THREE.MeshStandardMaterial({ color: palette.printerBody, roughness: 0.55, metalness: 0.28 }),
    printerBed: new THREE.MeshStandardMaterial({ color: palette.printerBed, roughness: 0.65, metalness: 0.35 }),
    printerAccent: new THREE.MeshStandardMaterial({ color: palette.printerAccent, roughness: 0.42, metalness: 0.5 }),
    cfsShell: new THREE.MeshStandardMaterial({ color: palette.cfsShell, roughness: 0.42, metalness: 0.08 }),
    cfsWindow: new THREE.MeshStandardMaterial({
      color: palette.cfsWindow,
      roughness: 0.18,
      metalness: 0.1,
      transparent: true,
      opacity: 0.76,
    }),
    spoolGhost: new THREE.MeshStandardMaterial({
      color: palette.spoolGhost,
      roughness: 0.6,
      metalness: 0.1,
      transparent: true,
      opacity: 0.42,
    }),
    floorDisc: new THREE.MeshStandardMaterial({
      color: palette.floorDisc,
      roughness: 0.95,
      metalness: 0.0,
    }),
  };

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
  // 1. ERECTOR STAND DESK (800 x 700 x 700 mm)
  // =========================================================================
  const standGroup = new THREE.Group();
  root.add(standGroup);

  const corners = [
    [-LEG_X, -LEG_Z],
    [LEG_X, -LEG_Z],
    [-LEG_X, LEG_Z],
    [LEG_X, LEG_Z],
  ];
  for (const [cx, cz] of corners) {
    standGroup.add(makePipe([cx, 32, cz], [cx, TOP_RAIL_Y + 14, cz], PIPE_R, mats.pipe, 14));
  }
  // Horizontal lower & top perimeter pipes
  const addRailPair = (y) => {
    standGroup.add(makePipe([-LEG_X, y, -LEG_Z], [LEG_X, y, -LEG_Z], PIPE_R, mats.pipe));
    standGroup.add(makePipe([-LEG_X, y, LEG_Z], [LEG_X, y, LEG_Z], PIPE_R, mats.pipe));
    standGroup.add(makePipe([-LEG_X, y, -LEG_Z], [-LEG_X, y, LEG_Z], PIPE_R, mats.pipe));
    standGroup.add(makePipe([LEG_X, y, -LEG_Z], [LEG_X, y, LEG_Z], PIPE_R, mats.pipe));
  };
  addRailPair(LOWER_RAIL_Y);
  addRailPair(TOP_RAIL_Y);

  // Center cross pipe under tabletop & lower shelf seam bar
  standGroup.add(makePipe([0, LOWER_RAIL_Y, -LEG_Z], [0, LOWER_RAIL_Y, LEG_Z], PIPE_R, mats.pipe));
  standGroup.add(makePipe([0, TOP_RAIL_Y, -LEG_Z], [0, TOP_RAIL_Y, LEG_Z], PIPE_R, mats.pipe));

  // Lower shelf plywood (split left/right so seam at x=0 is clearly legible!)
  const shelfY = LOWER_RAIL_Y + PIPE_R + 6; // 160 mm
  standGroup.add(makeBox(382, 12, STAND_D - 44, -195, shelfY, 0, mats.plywood));
  standGroup.add(makeBox(382, 12, STAND_D - 44, 195, shelfY, 0, mats.plywood));

  // Tabletop plywood (800 x 700 x 18 mm, semi-transparent to expose P006 saddles underneath)
  const tabletop = makeBox(STAND_W, BOARD_T, STAND_D, 0, DECK_TOP_Y - BOARD_T / 2, 0, mats.plywoodTop);
  standGroup.add(tabletop);
  const tabletopEdges = new THREE.LineSegments(
    new THREE.EdgesGeometry(tabletop.geometry),
    new THREE.LineBasicMaterial({ color: palette.plywoodEdge, transparent: true, opacity: 0.55 }),
  );
  tabletopEdges.position.copy(tabletop.position);
  standGroup.add(tabletopEdges);

  // --- P005: Stand_04_Foot_Adjuster_M8 (4 leveling feet on floor) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_STAND_GHOST);
    for (const [cx, cz] of corners) {
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(24 * MM, 28 * MM, 14 * MM, 16), mat);
      pad.position.set(cx * MM, 7 * MM, cz * MM);
      standGroup.add(pad);
      visual.push(pad);
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(16 * MM, 18 * MM, 22 * MM, 12), mat);
      stem.position.set(cx * MM, 24 * MM, cz * MM);
      standGroup.add(stem);
      visual.push(stem);
      const hb = new THREE.Mesh(new THREE.CylinderGeometry(42 * MM, 42 * MM, 68 * MM, 10), createHitMaterial());
      hb.position.set(cx * MM, 34 * MM, cz * MM);
      standGroup.add(hb);
      hit.push(hb);
    }
    registerZone('P005', 'stand', visual, hit);
  }

  // --- P002: Stand_01_BotSeam_PipeBridge (L/C/R x3 across lower shelf seam) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_STAND_GHOST);
    for (const pz of [-225, 0, 225]) {
      const bridge = makeBox(112, 22, 58, 0, LOWER_RAIL_Y + PIPE_R + 10, pz, mat);
      standGroup.add(bridge);
      visual.push(bridge);
      const hb = makeBox(150, 62, 92, 0, LOWER_RAIL_Y + PIPE_R + 10, pz, createHitMaterial());
      standGroup.add(hb);
      hit.push(hb);
    }
    registerZone('P002', 'stand', visual, hit);
  }

  // --- P003: Stand_02_DiagClamp_Side (Left & Right diagonal braces + 4 clamps) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_STAND_GHOST);
    for (const sx of [-LEG_X, LEG_X]) {
      const brace = makePipe([sx, LOWER_RAIL_Y + 42, -LEG_Z + 38], [sx, TOP_RAIL_Y - 42, LEG_Z - 38], 12, mat, 10);
      standGroup.add(brace);
      visual.push(brace);
      const c1 = makeBox(40, 58, 58, sx, LOWER_RAIL_Y + 40, -LEG_Z + 36, mat);
      const c2 = makeBox(40, 58, 58, sx, TOP_RAIL_Y - 40, LEG_Z - 36, mat);
      standGroup.add(c1, c2);
      visual.push(c1, c2);
      const hb = makePipe([sx, LOWER_RAIL_Y + 25, -LEG_Z + 20], [sx, TOP_RAIL_Y - 25, LEG_Z - 20], 46, createHitMaterial(), 8);
      standGroup.add(hb);
      hit.push(hb);
    }
    registerZone('P003', 'stand', visual, hit);
  }

  // --- P004: Stand_03_DiagClamp_Rear (Rear diagonal brace + clamps) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_STAND_GHOST);
    const b1 = makePipe([-LEG_X + 38, LOWER_RAIL_Y + 42, -LEG_Z], [LEG_X - 38, TOP_RAIL_Y - 42, -LEG_Z], 12, mat, 10);
    const b2 = makePipe([LEG_X - 38, LOWER_RAIL_Y + 42, -LEG_Z], [-LEG_X + 38, TOP_RAIL_Y - 42, -LEG_Z], 10, mat, 10);
    standGroup.add(b1, b2);
    visual.push(b1, b2);
    const clampCoords = [
      [-LEG_X + 36, LOWER_RAIL_Y + 40],
      [LEG_X - 36, TOP_RAIL_Y - 40],
      [LEG_X - 36, LOWER_RAIL_Y + 40],
      [-LEG_X + 36, TOP_RAIL_Y - 40],
    ];
    for (const [cx, cy] of clampCoords) {
      const cl = makeBox(58, 58, 42, cx, cy, -LEG_Z, mat);
      standGroup.add(cl);
      visual.push(cl);
    }
    const hb = makeBox(LEG_X * 1.9, TOP_RAIL_Y - LOWER_RAIL_Y, 64, 0, (LOWER_RAIL_Y + TOP_RAIL_Y) / 2, -LEG_Z, createHitMaterial());
    standGroup.add(hb);
    hit.push(hb);
    registerZone('P004', 'stand', visual, hit);
  }

  // --- P006: Stand_05_Saddle_Double_28 (10 double-28mm saddles under tabletop) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_STAND_GHOST);
    const saddleSpots = [
      // Front rail (3)
      [-240, LEG_Z], [0, LEG_Z], [240, LEG_Z],
      // Rear rail (3)
      [-240, -LEG_Z], [0, -LEG_Z], [240, -LEG_Z],
      // Left rail (2)
      [-LEG_X, -135], [-LEG_X, 135],
      // Right rail (2)
      [LEG_X, -135], [LEG_X, 135],
    ];
    for (const [sx, sz] of saddleSpots) {
      const isSide = Math.abs(sx) === LEG_X;
      const saddle = makeBox(isSide ? 42 : 70, 26, isSide ? 70 : 42, sx, TOP_RAIL_Y + 6, sz, mat);
      standGroup.add(saddle);
      visual.push(saddle);
      const hb = makeBox(isSide ? 78 : 110, 62, isSide ? 110 : 78, sx, TOP_RAIL_Y + 6, sz, createHitMaterial());
      standGroup.add(hb);
      hit.push(hb);
    }
    registerZone('P006', 'stand', visual, hit);
  }

  // =========================================================================
  // 2. CREALITY HI ENCLOSURE (600 x 550 x 650 mm seated on tabletop)
  // =========================================================================
  const encGroup = new THREE.Group();
  root.add(encGroup);

  const encMidY = ENC_BOT_Y + ENC_H / 2;
  // 4 vertical 2020 extrusions
  for (const [cx, cz] of [[-FRAME_X, -FRAME_Z], [FRAME_X, -FRAME_Z], [-FRAME_X, FRAME_Z], [FRAME_X, FRAME_Z]]) {
    encGroup.add(makeBox(PROFILE_S, ENC_H, PROFILE_S, cx, encMidY, cz, mats.aluFrame));
  }
  // 4 bottom & 4 top 2020 rails
  for (const ry of [ENC_BOT_Y + PROFILE_S / 2, ENC_TOP_Y - PROFILE_S / 2]) {
    encGroup.add(makeBox(ENC_W - 2 * PROFILE_S, PROFILE_S, PROFILE_S, 0, ry, -FRAME_Z, mats.aluFrame));
    encGroup.add(makeBox(ENC_W - 2 * PROFILE_S, PROFILE_S, PROFILE_S, 0, ry, FRAME_Z, mats.aluFrame));
    encGroup.add(makeBox(PROFILE_S, PROFILE_S, ENC_D - 2 * PROFILE_S, -FRAME_X, ry, 0, mats.aluFrame));
    encGroup.add(makeBox(PROFILE_S, PROFILE_S, ENC_D - 2 * PROFILE_S, FRAME_X, ry, 0, mats.aluFrame));
  }

  // Translucent panels (left, right, rear, top, bottom)
  encGroup.add(makeBox(4, ENC_H - 36, ENC_D - 36, -ENC_HALF_W + 2, encMidY, 0, mats.panel));
  encGroup.add(makeBox(4, ENC_H - 36, ENC_D - 36, ENC_HALF_W - 2, encMidY, 0, mats.panel));
  encGroup.add(makeBox(ENC_W - 36, ENC_H - 36, 4, 0, encMidY, -ENC_HALF_D + 2, mats.panel));
  encGroup.add(makeBox(ENC_W - 36, 6, ENC_D - 36, 0, ENC_TOP_Y - 3, 0, mats.panel));
  encGroup.add(makeBox(ENC_W - 36, 8, ENC_D - 36, 0, ENC_BOT_Y + 4, 0, mats.panel));

  // Front double doors (translucent panels with crisp thin edges)
  const doorW = (ENC_W - 44) / 2; // 278 mm each
  const doorH = ENC_H - 42; // 608 mm
  const leftDoor = makeBox(doorW, doorH, 5, -doorW / 2 - 2, encMidY, ENC_HALF_D + 1, mats.doorPanel);
  const rightDoor = makeBox(doorW, doorH, 5, doorW / 2 + 2, encMidY, ENC_HALF_D + 1, mats.doorPanel);
  encGroup.add(leftDoor, rightDoor);
  const doorEdgeMat = new THREE.LineBasicMaterial({ color: palette.aluFrame, transparent: true, opacity: 0.45 });
  for (const d of [leftDoor, rightDoor]) {
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(d.geometry), doorEdgeMat);
    e.position.copy(d.position);
    encGroup.add(e);
  }

  // =========================================================================
  // 3. CREALITY HI PRINTER SILHOUETTE (inside enclosure)
  // =========================================================================
  const printerGroup = new THREE.Group();
  root.add(printerGroup);
  const prBaseY = ENC_BOT_Y + 28; // elevated on P014 vibration feet!
  // Base chassis
  printerGroup.add(makeBox(365, 68, 365, 0, prBaseY + 34, 0, mats.printerBody));
  // Heated bed plate
  printerGroup.add(makeBox(268, 12, 268, 0, prBaseY + 82, 18, mats.printerBed));
  // Gantry towers (dual Z columns)
  printerGroup.add(makeBox(34, 385, 58, -166, prBaseY + 258, -32, mats.printerBody));
  printerGroup.add(makeBox(34, 385, 58, 166, prBaseY + 258, -32, mats.printerBody));
  // Top crossbar
  printerGroup.add(makeBox(368, 28, 46, 0, prBaseY + 448, -32, mats.printerAccent));
  // X-axis rail & toolhead carriage
  printerGroup.add(makeBox(318, 22, 28, 0, prBaseY + 252, -16, mats.printerAccent));
  printerGroup.add(makeBox(56, 68, 56, -24, prBaseY + 252, 8, mats.printerBody));
  // Small front-right touchscreen bezel
  const lcd = makeBox(66, 40, 12, 132, prBaseY + 38, 188, mats.cfsWindow);
  lcd.rotation.x = -0.35;
  printerGroup.add(lcd);

  // =========================================================================
  // 4. CFS DRY-BOX ON TOP OF ENCLOSURE ROOF
  // =========================================================================
  const cfsGroup = new THREE.Group();
  root.add(cfsGroup);
  const cfsBaseY = ENC_TOP_Y + 12;
  const cfsW = 376;
  const cfsD = 248;
  const cfsH = 192;
  cfsGroup.add(makeBox(cfsW, cfsH, cfsD, 0, cfsBaseY + cfsH / 2, -20, mats.cfsShell));
  cfsGroup.add(makeBox(cfsW - 36, cfsH - 54, 14, 0, cfsBaseY + cfsH / 2 + 12, -20 + cfsD / 2 - 4, mats.cfsWindow));
  // 4 miniature spool accents visible inside CFS window
  const spoolColors = [0x36ba80, 0xe68a2e, 0x3d9ad1, 0xe3e6e8];
  for (let i = 0; i < 4; i++) {
    const sx = -114 + i * 76;
    const smat = new THREE.MeshStandardMaterial({ color: spoolColors[i], roughness: 0.45, metalness: 0.1 });
    const spool = new THREE.Mesh(new THREE.CylinderGeometry(36 * MM, 36 * MM, 44 * MM, 16), smat);
    spool.rotation.z = Math.PI / 2;
    spool.position.set(sx * MM, (cfsBaseY + 98) * MM, (cfsD / 2 - 42) * MM);
    cfsGroup.add(spool);
  }

  // =========================================================================
  // 5. PRINTABLE PART HIGHLIGHT ZONES (P001, P007-P014)
  // =========================================================================

  // --- P001: CrealityHi_Enclosure_PoopChute (Left wall through-chute + exterior bin) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    // Interior chute funnel entering left wall
    const innerFunnel = makeBox(110, 128, 120, -246, 985, -95, mat);
    // Wall pass-through sleeve
    const sleeve = makeBox(58, 108, 96, -300, 960, -95, mat);
    // Angled exterior slide
    const slide = makeBox(96, 150, 96, -342, 895, -95, mat);
    slide.rotation.z = -0.34;
    // Catch shield + external poop bin
    const bin = makeBox(128, 146, 152, -372, 795, -95, mat);
    encGroup.add(innerFunnel, sleeve, slide, bin);
    visual.push(innerFunnel, sleeve, slide, bin);
    const hb = makeBox(250, 340, 200, -330, 895, -95, createHitMaterial());
    encGroup.add(hb);
    hit.push(hb);
    registerZone('P001', 'enclosure', visual, hit);
  }

  // --- P007: Enc_01_Brackets_2020 (8 corners of 2020 frame) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    for (const sx of [-FRAME_X, FRAME_X]) {
      for (const sz of [-FRAME_Z, FRAME_Z]) {
        for (const sy of [ENC_BOT_Y + 26, ENC_TOP_Y - 26]) {
          const b = makeBox(54, 54, 54, sx, sy, sz, mat);
          encGroup.add(b);
          visual.push(b);
          const hb = makeBox(88, 88, 88, sx, sy, sz, createHitMaterial());
          encGroup.add(hb);
          hit.push(hb);
        }
      }
    }
    registerZone('P007', 'enclosure', visual, hit);
  }

  // --- P008: Enc_02_Door_Hardware (4 lift-off hinges, 2 handles, top/bottom latches) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    // 4 hinges (2 left, 2 right)
    for (const hx of [-290, 290]) {
      for (const hy of [ENC_BOT_Y + 135, ENC_TOP_Y - 135]) {
        const hinge = makeBox(28, 66, 24, hx, hy, ENC_HALF_D + 12, mat);
        encGroup.add(hinge);
        visual.push(hinge);
        const hb = makeBox(66, 98, 56, hx, hy, ENC_HALF_D + 14, createHitMaterial());
        encGroup.add(hb);
        hit.push(hb);
      }
    }
    // 2 front handles near center
    for (const hx of [-34, 34]) {
      const handle = makeBox(18, 124, 32, hx, encMidY - 10, ENC_HALF_D + 22, mat);
      encGroup.add(handle);
      visual.push(handle);
      const hb = makeBox(48, 146, 58, hx, encMidY - 10, ENC_HALF_D + 24, createHitMaterial());
      encGroup.add(hb);
      hit.push(hb);
    }
    // Top & bottom magnetic latches
    for (const ly of [ENC_BOT_Y + 26, ENC_TOP_Y - 26]) {
      const latch = makeBox(66, 24, 24, 0, ly, ENC_HALF_D + 12, mat);
      encGroup.add(latch);
      visual.push(latch);
      const hb = makeBox(96, 54, 52, 0, ly, ENC_HALF_D + 14, createHitMaterial());
      encGroup.add(hb);
      hit.push(hb);
    }
    registerZone('P008', 'enclosure', visual, hit);
  }

  // --- P009: Enc_03_Door_Overlap (center vertical seam strip) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    const strip = makeBox(24, doorH - 10, 12, 0, encMidY, ENC_HALF_D + 10, mat);
    encGroup.add(strip);
    visual.push(strip);
    const hb = makeBox(52, doorH, 42, 0, encMidY, ENC_HALF_D + 12, createHitMaterial());
    encGroup.add(hb);
    hit.push(hb);
    registerZone('P009', 'enclosure', visual, hit);
  }

  // --- P010: Enc_04_Grommets_Guides (top CFS pass-through, rear wiring & TPU guide) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    const spots = [
      // Top roof rear CFS feed grommet
      { w: 68, h: 24, d: 68, x: -72, y: ENC_TOP_Y + 6, z: -185 },
      { w: 68, h: 24, d: 68, x: 72, y: ENC_TOP_Y + 6, z: -185 },
      // Rear lower power/cable grommet
      { w: 74, h: 74, d: 28, x: -135, y: ENC_BOT_Y + 110, z: -ENC_HALF_D - 8 },
      // Rear upper PTFE / sensor grommet
      { w: 58, h: 58, d: 28, x: 135, y: ENC_TOP_Y - 120, z: -ENC_HALF_D - 8 },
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

  // --- P011: Enc_05-07_Intake_Louvers (Left & Right lower side intake vents) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    for (const side of [-1, 1]) {
      const lx = side * (ENC_HALF_W + 8);
      const frame = makeBox(20, 148, 188, lx, ENC_BOT_Y + 132, 92, mat);
      encGroup.add(frame);
      visual.push(frame);
      // 3 louver slats for silhouette fidelity
      for (const dy of [-38, 0, 38]) {
        const slat = makeBox(28, 14, 166, side * (ENC_HALF_W + 12), ENC_BOT_Y + 132 + dy, 92, mat);
        slat.rotation.z = side * 0.25;
        encGroup.add(slat);
        visual.push(slat);
      }
      const hb = makeBox(66, 186, 224, lx, ENC_BOT_Y + 132, 92, createHitMaterial());
      encGroup.add(hb);
      hit.push(hb);
    }
    registerZone('P011', 'enclosure', visual, hit);
  }

  // --- P012: Enc_08-09_External_SpoolHolder (right exterior spool arm + ghost spool) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    const plate = makeBox(18, 128, 118, ENC_HALF_W + 9, 1125, -40, mat);
    const arm = makeBox(108, 28, 36, ENC_HALF_W + 62, 1158, -40, mat);
    const roller = new THREE.Mesh(new THREE.CylinderGeometry(18 * MM, 18 * MM, 92 * MM, 14), mat);
    roller.rotation.z = Math.PI / 2;
    roller.position.set((ENC_HALF_W + 76) * MM, 1186 * MM, -40 * MM);
    encGroup.add(plate, arm, roller);
    visual.push(plate, arm, roller);
    // Translucent filament spool silhouette on the holder
    const ghostSpool = new THREE.Mesh(new THREE.TorusGeometry(68 * MM, 24 * MM, 10, 24), mats.spoolGhost);
    ghostSpool.rotation.y = Math.PI / 2;
    ghostSpool.position.set((ENC_HALF_W + 84) * MM, 1186 * MM, -40 * MM);
    encGroup.add(ghostSpool);
    const hb = makeBox(175, 220, 200, ENC_HALF_W + 72, 1160, -40, createHitMaterial());
    encGroup.add(hb);
    hit.push(hb);
    registerZone('P012', 'enclosure', visual, hit);
  }

  // --- P013: Enc_10_CFS_Stoppers_FootPins (4 roof CFS corner stoppers + 4 inner floor pins) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    for (const sx of [-182, 182]) {
      for (const sz of [-138, 98]) {
        const stopper = makeBox(42, 34, 42, sx, ENC_TOP_Y + 18, sz, mat);
        encGroup.add(stopper);
        visual.push(stopper);
        const hb = makeBox(78, 72, 78, sx, ENC_TOP_Y + 20, sz, createHitMaterial());
        encGroup.add(hb);
        hit.push(hb);
      }
    }
    // Subtle locating pins inside enclosure floor
    for (const [px, pz] of [[-145, -145], [145, -145], [-145, 145], [145, 145]]) {
      const pin = new THREE.Mesh(new THREE.CylinderGeometry(11 * MM, 11 * MM, 20 * MM, 10), mat);
      pin.position.set(px * MM, (ENC_BOT_Y + 14) * MM, pz * MM);
      encGroup.add(pin);
      visual.push(pin);
    }
    registerZone('P013', 'enclosure', visual, hit);
  }

  // --- P014: Enc_11_Vibration_Feet_TPU (4 stepped pads under Creality Hi base) ---
  {
    const visual = [];
    const hit = [];
    const mat = makeZoneMat(COLOR_ENC_GHOST);
    for (const [px, pz] of [[-145, -145], [145, -145], [-145, 145], [145, 145]]) {
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(28 * MM, 34 * MM, 26 * MM, 16), mat);
      pad.position.set(px * MM, (ENC_BOT_Y + 16) * MM, pz * MM);
      encGroup.add(pad);
      visual.push(pad);
      const hb = new THREE.Mesh(new THREE.CylinderGeometry(52 * MM, 52 * MM, 56 * MM, 10), createHitMaterial());
      hb.position.set(px * MM, (ENC_BOT_Y + 22) * MM, pz * MM);
      encGroup.add(hb);
      hit.push(hb);
    }
    registerZone('P014', 'enclosure', visual, hit);
  }

  // =========================================================================
  // 6. JIG & CUT GUIDE PROJECTION OVERLAYS (shown when P015-P020 hovered/selected)
  // =========================================================================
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

  // P015: Door punch target marks
  makeJigOverlay('P015', (g) => {
    const plate = makeBox(ENC_W - 28, doorH, 4, 0, encMidY, ENC_HALF_D + 30, jigMatFill());
    g.add(plate);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x3d9ad1, side: THREE.DoubleSide });
    const dots = [
      [-286, ENC_BOT_Y + 135], [286, ENC_BOT_Y + 135],
      [-286, ENC_TOP_Y - 135], [286, ENC_TOP_Y - 135],
      [-34, encMidY - 10], [34, encMidY - 10],
    ];
    for (const [dx, dy] of dots) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(14 * MM, 22 * MM, 20), ringMat);
      ring.position.set(dx * MM, dy * MM, (ENC_HALF_D + 34) * MM);
      g.add(ring);
    }
    g.add(createDashedSegments([
      [[-286, ENC_BOT_Y + 135, ENC_HALF_D + 6], [-286, ENC_BOT_Y + 135, ENC_HALF_D + 34]],
      [[286, ENC_TOP_Y - 135, ENC_HALF_D + 6], [286, ENC_TOP_Y - 135, ENC_HALF_D + 34]],
      [[-34, encMidY - 10, ENC_HALF_D + 6], [-34, encMidY - 10, ENC_HALF_D + 34]],
      [[34, encMidY - 10, ENC_HALF_D + 6], [34, encMidY - 10, ENC_HALF_D + 34]],
    ], 0x3d9ad1));
  });

  // P016: Bottom drill set target
  makeJigOverlay('P016', (g) => {
    const loop = createDashedLoop([
      [-285, ENC_BOT_Y + 18, -260],
      [285, ENC_BOT_Y + 18, -260],
      [285, ENC_BOT_Y + 18, 260],
      [-285, ENC_BOT_Y + 18, 260],
      [-285, ENC_BOT_Y + 18, -260],
    ], 0x3d9ad1, 0.95);
    g.add(loop);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x3d9ad1, side: THREE.DoubleSide });
    for (const [px, pz] of [[-145, -145], [145, -145], [-145, 145], [145, 145]]) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(24 * MM, 38 * MM, 24), ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(px * MM, (ENC_BOT_Y + 20) * MM, pz * MM);
      g.add(ring);
    }
  });

  // P017: Door cut lite outline
  makeJigOverlay('P017', (g) => {
    g.add(createDashedLoop([
      [-288, ENC_BOT_Y + 28, ENC_HALF_D + 42],
      [288, ENC_BOT_Y + 28, ENC_HALF_D + 42],
      [288, ENC_TOP_Y - 28, ENC_HALF_D + 42],
      [-288, ENC_TOP_Y - 28, ENC_HALF_D + 42],
      [-288, ENC_BOT_Y + 28, ENC_HALF_D + 42],
    ], 0x3d9ad1, 1.0));
    g.add(createDashedSegments([
      [[0, ENC_BOT_Y + 28, ENC_HALF_D + 42], [0, ENC_TOP_Y - 28, ENC_HALF_D + 42]],
      [[-288, ENC_BOT_Y + 28, ENC_HALF_D + 6], [-288, ENC_BOT_Y + 28, ENC_HALF_D + 42]],
      [[288, ENC_TOP_Y - 28, ENC_HALF_D + 6], [288, ENC_TOP_Y - 28, ENC_HALF_D + 42]],
    ], 0x3d9ad1, 0.85));
    g.add(makeBox(ENC_W - 24, ENC_H - 56, 3, 0, encMidY, ENC_HALF_D + 42, jigMatFill()));
  });

  // P018: Bottom straight mirror L-edges
  makeJigOverlay('P018', (g) => {
    const cornerMat = new THREE.MeshBasicMaterial({ color: 0x3d9ad1, transparent: true, opacity: 0.42 });
    const l1 = makeBox(210, 12, 32, -185, ENC_BOT_Y + 18, 250, cornerMat);
    const l2 = makeBox(32, 12, 210, -274, ENC_BOT_Y + 18, 160, cornerMat);
    const r1 = makeBox(210, 12, 32, 185, ENC_BOT_Y + 18, -250, cornerMat);
    const r2 = makeBox(32, 12, 210, 274, ENC_BOT_Y + 18, -160, cornerMat);
    g.add(l1, l2, r1, r2);
  });

  // P019: Bottom vent 6-hole sleeve
  makeJigOverlay('P019', (g) => {
    const plate = makeBox(230, 8, 118, 0, ENC_BOT_Y + 18, -172, jigMatFill());
    g.add(plate);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x3d9ad1, side: THREE.DoubleSide });
    for (const cx of [-70, 0, 70]) {
      for (const cz of [-200, -144]) {
        const ring = new THREE.Mesh(new THREE.RingGeometry(11 * MM, 20 * MM, 6), ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(cx * MM, (ENC_BOT_Y + 24) * MM, cz * MM);
        g.add(ring);
      }
    }
  });

  // P020: FullSize 915 x 605 mm reference sheet floating beside the desk
  makeJigOverlay('P020', (g) => {
    const sheetX = 840;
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
      [[ENC_HALF_W, 740, -240], [sheetX, 740, -240]],
      [[ENC_HALF_W, 740, 240], [sheetX, 740, 240]],
    ], 0x3d9ad1, 0.7));
  });

  return { root, zones, pickTargets, jigOverlays, mats, grid };
}

function applyThemeToScene(scene, rig, theme) {
  const p = getThemePalette(theme);
  scene.background = new THREE.Color(p.bg);
  rig.mats.pipe.color.setHex(p.pipe);
  rig.mats.plywood.color.setHex(p.plywood);
  rig.mats.plywoodTop.color.setHex(p.plywood);
  rig.mats.aluFrame.color.setHex(p.aluFrame);
  rig.mats.panel.color.setHex(p.panel);
  rig.mats.doorPanel.color.setHex(p.doorPanel);
  rig.mats.printerBody.color.setHex(p.printerBody);
  rig.mats.printerBed.color.setHex(p.printerBed);
  rig.mats.printerAccent.color.setHex(p.printerAccent);
  rig.mats.cfsShell.color.setHex(p.cfsShell);
  rig.mats.cfsWindow.color.setHex(p.cfsWindow);
  rig.mats.spoolGhost.color.setHex(p.spoolGhost);
  rig.mats.floorDisc.color.setHex(p.floorDisc);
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
  return (
    <div className="aloc-fallback" role="img" aria-label="Creality Hi エンクロージャーとデスクの模式図">
      <svg viewBox="0 0 360 320" className="aloc-fallback-svg">
        {/* Stand */}
        <rect x="85" y="182" width="190" height="106" fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="3" />
        <line x1="85" y1="262" x2="275" y2="262" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2" />
        <line x1="85" y1="262" x2="275" y2="188" stroke="#e68a2e" strokeOpacity={isSelected('P004') ? 1 : 0.4} strokeWidth="2.5" strokeDasharray="6 4" onClick={() => { const e = registry.bySpecKey.get('P004'); if (e && !e.ghostOnly) onSelect?.(e.pid); }} />
        {/* Enclosure */}
        <rect x="112" y="72" width="136" height="110" fill="currentColor" fillOpacity="0.06" stroke="#36ba80" strokeOpacity="0.7" strokeWidth="2.5" />
        {/* CFS */}
        <rect x="136" y="34" width="88" height="36" rx="4" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeOpacity="0.45" strokeWidth="2" />
        {/* Poop Chute P001 */}
        <rect x="88" y="126" width="24" height="44" rx="3" fill={isSelected('P001') ? '#FF7A00' : '#36ba80'} fillOpacity={isSelected('P001') ? 0.9 : 0.45} onClick={() => { const e = registry.bySpecKey.get('P001'); if (e && !e.ghostOnly) onSelect?.(e.pid); }} />
        {/* Printer inside */}
        <rect x="148" y="138" width="64" height="36" rx="3" fill="currentColor" fillOpacity="0.22" />
        <text x="180" y="308" textAnchor="middle" fill="currentColor" fillOpacity="0.65" fontSize="11">WebGL を利用できない環境のため模式図で表示中</text>
      </svg>
    </div>
  );
}

export default function AssemblyLocator({
  projects = [],
  selectedId = null,
  hoveredId = null,
  onSelect,
  onHover,
  theme = 'dark',
}) {
  const hostRef = useRef(null);
  const sceneRef = useRef(null);
  const rigRef = useRef(null);
  const cameraRef = useRef(null);
  const controlsRef = useRef(null);
  const camAnimRef = useRef(null);
  const calloutRef = useRef(null);
  const stateRef = useRef({ selectedKey: null, hoveredKey: null, theme });
  const registryRef = useRef(null);
  const callbacksRef = useRef({ onSelect, onHover });

  const [webglFailed, setWebglFailed] = useState(false);
  const [trayOpen, setTrayOpen] = useState(false);
  const [calloutPos, setCalloutPos] = useState(null);

  callbacksRef.current = { onSelect, onHover };

  const registry = useMemo(() => buildPartRegistry(projects), [projects]);
  registryRef.current = registry;

  const resolveKey = useCallback((idOrKey) => {
    if (!idOrKey) return null;
    const byPid = registry.byProjectId.get(idOrKey);
    if (byPid) return byPid.specKey;
    const upper = String(idOrKey).toUpperCase();
    if (PART_SPECS[upper]) return upper;
    return null;
  }, [registry]);

  const selectedKey = resolveKey(selectedId);
  const hoveredKey = resolveKey(hoveredId);
  const activeKey = hoveredKey || selectedKey;
  const activeEntry = activeKey ? registry.bySpecKey.get(activeKey) : null;

  stateRef.current = { selectedKey, hoveredKey, theme };

  const animateCameraTo = useCallback((posArr, targetArr) => {
    if (!cameraRef.current || !controlsRef.current) return;
    const aspect = cameraRef.current.aspect || 1;
    // Gently pull back on narrower side-column viewports so parts stay framed with context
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

  // Focus camera gently whenever selectedId changes from tree or 3D click
  const lastFocusedRef = useRef(null);
  useEffect(() => {
    if (!selectedKey || selectedKey === lastFocusedRef.current) return;
    lastFocusedRef.current = selectedKey;
    const spec = PART_SPECS[selectedKey];
    if (spec?.focus) {
      animateCameraTo(spec.focus.pos, spec.focus.target);
    }
  }, [selectedKey, animateCameraTo]);

  // Sync theme changes without recreating WebGL context
  useEffect(() => {
    if (sceneRef.current && rigRef.current) {
      applyThemeToScene(sceneRef.current, rigRef.current, theme);
    }
  }, [theme]);

  // Mount Three.js scene once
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

      camera = new THREE.PerspectiveCamera(34, 1, 0.1, 160);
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
      controls.minDistance = 4.5;
      controls.maxDistance = 58;
      controls.minPolarAngle = 0.1;
      controls.maxPolarAngle = Math.PI * 0.58;
      controls.target.set(...QUICK_VIEWS[0].target);
      controls.update();

      // Stop automatic camera tween when user manually interacts
      const stopTween = () => { camAnimRef.current = null; };
      controls.addEventListener('start', stopTween);

      // Studio-grade 3-point lighting
      const hemi = new THREE.HemisphereLight(0xffffff, 0x5c6870, 1.35);
      scene.add(hemi);
      const key = new THREE.DirectionalLight(0xffffff, 1.9);
      key.position.set(14, 22, 16);
      scene.add(key);
      const fill = new THREE.DirectionalLight(0xcbe2f0, 0.72);
      fill.position.set(-14, 10, -10);
      scene.add(fill);
      const rim = new THREE.DirectionalLight(0xffdfb8, 0.45);
      rim.position.set(-6, 16, -16);
      scene.add(rim);

      rig = buildAssemblyScene(scene, palette);
      sceneRef.current = scene;
      rigRef.current = rig;
      cameraRef.current = camera;
      controlsRef.current = controls;

      // Resize observer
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
      };
      const observer = new ResizeObserver(resize);
      observer.observe(el);
      resize();

      // Raycasting for crisp hover & click picking (distinguish click vs orbit drag)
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
          const k = h.object?.userData?.specKey;
          if (k) return k;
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
        if (dist > 6) return; // User dragged to orbit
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

        // Smooth camera tween
        const anim = camAnimRef.current;
        if (anim) {
          const t = Math.min(1, (now - anim.start) / anim.duration);
          const ease = 1 - Math.pow(1 - t, 3);
          camera.position.lerpVectors(anim.fromPos, anim.toPos, ease);
          controls.target.lerpVectors(anim.fromTarget, anim.toTarget, ease);
          if (t >= 1) camAnimRef.current = null;
        }

        controls.update();

        // Update zone highlight colors/emissive intensity
        const { selectedKey: selK, hoveredKey: hovK, theme: curTheme } = stateRef.current;
        const isDark = curTheme !== 'light';
        const pulse = reducedMotion ? 0 : Math.sin(now * 0.0052) * 0.18;

        rig.zones.forEach((zone, key) => {
          const isSel = key === selK;
          const isHov = key === hovK;
          const dimmed = Boolean(selK && !isSel && !isHov);

          const mat = zone.visualMeshes[0]?.material;
          if (!mat) return;

          if (isSel) {
            mat.color.setHex(COLOR_HIGHLIGHT_SELECT);
            mat.emissive.setHex(COLOR_HIGHLIGHT_SELECT);
            mat.emissiveIntensity = (isDark ? 0.85 : 0.55) + pulse;
            mat.opacity = 0.96;
          } else if (isHov) {
            mat.color.setHex(COLOR_HIGHLIGHT_HOVER);
            mat.emissive.setHex(COLOR_HIGHLIGHT_HOVER);
            mat.emissiveIntensity = isDark ? 0.72 : 0.48;
            mat.opacity = 0.92;
          } else {
            mat.color.copy(zone.baseColor);
            mat.emissive.copy(zone.baseColor);
            mat.emissiveIntensity = dimmed ? 0.03 : (isDark ? 0.14 : 0.08);
            mat.opacity = dimmed ? 0.2 : 0.48;
          }
        });

        // Show jig projection overlay when hovered or selected
        rig.jigOverlays.forEach((grp, key) => {
          grp.visible = key === selK || key === hovK;
        });

        renderer.render(scene, camera);

        // Project 3D callout anchor to 2D overlay coordinates
        const activeK = hovK || selK;
        if (activeK && PART_SPECS[activeK]?.callout && el.clientWidth > 0 && el.clientHeight > 0) {
          const c = PART_SPECS[activeK].callout;
          projVec.set(c[0], c[1], c[2]).project(camera);
          const visible = projVec.z >= -1 && projVec.z <= 1;
          const x = Math.round(((projVec.x + 1) * 0.5) * el.clientWidth);
          const y = Math.round(((-projVec.y + 1) * 0.5) * el.clientHeight);
          const clampedX = Math.max(82, Math.min(el.clientWidth - 82, x));
          const clampedY = Math.max(54, Math.min(el.clientHeight - 44, y));
          const hash = `${activeK}:${visible ? 1 : 0}:${clampedX}:${clampedY}`;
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
  const activeGroup = activeEntry?.group || null;
  const jigEntries = useMemo(
    () => JIG_IDS.map((id) => registry.bySpecKey.get(id)).filter(Boolean),
    [registry],
  );

  return (
    <section
      className={`aloc-root aloc-theme-${theme === 'light' ? 'light' : 'dark'}`}
      aria-label="Creality Hi エンクロージャー＋デスク 3D 部位ロケーター"
    >
      {/* Header strip */}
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

      {/* Main 3D viewport */}
      <div className="aloc-viewport">
        {webglFailed ? (
          <SvgFallback activeEntry={activeEntry} registry={registry} onSelect={onSelect} />
        ) : (
          <div ref={hostRef} className="aloc-canvas-host" />
        )}

        {/* SolidCraft CAD filename badge (filename only) */}
        <div className="aloc-cad-badge" title="対応 SolidCraft ファイル">
          <FileCode2 size={13} />
          <span>{activeCadFile}</span>
        </div>

        {/* Scale & legend pill */}
        <div className="aloc-legend" aria-hidden="true">
          <span className="aloc-legend-item">
            <i className="is-enc" /> a. 本体
          </span>
          <span className="aloc-legend-item">
            <i className="is-stand" /> b. デスク
          </span>
          <span className="aloc-legend-item">
            <i className="is-jig" /> c. 治具
          </span>
        </div>

        {/* Dynamic floating 3D callout badge */}
        {calloutPos && activeEntry && calloutPos.key === activeKey && (
          <div
            ref={calloutRef}
            className={`aloc-callout is-${activeKey === selectedKey ? 'selected' : 'hovered'} group-${activeGroup}`}
            style={{ left: `${calloutPos.x}px`, top: `${calloutPos.y}px` }}
          >
            <span className="aloc-callout-code">{activeEntry.code}</span>
            <span className="aloc-callout-id">{activeEntry.pid}</span>
            <span className="aloc-callout-name">{activeEntry.spec.shortLabel}</span>
          </div>
        )}

        {/* Subtle controls hint */}
        {!webglFailed && (
          <div className="aloc-controls-hint" aria-hidden="true">
            <Move size={11} /> ドラッグ回転 · ホイール拡大 · 中ボタン移動 · クリック選択
          </div>
        )}
      </div>

      {/* Collapsible Jig Reference Drawer (docked below canvas so 3D view is never obscured) */}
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
              return (
                <button
                  key={entry.specKey}
                  type="button"
                  className={`aloc-jig-card ${isSel ? 'is-selected' : ''} ${isHov ? 'is-hovered' : ''}`}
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
              );
            })}
          </div>
        )}
      </aside>

      {/* Bottom HUD readout bar */}
      <footer className="aloc-hud">
        {activeEntry ? (
          <div className="aloc-hud-active">
            <div className="aloc-hud-badges">
              <span className={`aloc-hud-code group-${activeGroup}`}>{activeEntry.code}</span>
              <span className="aloc-hud-pid">{activeEntry.pid}</span>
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
              <p>スタンド 800×700×700 mm ／ エンクロージャー 600×550×650 mm ＋ CFS</p>
            </div>
          </div>
        )}
      </footer>
    </section>
  );
}
