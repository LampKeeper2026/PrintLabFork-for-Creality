import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import {
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  Search,
  Printer,
  X,
  RefreshCw,
  AlertCircle,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import CadViewport from './CadViewport';

// Self-hosted local worker & CJK assets (zero external CDN requests)
pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';

const PT_TO_MM = 25.4 / 72;
const MAX_WHOLE_CANVAS_SIDE = 3800;
const MAX_PATCH_CANVAS_SIDE = 2400;
const PAGE_VIEW_STORAGE_PREFIX = 'printlab.pdf.pageViews.v1:';
const MAX_SAVED_PAGES_PER_DOC = 200;
const MAX_SAVED_DOCS = 40;

function sanitizePageViewEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rotRaw = Number.isFinite(raw.rot) ? ((Math.round(raw.rot) % 360) + 360) % 360 : 0;
  const rot = rotRaw % 90 === 0 ? rotRaw : 0;
  const ts = Number.isFinite(raw.ts) ? raw.ts : 0;
  if (raw.isFit) {
    if (rot === 0) return null;
    return { isFit: true, rot, ts };
  }
  if (!Number.isFinite(raw.scale) || raw.scale <= 0) return null;
  const entry = { isFit: false, scale: raw.scale, rot, ts };
  if (Number.isFinite(raw.u)) entry.u = raw.u;
  if (Number.isFinite(raw.v)) entry.v = raw.v;
  return entry;
}

function loadPageViewsMap(docKey) {
  const map = new Map();
  if (!docKey) return map;
  try {
    const raw = localStorage.getItem(`${PAGE_VIEW_STORAGE_PREFIX}${docKey}`);
    if (!raw) return map;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return map;
    for (const [k, v] of Object.entries(parsed)) {
      const p = Number.parseInt(k, 10);
      if (!Number.isFinite(p) || p < 1) continue;
      const clean = sanitizePageViewEntry(v);
      if (clean) map.set(p, clean);
    }
  } catch {
    // Ignore corrupt or unavailable localStorage
  }
  return map;
}

function persistPageViewsMap(docKey, map) {
  if (!docKey) return;
  const storageKey = `${PAGE_VIEW_STORAGE_PREFIX}${docKey}`;
  try {
    if (!map || map.size === 0) {
      localStorage.removeItem(storageKey);
      return;
    }
    const entries = Array.from(map.entries());
    entries.sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0));
    const obj = {};
    for (const [p, entry] of entries.slice(0, MAX_SAVED_PAGES_PER_DOC)) {
      obj[String(p)] = entry;
    }
    localStorage.setItem(storageKey, JSON.stringify(obj));

    const docKeys = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PAGE_VIEW_STORAGE_PREFIX)) {
        let maxTs = 0;
        try {
          const parsed = JSON.parse(localStorage.getItem(k) || '{}');
          for (const val of Object.values(parsed)) {
            if (val && Number.isFinite(val.ts) && val.ts > maxTs) maxTs = val.ts;
          }
        } catch {
          maxTs = 0;
        }
        docKeys.push({ k, maxTs });
      }
    }
    if (docKeys.length > MAX_SAVED_DOCS) {
      docKeys.sort((a, b) => b.maxTs - a.maxTs);
      for (const stale of docKeys.slice(MAX_SAVED_DOCS)) {
        if (stale.k !== storageKey) localStorage.removeItem(stale.k);
      }
    }
  } catch {
    // Ignore quota or privacy-mode storage errors
  }
}

