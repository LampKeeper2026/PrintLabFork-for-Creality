import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Box, Eye, Layers, RotateCcw, Search, AlertCircle } from 'lucide-react';
import { classifyCrealityVariant, drawing } from './printerMotion';
import { createRig } from './printerRig';
import './printer-gallery.css';

const DEFAULT_MODEL = 'Creality K2 Plus';
const LIVE_SAMPLE = { state: 'RUNNING', progress: 42, nozzle: 220, bed: 60 };

const SERIES_CHIPS = [
  { id: 'all', label: 'すべて' },
  { id: 'hi', label: 'Hi' },
  { id: 'k2', label: 'K2' },
  { id: 'k1', label: 'K1' },
  { id: 'sermoon', label: 'Sermoon・他' },
  { id: 'ender5', label: 'Ender-5' },
  { id: 'ender3', label: 'Ender-3' },
  { id: 'cr', label: 'CR 系' },
  { id: 'cr30', label: 'CR-30' },
];

const VARIANT_LABELS = {
  creality_hi: 'Creality Hi (i3 / サイド CFS)',
  k2_combo: 'K2 / K3 / GS CoreXY (トップ CFS)',
  k1_enclosed: 'K1 密閉 CoreXY',
  k1_open: 'K1 SE オープン CoreXY',
  sermoon_pro: 'Sermoon / Z2 / mBox',
  ender5_cube: 'Ender-5 フレームキューブ',
  cr30_belt: 'CR-30 45° ベルトコンベア',
  ender3_v3_corexz: 'Ender-3 V3 CoreXZ',
  cr_m4_large: 'CR 大型ガントリー (タイロッド付)',
  ender3_classic: 'Ender-3 / ベッドスリンガー',
  generic: '汎用 3D プリンタ',
};

const KINEMATICS_LABELS = {
  corexy: 'CoreXY',
  bed_y: 'Bed-Y',
  belt: '45° Belt',
};

const FALLBACK_MODELS = [
  { model: 'Creality K2 Plus', kinematics: 'corexy', width_mm: 350, depth_mm: 350, height_mm: 350, nozzles_mm: [0.4] },
  { model: 'Creality K2 Pro', kinematics: 'corexy', width_mm: 300, depth_mm: 300, height_mm: 300, nozzles_mm: [0.4] },
  { model: 'Creality Hi', kinematics: 'bed_y', width_mm: 260, depth_mm: 260, height_mm: 300, nozzles_mm: [0.4] },
  { model: 'Creality K1 Max', kinematics: 'corexy', width_mm: 300, depth_mm: 300, height_mm: 300, nozzles_mm: [0.4] },
  { model: 'Creality K1 SE', kinematics: 'corexy', width_mm: 220, depth_mm: 220, height_mm: 250, nozzles_mm: [0.4] },
  { model: 'Creality Sermoon D3', kinematics: 'corexy', width_mm: 300, depth_mm: 250, height_mm: 300, nozzles_mm: [0.4] },
  { model: 'Creality Ender-5 Max', kinematics: 'corexy', width_mm: 400, depth_mm: 400, height_mm: 400, nozzles_mm: [0.4] },
  { model: 'Creality Ender-3 V3 Plus', kinematics: 'bed_y', width_mm: 300, depth_mm: 300, height_mm: 330, nozzles_mm: [0.4] },
  { model: 'Creality CR-M4', kinematics: 'bed_y', width_mm: 450, depth_mm: 450, height_mm: 470, nozzles_mm: [0.4] },
  { model: 'Creality CR-30', kinematics: 'belt', width_mm: 170, depth_mm: 9999, height_mm: 200, nozzles_mm: [0.4] },
];

function classifySeries(modelName = '') {
  const s = String(modelName || '').trim();
  if (/creality\s*hi/i.test(s)) return 'hi';
  if (/cr[- ]?30/i.test(s)) return 'cr30';
  if (/(k2|k3|gs[- ]?0[1-4])/i.test(s)) return 'k2';
  if (/(k1|k1c)/i.test(s)) return 'k1';
  if (/ender[- ]?5/i.test(s)) return 'ender5';
  if (/ender[- ]?3/i.test(s)) return 'ender3';
  if (/cr[- ]?(m4|10|6|20)/i.test(s)) return 'cr';
  return 'sermoon';
}

function supportsCfs(variant) {
  return ['creality_hi', 'k2_combo', 'k1_enclosed', 'k1_open'].includes(variant);
}

