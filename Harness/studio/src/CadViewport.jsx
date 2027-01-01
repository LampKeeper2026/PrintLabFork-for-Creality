import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Hand,
  ScanSearch,
  Ruler,
  Maximize2,
  RotateCw,
  RotateCcw,
  Grid3X3,
  Crosshair,
  Contrast,
  Map as MapIcon,
  Layers,
  Magnet,
  Trash2,
  ZoomIn,
  ZoomOut,
  X,
  Check,
} from 'lucide-react';
import { dxfArcToSvgPath, dxfPolylineToSvgPath } from './dxfParser';

const MIN_SCALE_RATIO = 0.25; // Allow zooming out to 25% of fit
const MAX_SCALE_IMG = 16; // Up to 1600% for raster drawings
const MAX_SCALE_PDF = 16 * (96 / 72); // Up to 1600% at 96dpi CSS scale for PDF pages
const MAX_SCALE_DXF = 400; // Up to 400 px/mm for vector DXF
const PAGE_SCROLL_PAD = 24;
const SHIFT_STEP_THRESHOLD = 40;
const SHIFT_STEP_COOLDOWN_MS = 220;
const SHIFT_IDLE_RESET_MS = 180;
const CALIB_STORAGE_PREFIX = 'printlab.cad.calib.v1:';

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function clampAxis(t, effSize, stageSize, pad = PAGE_SCROLL_PAD) {
  if (!Number.isFinite(stageSize) || stageSize < 20) return t;
  if (effSize + pad * 2 > stageSize) {
    return clamp(t, stageSize - pad - effSize / 2, pad + effSize / 2);
  }
  return clamp(t, effSize / 2, stageSize - effSize / 2);
}

function normRot(deg) {
  return ((deg % 360) + 360) % 360;
}

function rotTrig(deg) {
  const r = normRot(deg);
  if (r === 90) return { cos: 0, sin: 1 };
  if (r === 180) return { cos: -1, sin: 0 };
  if (r === 270) return { cos: 0, sin: -1 };
  return { cos: 1, sin: 0 };
}

function isEditableTarget(el) {
  if (!el) return false;
  const tag = (el.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(el.isContentEditable);
}

function fmtNum(n, digits = 1) {
  if (!Number.isFinite(n)) return '—';
  const rounded = Number(n.toFixed(digits));
  return Object.is(rounded, -0) ? (0).toFixed(digits) : rounded.toFixed(digits);
}

function niceGridStep(pxPerUnit, minPx = 42) {
  if (!Number.isFinite(pxPerUnit) || pxPerUnit <= 0) return 50;
  const raw = minPx / pxPerUnit;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const mult of [1, 2, 5, 10]) {
    if (mult * pow >= raw) return mult * pow;
  }
  return pow * 10;
}