const PAPER_SIZES_MM = [
  ['A0', 841, 1189],
  ['A1', 594, 841],
  ['A2', 420, 594],
  ['A3', 297, 420],
  ['A4', 210, 297],
  ['A5', 148, 210],
  ['B4', 257, 364],
  ['B5', 182, 257],
  ['Letter', 215.9, 279.4],
];

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function isEditableTarget(el) {
  if (!el) return false;
  const tag = (el.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(el.isContentEditable);
}

function detectPaperLabel(ptW, ptH) {
  const mmW = ptW * PT_TO_MM;
  const mmH = ptH * PT_TO_MM;
  const lo = Math.min(mmW, mmH);
  const hi = Math.max(mmW, mmH);
  const orient = mmW >= mmH ? '横' : '縦';
  for (const [name, pw, ph] of PAPER_SIZES_MM) {
    if (Math.abs(lo - pw) <= 4 && Math.abs(hi - ph) <= 4) {
      return `${name} ${orient} ${Math.round(mmW)}×${Math.round(mmH)} mm`;
    }
  }
  return `${Math.round(mmW)}×${Math.round(mmH)} mm`;
}

/**
 * Lazy-rendered thumbnail item for the PDF thumbnail rail.
 */
function PdfThumbnail({ pdfDoc, pageNum, active, onSelect }) {
  const holderRef = useRef(null);
  const canvasRef = useRef(null);
  const [visible, setVisible] = useState(false);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    const el = holderRef.current;
    if (!el) return undefined;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: '180px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !pdfDoc || rendered) return undefined;
    let cancelled = false;
    let task = null;
    pdfDoc
      .getPage(pageNum)
      .then((page) => {
        if (cancelled) return;
        const vp1 = page.getViewport({ scale: 1 });
        const thumbScale = Math.min(124 / vp1.width, 160 / vp1.height) * Math.min(window.devicePixelRatio || 1, 2);
        const vp = page.getViewport({ scale: thumbScale });
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        task = page.render({ canvas, viewport: vp });
        return task.promise.then(() => {
          if (!cancelled) setRendered(true);
        });
      })
      .catch(() => {
        // Ignore cancellation / transient thumbnail errors
      });
    return () => {
      cancelled = true;
      try {
        task?.cancel?.();
      } catch {
        // Ignore
      }
    };
  }, [visible, pdfDoc, pageNum, rendered]);

  return (
    <button
      ref={holderRef}
      type="button"
      className={`pdf-thumb-item ${active ? 'active' : ''}`}
      onClick={() => onSelect(pageNum)}
      aria-label={`ページ ${pageNum}`}
      aria-current={active ? 'page' : undefined}
    >
      <div className={`pdf-thumb-frame ${rendered ? 'is-ready' : ''}`}>
        <canvas ref={canvasRef} />
        {!rendered && <span className="pdf-thumb-skeleton">{pageNum}</span>}
      </div>
      <span className="pdf-thumb-label">p.{pageNum}</span>
    </button>
  );
}