function formatDims(item) {
  if (!item) return '—';
  const w = Number.isFinite(+item.width_mm) ? Math.round(item.width_mm) : 0;
  const d = +item.depth_mm > 1000 ? '∞' : Number.isFinite(+item.depth_mm) ? Math.round(item.depth_mm) : 0;
  const h = Number.isFinite(+item.height_mm) ? Math.round(item.height_mm) : 0;
  return `${w}×${d}×${h} mm`;
}

function freeScene(scene) {
  const resources = new Set();
  scene.traverse((item) => {
    if (item.geometry) resources.add(item.geometry);
    item.shadow?.dispose();
    for (const mat of [item.material].flat().filter(Boolean)) {
      resources.add(mat);
      for (const v of Object.values(mat)) {
        if (v?.isTexture) resources.add(v);
      }
    }
  });
  resources.forEach((res) => res.dispose());
}

function buildMachineSpec(item, cfsEnabled) {
  const variant = classifyCrealityVariant(item.model);
  return {
    model: item.model,
    kinematics: item.kinematics || 'bed_y',
    height_mm: Number(item.height_mm) || 250,
    bed: {
      width: Number(item.width_mm) || 220,
      depth: Number(item.depth_mm) || 220,
      origin: [0, 0],
    },
    tools: (Array.isArray(item.nozzles_mm) && item.nozzles_mm.length ? item.nozzles_mm : [0.4]).map((d, i) => ({
      index: i,
      diameter_mm: Number(d) || 0.4,
    })),
    cfs: supportsCfs(variant) ? Boolean(cfsEnabled) : false,
  };
}

function computeFittedCamera(camera, controls, rigGroup, fallbackSpan, resetDirection = true) {
  const box = new T.Box3().setFromObject(rigGroup);
  const isValid =
    !box.isEmpty() &&
    [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z].every(Number.isFinite);
  if (!isValid) {
    controls.target.set(0, fallbackSpan * 0.45, 0);
    const dir = new T.Vector3(0.88, 0.52, 1.85).normalize();
    camera.position.copy(dir.multiplyScalar(fallbackSpan * 3.8)).add(controls.target);
    controls.update();
    return;
  }

  const center = box.getCenter(new T.Vector3());
  const size = box.getSize(new T.Vector3());
  const viewDir = resetDirection
    ? new T.Vector3(0.88, 0.52, 1.85).normalize()
    : camera.position.clone().sub(controls.target).normalize();
  if (viewDir.lengthSq() < 1e-6) viewDir.set(0.88, 0.52, 1.85).normalize();

  const worldUp = new T.Vector3(0, 1, 0);
  const right = new T.Vector3().crossVectors(worldUp, viewDir);
  if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
  right.normalize();
  const up = new T.Vector3().crossVectors(viewDir, right).normalize();

  const halfW = (Math.abs(right.x) * size.x + Math.abs(right.y) * size.y + Math.abs(right.z) * size.z) * 0.5;
  const halfH = (Math.abs(up.x) * size.x + Math.abs(up.y) * size.y + Math.abs(up.z) * size.z) * 0.5;
  const halfD = (Math.abs(viewDir.x) * size.x + Math.abs(viewDir.y) * size.y + Math.abs(viewDir.z) * size.z) * 0.5;

  const vFov = T.MathUtils.degToRad(camera.fov);
  const aspect = Math.max(0.4, camera.aspect || 1);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);

  const distV = halfH / Math.tan(vFov / 2);
  const distH = halfW / Math.tan(hFov / 2);
  const margin = 1.24;
  const distance = Math.max(distV, distH) * margin + halfD;

  controls.target.copy(center);
  controls.minDistance = Math.max(fallbackSpan * 0.15, distance * 0.18);
  controls.maxDistance = Math.max(fallbackSpan * 10, distance * 3.5);
  camera.near = Math.max(0.05, distance / 120);
  camera.far = Math.max(fallbackSpan * 24, distance * 14);
  camera.updateProjectionMatrix();
  camera.position.copy(viewDir.multiplyScalar(distance)).add(center);
  controls.update();
}