function loadCalibration(itemId) {
  if (!itemId) return null;
  try {
    const raw = localStorage.getItem(`${CALIB_STORAGE_PREFIX}${itemId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Number.isFinite(parsed.mmPerUnit) && parsed.mmPerUnit > 0) {
      return parsed;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

function saveCalibration(itemId, value) {
  if (!itemId) return;
  try {
    if (!value) {
      localStorage.removeItem(`${CALIB_STORAGE_PREFIX}${itemId}`);
    } else {
      localStorage.setItem(`${CALIB_STORAGE_PREFIX}${itemId}`, JSON.stringify(value));
    }
  } catch {
    // Ignore storage errors
  }
}

const CadViewport = forwardRef(function CadViewport(
  {
    itemId,
    calibKey = null,
    mode = 'image', // 'image' | 'dxf' | 'pdf'
    imageUrl = null,
    imageAlt = '',
    dxfData = null,
    docSize = null,
    docDisplayFactor = 1,
    docDisplayUnit = 'px',
    docLabel = null,
    customDocLayer = null,
    minimapLayer = null,
    toolbarStartSlot = null,
    leftRailSlot = null,
    stageOverlaySlot = null,
    contextMenuExtras = null,
    onViewMetricsChange = null,
    onCustomEscape = null,
    fitOnDocSizeChange = false,
    wheelMode = 'zoom', // 'zoom' | 'page-scroll'
    onPageStep = null,
    pageKey = null,
    pageKeyReady = true,
    getSavedPageView = null,
    onPageViewChange = null,
    canvasMode,
    onCanvasModeChange,
  },
  ref,
) {
  const effectiveCalibKey = calibKey || itemId;
  const hasPageMemory = pageKey !== null && pageKey !== undefined;
  const pageToken = hasPageMemory ? `${itemId ?? ''}::${pageKey}` : null;
  const effectivePageReady = !hasPageMemory || pageKeyReady;
  const stageRef = useRef(null);
  const minimapRef = useRef(null);
  const dragRef = useRef(null);
  const pointersRef = useRef(new Map());
  const pinchRef = useRef(null);
  const calibInputRef = useRef(null);
  const shiftWheelRef = useRef({ acc: 0, lastStepAt: 0, lastEventAt: 0 });
  const restoredTokenRef = useRef(null);
  const restoredSnapshotRef = useRef(null);

  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const [imgSize, setImgSize] = useState(null);
  const [view, setView] = useState({ scale: 1, tx: 0, ty: 0, rot: 0 });
  const [initialized, setInitialized] = useState(false);
  const autoFitRef = useRef(true);
  const viewRef = useRef(view);
  viewRef.current = view;
  const stageSizeRef = useRef(stageSize);
  stageSizeRef.current = stageSize;

  // CAD tool state
  const [tool, setTool] = useState('pan'); // 'pan' | 'zoom-box' | 'measure'
  const [spaceDown, setSpaceDown] = useState(false);
  const [showGrid, setShowGrid] = useState(mode === 'dxf');
  const [showCrosshair, setShowCrosshair] = useState(mode === 'dxf');
  const [showMinimap, setShowMinimap] = useState(true);
  const [sharpPixels, setSharpPixels] = useState(false);
  const [osnapEnabled, setOsnapEnabled] = useState(true);
  const [layersOpen, setLayersOpen] = useState(false);
  const [hiddenLayers, setHiddenLayers] = useState(() => new Set());
  const [contextMenu, setContextMenu] = useState(null); // { x, y }

  // Pointer & interactive overlays
  const [cursorScreen, setCursorScreen] = useState(null);
  const [zoomBox, setZoomBox] = useState(null); // { x1, y1, x2, y2 }
  const [measureDraft, setMeasureDraft] = useState(null); // { u, v, snap }
  const [measurements, setMeasurements] = useState([]); // [{ id, a: {u,v}, b: {u,v} }]
  const [calibPrompt, setCalibPrompt] = useState(null); // { measureId, docDist, input }
  const [calibration, setCalibration] = useState(() =>
    mode === 'image' || mode === 'pdf' ? loadCalibration(effectiveCalibKey) : null,
  );
  const [activeSnap, setActiveSnap] = useState(null);

  // Canvas appearance fallback if parent didn't pass controlled state
  const [localCanvasMode, setLocalCanvasMode] = useState(mode === 'dxf' ? 'blueprint' : 'light');
  const effCanvasMode = canvasMode || localCanvasMode;
  const setEffCanvasMode = useCallback(
    (next) => {
      if (onCanvasModeChange) onCanvasModeChange(next);
      else setLocalCanvasMode(next);
    },
    [onCanvasModeChange],
  );

  // Document dimensions in normalized (u, v) space
  const docMetrics = useMemo(() => {
    if (mode === 'dxf' && dxfData?.bbox) {
      const { minX, minY, maxX, maxY, width, height } = dxfData.bbox;
      return { w: width, h: height, cx: width / 2, cy: height / 2, minX, minY, maxX, maxY, ready: true };
    }
    if (mode === 'pdf' && docSize?.w > 0 && docSize?.h > 0) {
      return { w: docSize.w, h: docSize.h, cx: docSize.w / 2, cy: docSize.h / 2, minX: 0, minY: 0, maxX: docSize.w, maxY: docSize.h, ready: true };
    }
    if (mode === 'image' && imgSize?.w > 0 && imgSize?.h > 0) {
      return { w: imgSize.w, h: imgSize.h, cx: imgSize.w / 2, cy: imgSize.h / 2, minX: 0, minY: 0, maxX: imgSize.w, maxY: imgSize.h, ready: true };
    }
    return { w: 1, h: 1, cx: 0.5, cy: 0.5, minX: 0, minY: 0, maxX: 1, maxY: 1, ready: false };
  }, [mode, dxfData, docSize, imgSize]);
  const docMetricsRef = useRef(docMetrics);
  docMetricsRef.current = docMetrics;

  // Unit & scale factor (DXF = exact mm; PDF = paper mm or calibrated mm; Image = px or calibrated mm)
  const unitInfo = useMemo(() => {
    if (mode === 'dxf') {
      return { unit: dxfData?.unit || 'mm', factor: 1, calibrated: true };
    }
    if (calibration?.mmPerUnit > 0) {
      return { unit: 'mm', factor: calibration.mmPerUnit, calibrated: true };
    }
    if (mode === 'pdf') {
      return { unit: docDisplayUnit || 'mm', factor: docDisplayFactor || (25.4 / 72), calibrated: false };
    }
    return { unit: 'px', factor: 1, calibrated: false };
  }, [mode, dxfData, calibration, docDisplayFactor, docDisplayUnit]);

  // Reset per-document state cleanly when item changes (NOT when per-page calibKey changes)
  useEffect(() => {
    setInitialized(false);
    autoFitRef.current = true;
    restoredTokenRef.current = null;
    restoredSnapshotRef.current = null;
    shiftWheelRef.current = { acc: 0, lastStepAt: 0, lastEventAt: 0 };
    setImgSize(null);
    setMeasureDraft(null);
    setMeasurements([]);
    setZoomBox(null);
    setCalibPrompt(null);
    setContextMenu(null);
    setHiddenLayers(new Set());
    setLayersOpen(false);
    setActiveSnap(null);
    setShowGrid(mode === 'dxf');
    setShowCrosshair(mode === 'dxf');
    if (mode === 'dxf' && !onCanvasModeChange) setLocalCanvasMode('blueprint');
  }, [itemId, mode, onCanvasModeChange]);

  // Reload per-page / per-document calibration without resetting viewport zoom or initialization
  useEffect(() => {
    setCalibPrompt(null);
    setCalibration(mode === 'image' || mode === 'pdf' ? loadCalibration(effectiveCalibKey) : null);
  }, [mode, effectiveCalibKey]);

  // Measure viewport container via ResizeObserver
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setStageSize((prev) =>
        Math.abs(prev.w - rect.width) > 0.5 || Math.abs(prev.h - rect.height) > 0.5
          ? { w: rect.width, h: rect.height }
          : prev,
      );
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Coordinate conversions
  const docToScreen = useCallback(
    (u, v, vw = view) => {
      const { cos, sin } = rotTrig(vw.rot);
      const du = u - docMetrics.cx;
      const dv = v - docMetrics.cy;
      const ru = du * cos - dv * sin;
      const rv = du * sin + dv * cos;
      return { x: vw.tx + vw.scale * ru, y: vw.ty + vw.scale * rv };
    },
    [docMetrics.cx, docMetrics.cy, view],
  );

  const screenToDoc = useCallback(
    (sx, sy, vw = view) => {
      const { cos, sin } = rotTrig(vw.rot);
      const ru = (sx - vw.tx) / (vw.scale || 1);
      const rv = (sy - vw.ty) / (vw.scale || 1);
      const u = docMetrics.cx + ru * cos + rv * sin;
      const v = docMetrics.cy - ru * sin + rv * cos;
      return { u, v };
    },
    [docMetrics.cx, docMetrics.cy, view],
  );

  const docToDisplay = useCallback(
    (u, v) => {
      if (mode === 'dxf') {
        return { x: docMetrics.minX + u, y: docMetrics.maxY - v };
      }
      return { x: u * unitInfo.factor, y: v * unitInfo.factor };
    },
    [mode, docMetrics.minX, docMetrics.maxY, unitInfo.factor],
  );

  const maxScale = mode === 'dxf' ? MAX_SCALE_DXF : mode === 'pdf' ? MAX_SCALE_PDF : MAX_SCALE_IMG;

  const computeFitScale = useCallback(
    (rotDeg = 0) => {
      if (!docMetrics.ready || stageSize.w < 20 || stageSize.h < 20) return 1;
      const effW = normRot(rotDeg) % 180 === 0 ? docMetrics.w : docMetrics.h;
      const effH = normRot(rotDeg) % 180 === 0 ? docMetrics.h : docMetrics.w;
      const pad = mode === 'dxf' ? 44 : 24;
      const availW = Math.max(40, stageSize.w - pad * 2);
      const availH = Math.max(40, stageSize.h - pad * 2);
      return clamp(Math.min(availW / effW, availH / effH), 0.01, maxScale);
    },
    [docMetrics, maxScale, mode, stageSize],
  );

  const fitScale = useMemo(() => computeFitScale(view.rot), [computeFitScale, view.rot]);
  const minScale = useMemo(() => Math.max(0.01, fitScale * MIN_SCALE_RATIO), [fitScale]);

  const fitView = useCallback(
    (keepRot = true) => {
      if (!docMetrics.ready || stageSize.w < 20 || stageSize.h < 20) return;
      const nextRot = keepRot ? view.rot : 0;
      const nextScale = computeFitScale(nextRot);
      autoFitRef.current = true;
      setView({
        scale: nextScale,
        tx: stageSize.w / 2,
        ty: stageSize.h / 2,
        rot: nextRot,
      });
    },
    [computeFitScale, docMetrics.ready, stageSize, view.rot],
  );

  // Auto-fit once for non-paged callers, or restore saved per-page zoom/pan (else fit) when pageKey changes
  useEffect(() => {
    if (!docMetrics.ready || stageSize.w < 20 || stageSize.h < 20) return;
    if (!hasPageMemory) {
      if (initialized) return;
      const nextScale = computeFitScale(0);
      autoFitRef.current = true;
      setView({ scale: nextScale, tx: stageSize.w / 2, ty: stageSize.h / 2, rot: 0 });
      setInitialized(true);
      return;
    }
    if (!effectivePageReady || restoredTokenRef.current === pageToken) return;
    const saved = getSavedPageView?.(pageKey);
    let nextView;
    let nextIsFit = true;
    if (saved && !saved.isFit && Number.isFinite(saved.scale) && saved.scale > 0) {
      const rot = normRot(Number.isFinite(saved.rot) ? saved.rot : 0);
      const fitForRot = computeFitScale(rot);
      const minForRot = Math.max(0.01, fitForRot * MIN_SCALE_RATIO);
      const scale = clamp(saved.scale, minForRot, maxScale);
      const u = Number.isFinite(saved.u) ? saved.u : docMetrics.cx;
      const v = Number.isFinite(saved.v) ? saved.v : docMetrics.cy;
      const { cos, sin } = rotTrig(rot);
      const du = u - docMetrics.cx;
      const dv = v - docMetrics.cy;
      const ru = du * cos - dv * sin;
      const rv = du * sin + dv * cos;
      const rawTx = stageSize.w / 2 - scale * ru;
      const rawTy = stageSize.h / 2 - scale * rv;
      const effW = rot % 180 === 0 ? docMetrics.w * scale : docMetrics.h * scale;
      const effH = rot % 180 === 0 ? docMetrics.h * scale : docMetrics.w * scale;
      nextView = {
        scale,
        tx: clampAxis(rawTx, effW, stageSize.w, PAGE_SCROLL_PAD),
        ty: clampAxis(rawTy, effH, stageSize.h, PAGE_SCROLL_PAD),
        rot,
      };
      nextIsFit = false;
    } else {
      const rot = saved && Number.isFinite(saved.rot) ? normRot(saved.rot) : 0;
      nextView = {
        scale: computeFitScale(rot),
        tx: stageSize.w / 2,
        ty: stageSize.h / 2,
        rot,
      };
      nextIsFit = true;
    }
    autoFitRef.current = nextIsFit;
    restoredTokenRef.current = pageToken;
    restoredSnapshotRef.current = { token: pageToken, ...nextView };
    setView(nextView);
    if (!initialized) setInitialized(true);
  }, [
    computeFitScale,
    docMetrics.cx,
    docMetrics.h,
    docMetrics.ready,
    docMetrics.w,
    effectivePageReady,
    getSavedPageView,
    hasPageMemory,
    initialized,
    maxScale,
    pageKey,
    pageToken,
    stageSize,
  ]);

  // Persist user-adjusted view per page (skipped until restore completes and until user diverges from restored view)
  useEffect(() => {
    if (
      !hasPageMemory ||
      !onPageViewChange ||
      !initialized ||
      !docMetrics.ready ||
      !effectivePageReady ||
      restoredTokenRef.current !== pageToken ||
      stageSize.w < 20 ||
      stageSize.h < 20
    ) {
      return;
    }
    const snap = restoredSnapshotRef.current;
    if (
      snap &&
      snap.token === pageToken &&
      Math.abs(view.scale - snap.scale) < 1e-5 &&
      Math.abs(view.tx - snap.tx) < 0.05 &&
      Math.abs(view.ty - snap.ty) < 0.05 &&
      view.rot === snap.rot
    ) {
      return;
    }
    restoredSnapshotRef.current = null;
    if (autoFitRef.current) {
      onPageViewChange(pageKey, { isFit: true, rot: normRot(view.rot) });
      return;
    }
    const center = screenToDoc(stageSize.w / 2, stageSize.h / 2, view);
    onPageViewChange(pageKey, {
      isFit: false,
      scale: view.scale,
      u: center.u,
      v: center.v,
      rot: normRot(view.rot),
    });
  }, [
    docMetrics.ready,
    effectivePageReady,
    hasPageMemory,
    initialized,
    onPageViewChange,
    pageKey,
    pageToken,
    screenToDoc,
    stageSize,
    view,
  ]);

  // Auto-refit on container resize (e.g. window resize or sidebar collapse) when in fit mode;
  // otherwise keep the user's manual zoom and shift center smoothly.
  const prevStageRef = useRef(stageSize);
  useEffect(() => {
    const prev = prevStageRef.current;
    prevStageRef.current = stageSize;
    if (!initialized || prev.w < 20 || prev.h < 20 || stageSize.w < 20 || stageSize.h < 20) return;
    if (Math.abs(stageSize.w - prev.w) <= 0.5 && Math.abs(stageSize.h - prev.h) <= 0.5) return;
    if (autoFitRef.current) {
      setView((v) => ({
        ...v,
        scale: computeFitScale(v.rot),
        tx: stageSize.w / 2,
        ty: stageSize.h / 2,
      }));
    } else {
      const dx = (stageSize.w - prev.w) / 2;
      const dy = (stageSize.h - prev.h) / 2;
      setView((v) => ({ ...v, tx: v.tx + dx, ty: v.ty + dy }));
    }
  }, [computeFitScale, initialized, stageSize]);

  // Optional re-fit when PDF page dimensions change while in fit mode (non-paged callers only)
  const prevDocRef = useRef({ w: docMetrics.w, h: docMetrics.h });
  useEffect(() => {
    const prev = prevDocRef.current;
    prevDocRef.current = { w: docMetrics.w, h: docMetrics.h };
    if (hasPageMemory || !fitOnDocSizeChange || !initialized || !docMetrics.ready) return;
    if (Math.abs(prev.w - docMetrics.w) > 0.5 || Math.abs(prev.h - docMetrics.h) > 0.5) {
      if (autoFitRef.current) {
        setView((v) => ({
          ...v,
          scale: computeFitScale(v.rot),
          tx: stageSize.w / 2,
          ty: stageSize.h / 2,
        }));
      }
    }
  }, [computeFitScale, docMetrics.h, docMetrics.ready, docMetrics.w, fitOnDocSizeChange, hasPageMemory, initialized, stageSize]);

  // Report current view metrics & visible document rect to custom layers (e.g. PdfCadViewer crisp re-render)
  const visibleDocRect = useMemo(() => {
    if (!docMetrics.ready || stageSize.w < 20 || stageSize.h < 20) return null;
    const corners = [
      screenToDoc(0, 0),
      screenToDoc(stageSize.w, 0),
      screenToDoc(stageSize.w, stageSize.h),
      screenToDoc(0, stageSize.h),
    ];
    const u0 = clamp(Math.min(...corners.map((c) => c.u)), 0, docMetrics.w);
    const u1 = clamp(Math.max(...corners.map((c) => c.u)), 0, docMetrics.w);
    const v0 = clamp(Math.min(...corners.map((c) => c.v)), 0, docMetrics.h);
    const v1 = clamp(Math.max(...corners.map((c) => c.v)), 0, docMetrics.h);
    return { u0, v0, u1, v1, w: Math.max(0, u1 - u0), h: Math.max(0, v1 - v0) };
  }, [docMetrics, screenToDoc, stageSize]);

  useEffect(() => {
    if (!onViewMetricsChange || !initialized || !docMetrics.ready) return;
    if (hasPageMemory && (!effectivePageReady || restoredTokenRef.current !== pageToken)) return;
    onViewMetricsChange({
      scale: view.scale,
      tx: view.tx,
      ty: view.ty,
      rot: view.rot,
      stageW: stageSize.w,
      stageH: stageSize.h,
      docW: docMetrics.w,
      docH: docMetrics.h,
      visibleDocRect,
    });
  }, [docMetrics.h, docMetrics.ready, docMetrics.w, effectivePageReady, hasPageMemory, initialized, onViewMetricsChange, pageToken, stageSize, view, visibleDocRect]);

  const zoomAt = useCallback(
    (sx, sy, targetScale) => {
      const clamped = clamp(targetScale, minScale, maxScale);
      autoFitRef.current = false;
      setView((v) => {
        const ru = (sx - v.tx) / (v.scale || 1);
        const rv = (sy - v.ty) / (v.scale || 1);
        return {
          ...v,
          scale: clamped,
          tx: sx - ru * clamped,
          ty: sy - rv * clamped,
        };
      });
    },
    [minScale, maxScale],
  );

  const zoomStep = useCallback(
    (mult) => {
      zoomAt(stageSize.w / 2, stageSize.h / 2, view.scale * mult);
    },
    [stageSize, view.scale, zoomAt],
  );

  const zoomActual = useCallback(() => {
    // Image: 1:1 pixel (scale=1); PDF: 100% nominal CSS 96dpi (96/72 px/pt); DXF: 96/25.4 px/mm
    const target = mode === 'dxf' ? 96 / 25.4 : mode === 'pdf' ? 96 / 72 : 1;
    zoomAt(stageSize.w / 2, stageSize.h / 2, target);
  }, [mode, stageSize, zoomAt]);

  const rotateBy = useCallback(
    (deltaDeg) => {
      setView((v) => {
        const nextRot = normRot(v.rot + deltaDeg);
        if (autoFitRef.current) {
          return {
            scale: computeFitScale(nextRot),
            tx: stageSize.w / 2,
            ty: stageSize.h / 2,
            rot: nextRot,
          };
        }
        const { cos, sin } = rotTrig(deltaDeg);
        const cx = stageSize.w / 2;
        const cy = stageSize.h / 2;
        const ru = (cx - v.tx) / (v.scale || 1);
        const rv = (cy - v.ty) / (v.scale || 1);
        const nru = ru * cos - rv * sin;
        const nrv = ru * sin + rv * cos;
        return {
          ...v,
          rot: nextRot,
          tx: cx - nru * v.scale,
          ty: cy - nrv * v.scale,
        };
      });
    },
    [computeFitScale, stageSize],
  );

  const cycleCanvasMode = useCallback(() => {
    if (mode === 'dxf') {
      setEffCanvasMode(effCanvasMode === 'light' ? 'blueprint' : 'light');
    } else {
      const order = ['light', 'dark', 'blueprint'];
      const idx = order.indexOf(effCanvasMode);
      setEffCanvasMode(order[(idx + 1) % order.length]);
    }
  }, [effCanvasMode, mode, setEffCanvasMode]);

  // Expose ESC handling & focusDocRect so parent dialog doesn't close while cancelling a CAD action
  useImperativeHandle(
    ref,
    () => ({
      handleEscape() {
        if (onCustomEscape?.()) return true;
        if (contextMenu) {
          setContextMenu(null);
          return true;
        }
        if (calibPrompt) {
          setCalibPrompt(null);
          return true;
        }
        if (layersOpen) {
          setLayersOpen(false);
          return true;
        }
        if (measureDraft) {
          setMeasureDraft(null);
          return true;
        }
        if (zoomBox) {
          setZoomBox(null);
          return true;
        }
        if (tool !== 'pan') {
          setTool('pan');
          return true;
        }
        return false;
      },
      fitView,
      focusDocRect(rect) {
        if (!rect || !docMetrics.ready || stageSize.w < 20 || stageSize.h < 20) return;
        const cx = (rect.u0 + rect.u1) / 2;
        const cy = (rect.v0 + rect.v1) / 2;
        const rw = Math.max(24, rect.u1 - rect.u0);
        const rh = Math.max(16, rect.v1 - rect.v0);
        const targetScale = clamp(
          Math.max(view.scale, Math.min((stageSize.w * 0.45) / rw, (stageSize.h * 0.35) / rh)),
          minScale,
          Math.min(maxScale, fitScale * 3.5),
        );
        const { cos, sin } = rotTrig(view.rot);
        const du = cx - docMetrics.cx;
        const dv = cy - docMetrics.cy;
        const ru = du * cos - dv * sin;
        const rv = du * sin + dv * cos;
        autoFitRef.current = false;
        setView((v) => ({
          ...v,
          scale: targetScale,
          tx: stageSize.w / 2 - targetScale * ru,
          ty: stageSize.h / 2 - targetScale * rv,
        }));
      },
    }),
    [calibPrompt, contextMenu, docMetrics.cx, docMetrics.cy, docMetrics.ready, fitScale, fitView, layersOpen, maxScale, measureDraft, minScale, onCustomEscape, stageSize, tool, view.rot, view.scale, zoomBox],
  );

  // OSNAP lookup in DXF mode (searches visible layers within 14px screen radius)
  const findSnap = useCallback(
    (sx, sy) => {
      if (mode !== 'dxf' || !osnapEnabled || !dxfData?.snapPoints?.length) return null;
      const thresholdSq = 14 * 14;
      // Priority slightly favors endpoint/center over midpoint/quadrant on exact ties
      const priority = { center: 0, endpoint: 1, midpoint: 2, quadrant: 3 };
      let best = null;
      let bestScore = Infinity;

      for (const sp of dxfData.snapPoints) {
        if (hiddenLayers.has(sp.layer)) continue;
        const u = sp.x - docMetrics.minX;
        const v = docMetrics.maxY - sp.y;
        const pt = docToScreen(u, v);
        const dx = pt.x - sx;
        const dy = pt.y - sy;
        const dSq = dx * dx + dy * dy;
        if (dSq <= thresholdSq) {
          const score = dSq + (priority[sp.kind] ?? 3) * 4;
          if (score < bestScore) {
            bestScore = score;
            best = { ...sp, u, v, sx: pt.x, sy: pt.y };
          }
        }
      }
      return best;
    },
    [docMetrics.maxY, docMetrics.minX, docToScreen, dxfData, hiddenLayers, mode, osnapEnabled],
  );

  // Non-passive wheel listener: cursor-centered zoom (default) or PDF page-scroll / Ctrl+zoom / Shift+page-step
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const normalizeDelta = (val, modeCode, pageRef) => {
      if (modeCode === 1) return val * 32;
      if (modeCode === 2) return val * Math.max(240, pageRef * 0.85);
      return val;
    };
    const onWheel = (e) => {
      e.preventDefault();
      e.stopPropagation();
      setContextMenu(null);
      const rect = el.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const stSize = stageSizeRef.current;

      if (wheelMode === 'page-scroll') {
        // Ctrl/Meta + Wheel (and trackpad pinch) -> cursor-centered zoom
        if (e.ctrlKey || e.metaKey) {
          let dy = normalizeDelta(e.deltaY, e.deltaMode, 400);
          dy = clamp(dy, -180, 180);
          if (dy === 0) return;
          const factor = Math.exp(-dy * 0.0035);
          zoomAt(sx, sy, viewRef.current.scale * factor);
          return;
        }

        // Shift + Wheel -> step page (handles Windows browsers emitting deltaX for Shift+Wheel)
        if (e.shiftKey) {
          const dx = normalizeDelta(e.deltaX, e.deltaMode, stSize.w || 400);
          const dy = normalizeDelta(e.deltaY, e.deltaMode, stSize.h || 400);
          const primary = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
          if (primary === 0) return;
          const now = performance.now();
          const sw = shiftWheelRef.current;
          if (
            now - sw.lastEventAt > SHIFT_IDLE_RESET_MS ||
            (sw.acc !== 0 && Math.sign(primary) !== Math.sign(sw.acc))
          ) {
            sw.acc = 0;
          }
          sw.lastEventAt = now;
          if (now - sw.lastStepAt < SHIFT_STEP_COOLDOWN_MS) {
            sw.acc = 0;
            return;
          }
          sw.acc += primary;
          if (Math.abs(sw.acc) >= SHIFT_STEP_THRESHOLD) {
            const dir = sw.acc > 0 ? 1 : -1;
            sw.acc = 0;
            sw.lastStepAt = now;
            onPageStep?.(dir);
          }
          return;
        }

        // Plain Wheel -> scroll/pan vertically and horizontally, clamped so the page stays reachable
        const dx = clamp(normalizeDelta(e.deltaX, e.deltaMode, stSize.w || 400), -600, 600);
        const dy = clamp(normalizeDelta(e.deltaY, e.deltaMode, stSize.h || 400), -600, 600);
        if (dx === 0 && dy === 0) return;
        const dm = docMetricsRef.current;
        if (!dm.ready) return;
        autoFitRef.current = false;
        setView((v) => {
          const effW = normRot(v.rot) % 180 === 0 ? dm.w * v.scale : dm.h * v.scale;
          const effH = normRot(v.rot) % 180 === 0 ? dm.h * v.scale : dm.w * v.scale;
          const nextTx = dx !== 0 ? clampAxis(v.tx - dx, effW, stSize.w, PAGE_SCROLL_PAD) : v.tx;
          const nextTy = dy !== 0 ? clampAxis(v.ty - dy, effH, stSize.h, PAGE_SCROLL_PAD) : v.ty;
          if (nextTx === v.tx && nextTy === v.ty) return v;
          return { ...v, tx: nextTx, ty: nextTy };
        });
        return;
      }

      // Default CAD zoom mode (DXF / raster images)
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 32;
      else if (e.deltaMode === 2) dy *= 400;
      dy = clamp(dy, -180, 180);
      const sensitivity = e.ctrlKey ? 0.0055 : 0.0018;
      const factor = Math.exp(-dy * sensitivity);
      zoomAt(sx, sy, viewRef.current.scale * factor);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [onPageStep, wheelMode, zoomAt]);

  // Global CAD keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e) => {
      if (isEditableTarget(e.target)) return;
      if (e.key === ' ') {
        e.preventDefault();
        if (!e.repeat) setSpaceDown(true);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'v' || k === 'h') {
        e.preventDefault();
        setTool('pan');
        setZoomBox(null);
      } else if (k === 'z') {
        e.preventDefault();
        setTool('zoom-box');
        setMeasureDraft(null);
      } else if (k === 'm') {
        e.preventDefault();
        setTool('measure');
        setZoomBox(null);
      } else if (k === 'f' || k === '0') {
        e.preventDefault();
        fitView(true);
      } else if (k === '1') {
        e.preventDefault();
        zoomActual();
      } else if (k === '+' || k === '=') {
        e.preventDefault();
        zoomStep(1.25);
      } else if (k === '-' || k === '_') {
        e.preventDefault();
        zoomStep(0.8);
      } else if (k === 'r') {
        e.preventDefault();
        rotateBy(e.shiftKey ? -90 : 90);
      } else if (k === 'g') {
        e.preventDefault();
        setShowGrid((v) => !v);
      } else if (k === 'x') {
        e.preventDefault();
        setShowCrosshair((v) => !v);
      } else if (k === 'i') {
        e.preventDefault();
        cycleCanvasMode();
      } else if (k === 'n') {
        e.preventDefault();
        setShowMinimap((v) => !v);
      } else if (k === 's' && mode === 'dxf') {
        e.preventDefault();
        setOsnapEnabled((v) => !v);
      } else if (k === 'l' && mode === 'dxf') {
        e.preventDefault();
        setLayersOpen((v) => !v);
      } else if (k === 'c') {
        if (measurements.length || measureDraft) {
          e.preventDefault();
          setMeasurements([]);
          setMeasureDraft(null);
          setCalibPrompt(null);
        }
      }
    };
    const onKeyUp = (e) => {
      if (e.key === ' ') setSpaceDown(false);
    };
    const onBlur = () => setSpaceDown(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [cycleCanvasMode, fitView, measureDraft, measurements.length, mode, rotateBy, zoomActual, zoomStep]);

  // Focus calibration mm input when opened
  useEffect(() => {
    if (calibPrompt) {
      setTimeout(() => calibInputRef.current?.select(), 10);
    }
  }, [calibPrompt]);

  const getLocalXY = (e) => {
    const rect = stageRef.current.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  // Resolve document point with optional OSNAP + Shift Ortho constraint
  const resolveMeasurePoint = useCallback(
    (sx, sy, shiftKey) => {
      const snap = findSnap(sx, sy);
      let docPt = snap ? { u: snap.u, v: snap.v } : screenToDoc(sx, sy);
      if (shiftKey && measureDraft && !snap) {
        const du = docPt.u - measureDraft.u;
        const dv = docPt.v - measureDraft.v;
        if (Math.abs(du) >= Math.abs(dv)) {
          docPt = { u: docPt.u, v: measureDraft.v };
        } else {
          docPt = { u: measureDraft.u, v: docPt.v };
        }
      }
      return { ...docPt, snap };
    },
    [findSnap, measureDraft, screenToDoc],
  );

  const handlePointerDown = (e) => {
    setContextMenu(null);
    const { x, y } = getLocalXY(e);

    // Track touch pointers for 2-finger pinch zoom & pan
    if (e.pointerType === 'touch') {
      pointersRef.current.set(e.pointerId, { x, y });
      if (pointersRef.current.size === 2) {
        const pts = Array.from(pointersRef.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const mx = (pts[0].x + pts[1].x) / 2;
        const my = (pts[0].y + pts[1].y) / 2;
        pinchRef.current = { dist, mx, my, view: { ...view } };
        dragRef.current = null;
        return;
      }
    }

    // Middle-button double-click = Zoom Extents (AutoCAD convention)
    if (e.button === 1 && e.detail === 2) {
      e.preventDefault();
      fitView(true);
      return;
    }

    // Middle button (1), Right button (2), or Space+Left ALWAYS pan
    const forcePan = e.button === 1 || e.button === 2 || (e.button === 0 && spaceDown);
    if (forcePan || (e.button === 0 && tool === 'pan')) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        kind: 'pan',
        button: e.button,
        pointerId: e.pointerId,
        startX: x,
        startY: y,
        lastX: x,
        lastY: y,
        moved: false,
      };
      return;
    }

    if (e.button === 0 && tool === 'zoom-box') {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = { kind: 'zoom-box', pointerId: e.pointerId, startX: x, startY: y, moved: false };
      setZoomBox({ x1: x, y1: y, x2: x, y2: y });
      return;
    }

    if (e.button === 0 && tool === 'measure') {
      e.preventDefault();
      const pt = resolveMeasurePoint(x, y, e.shiftKey);
      if (!measureDraft) {
        setMeasureDraft({ u: pt.u, v: pt.v, snap: pt.snap });
      } else {
        const dist = Math.hypot(pt.u - measureDraft.u, pt.v - measureDraft.v);
        if (dist > 1e-4) {
          const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          setMeasurements((prev) => [
            ...prev,
            { id, a: { u: measureDraft.u, v: measureDraft.v }, b: { u: pt.u, v: pt.v } },
          ]);
        }
        setMeasureDraft(null);
      }
    }
  };

  const handlePointerMove = (e) => {
    const { x, y } = getLocalXY(e);
    setCursorScreen({ x, y, shiftKey: e.shiftKey });

    // Pinch zoom
    if (e.pointerType === 'touch' && pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x, y });
      if (pointersRef.current.size === 2 && pinchRef.current) {
        const pts = Array.from(pointersRef.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const mx = (pts[0].x + pts[1].x) / 2;
        const my = (pts[0].y + pts[1].y) / 2;
        const p = pinchRef.current;
        const nextScale = clamp(p.view.scale * (dist / Math.max(10, p.dist)), minScale, maxScale);
        const ru = (p.mx - p.view.tx) / (p.view.scale || 1);
        const rv = (p.my - p.view.ty) / (p.view.scale || 1);
        autoFitRef.current = false;
        setView({
          ...p.view,
          scale: nextScale,
          tx: mx - ru * nextScale,
          ty: my - rv * nextScale,
        });
        return;
      }
    }

    const drag = dragRef.current;
    if (drag && drag.pointerId === e.pointerId) {
      if (Math.hypot(x - drag.startX, y - drag.startY) > 3) drag.moved = true;
      if (drag.kind === 'pan') {
        const dx = x - drag.lastX;
        const dy = y - drag.lastY;
        drag.lastX = x;
        drag.lastY = y;
        if (drag.moved) autoFitRef.current = false;
        setView((v) => ({ ...v, tx: v.tx + dx, ty: v.ty + dy }));
      } else if (drag.kind === 'zoom-box') {
        setZoomBox({ x1: drag.startX, y1: drag.startY, x2: x, y2: y });
      }
      return;
    }

    // Update live OSNAP indicator when hovering in DXF mode
    if (mode === 'dxf' && (tool === 'measure' || showCrosshair)) {
      setActiveSnap(findSnap(x, y));
    } else if (activeSnap) {
      setActiveSnap(null);
    }
  };

  const handlePointerUp = (e) => {
    if (e.pointerType === 'touch') {
      pointersRef.current.delete(e.pointerId);
      if (pointersRef.current.size < 2) pinchRef.current = null;
    }
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const { x, y } = getLocalXY(e);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if already released
    }

    if (drag.kind === 'pan' && drag.button === 2 && !drag.moved) {
      // Quick right-click opens compact CAD context menu
      setContextMenu({ x: clamp(x, 8, Math.max(8, stageSize.w - 208)), y: clamp(y, 8, Math.max(8, stageSize.h - 240)) });
    } else if (drag.kind === 'zoom-box') {
      const boxW = Math.abs(x - drag.startX);
      const boxH = Math.abs(y - drag.startY);
      if (boxW > 10 && boxH > 10) {
        const msx = (drag.startX + x) / 2;
        const msy = (drag.startY + y) / 2;
        const nextScale = clamp(
          view.scale * Math.min((stageSize.w * 0.9) / boxW, (stageSize.h * 0.9) / boxH),
          minScale,
          maxScale,
        );
        const ru = (msx - view.tx) / (view.scale || 1);
        const rv = (msy - view.ty) / (view.scale || 1);
        autoFitRef.current = false;
        setView((v) => ({
          ...v,
          scale: nextScale,
          tx: stageSize.w / 2 - ru * nextScale,
          ty: stageSize.h / 2 - rv * nextScale,
        }));
      } else {
        // Click in zoom-box tool zooms step at cursor (Shift+Click zooms out)
        zoomAt(x, y, view.scale * (e.shiftKey ? 0.72 : 1.5));
      }
      setZoomBox(null);
    }
    dragRef.current = null;
  };

  const handlePointerLeave = () => {
    setCursorScreen(null);
    setActiveSnap(null);
  };

  const handleDoubleClick = (e) => {
    if (tool === 'pan' && !spaceDown && e.button === 0) {
      fitView(true);
    }
  };

  const handleAuxClick = (e) => {
    // Double middle-click isn't standard auxclick; prevent browser auto-scroll icon on middle click
    if (e.button === 1) e.preventDefault();
  };

  const applyCalibration = (e) => {
    e.preventDefault();
    if (!calibPrompt) return;
    const mm = Number.parseFloat(calibPrompt.input);
    if (!Number.isFinite(mm) || mm <= 0 || calibPrompt.docDist <= 0) return;
    const next = { mmPerUnit: mm / calibPrompt.docDist, refMm: mm };
    setCalibration(next);
    saveCalibration(effectiveCalibKey, next);
    setCalibPrompt(null);
  };

  const clearCalibration = () => {
    setCalibration(null);
    saveCalibration(effectiveCalibKey, null);
  };

  // Toggle DXF layer visibility
  const toggleLayer = (name) => {
    setHiddenLayers((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  // Live cursor world coordinates for status bar
  const cursorDoc = useMemo(() => {
    if (!cursorScreen || !docMetrics.ready) return null;
    if (activeSnap) {
      return { u: activeSnap.u, v: activeSnap.v, snap: activeSnap };
    }
    const pt = screenToDoc(cursorScreen.x, cursorScreen.y);
    return { ...pt, snap: null };
  }, [activeSnap, cursorScreen, docMetrics.ready, screenToDoc]);

  const cursorReadout = useMemo(() => {
    if (!cursorDoc) return null;
    return docToDisplay(cursorDoc.u, cursorDoc.v);
  }, [cursorDoc, docToDisplay]);

  // Dynamic CAD grid lines in screen space (only draws visible lines!)
  const gridOverlay = useMemo(() => {
    if (!showGrid || !docMetrics.ready || stageSize.w < 20 || stageSize.h < 20) return null;
    const pxPerDisp = view.scale / (mode === 'dxf' ? 1 : unitInfo.factor);
    const step = niceGridStep(pxPerDisp, 48);
    const corners = [
      screenToDoc(0, 0),
      screenToDoc(stageSize.w, 0),
      screenToDoc(stageSize.w, stageSize.h),
      screenToDoc(0, stageSize.h),
    ];
    const dispCorners = corners.map((c) => docToDisplay(c.u, c.v));
    const xMin = Math.min(...dispCorners.map((c) => c.x));
    const xMax = Math.max(...dispCorners.map((c) => c.x));
    const yMin = Math.min(...dispCorners.map((c) => c.y));
    const yMax = Math.max(...dispCorners.map((c) => c.y));

    const lines = [];
    const maxLines = 180;
    const startX = Math.floor(xMin / step) * step;
    const startY = Math.floor(yMin / step) * step;

    const dispToDoc = (dx, dy) =>
      mode === 'dxf'
        ? { u: dx - docMetrics.minX, v: docMetrics.maxY - dy }
        : { u: dx / unitInfo.factor, v: dy / unitInfo.factor };

    let count = 0;
    for (let x = startX; x <= xMax && count < maxLines; x += step, count += 1) {
      const d1 = dispToDoc(x, yMin);
      const d2 = dispToDoc(x, yMax);
      const p1 = docToScreen(d1.u, d1.v);
      const p2 = docToScreen(d2.u, d2.v);
      const isAxis = Math.abs(x) < step * 1e-4;
      lines.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, major: Math.abs(Math.round(x / step)) % 5 === 0, axis: isAxis, axisKind: 'y' });
    }
    count = 0;
    for (let y = startY; y <= yMax && count < maxLines; y += step, count += 1) {
      const d1 = dispToDoc(xMin, y);
      const d2 = dispToDoc(xMax, y);
      const p1 = docToScreen(d1.u, d1.v);
      const p2 = docToScreen(d2.u, d2.v);
      const isAxis = Math.abs(y) < step * 1e-4;
      lines.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, major: Math.abs(Math.round(y / step)) % 5 === 0, axis: isAxis, axisKind: 'x' });
    }
    return { lines, step };
  }, [docMetrics, docToDisplay, docToScreen, mode, screenToDoc, showGrid, stageSize, unitInfo.factor, view]);

  // Minimap viewport indicator math
  const minimapData = useMemo(() => {
    if (!showMinimap || !docMetrics.ready || view.scale <= fitScale * 1.06) return null;
    const boxW = 166;
    const boxH = 114;
    const innerPad = 6;
    const ms = Math.min((boxW - innerPad * 2) / docMetrics.w, (boxH - innerPad * 2) / docMetrics.h);
    const dw = docMetrics.w * ms;
    const dh = docMetrics.h * ms;
    const ox = (boxW - dw) / 2;
    const oy = (boxH - dh) / 2;

    const corners = [
      screenToDoc(0, 0),
      screenToDoc(stageSize.w, 0),
      screenToDoc(stageSize.w, stageSize.h),
      screenToDoc(0, stageSize.h),
    ];
    const u0 = clamp(Math.min(...corners.map((c) => c.u)), 0, docMetrics.w);
    const u1 = clamp(Math.max(...corners.map((c) => c.u)), 0, docMetrics.w);
    const v0 = clamp(Math.min(...corners.map((c) => c.v)), 0, docMetrics.h);
    const v1 = clamp(Math.max(...corners.map((c) => c.v)), 0, docMetrics.h);

    return {
      boxW,
      boxH,
      ms,
      dw,
      dh,
      ox,
      oy,
      vx: ox + u0 * ms,
      vy: oy + v0 * ms,
      vw: Math.max(6, (u1 - u0) * ms),
      vh: Math.max(6, (v1 - v0) * ms),
    };
  }, [docMetrics, fitScale, screenToDoc, showMinimap, stageSize, view.scale]);

  const jumpFromMinimap = useCallback(
    (e) => {
      if (!minimapData || !minimapRef.current) return;
      const rect = minimapRef.current.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const u = clamp((mx - minimapData.ox) / minimapData.ms, 0, docMetrics.w);
      const v = clamp((my - minimapData.oy) / minimapData.ms, 0, docMetrics.h);
      const { cos, sin } = rotTrig(view.rot);
      const du = u - docMetrics.cx;
      const dv = v - docMetrics.cy;
      const ru = du * cos - dv * sin;
      const rv = du * sin + dv * cos;
      autoFitRef.current = false;
      setView((vw) => ({
        ...vw,
        tx: stageSize.w / 2 - vw.scale * ru,
        ty: stageSize.h / 2 - vw.scale * rv,
      }));
    },
    [docMetrics, minimapData, stageSize, view.rot],
  );

  // Format measurement geometry for SVG overlay
  const renderMeasurement = (m, isDraft = false) => {
    const p1 = docToScreen(m.a.u, m.a.v);
    const p2 = docToScreen(m.b.u, m.b.v);
    const da = docToDisplay(m.a.u, m.a.v);
    const db = docToDisplay(m.b.u, m.b.v);
    const dx = db.x - da.x;
    const dy = db.y - da.y;
    const dist = Math.hypot(dx, dy);
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    const midX = (p1.x + p2.x) / 2;
    const midY = (p1.y + p2.y) / 2;
    const decimals = unitInfo.unit === 'mm' ? (dist < 10 ? 2 : 1) : 1;
    const label = `${fmtNum(dist, decimals)} ${unitInfo.unit}`;
    const sub = `ΔX ${fmtNum(Math.abs(dx), decimals)} · ΔY ${fmtNum(Math.abs(dy), decimals)} · ${fmtNum(Math.abs(angle), 1)}°`;
    const screenDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const docDist = Math.hypot(m.b.u - m.a.u, m.b.v - m.a.v);

    return (
      <g key={m.id} className={`cad-measure-group ${isDraft ? 'is-draft' : ''}`}>
        <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} className="cad-measure-line-halo" />
        <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} className="cad-measure-line" />
        <circle cx={p1.x} cy={p1.y} r="4" className="cad-measure-dot" />
        <circle cx={p2.x} cy={p2.y} r="4" className="cad-measure-dot" />
        {screenDist > 8 && (
          <g transform={`translate(${midX}, ${midY - 14})`}>
            <foreignObject x="-120" y="-26" width="240" height="44" style={{ overflow: 'visible', pointerEvents: isDraft ? 'none' : 'auto' }}>
              <div className="cad-measure-chip-wrap">
                <div className="cad-measure-chip" title={sub}>
                  <strong>{label}</strong>
                  <span className="cad-measure-sub">{sub}</span>
                  {!isDraft && (mode === 'image' || mode === 'pdf') && (
                    <button
                      type="button"
                      className="cad-measure-mini-btn"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setCalibPrompt({
                          measureId: m.id,
                          docDist,
                          input: calibration
                            ? String(Number((docDist * calibration.mmPerUnit).toFixed(1)))
                            : mode === 'pdf'
                              ? String(Number((docDist * unitInfo.factor).toFixed(1)))
                              : '636',
                        });
                      }}
                      title="この距離を実寸(mm)として基準キャリブレーション"
                    >
                      基準設定
                    </button>
                  )}
                  {!isDraft && (
                    <button
                      type="button"
                      className="cad-measure-mini-btn danger"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMeasurements((prev) => prev.filter((item) => item.id !== m.id));
                      }}
                      aria-label="計測を削除"
                      title="この計測を削除"
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>
              </div>
            </foreignObject>
          </g>
        )}
      </g>
    );
  };

  // Live preview of draft measurement
  const draftMeasure = useMemo(() => {
    if (!measureDraft || !cursorScreen) return null;
    const pt = resolveMeasurePoint(cursorScreen.x, cursorScreen.y, cursorScreen.shiftKey);
    return {
      id: '__draft__',
      a: { u: measureDraft.u, v: measureDraft.v },
      b: { u: pt.u, v: pt.v },
    };
  }, [cursorScreen, measureDraft, resolveMeasurePoint]);

  // Cursor appearance
  const cursorClass = spaceDown
    ? 'cursor-grab'
    : tool === 'pan'
      ? 'cursor-grab'
      : tool === 'zoom-box'
        ? 'cursor-crosshair'
        : 'cursor-crosshair';

  const zoomPercent = mode === 'pdf' ? Math.round(view.scale * (72 / 96) * 100) : Math.round(view.scale * 100);
  const scaleBadge =
    mode === 'dxf'
      ? `${fmtNum(view.scale, view.scale < 1 ? 2 : 1)} px/mm`
      : `${zoomPercent}%`;

  const canvasModeLabel =
    mode === 'dxf'
      ? effCanvasMode === 'light'
        ? '白図面'
        : 'CAD暗図'
      : effCanvasMode === 'light'
        ? '白背景'
        : effCanvasMode === 'dark'
          ? '暗背景'
          : '反転CAD';

  const visibleDxfEntities = useMemo(() => {
    if (mode !== 'dxf' || !dxfData?.entities) return [];
    return dxfData.entities.filter((ent) => !hiddenLayers.has(ent.layer));
  }, [dxfData, hiddenLayers, mode]);

  const dxfDefaultStroke = effCanvasMode === 'light' ? '#111827' : '#e2f1f8';
  const zoomRatioToFit = fitScale > 0 ? view.scale / fitScale : 1;
  const isAtFit = Math.abs(zoomRatioToFit - 1) < 0.025 && Math.hypot(view.tx - stageSize.w / 2, view.ty - stageSize.h / 2) < 4;

  const toolHint =
    wheelMode === 'page-scroll'
      ? tool === 'pan'
        ? 'ホイール: スクロール · Ctrl+ホイール: 拡縮 · Shift+ホイール: ページ送り · ドラッグ: パン'
        : tool === 'zoom-box'
          ? 'ドラッグ: 矩形拡大 · ホイール: スクロール · Ctrl+ホイール: 拡縮 · Shift+ホイール: ページ送り'
          : '2点クリック: 距離計測 · Shift: 水平/垂直 · Ctrl+ホイール: 拡縮 · Shift+ホイール: ページ送り'
      : tool === 'pan'
        ? '左/中/右ドラッグ: パン · ホイール: カーソル基準ズーム · ダブルクリック: フィット'
        : tool === 'zoom-box'
          ? 'ドラッグ: 矩形拡大 · クリック: 拡大 (Shift: 縮小) · 中/右/Spaceドラッグ: パン'
          : mode === 'dxf'
            ? '2点クリック: mm計測 (Shift: 水平/垂直固定 · S: OSNAP · Esc: 解除)'
            : '2点クリック: 距離計測 (Shift: 水平/垂直固定 · 「基準設定」でmm換算 · Esc: 解除)';

  return (
    <div className={`cad-vp-root mode-${effCanvasMode} ${mode === 'dxf' ? 'is-dxf' : mode === 'pdf' ? 'is-pdf' : 'is-image'}`}>
      {/* CAD Toolbar */}
      <div className="cad-toolbar" role="toolbar" aria-label="CADビューア操作バー">
        {toolbarStartSlot}
        <div className="cad-tool-group">
          <button
            type="button"
            className={tool === 'pan' ? 'active' : ''}
            onClick={() => {
              setTool('pan');
              setZoomBox(null);
            }}
            title="パン / 移動 (V / H)"
          >
            <Hand size={14} />
            <span>パン</span>
          </button>
          <button
            type="button"
            className={tool === 'zoom-box' ? 'active' : ''}
            onClick={() => {
              setTool('zoom-box');
              setMeasureDraft(null);
            }}
            title="矩形拡大 / Zoom Window (Z)"
          >
            <ScanSearch size={14} />
            <span>矩形拡大</span>
          </button>
          <button
            type="button"
            className={tool === 'measure' ? 'active' : ''}
            onClick={() => {
              setTool('measure');
              setZoomBox(null);
            }}
            title="2点距離・角度計測 (M)"
          >
            <Ruler size={14} />
            <span>計測</span>
          </button>
          {measurements.length > 0 && (
            <button
              type="button"
              className="cad-btn-danger"
              onClick={() => {
                setMeasurements([]);
                setMeasureDraft(null);
                setCalibPrompt(null);
              }}
              title="計測線をすべて消去 (C)"
              aria-label="計測線をすべて消去"
            >
              <Trash2 size={14} />
              <span>{measurements.length}</span>
            </button>
          )}
        </div>

        <div className="cad-tool-group">
          <button
            type="button"
            onClick={() => zoomStep(0.8)}
            title={wheelMode === 'page-scroll' ? '縮小 (- / Ctrl+ホイール)' : '縮小 (-)'}
            aria-label="縮小"
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            className={`cad-fit-readout ${isAtFit ? 'active' : ''}`}
            onClick={() => fitView(true)}
            title="画面全体へフィット (F / 0 / ダブルクリック)"
          >
            <Maximize2 size={13} />
            <span>{isAtFit ? 'フィット' : scaleBadge}</span>
          </button>
          <button
            type="button"
            onClick={() => zoomStep(1.25)}
            title={wheelMode === 'page-scroll' ? '拡大 (+ / Ctrl+ホイール)' : '拡大 (+)'}
            aria-label="拡大"
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            onClick={zoomActual}
            title={mode === 'dxf' ? '実寸目安 1:1 (96dpi基準) (1)' : '原寸表示 100% (1)'}
          >
            <span>{mode === 'dxf' ? '1:1' : '100%'}</span>
          </button>
        </div>

        <div className="cad-tool-group">
          <button type="button" onClick={() => rotateBy(-90)} title="左に90°回転 (Shift+R)" aria-label="左に90度回転">
            <RotateCcw size={14} />
          </button>
          <button type="button" onClick={() => rotateBy(90)} title="右に90°回転 (R)" aria-label="右に90度回転">
            <RotateCw size={14} />
          </button>
          <button
            type="button"
            className={showGrid ? 'active' : ''}
            onClick={() => setShowGrid((v) => !v)}
            title="方眼グリッド表示 (G)"
            aria-label="グリッド表示"
          >
            <Grid3X3 size={14} />
          </button>
          <button
            type="button"
            className={showCrosshair ? 'active' : ''}
            onClick={() => setShowCrosshair((v) => !v)}
            title="全画面クロスヘア (X)"
            aria-label="クロスヘア表示"
          >
            <Crosshair size={14} />
          </button>
          <button
            type="button"
            className={effCanvasMode === 'blueprint' ? 'active' : ''}
            onClick={cycleCanvasMode}
            title="背景/反転CADモード切替 (I)"
          >
            <Contrast size={14} />
            <span>{canvasModeLabel}</span>
          </button>
          <button
            type="button"
            className={showMinimap ? 'active' : ''}
            onClick={() => setShowMinimap((v) => !v)}
            title="鳥瞰ナビゲーター表示 (N)"
            aria-label="ミニマップ表示"
          >
            <MapIcon size={14} />
          </button>
          {mode === 'image' && view.scale >= 2 && (
            <button
              type="button"
              className={sharpPixels ? 'active' : ''}
              onClick={() => setSharpPixels((v) => !v)}
              title="高倍率ピクセルシャープ表示切替"
            >
              <span>鮮鋭</span>
            </button>
          )}
          {mode === 'dxf' && (
            <>
              <button
                type="button"
                className={osnapEnabled ? 'active' : ''}
                onClick={() => setOsnapEnabled((v) => !v)}
                title="オブジェクトスナップ / OSNAP 端点・中点・中心・四分円 (S)"
              >
                <Magnet size={14} />
                <span>OSNAP</span>
              </button>
              <button
                type="button"
                className={layersOpen ? 'active' : ''}
                onClick={() => setLayersOpen((v) => !v)}
                title="レイヤー表示切替 (L)"
              >
                <Layers size={14} />
                <span>レイヤー</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Main CAD Canvas Stage (optionally flanked by a docked left rail such as PDF thumbnails) */}
      <div className="cad-body-row">
        {leftRailSlot}
        <div
          ref={stageRef}
          className={`cad-stage ${cursorClass}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onDoubleClick={handleDoubleClick}
        onAuxClick={handleAuxClick}
        onContextMenu={(e) => e.preventDefault()}
      >
        {/* Raster Drawing Layer */}
        {mode === 'image' && imageUrl && (
          <img
            src={imageUrl}
            alt={imageAlt}
            draggable={false}
            className={`cad-image-layer ${effCanvasMode === 'blueprint' ? 'is-blueprint' : ''} ${sharpPixels ? 'is-sharp' : ''}`}
            onLoad={(e) => {
              const nw = e.currentTarget.naturalWidth;
              const nh = e.currentTarget.naturalHeight;
              if (nw > 0 && nh > 0) setImgSize({ w: nw, h: nh });
            }}
            style={
              docMetrics.ready
                ? {
                    width: `${docMetrics.w}px`,
                    height: `${docMetrics.h}px`,
                    opacity: initialized ? 1 : 0,
                    transform: `translate3d(${view.tx}px, ${view.ty}px, 0) scale(${view.scale}) rotate(${view.rot}deg) translate(${-docMetrics.cx}px, ${-docMetrics.cy}px)`,
                  }
                : { opacity: 0 }
            }
          />
        )}

        {/* Custom Document Layer (PDF crisp canvas + high-DPI patch + search highlights) */}
        {mode === 'pdf' && customDocLayer && docMetrics.ready && (
          <div
            className={`cad-pdf-layer ${effCanvasMode === 'blueprint' ? 'is-blueprint' : ''} ${sharpPixels ? 'is-sharp' : ''}`}
            style={{
              width: `${docMetrics.w}px`,
              height: `${docMetrics.h}px`,
              opacity: initialized ? 1 : 0,
              transform: `translate3d(${view.tx}px, ${view.ty}px, 0) scale(${view.scale}) rotate(${view.rot}deg) translate(${-docMetrics.cx}px, ${-docMetrics.cy}px)`,
            }}
          >
            {customDocLayer}
          </div>
        )}

        {/* Vector DXF Layer (infinite crispness via non-scaling-stroke) */}
        {mode === 'dxf' && docMetrics.ready && stageSize.w > 0 && stageSize.h > 0 && (
          <svg
            className="cad-dxf-svg"
            width={stageSize.w}
            height={stageSize.h}
            viewBox={`0 0 ${stageSize.w} ${stageSize.h}`}
          >
            <g
              transform={`translate(${view.tx}, ${view.ty}) scale(${view.scale}) rotate(${view.rot}) translate(${-docMetrics.cx}, ${-docMetrics.cy})`}
            >
              <rect
                x={0}
                y={0}
                width={docMetrics.w}
                height={docMetrics.h}
                className="cad-dxf-bounds"
                vectorEffect="non-scaling-stroke"
              />
              <g transform={`translate(${-docMetrics.minX}, ${docMetrics.maxY})`}>
                {visibleDxfEntities.map((ent, idx) => {
                  const stroke = ent.resolvedColor || dxfDefaultStroke;
                  if (ent.type === 'LINE') {
                    return (
                      <line
                        key={idx}
                        x1={ent.x1}
                        y1={-ent.y1}
                        x2={ent.x2}
                        y2={-ent.y2}
                        stroke={stroke}
                        strokeWidth={1.35}
                        fill="none"
                        vectorEffect="non-scaling-stroke"
                        strokeLinecap="round"
                      />
                    );
                  }
                  if (ent.type === 'CIRCLE') {
                    return (
                      <circle
                        key={idx}
                        cx={ent.cx}
                        cy={-ent.cy}
                        r={ent.r}
                        stroke={stroke}
                        strokeWidth={1.35}
                        fill="none"
                        vectorEffect="non-scaling-stroke"
                      />
                    );
                  }
                  if (ent.type === 'ARC') {
                    const d = dxfArcToSvgPath(ent);
                    if (!d) return null;
                    return (
                      <path
                        key={idx}
                        d={d}
                        stroke={stroke}
                        strokeWidth={1.35}
                        fill="none"
                        vectorEffect="non-scaling-stroke"
                        strokeLinecap="round"
                      />
                    );
                  }
                  if (ent.type === 'LWPOLYLINE') {
                    const d = dxfPolylineToSvgPath(ent);
                    if (!d) return null;
                    return (
                      <path
                        key={idx}
                        d={d}
                        stroke={stroke}
                        strokeWidth={1.35}
                        fill="none"
                        vectorEffect="non-scaling-stroke"
                        strokeLinejoin="round"
                      />
                    );
                  }
                  if (ent.type === 'POINT') {
                    return (
                      <circle
                        key={idx}
                        cx={ent.x}
                        cy={-ent.y}
                        r={2}
                        fill={stroke}
                        vectorEffect="non-scaling-stroke"
                      />
                    );
                  }
                  if (ent.type === 'TEXT' || ent.type === 'MTEXT') {
                    return (
                      <text
                        key={idx}
                        x={ent.x}
                        y={-ent.y}
                        fill={stroke}
                        fontSize={ent.height || 5}
                        transform={ent.rotation ? `rotate(${-ent.rotation} ${ent.x} ${-ent.y})` : undefined}
                      >
                        {ent.cleanText || ent.text || ''}
                      </text>
                    );
                  }
                  return null;
                })}
              </g>
            </g>
          </svg>
        )}

        {/* Screen-space CAD Overlay (Grid, Crosshair, Measurements, OSNAP, Zoom Box) */}
        {stageSize.w > 0 && stageSize.h > 0 && (
          <svg
            className="cad-overlay-svg"
            width={stageSize.w}
            height={stageSize.h}
            viewBox={`0 0 ${stageSize.w} ${stageSize.h}`}
          >
            {/* Reference Grid */}
            {gridOverlay && (
              <g className="cad-grid-layer">
                {gridOverlay.lines.map((ln, idx) => (
                  <line
                    key={idx}
                    x1={ln.x1}
                    y1={ln.y1}
                    x2={ln.x2}
                    y2={ln.y2}
                    className={
                      ln.axis
                        ? ln.axisKind === 'x'
                          ? 'cad-grid-axis-x'
                          : 'cad-grid-axis-y'
                        : ln.major
                          ? 'cad-grid-major'
                          : 'cad-grid-minor'
                    }
                  />
                ))}
              </g>
            )}

            {/* Origin Marker in DXF mode */}
            {mode === 'dxf' && docMetrics.ready && (() => {
              const o = docToScreen(-docMetrics.minX, docMetrics.maxY);
              return (
                <g className="cad-origin-marker" transform={`translate(${o.x}, ${o.y})`}>
                  <line x1="0" y1="0" x2="22" y2="0" stroke="#ef4444" strokeWidth="1.5" />
                  <line x1="0" y1="0" x2="0" y2="-22" stroke="#22c55e" strokeWidth="1.5" />
                  <circle cx="0" cy="0" r="3" fill="#f59e0b" />
                  <text x="5" y="-6" className="cad-origin-text">0,0</text>
                </g>
              );
            })()}

            {/* Measurements */}
            {measurements.map((m) => renderMeasurement(m, false))}
            {draftMeasure && renderMeasurement(draftMeasure, true)}

            {/* OSNAP Marker */}
            {activeSnap && (
              <g className="cad-osnap-marker" transform={`translate(${activeSnap.sx}, ${activeSnap.sy})`}>
                {activeSnap.kind === 'endpoint' && <rect x="-6" y="-6" width="12" height="12" />}
                {activeSnap.kind === 'midpoint' && <polygon points="0,-7 7,5 -7,5" />}
                {activeSnap.kind === 'center' && <circle cx="0" cy="0" r="6" />}
                {activeSnap.kind === 'quadrant' && <polygon points="0,-7 7,0 0,7 -7,0" />}
                <text x="10" y="-9">{activeSnap.label}</text>
              </g>
            )}

            {/* Full-viewport Crosshair */}
            {showCrosshair && cursorScreen && (
              <g className="cad-crosshair">
                <line x1={0} y1={cursorScreen.y} x2={stageSize.w} y2={cursorScreen.y} />
                <line x1={cursorScreen.x} y1={0} x2={cursorScreen.x} y2={stageSize.h} />
                <rect x={cursorScreen.x - 4} y={cursorScreen.y - 4} width="8" height="8" />
              </g>
            )}

            {/* Zoom Window rubber-band rectangle */}
            {zoomBox && (
              <rect
                x={Math.min(zoomBox.x1, zoomBox.x2)}
                y={Math.min(zoomBox.y1, zoomBox.y2)}
                width={Math.abs(zoomBox.x2 - zoomBox.x1)}
                height={Math.abs(zoomBox.y2 - zoomBox.y1)}
                className="cad-zoom-box"
              />
            )}
          </svg>
        )}

        {/* DXF Layer Toggle Panel */}
        {mode === 'dxf' && layersOpen && dxfData?.layers && (
          <div className="cad-layers-panel" onPointerDown={(e) => e.stopPropagation()}>
            <div className="cad-layers-head">
              <strong>
                <Layers size={13} /> レイヤー ({dxfData.layers.length})
              </strong>
              <button type="button" onClick={() => setLayersOpen(false)} aria-label="レイヤーパネルを閉じる">
                <X size={13} />
              </button>
            </div>
            <div className="cad-layers-list">
              {dxfData.layers.map((layer) => {
                const visible = !hiddenLayers.has(layer.name);
                return (
                  <label key={layer.name} className={`cad-layer-row ${visible ? '' : 'is-hidden'}`}>
                    <input
                      type="checkbox"
                      checked={visible}
                      onChange={() => toggleLayer(layer.name)}
                    />
                    <span
                      className="cad-layer-swatch"
                      style={{ background: layer.color || dxfDefaultStroke }}
                    />
                    <span className="cad-layer-name">{layer.name}</span>
                    <span className="cad-layer-count">{layer.count}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {/* Extra stage overlays (e.g. PDF thumbnail strip, floating search bar) */}
        {stageOverlaySlot}

        {/* Calibration Input Popover (for raster drawings & PDFs) */}
        {calibPrompt && (
          <form
            className="cad-calib-popover"
            onSubmit={applyCalibration}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <strong>基準距離キャリブレーション (mm)</strong>
            <p>計測した 2 点間の実寸法を入力してください（以降は mm 換算で計測）。</p>
            <div className="cad-calib-row">
              <input
                ref={calibInputRef}
                type="number"
                step="any"
                min="0.01"
                value={calibPrompt.input}
                onChange={(e) => setCalibPrompt((p) => ({ ...p, input: e.target.value }))}
                aria-label="実寸ミリメートル"
              />
              <span>mm</span>
              <button type="submit" className="primary">
                <Check size={13} /> 適用
              </button>
              <button type="button" onClick={() => setCalibPrompt(null)}>
                キャンセル
              </button>
            </div>
          </form>
        )}

        {/* Compact Right-Click CAD Context Menu */}
        {contextMenu && (
          <div
            className="cad-context-menu"
            style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {Array.isArray(contextMenuExtras) && contextMenuExtras.length > 0 && (
              <>
                {contextMenuExtras.map((item, idx) => (
                  <button
                    key={idx}
                    type="button"
                    disabled={item.disabled}
                    onClick={() => {
                      item.onClick?.();
                      setContextMenu(null);
                    }}
                  >
                    <span>{item.label}</span>
                    {item.kbd && <kbd>{item.kbd}</kbd>}
                  </button>
                ))}
                <hr />
              </>
            )}
            <button type="button" onClick={() => { fitView(true); setContextMenu(null); }}>
              <span>全体フィット</span>
              <kbd>F</kbd>
            </button>
            <button type="button" onClick={() => { zoomActual(); setContextMenu(null); }}>
              <span>{mode === 'dxf' ? '実寸 1:1' : '100% 原寸'}</span>
              <kbd>1</kbd>
            </button>
            <button type="button" onClick={() => { setTool('zoom-box'); setContextMenu(null); }}>
              <span>矩形拡大</span>
              <kbd>Z</kbd>
            </button>
            <button type="button" onClick={() => { setTool('measure'); setContextMenu(null); }}>
              <span>2点計測</span>
              <kbd>M</kbd>
            </button>
            <hr />
            <button type="button" onClick={() => { rotateBy(90); setContextMenu(null); }}>
              <span>右に90°回転</span>
              <kbd>R</kbd>
            </button>
            <button type="button" onClick={() => { setShowGrid((v) => !v); setContextMenu(null); }}>
              <span>グリッド切替</span>
              <kbd>G</kbd>
            </button>
            <button type="button" onClick={() => { setShowCrosshair((v) => !v); setContextMenu(null); }}>
              <span>クロスヘア切替</span>
              <kbd>X</kbd>
            </button>
            <button type="button" onClick={() => { cycleCanvasMode(); setContextMenu(null); }}>
              <span>背景/反転CAD切替</span>
              <kbd>I</kbd>
            </button>
            {calibration && (mode === 'image' || mode === 'pdf') && (
              <>
                <hr />
                <button type="button" onClick={() => { clearCalibration(); setContextMenu(null); }}>
                  <span>mm 校正を解除</span>
                  <kbd>reset</kbd>
                </button>
              </>
            )}
          </div>
        )}

        {/* Interactive Minimap Navigator */}
        {minimapData && (
          <div
            ref={minimapRef}
            className="cad-minimap"
            style={{ width: `${minimapData.boxW}px`, height: `${minimapData.boxH}px` }}
            title="クリック/ドラッグで表示位置を移動"
            onPointerDown={(e) => {
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              jumpFromMinimap(e);
            }}
            onPointerMove={(e) => {
              if (e.buttons === 1) {
                e.stopPropagation();
                jumpFromMinimap(e);
              }
            }}
          >
            {mode === 'image' && imageUrl ? (
              <img
                src={imageUrl}
                alt=""
                draggable={false}
                className={effCanvasMode === 'blueprint' ? 'is-blueprint' : ''}
                style={{
                  left: `${minimapData.ox}px`,
                  top: `${minimapData.oy}px`,
                  width: `${minimapData.dw}px`,
                  height: `${minimapData.dh}px`,
                }}
              />
            ) : mode === 'pdf' && minimapLayer ? (
              <div
                className={`cad-minimap-custom ${effCanvasMode === 'blueprint' ? 'is-blueprint' : ''}`}
                style={{
                  left: `${minimapData.ox}px`,
                  top: `${minimapData.oy}px`,
                  width: `${minimapData.dw}px`,
                  height: `${minimapData.dh}px`,
                }}
              >
                {minimapLayer}
              </div>
            ) : (
              <svg width={minimapData.boxW} height={minimapData.boxH}>
                <g transform={`translate(${minimapData.ox}, ${minimapData.oy}) scale(${minimapData.ms}) translate(${-docMetrics.minX}, ${docMetrics.maxY})`}>
                  {visibleDxfEntities.map((ent, idx) => {
                    const stroke = ent.resolvedColor || dxfDefaultStroke;
                    if (ent.type === 'LINE') {
                      return <line key={idx} x1={ent.x1} y1={-ent.y1} x2={ent.x2} y2={-ent.y2} stroke={stroke} strokeWidth={1} vectorEffect="non-scaling-stroke" />;
                    }
                    if (ent.type === 'CIRCLE') {
                      return <circle key={idx} cx={ent.cx} cy={-ent.cy} r={ent.r} stroke={stroke} strokeWidth={1} fill="none" vectorEffect="non-scaling-stroke" />;
                    }
                    if (ent.type === 'ARC') {
                      const d = dxfArcToSvgPath(ent);
                      return d ? <path key={idx} d={d} stroke={stroke} strokeWidth={1} fill="none" vectorEffect="non-scaling-stroke" /> : null;
                    }
                    if (ent.type === 'LWPOLYLINE') {
                      const d = dxfPolylineToSvgPath(ent);
                      return d ? <path key={idx} d={d} stroke={stroke} strokeWidth={1} fill="none" vectorEffect="non-scaling-stroke" /> : null;
                    }
                    return null;
                  })}
                </g>
              </svg>
            )}
            <div
              className="cad-minimap-rect"
              style={{
                left: `${minimapData.vx}px`,
                top: `${minimapData.vy}px`,
                width: `${minimapData.vw}px`,
                height: `${minimapData.vh}px`,
              }}
            />
          </div>
        )}
        </div>
      </div>

      {/* Slim CAD Status Bar */}
      <div className="cad-statusbar">
        <span className="cad-status-hint">{toolHint}</span>
        <div className="cad-status-metrics">
          {gridOverlay && (
            <span className="cad-status-chip">グリッド: {fmtNum(gridOverlay.step, gridOverlay.step < 1 ? 2 : 0)} {unitInfo.unit}</span>
          )}
          {(mode === 'image' || mode === 'pdf') && calibration && (
            <button
              type="button"
              className="cad-status-chip is-accent"
              onClick={clearCalibration}
              title="クリックして mm キャリブレーションを解除"
            >
              校正済 (mm) ×
            </button>
          )}
          {activeSnap && (
            <span className="cad-status-chip is-snap">{activeSnap.label}</span>
          )}
          {view.rot !== 0 && (
            <span className="cad-status-chip">{view.rot}°</span>
          )}
          <span className="cad-status-coords">
            {cursorReadout
              ? `X: ${fmtNum(cursorReadout.x, mode === 'dxf' ? 2 : 1)}  Y: ${fmtNum(cursorReadout.y, mode === 'dxf' ? 2 : 1)} ${unitInfo.unit}`
              : docLabel
                ? docLabel
                : mode === 'dxf'
                  ? `${fmtNum(docMetrics.w, 1)} × ${fmtNum(docMetrics.h, 1)} ${unitInfo.unit}`
                  : docMetrics.ready
                    ? `${docMetrics.w} × ${docMetrics.h} px`
                    : '—'}
          </span>
          <span className="cad-status-zoom">{scaleBadge}</span>
        </div>
      </div>
    </div>
  );
});

export default CadViewport;