const PdfCadViewer = forwardRef(function PdfCadViewer(
  {
    itemId,
    url,
    title = '',
    canvasMode = 'light',
    onCanvasModeChange,
  },
  ref,
) {
  const cadRef = useRef(null);
  const baseCanvasRef = useRef(null);
  const latestBaseOffscreenRef = useRef(null);
  const patchCanvasRef = useRef(null);
  const baseRenderTaskRef = useRef(null);
  const patchRenderTaskRef = useRef(null);
  const pageObjRef = useRef(null);
  const renderTimerRef = useRef(null);
  const baseScaleRef = useRef(0);
  const pageRenderingRef = useRef(false);
  const patchBoxRef = useRef(null);
  const searchInputRef = useRef(null);
  const textIndexRef = useRef(null); // Map<pageNum, Array<{ str, rect }>>
  const viewMetricsRef = useRef(null);
  const activeHitToFocusRef = useRef(null);
  const docIdentity = itemId || url || '';
  const loadedDocKeyRef = useRef(docIdentity);
  const pageViewsRef = useRef(new Map());
  const saveViewsTimerRef = useRef(null);

  const [pdfDoc, setPdfDoc] = useState(null);
  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [loadedState, setLoadedState] = useState({ docKey: '', pageNum: 0 });
  const [pageInput, setPageInput] = useState('1');
  const [pageSize, setPageSize] = useState(null); // { w, h } in PDF points
  const [loading, setLoading] = useState(true);
  const [pageRendering, setPageRendering] = useState(false);
  const [error, setError] = useState('');
  const [minimapThumb, setMinimapThumb] = useState(null);
  const [patchBox, setPatchBox] = useState(null); // { u0, v0, w, h } in PDF points
  const [thumbsOpen, setThumbsOpen] = useState(false);

  // In-PDF text search states
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchHits, setSearchHits] = useState([]); // [{ pageNum, rect: {u0,v0,u1,v1} }]
  const [activeHitIdx, setActiveHitIdx] = useState(0);

  const bindBaseCanvas = useCallback((node) => {
    baseCanvasRef.current = node;
    const off = latestBaseOffscreenRef.current;
    if (node && off) {
      node.width = off.width;
      node.height = off.height;
      const ctx = node.getContext('2d');
      ctx.clearRect(0, 0, off.width, off.height);
      ctx.drawImage(off, 0, 0);
    }
  }, []);

  // Load PDF document via pdfjs-dist
  useEffect(() => {
    if (!url) return undefined;
    let alive = true;
    let loadedDoc = null;
    setLoading(true);
    setError('');
    setPdfDoc(null);
    setNumPages(0);
    setPageNum(1);
    setLoadedState({ docKey: '', pageNum: 0 });
    setPageInput('1');
    setPageSize(null);
    setMinimapThumb(null);
    setPatchBox(null);
    setSearchHits([]);
    setSearchQuery('');
    setSearchOpen(false);
    setThumbsOpen(false);
    textIndexRef.current = null;
    pageObjRef.current = null;
    baseScaleRef.current = 0;
    latestBaseOffscreenRef.current = null;

    const loadingTask = pdfjsLib.getDocument({
      url,
      cMapUrl: '/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/',
      iccUrl: '/pdfjs/iccs/',
    });

    loadingTask.promise
      .then((doc) => {
        if (!alive) {
          doc.destroy?.();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err?.message || 'PDF の読み込みに失敗しました');
        setLoading(false);
      });

    return () => {
      alive = false;
      try {
        loadingTask.destroy?.();
      } catch {
        // Ignore
      }
      try {
        loadedDoc?.destroy?.();
      } catch {
        // Ignore
      }
    };
  }, [url, itemId]);

  const flushPageViews = useCallback(() => {
    if (saveViewsTimerRef.current) {
      clearTimeout(saveViewsTimerRef.current);
      saveViewsTimerRef.current = null;
    }
    persistPageViewsMap(loadedDocKeyRef.current, pageViewsRef.current);
  }, []);

  const schedulePersistPageViews = useCallback(() => {
    if (saveViewsTimerRef.current) clearTimeout(saveViewsTimerRef.current);
    saveViewsTimerRef.current = setTimeout(() => {
      saveViewsTimerRef.current = null;
      persistPageViewsMap(loadedDocKeyRef.current, pageViewsRef.current);
    }, 120);
  }, []);

  const getSavedPageView = useCallback((p) => {
    return pageViewsRef.current.get(p) || null;
  }, []);

  const handlePageViewChange = useCallback(
    (p, nextView) => {
      if (!Number.isFinite(p) || p < 1 || !nextView) return;
      const clean = sanitizePageViewEntry({ ...nextView, ts: Date.now() });
      if (clean) pageViewsRef.current.set(p, clean);
      else pageViewsRef.current.delete(p);
      schedulePersistPageViews();
    },
    [schedulePersistPageViews],
  );

  useEffect(() => {
    loadedDocKeyRef.current = docIdentity;
    pageViewsRef.current = loadPageViewsMap(docIdentity);
    return () => {
      if (saveViewsTimerRef.current) {
        clearTimeout(saveViewsTimerRef.current);
        saveViewsTimerRef.current = null;
      }
      persistPageViewsMap(docIdentity, pageViewsRef.current);
    };
  }, [docIdentity]);

  useEffect(() => {
    setPageInput(String(pageNum));
  }, [pageNum]);

  useEffect(() => {
    window.addEventListener('pagehide', flushPageViews);
    return () => {
      window.removeEventListener('pagehide', flushPageViews);
      flushPageViews();
    };
  }, [flushPageViews]);

  const goToPage = useCallback(
    (next) => {
      if (!numPages) return;
      flushPageViews();
      const clamped = clamp(Math.round(next), 1, numPages);
      setPageNum(clamped);
    },
    [flushPageViews, numPages],
  );

  const stepPage = useCallback(
    (dir) => {
      if (!numPages || !dir) return;
      const step = dir > 0 ? 1 : -1;
      flushPageViews();
      setPageNum((cur) => clamp(cur + step, 1, numPages));
    },
    [flushPageViews, numPages],
  );

  // Keep patchBoxRef synchronized so scheduleSharpRender stays identity-stable
  useEffect(() => {
    patchBoxRef.current = patchBox;
  }, [patchBox]);

  // Dynamic high-DPI re-render (upgrades whole page up to 3800px, or renders razor-sharp viewport patch deeper)
  const scheduleSharpRender = useCallback(() => {
    clearTimeout(renderTimerRef.current);
    renderTimerRef.current = setTimeout(() => {
      const page = pageObjRef.current;
      const metrics = viewMetricsRef.current;
      // Never cancel or race with the initial base render of a page
      if (!page || !metrics || !metrics.docW || !metrics.docH || pageRenderingRef.current || baseScaleRef.current <= 0) {
        return;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const desiredScale = metrics.scale * dpr;
      const maxPt = Math.max(metrics.docW, metrics.docH);

      // Skip if base canvas is already sharp enough
      if (desiredScale <= baseScaleRef.current * 1.15 && !patchBoxRef.current) {
        return;
      }

      const fullMaxSide = maxPt * desiredScale;

      if (fullMaxSide <= MAX_WHOLE_CANVAS_SIDE) {
        // Upgrade the entire base page canvas cleanly
        if (patchBoxRef.current) setPatchBox(null);
        if (desiredScale <= baseScaleRef.current * 1.15) return;
        try {
          baseRenderTaskRef.current?.cancel?.();
        } catch {
          // Ignore
        }
        const vp = page.getViewport({ scale: desiredScale });
        const off = document.createElement('canvas');
        off.width = Math.max(1, Math.round(vp.width));
        off.height = Math.max(1, Math.round(vp.height));
        const task = page.render({ canvas: off, viewport: vp });
        baseRenderTaskRef.current = task;
        task.promise
          .then(() => {
            if (pageObjRef.current !== page) return;
            latestBaseOffscreenRef.current = off;
            const dest = baseCanvasRef.current;
            if (dest) {
              dest.width = off.width;
              dest.height = off.height;
              const ctx = dest.getContext('2d');
              ctx.clearRect(0, 0, off.width, off.height);
              ctx.drawImage(off, 0, 0);
            }
            baseScaleRef.current = desiredScale;
            pageRenderingRef.current = false;
            setPageRendering(false);
          })
          .catch(() => {
            // Ignore cancellation
          });
      } else {
        // Super-zoom: render a razor-sharp viewport-aligned patch
        const vr = metrics.visibleDocRect;
        if (!vr || vr.w < 2 || vr.h < 2) return;
        const padX = vr.w * 0.08;
        const padY = vr.h * 0.08;
        const u0 = clamp(vr.u0 - padX, 0, metrics.docW);
        const v0 = clamp(vr.v0 - padY, 0, metrics.docH);
        const u1 = clamp(vr.u1 + padX, 0, metrics.docW);
        const v1 = clamp(vr.v1 + padY, 0, metrics.docH);
        const pw = u1 - u0;
        const ph = v1 - v0;
        if (pw < 2 || ph < 2) return;

        const patchScale = Math.min(desiredScale, MAX_PATCH_CANVAS_SIDE / Math.max(pw, ph));
        const vp = page.getViewport({
          scale: patchScale,
          offsetX: -u0 * patchScale,
          offsetY: -v0 * patchScale,
        });
        const cw = Math.max(1, Math.round(pw * patchScale));
        const ch = Math.max(1, Math.round(ph * patchScale));

        try {
          patchRenderTaskRef.current?.cancel?.();
        } catch {
          // Ignore
        }
        const off = document.createElement('canvas');
        off.width = cw;
        off.height = ch;
        const task = page.render({ canvas: off, viewport: vp });
        patchRenderTaskRef.current = task;
        task.promise
          .then(() => {
            if (pageObjRef.current !== page) return;
            patchBoxRef.current = { u0, v0, w: pw, h: ph };
            setPatchBox({ u0, v0, w: pw, h: ph });
            requestAnimationFrame(() => {
              const dest = patchCanvasRef.current;
              if (!dest) return;
              dest.width = off.width;
              dest.height = off.height;
              const ctx = dest.getContext('2d');
              ctx.clearRect(0, 0, off.width, off.height);
              ctx.drawImage(off, 0, 0);
            });
          })
          .catch(() => {
            // Ignore cancellation
          });
      }
    }, 150);
  }, []);

  // Render crisp base canvas whenever pageNum changes
  useEffect(() => {
    if (!pdfDoc || !pageNum) return undefined;
    let alive = true;
    pageRenderingRef.current = true;
    setPageRendering(true);
    patchBoxRef.current = null;
    setPatchBox(null);
    baseScaleRef.current = 0;

    try {
      clearTimeout(renderTimerRef.current);
      baseRenderTaskRef.current?.cancel?.();
    } catch {
      // Ignore
    }
    try {
      patchRenderTaskRef.current?.cancel?.();
    } catch {
      // Ignore
    }

    pdfDoc
      .getPage(pageNum)
      .then((page) => {
        if (!alive) return;
        pageObjRef.current = page;
        const vp1 = page.getViewport({ scale: 1 });
        setPageSize((prev) =>
          prev && Math.abs(prev.w - vp1.width) < 0.1 && Math.abs(prev.h - vp1.height) < 0.1
            ? prev
            : { w: vp1.width, h: vp1.height },
        );
        setLoadedState({ docKey: docIdentity, pageNum });

        const maxPt = Math.max(vp1.width, vp1.height, 1);
        const targetScale = clamp(2400 / maxPt, 1.35, 3.0);
        const vp = page.getViewport({ scale: targetScale });

        const off = document.createElement('canvas');
        off.width = Math.max(1, Math.round(vp.width));
        off.height = Math.max(1, Math.round(vp.height));

        const task = page.render({ canvas: off, viewport: vp });
        baseRenderTaskRef.current = task;
        return task.promise.then(() => {
          if (!alive) return;
          latestBaseOffscreenRef.current = off;
          const dest = baseCanvasRef.current;
          if (dest) {
            dest.width = off.width;
            dest.height = off.height;
            const ctx = dest.getContext('2d');
            ctx.clearRect(0, 0, off.width, off.height);
            ctx.drawImage(off, 0, 0);
          }
          baseScaleRef.current = targetScale;
          pageRenderingRef.current = false;
          setPageRendering(false);

          // Generate lightweight minimap thumbnail data URL
          try {
            const mScale = Math.min(220 / off.width, 160 / off.height, 1);
            const mini = document.createElement('canvas');
            mini.width = Math.max(1, Math.round(off.width * mScale));
            mini.height = Math.max(1, Math.round(off.height * mScale));
            mini.getContext('2d').drawImage(off, 0, 0, mini.width, mini.height);
            setMinimapThumb(mini.toDataURL('image/png'));
          } catch {
            // Ignore canvas export failures
          }

          // Focus pending search hit if user just jumped to this page
          if (activeHitToFocusRef.current?.pageNum === pageNum) {
            const rect = activeHitToFocusRef.current.rect;
            activeHitToFocusRef.current = null;
            setTimeout(() => cadRef.current?.focusDocRect?.(rect), 30);
          }
          // Re-check if user already zoomed in during the initial render
          scheduleSharpRender();
        });
      })
      .catch((err) => {
        if (!alive || err?.name === 'RenderingCancelledException') return;
        pageRenderingRef.current = false;
        setPageRendering(false);
        setError(err?.message || 'PDF ページの描画に失敗しました');
      });

    return () => {
      alive = false;
      try {
        clearTimeout(renderTimerRef.current);
        baseRenderTaskRef.current?.cancel?.();
      } catch {
        // Ignore
      }
    };
  }, [pdfDoc, pageNum, docIdentity, scheduleSharpRender]);

  useEffect(() => () => clearTimeout(renderTimerRef.current), []);

  const handleViewMetricsChange = useCallback(
    (metrics) => {
      viewMetricsRef.current = metrics;
      scheduleSharpRender();
    },
    [scheduleSharpRender],
  );

  // Build searchable text index lazily across all PDF pages
  const ensureTextIndex = useCallback(async () => {
    if (!pdfDoc) return new Map();
    if (textIndexRef.current) return textIndexRef.current;
    const index = new Map();
    for (let p = 1; p <= pdfDoc.numPages; p += 1) {
      try {
        const page = await pdfDoc.getPage(p);
        const vp1 = page.getViewport({ scale: 1 });
        const tc = await page.getTextContent();
        const items = [];
        for (const it of tc.items) {
          if (!it.str || !it.str.length) continue;
          const tx = pdfjsLib.Util.transform(vp1.transform, it.transform);
          const x = tx[4];
          const y = tx[5];
          const h = Math.max(4, Math.hypot(tx[2], tx[3]) || it.height || 10);
          const w = Math.max(0, it.width || 0);
          items.push({ str: it.str, x, y, w, h });
        }
        index.set(p, items);
      } catch {
        index.set(p, []);
      }
    }
    textIndexRef.current = index;
    return index;
  }, [pdfDoc]);

  // Execute PDF text search
  useEffect(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!searchOpen || !q || !pdfDoc) {
      setSearchHits([]);
      setActiveHitIdx(0);
      setSearchBusy(false);
      return undefined;
    }
    let alive = true;
    setSearchBusy(true);
    const timer = setTimeout(() => {
      ensureTextIndex().then((index) => {
        if (!alive) return;
        const hits = [];
        for (let p = 1; p <= pdfDoc.numPages; p += 1) {
          const items = index.get(p) || [];
          for (const it of items) {
            const lower = it.str.toLowerCase();
            let pos = 0;
            while (pos < lower.length) {
              const found = lower.indexOf(q, pos);
              if (found === -1) break;
              const len = Math.max(1, it.str.length);
              const f0 = found / len;
              const f1 = (found + q.length) / len;
              hits.push({
                pageNum: p,
                rect: {
                  u0: it.x + it.w * f0,
                  u1: it.x + it.w * Math.max(f1, f0 + 0.05),
                  v0: it.y - it.h,
                  v1: it.y + it.h * 0.22,
                },
              });
              pos = found + q.length;
            }
          }
        }
        setSearchHits(hits);
        setActiveHitIdx(0);
        setSearchBusy(false);
      });
    }, 180);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [ensureTextIndex, pdfDoc, searchOpen, searchQuery]);

  const jumpToHit = useCallback(
    (idx) => {
      if (!searchHits.length) return;
      const wrapped = ((idx % searchHits.length) + searchHits.length) % searchHits.length;
      setActiveHitIdx(wrapped);
      const hit = searchHits[wrapped];
      if (hit.pageNum !== pageNum) {
        activeHitToFocusRef.current = hit;
        goToPage(hit.pageNum);
      } else {
        cadRef.current?.focusDocRect?.(hit.rect);
      }
    },
    [goToPage, pageNum, searchHits],
  );

  // Print original vector PDF cleanly via hidden iframe
  const handlePrint = useCallback(() => {
    if (!url) return;
    const frame = document.createElement('iframe');
    frame.style.position = 'fixed';
    frame.style.width = '0';
    frame.style.height = '0';
    frame.style.border = '0';
    frame.style.opacity = '0';
    frame.src = url;
    frame.onload = () => {
      try {
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
      } catch {
        window.open(url, '_blank', 'noopener,noreferrer');
      } finally {
        setTimeout(() => frame.remove(), 60000);
      }
    };
    document.body.appendChild(frame);
  }, [url]);

  const openSearch = useCallback(() => {
    setSearchOpen(true);
    setTimeout(() => searchInputRef.current?.select(), 20);
  }, []);

  // ESC priority: close search bar -> close thumbnails -> CadViewport ESC -> parent close
  const handleCustomEscape = useCallback(() => {
    if (searchOpen) {
      setSearchOpen(false);
      return true;
    }
    if (thumbsOpen) {
      setThumbsOpen(false);
      return true;
    }
    return false;
  }, [searchOpen, thumbsOpen]);

  useImperativeHandle(
    ref,
    () => ({
      handleEscape() {
        return cadRef.current?.handleEscape?.() || false;
      },
      fitView(keepRot = true) {
        cadRef.current?.fitView?.(keepRot);
      },
    }),
    [],
  );

  // PDF keyboard shortcuts: Ctrl+F search, T thumbnails, PageUp/PageDown/[ / ] page step
  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openSearch();
        return;
      }
      if (isEditableTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'PageUp' || e.key === '[') {
        if (pageNum > 1) {
          e.preventDefault();
          goToPage(pageNum - 1);
        }
      } else if (e.key === 'PageDown' || e.key === ']') {
        if (numPages && pageNum < numPages) {
          e.preventDefault();
          goToPage(pageNum + 1);
        }
      } else if (e.key.toLowerCase() === 't') {
        e.preventDefault();
        setThumbsOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goToPage, numPages, openSearch, pageNum]);

  const currentPageHits = useMemo(
    () =>
      searchHits
        .map((hit, idx) => ({ ...hit, idx }))
        .filter((hit) => hit.pageNum === pageNum),
    [pageNum, searchHits],
  );

  const paperLabel = pageSize ? detectPaperLabel(pageSize.w, pageSize.h) : null;

  if (loading) {
    return (
      <div className="manuals-preview-empty">
        <RefreshCw size={24} className="spin" />
        <p>PDF を読み込み中…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="manuals-preview-empty">
        <AlertCircle size={26} />
        <p>{error}</p>
        {url && (
          <a className="manuals-action-btn" href={url} target="_blank" rel="noopener noreferrer">
            別タブで PDF を開く
          </a>
        )}
      </div>
    );
  }

  const toolbarStartSlot = (
    <div className="cad-tool-group">
      {numPages > 1 && (
        <button
          type="button"
          className={thumbsOpen ? 'active' : ''}
          onClick={() => setThumbsOpen((v) => !v)}
          title="ページサムネイル一覧 (T)"
          aria-label="サムネイル一覧"
        >
          <LayoutGrid size={14} />
        </button>
      )}
      <button
        type="button"
        disabled={pageNum <= 1}
        onClick={() => goToPage(pageNum - 1)}
        title="前のページ (PageUp / [ / Shift+ホイール)"
        aria-label="前のページ"
      >
        <ChevronLeft size={14} />
      </button>
      <form
        className="pdf-page-jump"
        onSubmit={(e) => {
          e.preventDefault();
          const n = Number.parseInt(pageInput, 10);
          if (Number.isFinite(n)) goToPage(n);
          else setPageInput(String(pageNum));
        }}
      >
        <input
          type="text"
          inputMode="numeric"
          value={pageInput}
          onChange={(e) => setPageInput(e.target.value.replace(/[^0-9]/g, ''))}
          onBlur={() => setPageInput(String(pageNum))}
          aria-label="ページ番号"
        />
        <span>/ {numPages}</span>
      </form>
      <button
        type="button"
        disabled={!numPages || pageNum >= numPages}
        onClick={() => goToPage(pageNum + 1)}
        title="次のページ (PageDown / ] / Shift+ホイール)"
        aria-label="次のページ"
      >
        <ChevronRight size={14} />
      </button>
      <button
        type="button"
        className={searchOpen ? 'active' : ''}
        onClick={openSearch}
        title="PDF内テキスト検索 (Ctrl+F)"
        aria-label="PDF内を検索"
      >
        <Search size={14} />
      </button>
      <button
        type="button"
        onClick={handlePrint}
        title="このPDFを印刷"
        aria-label="印刷"
      >
        <Printer size={14} />
      </button>
    </div>
  );

  const customDocLayer = (
    <div className="pdf-doc-surface" aria-label={title}>
      <canvas ref={bindBaseCanvas} className="pdf-base-canvas" />
      {patchBox && (
        <canvas
          ref={patchCanvasRef}
          className="pdf-patch-canvas"
          style={{
            left: `${patchBox.u0}px`,
            top: `${patchBox.v0}px`,
            width: `${patchBox.w}px`,
            height: `${patchBox.h}px`,
          }}
        />
      )}
      {currentPageHits.map((hit) => (
        <div
          key={hit.idx}
          className={`pdf-search-highlight ${hit.idx === activeHitIdx ? 'is-active' : ''}`}
          style={{
            left: `${hit.rect.u0}px`,
            top: `${hit.rect.v0}px`,
            width: `${Math.max(4, hit.rect.u1 - hit.rect.u0)}px`,
            height: `${Math.max(6, hit.rect.v1 - hit.rect.v0)}px`,
          }}
        />
      ))}
    </div>
  );

  const leftRailSlot =
    thumbsOpen && pdfDoc && numPages > 1 ? (
      <aside className="pdf-thumbs-rail" onPointerDown={(e) => e.stopPropagation()} aria-label="ページ一覧">
        <div className="pdf-thumbs-head">
          <strong>ページ ({numPages})</strong>
          <button type="button" onClick={() => setThumbsOpen(false)} aria-label="ページ一覧を閉じる">
            <X size={13} />
          </button>
        </div>
        <div className="pdf-thumbs-list">
          {Array.from({ length: numPages }, (_, i) => i + 1).map((p) => (
            <PdfThumbnail
              key={p}
              pdfDoc={pdfDoc}
              pageNum={p}
              active={p === pageNum}
              onSelect={(num) => goToPage(num)}
            />
          ))}
        </div>
      </aside>
    ) : null;

  const stageOverlaySlot = (
    <>
      {pageRendering && (
        <div className="pdf-render-badge" aria-live="polite">
          <RefreshCw size={12} className="spin" />
          <span>描画中…</span>
        </div>
      )}

      {searchOpen && (
        <form
          className="pdf-search-bar"
          onPointerDown={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault();
            jumpToHit(e.shiftKey ? activeHitIdx - 1 : activeHitIdx + 1);
          }}
        >
          <Search size={13} />
          <input
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="PDF内を検索…"
            aria-label="PDF内テキスト検索"
          />
          <span className="pdf-search-count">
            {searchBusy
              ? '検索中…'
              : searchQuery.trim()
                ? searchHits.length
                  ? `${activeHitIdx + 1} / ${searchHits.length}`
                  : '0 件'
                : ''}
          </span>
          <button
            type="button"
            disabled={!searchHits.length}
            onClick={() => jumpToHit(activeHitIdx - 1)}
            title="前の一致 (Shift+Enter)"
            aria-label="前の一致"
          >
            <ChevronUp size={14} />
          </button>
          <button
            type="button"
            disabled={!searchHits.length}
            onClick={() => jumpToHit(activeHitIdx + 1)}
            title="次の一致 (Enter)"
            aria-label="次の一致"
          >
            <ChevronDown size={14} />
          </button>
          <button
            type="button"
            onClick={() => setSearchOpen(false)}
            title="検索を閉じる (Esc)"
            aria-label="検索を閉じる"
          >
            <X size={14} />
          </button>
        </form>
      )}
    </>
  );

  const contextMenuExtras = [
    { label: '前のページ', kbd: 'PgUp', disabled: pageNum <= 1, onClick: () => goToPage(pageNum - 1) },
    { label: '次のページ', kbd: 'PgDn', disabled: pageNum >= numPages, onClick: () => goToPage(pageNum + 1) },
    { label: 'サムネイル一覧', kbd: 'T', disabled: numPages <= 1, onClick: () => setThumbsOpen((v) => !v) },
    { label: 'PDF内を検索', kbd: 'Ctrl+F', onClick: openSearch },
    { label: 'PDFを印刷', onClick: handlePrint },
  ];

  return (
    <CadViewport
      ref={cadRef}
      itemId={docIdentity}
      calibKey={`${docIdentity}#p${pageNum}`}
      mode="pdf"
      docSize={pageSize}
      docDisplayFactor={PT_TO_MM}
      docDisplayUnit="mm"
      docLabel={paperLabel}
      customDocLayer={customDocLayer}
      minimapLayer={minimapThumb ? <img src={minimapThumb} alt="" draggable={false} /> : null}
      toolbarStartSlot={toolbarStartSlot}
      leftRailSlot={leftRailSlot}
      stageOverlaySlot={stageOverlaySlot}
      contextMenuExtras={contextMenuExtras}
      onViewMetricsChange={handleViewMetricsChange}
      onCustomEscape={handleCustomEscape}
      wheelMode="page-scroll"
      onPageStep={stepPage}
      pageKey={pageNum}
      pageKeyReady={loadedState.docKey === docIdentity && loadedState.pageNum === pageNum}
      getSavedPageView={getSavedPageView}
      onPageViewChange={handlePageViewChange}
      canvasMode={canvasMode}
      onCanvasModeChange={onCanvasModeChange}
    />
  );
});

export default PdfCadViewer;