export default function PrinterGallery({ theme = 'dark' }) {
  const [models, setModels] = useState(FALLBACK_MODELS);
  const [sourceNote, setSourceNote] = useState('モデル一覧を読み込み中…');
  const [series, setSeries] = useState('all');
  const [query, setQuery] = useState('');
  const [selectedName, setSelectedName] = useState(DEFAULT_MODEL);
  const [cfsEnabled, setCfsEnabled] = useState(true);
  const [controlMode, setControlMode] = useState('standard');
  const [transparent, setTransparent] = useState(false);
  const [renderError, setRenderError] = useState('');

  const hostRef = useRef(null);
  const stageRef = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/creality/models', { cache: 'no-store', signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        const rows = Array.isArray(data?.models) && data.models.length ? data.models : null;
        if (rows) {
          setModels(rows);
          setSourceNote('');
          setSelectedName((prev) =>
            rows.some((m) => m.model === prev)
              ? prev
              : rows.find((m) => m.model === DEFAULT_MODEL)?.model || rows[0].model
          );
        } else {
          setSourceNote('ローカル API が空を返したため、内蔵フォールバックを表示中');
        }
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        setSourceNote('API に接続できないため、代表 10 機種のフォールバックを表示中');
      });
    return () => controller.abort();
  }, []);

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models.filter((m) => {
      if (series !== 'all' && classifySeries(m.model) !== series) return false;
      if (!q) return true;
      const v = classifyCrealityVariant(m.model);
      return `${m.model} ${m.kinematics} ${v} ${VARIANT_LABELS[v] || ''}`.toLowerCase().includes(q);
    });
  }, [models, series, query]);

  const selectedModel = useMemo(
    () => models.find((m) => m.model === selectedName) || models[0] || FALLBACK_MODELS[0],
    [models, selectedName]
  );

  const selectedVariant = classifyCrealityVariant(selectedModel?.model);
  const cfsAvailable = supportsCfs(selectedVariant);
  const effectiveCfs = cfsAvailable && cfsEnabled;
  const light = theme === 'light';

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !selectedModel) return;

    setRenderError('');
    let dead = false;
    let rafId = 0;
    let renderer = null;
    let scene = null;
    let controls = null;
    let resizeObserver = null;
    let rig = null;

    const machine = buildMachineSpec(selectedModel, effectiveCfs);
    const layout = drawing(machine, selectedModel.model);
    const { span, unit } = layout;

    try {
      renderer = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
      const canvas = renderer.domElement;
      renderer.setClearColor(0, 0);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.65));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = T.PCFSoftShadowMap;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = true;
      renderer.outputColorSpace = T.SRGBColorSpace;
      canvas.tabIndex = 0;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `${selectedModel.model} 3D プレビュー`);
      canvas.dataset.model = selectedModel.model;
      canvas.dataset.variant = selectedVariant;
      canvas.dataset.cfs = String(layout.hasCfs);
      host.appendChild(canvas);

      scene = new T.Scene();
      const w = host.clientWidth || 800;
      const h = host.clientHeight || 540;
      const camera = new T.PerspectiveCamera(32, w / h, Math.max(0.05, span / 800), span * 28);
      controls = new OrbitControls(camera, canvas);
      controls.enablePan = true;
      controls.screenSpacePanning = true;
      controls.minPolarAngle = 0.06;
      controls.maxPolarAngle = Math.PI * 0.65;
      controls.zoomSpeed = 0.85;

      const applyMode = (mode) => {
        if (mode === 'cad') {
          controls.mouseButtons = { LEFT: T.MOUSE.ROTATE, MIDDLE: T.MOUSE.PAN, RIGHT: T.MOUSE.ROTATE };
        } else {
          controls.mouseButtons = { LEFT: T.MOUSE.ROTATE, MIDDLE: T.MOUSE.PAN, RIGHT: T.MOUSE.PAN };
        }
        canvas.dataset.controlMode = mode;
      };
      applyMode(controlMode);

      const blockMiddle = (e) => {
        if (e.button === 1) e.preventDefault();
      };
      canvas.addEventListener('mousedown', blockMiddle);
      canvas.addEventListener('auxclick', blockMiddle);

      scene.add(new T.HemisphereLight(0xeef6ff, 0xcad2cc, light ? 1.8 : 1.48));
      const addSun = (color, power, x, y, z, shadow = false) => {
        const lamp = new T.DirectionalLight(color, power);
        lamp.position.set(x * span, y * span, z * span);
        scene.add(lamp);
        if (shadow) {
          lamp.castShadow = true;
          Object.assign(lamp.shadow.camera, {
            left: -span * 1.4,
            right: span * 1.4,
            top: span * 1.8,
            bottom: -span * 1.2,
            near: 0.1,
            far: span * 6,
          });
          lamp.shadow.mapSize.set(1024, 1024);
          lamp.shadow.normalBias = 0.55 * unit;
        }
      };
      addSun(0xfff4e1, 2.25, -1, 1.65, 1.28, true);
      addSun(0xefffff, 2.35, 0.45, 1.0, -1.6);
      addSun(0xb7d4e2, 1.15, 1.65, 0.35, 0.22);

      rig = createRig(scene, layout, light);
      rig.move?.();
      rig.setStatus?.(LIVE_SAMPLE);
      rig.effects?.(true, 0, null, null);
      rig.transparent?.(transparent);

      const draw = () => {
        if (dead || rafId) return;
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          if (!dead) renderer.render(scene, camera);
        });
      };

      const reset = () => {
        computeFittedCamera(camera, controls, rig.group, span, true);
        draw();
      };

      const resize = () => {
        const cw = host.clientWidth;
        const ch = host.clientHeight;
        if (!cw || !ch) return;
        renderer.setSize(cw, ch, false);
        camera.aspect = cw / ch;
        camera.updateProjectionMatrix();
        reset();
      };

      const onKey = (event) => {
        const s = new T.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
        if (event.key === 'ArrowLeft') s.theta -= 0.13;
        else if (event.key === 'ArrowRight') s.theta += 0.13;
        else if (event.key === 'ArrowUp') s.phi -= 0.1;
        else if (event.key === 'ArrowDown') s.phi += 0.1;
        else if (event.key === '+' || event.key === '=') s.radius *= 0.88;
        else if (event.key === '-') s.radius *= 1.12;
        else if (event.key === 'Home') {
          reset();
          return;
        } else return;
        event.preventDefault();
        camera.position.setFromSpherical(s).add(controls.target);
        controls.update();
        draw();
      };

      const onContextLost = () => {
        if (!dead) setRenderError('WebGL コンテキストが失われました。再読み込みしてください。');
      };

      resize();
      controls.addEventListener('change', draw);
      canvas.addEventListener('keydown', onKey);
      canvas.addEventListener('webglcontextlost', onContextLost);
      resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(host);

      stageRef.current = {
        reset,
        setControlMode: (mode) => applyMode(mode),
        setTransparent: (en) => {
          rig?.transparent?.(en);
          renderer.shadowMap.needsUpdate = true;
          draw();
        },
        dispose: () => {
          dead = true;
          cancelAnimationFrame(rafId);
          resizeObserver?.disconnect();
          canvas.removeEventListener('keydown', onKey);
          canvas.removeEventListener('mousedown', blockMiddle);
          canvas.removeEventListener('auxclick', blockMiddle);
          canvas.removeEventListener('webglcontextlost', onContextLost);
          controls.removeEventListener('change', draw);
          controls.dispose();
          freeScene(scene);
          renderer.dispose();
          canvas.remove();
        },
      };
    } catch (err) {
      if (renderer) {
        controls?.dispose();
        if (scene) freeScene(scene);
        renderer.dispose();
        renderer.domElement?.remove();
      }
      stageRef.current = null;
      setRenderError(err?.message || String(err));
    }

    return () => {
      dead = true;
      stageRef.current?.dispose();
      stageRef.current = null;
    };
  }, [selectedModel, effectiveCfs, light]);

  useEffect(() => {
    stageRef.current?.setControlMode(controlMode);
  }, [controlMode]);

  useEffect(() => {
    stageRef.current?.setTransparent(transparent);
  }, [transparent]);

  return (
    <div className="printer-gallery" data-selected-model={selectedModel?.model || ''}>
      <aside className="gallery-sidebar" aria-label="Creality 機種一覧">
        <div className="gallery-sidebar-head">
          <h1>機種ギャラリー</h1>
          <span className="gallery-count">
            {filteredModels.length} / {models.length} 機種
          </span>
        </div>

        {sourceNote && <p className="gallery-source-note">{sourceNote}</p>}

        <label className="search-box gallery-search">
          <Search size={15} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="機種名・構造を検索…"
            aria-label="機種を検索"
          />
        </label>

        <div className="gallery-chips" role="group" aria-label="シリーズで絞り込み">
          {SERIES_CHIPS.map((chip) => (
            <button
              key={chip.id}
              type="button"
              className="gallery-chip"
              aria-pressed={series === chip.id}
              onClick={() => setSeries(chip.id)}
            >
              {chip.label}
            </button>
          ))}
        </div>

        <div className="gallery-model-list" role="listbox" aria-label="プリンタ機種">
          {filteredModels.length ? (
            filteredModels.map((item) => {
              const v = classifyCrealityVariant(item.model);
              const isSelected = item.model === selectedModel?.model;
              return (
                <button
                  key={item.model}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className="gallery-model-item"
                  onClick={() => setSelectedName(item.model)}
                >
                  <div className="gallery-model-name-row">
                    <span className="gallery-model-name" title={item.model}>
                      {item.model}
                    </span>
                    {supportsCfs(v) && <span className="gallery-cfs-dot">CFS</span>}
                  </div>
                  <div className="gallery-model-meta">
                    <span>{formatDims(item)}</span>
                    <span>{KINEMATICS_LABELS[item.kinematics] || item.kinematics}</span>
                  </div>
                </button>
              );
            })
          ) : (
            <p className="gallery-empty-list">条件に一致する機種が見つかりません。</p>
          )}
        </div>
      </aside>

      <section className="gallery-stage-panel" aria-label="3D 機種ステージ">
        <header className="gallery-stage-header">
          <div className="gallery-title-block">
            <div className="gallery-title-line">
              <h2>{selectedModel?.model}</h2>
              <span className="gallery-badge accent">
                {KINEMATICS_LABELS[selectedModel?.kinematics] || selectedModel?.kinematics}
              </span>
              <span className="gallery-badge">{VARIANT_LABELS[selectedVariant] || selectedVariant}</span>
            </div>
            <div className="gallery-specs-row">
              <span>
                造形サイズ: <strong>{formatDims(selectedModel)}</strong>
              </span>
              <span>
                ノズル:{' '}
                <strong>
                  {(Array.isArray(selectedModel?.nozzles_mm) && selectedModel.nozzles_mm.length
                    ? selectedModel.nozzles_mm
                    : [0.4]
                  )
                    .map((n) => `Ø${n}`)
                    .join(' / ')}{' '}
                  mm
                </strong>
              </span>
              <span>
                CFS:{' '}
                <strong>
                  {cfsAvailable ? (effectiveCfs ? '装着中 (4 スプール)' : '未装着') : '非対応'}
                </strong>
              </span>
            </div>
          </div>

          <div className="gallery-controls">
            <button
              type="button"
              className="gallery-toggle"
              aria-pressed={effectiveCfs}
              disabled={!cfsAvailable}
              title={
                cfsAvailable
                  ? '4 スプール CFS ドライボックスの表示を切替'
                  : 'この機種バリエーションは CFS 非対応'
              }
              onClick={() => setCfsEnabled((prev) => !prev)}
            >
              <Layers size={14} />
              CFS 装着 (Combo)
            </button>

            <div className="gallery-seg" role="group" aria-label="操作モード">
              <button
                type="button"
                aria-pressed={controlMode === 'standard'}
                onClick={() => setControlMode('standard')}
              >
                標準
              </button>
              <button
                type="button"
                aria-pressed={controlMode === 'cad'}
                onClick={() => setControlMode('cad')}
              >
                CAD
              </button>
            </div>

            <button
              type="button"
              className="gallery-toggle"
              aria-pressed={transparent}
              onClick={() => setTransparent((prev) => !prev)}
            >
              <Eye size={14} />
              透過表示
            </button>

            <button
              type="button"
              className="gallery-reset-btn"
              onClick={() => stageRef.current?.reset()}
              title="視点をリセット"
              aria-label="視点をリセット"
            >
              <RotateCcw size={16} />
            </button>
          </div>
        </header>

        <div className="gallery-canvas-wrap">
          <div ref={hostRef} className="gallery-canvas-host" />
          {renderError && (
            <div className="gallery-stage-error" role="alert">
              <AlertCircle size={28} />
              <strong>{selectedModel?.model} の 3D 表示中にエラーが発生しました</strong>
              <code>{renderError}</code>
            </div>
          )}
        </div>

        <footer className="gallery-footer">
          <div className="gallery-readout">
            <span className="gallery-readout-pill">
              <i />
              <strong>42%</strong> / <strong>220°C</strong> / <strong>60°C</strong>
            </span>
            <span className="muted">
              <Box size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
              画面表示デモ値（LCD 同期済み）
            </span>
          </div>
          <span className="gallery-hint">
            左ドラッグ: 回転 · 中ドラッグ{controlMode === 'standard' ? ' / 右ドラッグ' : ''}: パン · ホイール: ズーム
          </span>
        </footer>
      </section>
    </div>
  );
}
