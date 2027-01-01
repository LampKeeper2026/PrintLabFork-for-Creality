import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Printer,
  Weight,
} from 'lucide-react';
import { t as tr, translateTagLabel, formatDate } from './i18n.js';
import { requestJson } from './request-json';
import { manualsUrl } from './manualsRouting';
import { estimateDuration, estimateWeight, formatFilamentGrams, filamentTooltip } from './presentation';
import FilamentGroupSummary, {
  MASTER_ID,
  BATH_PLUG_MASTER_ID,
  OTHER_ID,
  SUB_ASSEMBLIES,
  buildHierarchy,
  sumFilament,
  formatGroupFilamentTooltip,
} from './FilamentGroupSummary';
import './project-tree.css';

const AssemblyLocator = lazy(() => import('./AssemblyLocator'));
const StandaloneModelPane = lazy(() => import('./StandaloneModelPane'));

async function postJson(path, body) {
  const session = await requestJson('/api/prepared/session');
  return requestJson(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-PrintLab-CSRF': session.csrf_token },
    body: JSON.stringify(body),
  });
}

function formatDims(dims) {
  if (!Array.isArray(dims) || dims.length !== 3) return '';
  return dims
    .map((n) => (Number.isFinite(Number(n)) ? Number(n).toFixed(1).replace(/\.0$/, '') : String(n)))
    .join(' × ') + ' mm';
}

function formatShortDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return formatDate(d, { year: 'numeric', month: '2-digit', day: '2-digit' });
}

function bgStyle(url) {
  return url ? { '--image': 'url(' + JSON.stringify(url) + ')' } : undefined;
}

const SPLIT_STORAGE_KEY = 'printlab.ptree.splitRatio.v1';
const DEFAULT_SPLIT_RATIO = 1.38 / (1.38 + 0.96);
const MIN_LEFT_PX = 360;
const MIN_RIGHT_PX = 320;
const SPLITTER_PX = 12;
const KEYBOARD_STEP_PX = 24;
const KEYBOARD_STEP_LARGE_PX = 64;
const LOCATOR_STICKY_TOP_PX = 76;
const LOCATOR_BOTTOM_GAP_PX = 16;
const LOCATOR_MIN_HEIGHT_PX = 420;

function loadSplitRatio() {
  if (typeof window === 'undefined') return DEFAULT_SPLIT_RATIO;
  try {
    const raw = window.localStorage.getItem(SPLIT_STORAGE_KEY);
    if (raw == null || raw === '') return DEFAULT_SPLIT_RATIO;
    const val = Number(raw);
    if (!Number.isFinite(val) || val <= 0 || val >= 1) return DEFAULT_SPLIT_RATIO;
    return val;
  } catch {
    return DEFAULT_SPLIT_RATIO;
  }
}

function saveSplitRatio(ratio) {
  if (typeof window === 'undefined') return;
  try {
    if (Number.isFinite(ratio) && ratio > 0 && ratio < 1) {
      window.localStorage.setItem(SPLIT_STORAGE_KEY, ratio.toFixed(5));
    }
  } catch {
    // ignore storage errors (private mode / quota)
  }
}

function clampSplitRatio(ratio, containerWidth) {
  const safe = Number.isFinite(ratio) ? ratio : DEFAULT_SPLIT_RATIO;
  const usable = containerWidth - SPLITTER_PX;
  if (!Number.isFinite(containerWidth) || usable <= 0) {
    return Math.max(0.25, Math.min(0.75, safe));
  }
  if (usable <= MIN_LEFT_PX + MIN_RIGHT_PX) {
    return Math.max(0.25, Math.min(0.75, safe));
  }
  const minR = MIN_LEFT_PX / usable;
  const maxR = (usable - MIN_RIGHT_PX) / usable;
  return Math.max(minR, Math.min(maxR, safe));
}

function filamentPlatesSignature(filament) {
  const plates = Array.isArray(filament?.plates) ? filament.plates : [];
  return plates
    .map((pl) => [
      pl?.name ?? '',
      pl?.filament_colour ?? '',
      pl?.filament_type ?? '',
      pl?.total_grams ?? '',
      pl?.method ?? '',
    ].join('|'))
    .join('\n');
}

export default function ProjectTree({
  projects = [],
  groups = new Map(),
  models,
  open,
  Cover,
  StarButton,
  PrintedCheckbox,
  isPrinted,
  selectedTags = [],
  onToggleTag,
}) {
  const masters = useMemo(() => buildHierarchy(projects), [projects]);

  const [openNodes, setOpenNodes] = useState(() => new Set([
    MASTER_ID,
    BATH_PLUG_MASTER_ID,
    OTHER_ID,
    ...SUB_ASSEMBLIES.map((s) => s.id),
    'sub-bath-plug',
    'sub-other',
  ]));
  const [openParts, setOpenParts] = useState(() => new Set());
  const [selectedId, setSelectedId] = useState(null);
  const [hoveredId, setHoveredId] = useState(null);
  const [hiddenIds, setHiddenIds] = useState(() => new Set());
  const [pinnedJigIds, setPinnedJigIds] = useState(() => new Set());
  const [theme, setTheme] = useState(() => (
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
  ));
  const [plateCache, setPlateCache] = useState(() => ({}));
  const [openingPlate, setOpeningPlate] = useState('');
  const [plateFeedback, setPlateFeedback] = useState({});
  const [wsCadState, setWsCadState] = useState(() => ({ appAvailable: false, files: new Set() }));
  const [cadFileResolver, setCadFileResolver] = useState(null);
  const [cadFilesCache, setCadFilesCache] = useState(() => ({}));
  const [openingCad, setOpeningCad] = useState('');
  const [cadFeedback, setCadFeedback] = useState({});
  const [printedFilter, setPrintedFilter] = useState('all');
  const [manualsCatalog, setManualsCatalog] = useState([]);
  const [splitRatio, setSplitRatio] = useState(loadSplitRatio);
  const [layoutWidth, setLayoutWidth] = useState(0);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);

  const mountedRef = useRef(true);
  const layoutRef = useRef(null);
  const treeColRef = useRef(null);
  const locatorColRef = useRef(null);
  const activePointerIdRef = useRef(null);
  const lastDragRatioRef = useRef(splitRatio);
  const restoreBodyStyleRef = useRef(null);
  const queueRef = useRef([]);
  const activeFetchesRef = useRef(0);
  const requestedRef = useRef(new Set());
  const cadRequestedRef = useRef(new Set());
  const cadRevRef = useRef(new Map());
  const cadTimerRef = useRef(new Map());
  const fetchGenRef = useRef(new Map());
  const plateSigRef = useRef(new Map());
  const openPartsRef = useRef(openParts);
  openPartsRef.current = openParts;
  const partRefs = useRef(new Map());
  const groupRefs = useRef(new Map());

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined;
    const root = document.documentElement;
    const sync = () => setTheme(root.dataset.theme === 'light' ? 'light' : 'dark');
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      queueRef.current = [];
      for (const id of cadTimerRef.current.values()) window.clearTimeout(id);
      cadTimerRef.current.clear();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    import('./AssemblyLocator')
      .then((m) => {
        if (alive && typeof m.getWorkspaceCadFile === 'function') {
          setCadFileResolver(() => m.getWorkspaceCadFile);
        }
      })
      .catch(() => {});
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
    };
  }, []);

  useEffect(() => {
    let alive = true;
    function loadManuals() {
      requestJson('/api/manuals')
        .then((data) => {
          if (!alive) return;
          setManualsCatalog(Array.isArray(data?.items) ? data.items : []);
        })
        .catch(() => {
          if (!alive) return;
          setManualsCatalog([]);
        });
    }
    loadManuals();
    window.addEventListener('printlab:refresh', loadManuals);
    return () => {
      alive = false;
      window.removeEventListener('printlab:refresh', loadManuals);
    };
  }, []);

  const drainQueue = useCallback(() => {
    const MAX_CONCURRENT = 4;
    while (mountedRef.current && activeFetchesRef.current < MAX_CONCURRENT && queueRef.current.length > 0) {
      const pid = queueRef.current.shift();
      const gen = fetchGenRef.current.get(pid) || 0;
      activeFetchesRef.current += 1;
      setPlateCache((prev) => (
        prev[pid]?.status === 'ready'
          ? prev
          : { ...prev, [pid]: { status: 'loading', data: null, error: '' } }
      ));
      requestJson('/api/projects/' + encodeURIComponent(pid) + '/creality-plates')
        .then((data) => {
          if (!mountedRef.current) return;
          if ((fetchGenRef.current.get(pid) || 0) !== gen) return;
          setPlateCache((prev) => ({
            ...prev,
            [pid]: { status: 'ready', data, error: '' },
          }));
        })
        .catch((err) => {
          if (!mountedRef.current) return;
          if ((fetchGenRef.current.get(pid) || 0) !== gen) return;
          setPlateCache((prev) => ({
            ...prev,
            [pid]: { status: 'error', data: null, error: err?.message || '読み込みに失敗しました' },
          }));
        })
        .finally(() => {
          activeFetchesRef.current = Math.max(0, activeFetchesRef.current - 1);
          drainQueue();
        });
    }
  }, []);

  const ensurePlates = useCallback((pid) => {
    if (!pid || requestedRef.current.has(pid)) return;
    requestedRef.current.add(pid);
    queueRef.current = queueRef.current.filter((id) => id !== pid);
    queueRef.current.push(pid);
    drainQueue();
  }, [drainQueue]);

  const ensureCadFiles = useCallback((pid) => {
    if (!pid || cadRequestedRef.current.has(pid)) return;
    cadRequestedRef.current.add(pid);
    setCadFilesCache((prev) => ({
      ...prev,
      [pid]: { status: 'loading', appAvailable: false, files: [] },
    }));
    requestJson('/api/projects/' + encodeURIComponent(pid) + '/solidcraft-files')
      .then((data) => {
        if (!mountedRef.current) return;
        setCadFilesCache((prev) => ({
          ...prev,
          [pid]: {
            status: 'ready',
            appAvailable: Boolean(data?.app_available),
            files: Array.isArray(data?.files) ? data.files : [],
          },
        }));
      })
      .catch(() => {
        if (!mountedRef.current) return;
        setCadFilesCache((prev) => ({
          ...prev,
          [pid]: { status: 'error', appAvailable: false, files: [] },
        }));
      });
  }, []);

  const showCadFeedback = useCallback((pid, next) => {
    const prevTimer = cadTimerRef.current.get(pid);
    if (prevTimer) {
      window.clearTimeout(prevTimer);
      cadTimerRef.current.delete(pid);
    }
    setCadFeedback((prev) => ({ ...prev, [pid]: next }));
    if (next) {
      const tid = window.setTimeout(() => {
        cadTimerRef.current.delete(pid);
        if (mountedRef.current) {
          setCadFeedback((prev) => ({ ...prev, [pid]: null }));
        }
      }, 4200);
      cadTimerRef.current.set(pid, tid);
    }
  }, []);

  useEffect(() => {
    const changedCadPids = [];
    for (const p of projects) {
      if (!p?.id) continue;
      const rev = String(p.current_revision || '');
      if (!cadRevRef.current.has(p.id)) {
        cadRevRef.current.set(p.id, rev);
        continue;
      }
      if (cadRevRef.current.get(p.id) !== rev) {
        cadRevRef.current.set(p.id, rev);
        if (cadRequestedRef.current.has(p.id)) {
          changedCadPids.push(p.id);
        }
      }
    }
    if (!changedCadPids.length) return;
    for (const pid of changedCadPids) {
      cadRequestedRef.current.delete(pid);
      if (openPartsRef.current.has(pid)) {
        ensureCadFiles(pid);
      }
    }
  }, [projects, ensureCadFiles]);

  useEffect(() => {
    const changedPids = [];
    for (const p of projects) {
      if (!p?.id) continue;
      const sig = filamentPlatesSignature(p.filament);
      if (!plateSigRef.current.has(p.id)) {
        plateSigRef.current.set(p.id, sig);
        continue;
      }
      if (plateSigRef.current.get(p.id) !== sig) {
        plateSigRef.current.set(p.id, sig);
        if (requestedRef.current.has(p.id)) {
          changedPids.push(p.id);
        }
      }
    }
    if (changedPids.length === 0) return;

    for (const pid of changedPids) {
      fetchGenRef.current.set(pid, (fetchGenRef.current.get(pid) || 0) + 1);
      requestedRef.current.delete(pid);
      queueRef.current = queueRef.current.filter((id) => id !== pid);
    }
    setPlateCache((prev) => {
      let mutated = false;
      const next = { ...prev };
      for (const pid of changedPids) {
        if (pid in next) {
          delete next[pid];
          mutated = true;
        }
      }
      return mutated ? next : prev;
    });
    for (const pid of changedPids) {
      if (openPartsRef.current.has(pid)) {
        ensurePlates(pid);
      }
    }
  }, [projects, ensurePlates]);

  const filamentOverrides = useMemo(() => {
    const map = new Map();
    for (const [pid, entry] of Object.entries(plateCache)) {
      if (entry?.status === 'ready' && entry?.data?.filament) {
        map.set(pid, entry.data.filament);
      }
    }
    return map;
  }, [plateCache]);

  const toggleNode = useCallback((nodeId) => {
    setOpenNodes((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  const handleFocusGroup = useCallback((masterId, groupId) => {
    setPrintedFilter('all');
    setOpenNodes((prev) => {
      if (prev.has(masterId) && prev.has(groupId)) return prev;
      const next = new Set(prev);
      next.add(masterId);
      next.add(groupId);
      return next;
    });
    requestAnimationFrame(() => {
      const el = groupRefs.current.get(groupId);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  }, []);

  const togglePart = useCallback((pid) => {
    setSelectedId(pid);
    setOpenParts((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) {
        next.delete(pid);
      } else {
        next.add(pid);
        ensurePlates(pid);
        ensureCadFiles(pid);
      }
      return next;
    });
  }, [ensurePlates, ensureCadFiles]);

  const handleSelectFromLocator = useCallback((pid) => {
    if (!pid) {
      setSelectedId(null);
      return;
    }
    setSelectedId(pid);
    // Ensure parent master + sub-assembly nodes are expanded so the part is visible
    for (const m of masters) {
      for (const g of m.groups) {
        if (g.items.some((it) => it.project.id === pid)) {
          setOpenNodes((prev) => {
            if (prev.has(m.id) && prev.has(g.id)) return prev;
            const next = new Set(prev);
            next.add(m.id);
            next.add(g.id);
            return next;
          });
          break;
        }
      }
    }
    setOpenParts((prev) => {
      if (prev.has(pid)) return prev;
      const next = new Set(prev);
      next.add(pid);
      return next;
    });
    ensurePlates(pid);
    ensureCadFiles(pid);
    requestAnimationFrame(() => {
      const el = partRefs.current.get(pid);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }, [masters, ensurePlates, ensureCadFiles]);

  const allNodeIds = useMemo(() => {
    const ids = [];
    for (const m of masters) {
      ids.push(m.id);
      for (const g of m.groups) ids.push(g.id);
    }
    return ids;
  }, [masters]);

  const allPartIds = useMemo(() => {
    const ids = [];
    for (const m of masters) {
      for (const g of m.groups) {
        for (const item of g.items) ids.push(item.project.id);
      }
    }
    return ids;
  }, [masters]);

  const expandAll = useCallback(() => {
    setOpenNodes(new Set(allNodeIds));
    setOpenParts(new Set(allPartIds));
    for (const pid of allPartIds) {
      ensurePlates(pid);
      ensureCadFiles(pid);
    }
  }, [allNodeIds, allPartIds, ensurePlates, ensureCadFiles]);

  const collapseAll = useCallback(() => {
    setOpenNodes(new Set());
    setOpenParts(new Set());
  }, []);

  // Build quick lookup maps by group key ('enclosure' | 'stand' | 'jig')
  const groupProjectIds = useMemo(() => {
    const map = { enclosure: [], stand: [], jig: [] };
    for (const m of masters) {
      if (m.id !== MASTER_ID) continue;
      for (const g of m.groups) {
        if (g.id === 'sub-a') map.enclosure = g.items.map((it) => it.project.id);
        else if (g.id === 'sub-b') map.stand = g.items.map((it) => it.project.id);
        else if (g.id === 'sub-c') map.jig = g.items.map((it) => it.project.id);
      }
    }
    return map;
  }, [masters]);

  const togglePartVisibility = useCallback((pid, groupId) => {
    const isJig = groupId === 'sub-c' || groupId === 'jig' || groupProjectIds.jig.includes(pid);
    if (isJig) {
      setPinnedJigIds((prev) => {
        const next = new Set(prev);
        if (next.has(pid)) next.delete(pid);
        else next.add(pid);
        return next;
      });
    } else {
      setHiddenIds((prev) => {
        const next = new Set(prev);
        if (next.has(pid)) next.delete(pid);
        else next.add(pid);
        return next;
      });
    }
  }, [groupProjectIds]);

  const toggleGroupVisibilityByIds = useCallback((ids, isJig) => {
    if (!ids.length) return;
    if (isJig) {
      setPinnedJigIds((prev) => {
        const allPinned = ids.every((id) => prev.has(id));
        const next = new Set(prev);
        if (allPinned) ids.forEach((id) => next.delete(id));
        else ids.forEach((id) => next.add(id));
        return next;
      });
    } else {
      setHiddenIds((prev) => {
        const allVisible = ids.every((id) => !prev.has(id));
        const next = new Set(prev);
        if (allVisible) ids.forEach((id) => next.add(id));
        else ids.forEach((id) => next.delete(id));
        return next;
      });
    }
  }, []);

  const handleToggleGroupByKey = useCallback((grpKey) => {
    const ids = groupProjectIds[grpKey] || [];
    toggleGroupVisibilityByIds(ids, grpKey === 'jig');
  }, [groupProjectIds, toggleGroupVisibilityByIds]);

  const handleSoloGroupByKey = useCallback((grpKey) => {
    const encIds = groupProjectIds.enclosure;
    const standIds = groupProjectIds.stand;
    const jigIds = groupProjectIds.jig;

    const encAllVis = encIds.every((id) => !hiddenIds.has(id));
    const encAllHid = encIds.length > 0 && encIds.every((id) => hiddenIds.has(id));
    const standAllVis = standIds.every((id) => !hiddenIds.has(id));
    const standAllHid = standIds.length > 0 && standIds.every((id) => hiddenIds.has(id));
    const jigAllPin = jigIds.length > 0 && jigIds.every((id) => pinnedJigIds.has(id));

    const alreadySolo =
      (grpKey === 'enclosure' && encAllVis && standAllHid && pinnedJigIds.size === 0)
      || (grpKey === 'stand' && standAllVis && encAllHid && pinnedJigIds.size === 0)
      || (grpKey === 'jig' && jigAllPin && encAllHid && standAllHid);

    if (alreadySolo) {
      setHiddenIds(new Set());
      setPinnedJigIds(new Set());
      return;
    }

    if (grpKey === 'enclosure') {
      setHiddenIds(new Set(standIds));
      setPinnedJigIds(new Set());
    } else if (grpKey === 'stand') {
      setHiddenIds(new Set(encIds));
      setPinnedJigIds(new Set());
    } else if (grpKey === 'jig') {
      setHiddenIds(new Set([...encIds, ...standIds]));
      setPinnedJigIds(new Set(jigIds));
    }
  }, [groupProjectIds, hiddenIds, pinnedJigIds]);

  const showAllParts = useCallback(() => {
    setHiddenIds(new Set());
    setPinnedJigIds(new Set());
  }, []);

  const toggleMasterVisibility = useCallback((master) => {
    const mountedIds = [];
    for (const g of master.groups) {
      if (g.id === 'sub-c') continue;
      for (const it of g.items) mountedIds.push(it.project.id);
    }
    toggleGroupVisibilityByIds(mountedIds, false);
  }, [toggleGroupVisibilityByIds]);

  const handleOpenCrealityPlate = useCallback(async (pid, plate) => {
    const key = `${pid}:${plate.relative_path}`;
    setOpeningPlate(key);
    setPlateFeedback((prev) => ({ ...prev, [pid]: null }));
    try {
      const res = await postJson('/api/creality/open', {
        pid,
        relative_path: plate.relative_path,
      });
      if (!mountedRef.current) return;
      setPlateFeedback((prev) => ({
        ...prev,
        [pid]: {
          type: 'ok',
          text: tr('已在 {0} 中打开（仅预览与手动切片，不会自动打印）', res.version_label || 'Creality Print'),
        },
      }));
    } catch (e) {
      if (!mountedRef.current) return;
      setPlateFeedback((prev) => ({
        ...prev,
        [pid]: {
          type: 'err',
          text: e?.message || tr('请求失败 ({0})', 'open'),
        },
      }));
    } finally {
      if (mountedRef.current) setOpeningPlate('');
    }
  }, []);

  const handleOpenSolidCraft = useCallback(async (pid, payload, fallbackName) => {
    setOpeningCad(pid);
    showCadFeedback(pid, null);
    try {
      const res = await postJson('/api/solidcraft/open', { ...payload, enable_control: true });
      if (!mountedRef.current) return;
      const revText = res?.revision ? ` (${res.revision})` : '';
      showCadFeedback(pid, {
        type: 'ok',
        text: `SolidCraft で開きました: ${res?.name || fallbackName}${revText}`,
      });
    } catch (e) {
      if (!mountedRef.current) return;
      showCadFeedback(pid, {
        type: 'err',
        text: e?.message || 'SolidCraft の起動に失敗しました',
      });
    } finally {
      if (mountedRef.current) setOpeningCad('');
    }
  }, [showCadFeedback]);

  const revisionsByProject = useMemo(() => {
    const map = new Map();
    for (const r of models?.revisions || []) {
      if (!map.has(r.project_id)) map.set(r.project_id, []);
      map.get(r.project_id).push(r);
    }
    for (const list of map.values()) {
      list.sort((a, b) => {
        if (a.is_current !== b.is_current) return a.is_current ? -1 : 1;
        return String(b.revision || '').localeCompare(String(a.revision || ''), undefined, { numeric: true });
      });
    }
    return map;
  }, [models]);

  const totalParts = allPartIds.length;
  const hasMasterProduct = masters.some((m) => m.id === MASTER_ID);

  const selectedStandalone = useMemo(() => {
    if (!selectedId) return null;
    for (const m of masters) {
      if (m.id === MASTER_ID) continue;
      for (const g of m.groups) {
        const hit = g.items.find((it) => it.project.id === selectedId);
        if (hit) {
          return {
            master: m,
            group: g,
            code: hit.code,
            project: hit.project,
          };
        }
      }
    }
    return null;
  }, [masters, selectedId]);

  useEffect(() => {
    const el = layoutRef.current;
    if (!hasMasterProduct || !el) return undefined;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setLayoutWidth((prev) => (Math.abs(prev - w) < 0.5 ? prev : w));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasMasterProduct, masters.length]);

  useEffect(() => {
    const layoutEl = layoutRef.current;
    const treeColEl = treeColRef.current;
    const locatorEl = locatorColRef.current;
    if (!hasMasterProduct || !layoutEl || !locatorEl) return undefined;

    let rafId = 0;
    let lastH = -1;

    const update = () => {
      rafId = 0;
      if (!mountedRef.current) return;
      if (window.innerWidth <= 1120) {
        if (lastH !== -1) {
          lastH = -1;
          locatorEl.style.removeProperty('--aloc-pane-height');
        }
        return;
      }
      const layoutRect = layoutEl.getBoundingClientRect();
      const effectiveTop = Math.max(LOCATOR_STICKY_TOP_PX, layoutRect.top);
      const availViewport = window.innerHeight - effectiveTop - LOCATOR_BOTTOM_GAP_PX;
      const treeBottom = treeColEl ? treeColEl.getBoundingClientRect().bottom : layoutRect.bottom;
      const treeBottomAvail = treeBottom - effectiveTop;
      const nextH = Math.round(Math.max(LOCATOR_MIN_HEIGHT_PX, Math.min(availViewport, treeBottomAvail)));
      if (Math.abs(nextH - lastH) >= 1) {
        lastH = nextH;
        locatorEl.style.setProperty('--aloc-pane-height', `${nextH}px`);
      }
    };

    const schedule = () => {
      if (!rafId) rafId = requestAnimationFrame(update);
    };

    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    if (ro) {
      ro.observe(layoutEl);
      if (treeColEl) ro.observe(treeColEl);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      ro?.disconnect();
      locatorEl.style.removeProperty('--aloc-pane-height');
    };
  }, [hasMasterProduct, masters.length]);

  const stopSplitDrag = useCallback((shouldSave) => {
    if (restoreBodyStyleRef.current) {
      restoreBodyStyleRef.current();
      restoreBodyStyleRef.current = null;
    }
    activePointerIdRef.current = null;
    setIsDraggingSplit(false);
    if (shouldSave) {
      saveSplitRatio(lastDragRatioRef.current);
    }
  }, []);

  useEffect(() => () => {
    if (restoreBodyStyleRef.current) {
      restoreBodyStyleRef.current();
      restoreBodyStyleRef.current = null;
    }
  }, []);

  const handleSplitterPointerDown = useCallback((ev) => {
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    const layoutEl = layoutRef.current;
    if (!layoutEl) return;
    ev.preventDefault();
    if (typeof ev.currentTarget.setPointerCapture === 'function') {
      try {
        ev.currentTarget.setPointerCapture(ev.pointerId);
      } catch {
        // ignore capture failures
      }
    }
    activePointerIdRef.current = ev.pointerId;
    if (!restoreBodyStyleRef.current) {
      const prevUserSelect = document.body.style.userSelect;
      const prevWebkitUserSelect = document.body.style.webkitUserSelect;
      const prevCursor = document.body.style.cursor;
      document.body.style.userSelect = 'none';
      document.body.style.webkitUserSelect = 'none';
      document.body.style.cursor = 'col-resize';
      restoreBodyStyleRef.current = () => {
        document.body.style.userSelect = prevUserSelect;
        document.body.style.webkitUserSelect = prevWebkitUserSelect;
        document.body.style.cursor = prevCursor;
      };
    }
    setIsDraggingSplit(true);
    const rect = layoutEl.getBoundingClientRect();
    const usable = Math.max(1, rect.width - SPLITTER_PX);
    const next = clampSplitRatio((ev.clientX - rect.left - SPLITTER_PX * 0.5) / usable, rect.width);
    lastDragRatioRef.current = next;
    setSplitRatio(next);
  }, []);

  const handleSplitterPointerMove = useCallback((ev) => {
    if (activePointerIdRef.current !== ev.pointerId) return;
    const layoutEl = layoutRef.current;
    if (!layoutEl) return;
    const rect = layoutEl.getBoundingClientRect();
    const usable = Math.max(1, rect.width - SPLITTER_PX);
    const next = clampSplitRatio((ev.clientX - rect.left - SPLITTER_PX * 0.5) / usable, rect.width);
    lastDragRatioRef.current = next;
    setSplitRatio(next);
  }, []);

  const handleSplitterPointerUp = useCallback((ev) => {
    if (activePointerIdRef.current !== ev.pointerId) return;
    if (typeof ev.currentTarget.releasePointerCapture === 'function') {
      try {
        if (ev.currentTarget.hasPointerCapture?.(ev.pointerId)) {
          ev.currentTarget.releasePointerCapture(ev.pointerId);
        }
      } catch {
        // ignore release failures
      }
    }
    stopSplitDrag(true);
  }, [stopSplitDrag]);

  const handleSplitterPointerCancel = useCallback((ev) => {
    if (activePointerIdRef.current === null || activePointerIdRef.current !== ev.pointerId) return;
    stopSplitDrag(false);
  }, [stopSplitDrag]);

  const handleSplitterDoubleClick = useCallback(() => {
    const w = layoutRef.current?.getBoundingClientRect().width || layoutWidth;
    const reset = clampSplitRatio(DEFAULT_SPLIT_RATIO, w);
    lastDragRatioRef.current = reset;
    setSplitRatio(reset);
    saveSplitRatio(DEFAULT_SPLIT_RATIO);
  }, [layoutWidth]);

  const handleSplitterKeyDown = useCallback((ev) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    ev.preventDefault();
    const w = layoutRef.current?.getBoundingClientRect().width || layoutWidth;
    const usable = Math.max(1, w - SPLITTER_PX);
    const stepPx = ev.shiftKey ? KEYBOARD_STEP_LARGE_PX : KEYBOARD_STEP_PX;
    const dir = ev.key === 'ArrowRight' ? 1 : -1;
    const cur = clampSplitRatio(splitRatio, w);
    const next = clampSplitRatio(cur + (dir * stepPx) / usable, w);
    lastDragRatioRef.current = next;
    setSplitRatio(next);
    saveSplitRatio(next);
  }, [layoutWidth, splitRatio]);

  const effectiveSplitRatio = clampSplitRatio(splitRatio, layoutWidth);
  const usableSplitWidth = Math.max(1, layoutWidth - SPLITTER_PX);
  const splitMinPct = layoutWidth > 0 && usableSplitWidth > MIN_LEFT_PX + MIN_RIGHT_PX
    ? Math.round((MIN_LEFT_PX / usableSplitWidth) * 100)
    : 25;
  const splitMaxPct = layoutWidth > 0 && usableSplitWidth > MIN_LEFT_PX + MIN_RIGHT_PX
    ? Math.round(((usableSplitWidth - MIN_RIGHT_PX) / usableSplitWidth) * 100)
    : 75;
  const splitNowPct = Math.round(effectiveSplitRatio * 100);
  const splitStyle = hasMasterProduct
    ? {
        '--ptree-split-cols': `minmax(0, ${(effectiveSplitRatio * 100).toFixed(2)}fr) ${SPLITTER_PX}px minmax(0, ${((1 - effectiveSplitRatio) * 100).toFixed(2)}fr)`,
      }
    : undefined;
  const anyExpanded = openNodes.size > 0 || openParts.size > 0;
  const allExpanded = allNodeIds.every((id) => openNodes.has(id)) && allPartIds.every((id) => openParts.has(id));
  const hiddenCount = hiddenIds.size;
  const pinnedJigCount = pinnedJigIds.size;
  const hasVisibilityOverride = hiddenCount > 0 || pinnedJigCount > 0;
  const checkProjectPrinted = useCallback(
    (pid) => (typeof isPrinted === 'function' ? isPrinted('project', pid) : false),
    [isPrinted],
  );
  const allProjectList = useMemo(
    () => masters.flatMap((m) => m.groups.flatMap((g) => g.items.map((it) => it.project))),
    [masters],
  );
  const printedCount = allProjectList.filter((p) => checkProjectPrinted(p.id)).length;
  const totalFilamentStats = useMemo(() => sumFilament(allProjectList), [allProjectList]);
  const remainingFilamentStats = useMemo(
    () => sumFilament(allProjectList.filter((p) => !checkProjectPrinted(p.id))),
    [allProjectList, checkProjectPrinted],
  );

  if (!masters.length) return null;

  return (
    <section className="ptree-root" aria-label="プロジェクト樹形図">
      <div className="ptree-toolbar">
        <div className="ptree-stats">
          <span className="ptree-stat-pill">
            <strong>{masters.length}</strong> 製品ツリー
          </span>
          <span className="ptree-stat-pill">
            <strong>{masters.reduce((s, m) => s + m.groups.length, 0)}</strong> サブアセンブリ
          </span>
          <span className="ptree-stat-pill">
            <strong>{totalParts}</strong> パーツ
          </span>
          <span className={`ptree-stat-pill is-printed-stat${printedCount > 0 ? ' has-progress' : ''}`}>
            <CheckCircle2 size={11} />
            印刷済 <strong>{printedCount}/{totalParts}</strong>
          </span>
          {totalFilamentStats.anyData && (
            <span
              className="ptree-stat-pill is-filament"
              title={formatGroupFilamentTooltip('全プロジェクト合計', totalFilamentStats)}
            >
              <Weight size={11} />
              総量 <strong>{formatFilamentGrams(totalFilamentStats.required, { preferKg: true })}</strong>
            </span>
          )}
          {printedCount > 0 && remainingFilamentStats.anyData && remainingFilamentStats.required > 0 && (
            <span
              className="ptree-stat-pill is-filament-rem"
              title={formatGroupFilamentTooltip('未印刷分合計', remainingFilamentStats)}
            >
              残 <strong>{formatFilamentGrams(remainingFilamentStats.required, { preferKg: true })}</strong>
            </span>
          )}
          {hiddenCount > 0 && (
            <span className="ptree-stat-pill is-warn">
              <EyeOff size={11} />
              <strong>{hiddenCount}</strong> 非表示
            </span>
          )}
          {pinnedJigCount > 0 && (
            <span className="ptree-stat-pill is-jig">
              <Eye size={11} />
              治具 <strong>{pinnedJigCount}</strong> 表示
            </span>
          )}
        </div>
        <div className="ptree-actions">
          <div className="ptree-filter-group" role="group" aria-label="印刷状況フィルター">
            {[
              ['all', 'すべて'],
              ['unprinted', '未印刷'],
              ['printed', '印刷済'],
            ].map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                className={`ptree-filter-btn${printedFilter === val ? ' is-active' : ''}`}
                aria-pressed={printedFilter === val}
                onClick={() => setPrintedFilter(val)}
              >
                {lbl}
              </button>
            ))}
          </div>
          {hasMasterProduct && (
            <button
              type="button"
              className={`ptree-action-btn${hasVisibilityOverride ? ' is-active-reset' : ''}`}
              onClick={showAllParts}
              disabled={!hasVisibilityOverride}
              title="本体（a・b）を全表示・治具（c）投影をリセット"
            >
              <Eye size={14} />
              <span>すべて表示</span>
            </button>
          )}
          <button
            type="button"
            className="ptree-action-btn"
            onClick={expandAll}
            disabled={allExpanded}
          >
            <ChevronsUpDown size={14} />
            <span>すべて展開</span>
          </button>
          <button
            type="button"
            className="ptree-action-btn"
            onClick={collapseAll}
            disabled={!anyExpanded}
          >
            <ChevronsDownUp size={14} />
            <span>すべて折畳</span>
          </button>
        </div>
      </div>

      <FilamentGroupSummary
        projects={allProjectList}
        isPrinted={isPrinted}
        onFocusGroup={handleFocusGroup}
      />

      <div
        ref={layoutRef}
        className={`${hasMasterProduct ? 'ptree-layout' : 'ptree-layout is-single'}${isDraggingSplit ? ' is-resizing' : ''}`}
        style={splitStyle}
      >
        <div ref={treeColRef} className="ptree-tree-col">
          <ul className="ptree-masters" role="tree">
        {masters.map((master) => {
          const masterOpen = openNodes.has(master.id);
          const masterReadyCount = master.groups.reduce(
            (sum, g) => sum + g.items.filter((it) => (groups.get(it.project.id)?.length || 0) > 0).length,
            0,
          );
          const master3mfCount = master.groups.reduce(
            (sum, g) => sum + g.items.filter((it) => it.project.verification?.creality_3mf_plates_ok).length,
            0,
          );
          const masterProjects = master.groups.flatMap((g) => g.items.map((it) => it.project));
          const masterProjectIds = new Set(masterProjects.map((p) => String(p.id).toUpperCase()));
          const masterManuals = manualsCatalog.filter(
            (item) =>
              Array.isArray(item.related_projects) &&
              item.related_projects.some((pid) => masterProjectIds.has(String(pid).toUpperCase())),
          );
          const masterPrintedCount = masterProjects.filter((p) => checkProjectPrinted(p.id)).length;
          const masterFilStats = sumFilament(masterProjects);
          const masterMatchesFilter =
            printedFilter === 'all' ||
            masterProjects.some((p) => (printedFilter === 'printed' ? checkProjectPrinted(p.id) : !checkProjectPrinted(p.id)));
          if (!masterMatchesFilter) return null;
          const masterMountedIds = master.groups
            .filter((g) => g.id !== 'sub-c')
            .flatMap((g) => g.items.map((it) => it.project.id));
          const masterVisCount = masterMountedIds.filter((id) => !hiddenIds.has(id)).length;
          const masterVisState =
            masterMountedIds.length === 0 || masterVisCount === masterMountedIds.length
              ? 'all'
              : masterVisCount === 0
                ? 'none'
                : 'some';
          return (
            <li
              key={master.id}
              className={`ptree-master ptree-accent-${master.accent}`}
              role="treeitem"
              aria-expanded={masterOpen}
            >
              <div className="ptree-master-header">
                <div className="ptree-master-top">
                  <button
                    type="button"
                    className="ptree-master-toggle"
                    aria-expanded={masterOpen}
                    aria-controls={`ptree-panel-${master.id}`}
                    onClick={() => toggleNode(master.id)}
                  >
                    <span className="ptree-chevron" aria-hidden="true">
                      {masterOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                    </span>
                    <span className="ptree-level-badge">L1</span>
                    <span className="ptree-master-title">
                      <strong>{master.label}</strong>
                      <small>{master.subtitle}</small>
                    </span>
                  </button>
                  <div className="ptree-master-actions">
                    {masterManuals.length > 0 && (
                      <a
                        className="ptree-manual-btn"
                        href={manualsUrl({ group: master.id, category: 'related' })}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`${master.label} のマニュアル・2D製作図面を新しいタブで開く (${masterManuals.length} 件)`}
                        aria-label={`${master.label} のマニュアル・図面 (${masterManuals.length} 件)`}
                      >
                        <BookOpen size={14} aria-hidden="true" />
                        <span className="ptree-manual-label">マニュアル・図面</span>
                        <span className="ptree-manual-count">{masterManuals.length}</span>
                        <ExternalLink size={12} className="ptree-manual-ext" aria-hidden="true" />
                      </a>
                    )}
                    {master.id === MASTER_ID && masterMountedIds.length > 0 && (
                      <button
                        type="button"
                        className={`ptree-eye-btn is-master state-${masterVisState}`}
                        aria-pressed={masterVisState !== 'none'}
                        aria-label={masterVisState === 'all' ? `${master.label} をすべて非表示` : `${master.label} をすべて表示`}
                        title={masterVisState === 'all' ? '本体（a・b）を一括非表示' : '本体（a・b）を一括表示'}
                        onClick={() => toggleMasterVisibility(master)}
                      >
                        {masterVisState === 'none' ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    )}
                  </div>
                </div>
                <div className="ptree-master-counts" onClick={() => toggleNode(master.id)}>
                  <span className="ptree-branch-counts">
                    <span className="ptree-count-chip">{master.totalParts} 部品</span>
                    <span className={`ptree-count-chip printed-progress${masterPrintedCount === master.totalParts && master.totalParts > 0 ? ' is-complete' : masterPrintedCount > 0 ? ' is-partial' : ''}`}>
                      <CheckCircle2 size={12} />
                      印刷済 {masterPrintedCount}/{master.totalParts}
                    </span>
                    {masterFilStats.anyData && (
                      <span
                        className="ptree-count-chip filament"
                        title={formatGroupFilamentTooltip(master.label, masterFilStats)}
                      >
                        <Weight size={12} />
                        {formatFilamentGrams(masterFilStats.required, { preferKg: true })}
                      </span>
                    )}
                    {masterReadyCount > 0 && (
                      <span className="ptree-count-chip ready">
                        <i aria-hidden="true" />
                        可発打 {masterReadyCount}
                      </span>
                    )}
                    {master3mfCount > 0 && (
                      <span className="ptree-count-chip ok">
                        <CheckCircle2 size={12} />
                        3MF 監査済 {master3mfCount}
                      </span>
                    )}
                  </span>
                </div>
              </div>

              {masterOpen && (
                <ul className="ptree-sublist" id={`ptree-panel-${master.id}`} role="group">
                  {master.groups.map((sub) => {
                    const subOpen = openNodes.has(sub.id);
                    const SubIcon = sub.icon;
                    const subReadyCount = sub.items.filter((it) => (groups.get(it.project.id)?.length || 0) > 0).length;
                    const subProjects = sub.items.map((it) => it.project);
                    const subPrintedCount = subProjects.filter((p) => checkProjectPrinted(p.id)).length;
                    const subFilStats = sumFilament(subProjects);
                    const subRemStats = sumFilament(subProjects.filter((p) => !checkProjectPrinted(p.id)));
                    const visibleSubItems = sub.items.filter(({ project: p }) => {
                      if (printedFilter === 'printed') return checkProjectPrinted(p.id);
                      if (printedFilter === 'unprinted') return !checkProjectPrinted(p.id);
                      return true;
                    });
                    if (printedFilter !== 'all' && visibleSubItems.length === 0) return null;
                    const isJigGroup = sub.id === 'sub-c';
                    const isMasterSub = master.id === MASTER_ID;
                    const grpKey = sub.id === 'sub-a' ? 'enclosure' : sub.id === 'sub-b' ? 'stand' : sub.id === 'sub-c' ? 'jig' : null;
                    const subIds = sub.items.map((it) => it.project.id);
                    const subVisCount = isJigGroup
                      ? subIds.filter((id) => pinnedJigIds.has(id)).length
                      : subIds.filter((id) => !hiddenIds.has(id)).length;
                    const subVisState =
                      subVisCount === subIds.length
                        ? 'all'
                        : subVisCount === 0
                          ? 'none'
                          : 'some';
                    const isSoloActive =
                      isMasterSub && grpKey && (
                        (grpKey === 'enclosure'
                          && subVisState === 'all'
                          && groupProjectIds.stand.every((id) => hiddenIds.has(id))
                          && pinnedJigIds.size === 0)
                        || (grpKey === 'stand'
                          && subVisState === 'all'
                          && groupProjectIds.enclosure.every((id) => hiddenIds.has(id))
                          && pinnedJigIds.size === 0)
                        || (grpKey === 'jig'
                          && subVisState === 'all'
                          && groupProjectIds.enclosure.every((id) => hiddenIds.has(id))
                          && groupProjectIds.stand.every((id) => hiddenIds.has(id)))
                      );
                    return (
                      <li
                        key={sub.id}
                        ref={(el) => {
                          if (el) groupRefs.current.set(sub.id, el);
                          else groupRefs.current.delete(sub.id);
                        }}
                        className={`ptree-sub ptree-accent-${sub.accent}${subVisState === 'none' && !isJigGroup ? ' is-group-hidden' : ''}`}
                        role="treeitem"
                        aria-expanded={subOpen}
                      >
                        <div className="ptree-sub-header">
                          <button
                            type="button"
                            className="ptree-sub-toggle"
                            aria-expanded={subOpen}
                            aria-controls={`ptree-panel-${sub.id}`}
                            onClick={() => toggleNode(sub.id)}
                          >
                            <span className="ptree-chevron" aria-hidden="true">
                              {subOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                            </span>
                            <span className="ptree-sub-icon" aria-hidden="true">
                              <SubIcon size={15} />
                            </span>
                            <span className="ptree-sub-title">
                              <span className="ptree-sub-title-row">
                                <strong>{sub.label}</strong>
                                <small>{sub.enHint}</small>
                              </span>
                              {subFilStats.anyData && (
                                <span className="ptree-sub-fil-line" title={formatGroupFilamentTooltip(sub.label, subFilStats)}>
                                  {subFilStats.materials.map((m) => (
                                    <span key={m.type} className="ptree-sub-mat">
                                      {m.colour && <i className="ptree-swatch" style={{ background: m.colour }} aria-hidden="true" />}
                                      {m.type} {formatFilamentGrams(m.grams, { preferKg: true, approx: false })}
                                    </span>
                                  ))}
                                  {subFilStats.hasOptional && subFilStats.optional > 0 && (
                                    <span className="ptree-sub-opt">+任意 {formatFilamentGrams(subFilStats.optional, { approx: false })}</span>
                                  )}
                                  {subPrintedCount > 0 && (
                                    <span className="ptree-sub-rem">残 {formatFilamentGrams(subRemStats.required, { preferKg: true, approx: false })}</span>
                                  )}
                                </span>
                              )}
                            </span>
                            <span className="ptree-branch-counts">
                              <span className="ptree-count-chip">{sub.items.length} 点</span>
                              <span className={`ptree-count-chip printed-progress${subPrintedCount === sub.items.length && sub.items.length > 0 ? ' is-complete' : subPrintedCount > 0 ? ' is-partial' : ''}`}>
                                <CheckCircle2 size={11} />
                                {subPrintedCount}/{sub.items.length} 済
                              </span>
                              {subFilStats.anyData && (
                                <span
                                  className="ptree-count-chip filament"
                                  title={formatGroupFilamentTooltip(sub.label, subFilStats)}
                                >
                                  <Weight size={11} />
                                  {formatFilamentGrams(subFilStats.required, { preferKg: true })}
                                </span>
                              )}
                              {subReadyCount > 0 && (
                                <span className="ptree-count-chip ready">
                                  <i aria-hidden="true" />
                                  {subReadyCount} 盤待機
                                </span>
                              )}
                            </span>
                          </button>
                          {isMasterSub && grpKey && (
                            <div className="ptree-sub-vis-actions">
                              <button
                                type="button"
                                className={`ptree-solo-btn${isSoloActive ? ' is-active' : ''}`}
                                aria-pressed={isSoloActive}
                                title={isSoloActive ? '全表示へ戻す' : `${sub.label} のみ一括表示`}
                                onClick={() => handleSoloGroupByKey(grpKey)}
                              >
                                {isSoloActive ? '解除' : 'のみ表示'}
                              </button>
                              <button
                                type="button"
                                className={`ptree-eye-btn state-${subVisState}`}
                                aria-pressed={subVisState !== 'none'}
                                aria-label={
                                  subVisState === 'all'
                                    ? `${sub.label} を一括非表示`
                                    : `${sub.label} を一括表示`
                                }
                                title={
                                  isJigGroup
                                    ? (subVisState === 'all' ? '治具を一括非表示' : '治具8点を一括投影表示')
                                    : (subVisState === 'all' ? 'このグループを一括非表示' : 'このグループを一括表示')
                                }
                                onClick={() => toggleGroupVisibilityByIds(subIds, isJigGroup)}
                              >
                                {subVisState === 'none' ? <EyeOff size={15} /> : <Eye size={15} />}
                              </button>
                            </div>
                          )}
                        </div>

                        {subOpen && (
                          <ul className="ptree-parts" id={`ptree-panel-${sub.id}`} role="group">
                            {visibleSubItems.map(({ code, project: p }) => {
                              const isPartOpen = openParts.has(p.id);
                              const isSelected = selectedId === p.id;
                              const isHovered = hoveredId === p.id;
                              const isPartPrinted = checkProjectPrinted(p.id);
                              const isPartVisible = isJigGroup ? pinnedJigIds.has(p.id) : !hiddenIds.has(p.id);
                              const isDimmedRow = isJigGroup ? false : !isPartVisible;
                              const preparedPlates = groups.get(p.id) || [];
                              const cachedPlates = plateCache[p.id];
                              const crealityPlates = cachedPlates?.data?.plates || [];
                              const crealityFound = cachedPlates?.data?.creality_print?.found;
                              const printCount = models?.print_counts_by_project?.[p.id] || 0;
                              const linkedRevs = revisionsByProject.get(p.id) || [];
                              const feedback = plateFeedback[p.id];
                              const scFeedback = cadFeedback[p.id];
                              const projCad = cadFilesCache[p.id];
                              const projCadLatest = projCad?.status === 'ready' && projCad.files.length > 0 ? projCad.files[0] : null;
                              const projCadAppOk = projCad?.appAvailable ?? wsCadState.appAvailable;
                              const wsCadFile = cadFileResolver ? cadFileResolver(p.id) : null;
                              const hasWsCad = Boolean(wsCadFile && wsCadState.appAvailable && wsCadState.files.has(wsCadFile));
                              const canOpenProjCad = Boolean(projCadLatest && projCadAppOk);
                              const canOpenCad = canOpenProjCad || hasWsCad;
                              const cadRev = canOpenProjCad ? (projCadLatest.revision || '') : '';
                              const cadTargetName = canOpenProjCad
                                ? (projCadLatest.name || projCadLatest.relative_path)
                                : (hasWsCad ? wsCadFile : '');
                              const cadTitle = canOpenProjCad
                                ? `最新の SolidCraft モデルを開く: ${cadTargetName}${cadRev ? ` (${cadRev})` : ''}`
                                : hasWsCad
                                  ? `ワークスペースの SolidCraft モデルを開く: ${wsCadFile}`
                                  : '';
                              const isOpeningCad = openingCad === p.id;
                              const plateTotalBadge =
                                preparedPlates.length > 0
                                  ? `${preparedPlates.length} 盤`
                                  : cachedPlates?.status === 'ready' && crealityPlates.length > 0
                                    ? `${crealityPlates.length} 盤`
                                    : null;
                              const dimsText = formatDims(p.dimensions_mm);
                              const fil = p.filament;
                              const filText = formatFilamentGrams(fil?.estimated_grams);
                              const filTip = filamentTooltip(fil);

                              return (
                                <li
                                  key={p.id}
                                  ref={(el) => {
                                    if (el) partRefs.current.set(p.id, el);
                                    else partRefs.current.delete(p.id);
                                  }}
                                  className={`ptree-part ptree-accent-${sub.accent}${isPartOpen ? ' is-open' : ''}${isSelected ? ' is-selected' : ''}${isHovered ? ' is-hovered' : ''}${isPartPrinted ? ' is-printed' : ''}${isDimmedRow ? ' is-part-hidden' : ''}${isJigGroup && isPartVisible ? ' is-jig-pinned' : ''}`}
                                  role="treeitem"
                                  aria-expanded={isPartOpen}
                                  onMouseEnter={() => setHoveredId(p.id)}
                                  onMouseLeave={() => setHoveredId((prev) => (prev === p.id ? null : prev))}
                                >
                                  <div className="ptree-part-row">
                                    <button
                                      type="button"
                                      className="ptree-part-toggle"
                                      aria-expanded={isPartOpen}
                                      aria-controls={`ptree-detail-${p.id}`}
                                      onClick={() => togglePart(p.id)}
                                    >
                                      <span className="ptree-chevron" aria-hidden="true">
                                        {isPartOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                                      </span>
                                      <span className="ptree-thumb" style={bgStyle(p.cover_url)}>
                                        <Cover project={p} />
                                      </span>
                                      <span className="ptree-part-main">
                                        <span className="ptree-part-title-line">
                                          <span className="ptree-code-badge">{code}</span>
                                          <span className="ptree-pid">{p.id}</span>
                                          <strong className="ptree-part-name">{p.name}</strong>
                                        </span>
                                        <span className="ptree-part-meta">
                                          <span className="ptree-rev-badge">{p.current_revision || '未出'}</span>
                                          {preparedPlates.length > 0 ? (
                                            <span className="ptree-plate-badge ready">
                                              <i aria-hidden="true" />
                                              可発打 · {preparedPlates.length} 盤
                                            </span>
                                          ) : cachedPlates?.status === 'ready' && crealityPlates.length > 0 ? (
                                            <span className="ptree-plate-badge ok">
                                              <CheckCircle2 size={11} />
                                              3MF · {plateTotalBadge}
                                            </span>
                                          ) : p.verification?.creality_3mf_plates_ok ? (
                                            <span className="ptree-plate-badge ok">
                                              <CheckCircle2 size={11} />
                                              3MF 監査済
                                            </span>
                                          ) : null}
                                          {printCount > 0 && (
                                            <span className="ptree-mini-meta">
                                              印刷 {printCount} 回
                                            </span>
                                          )}
                                          {filText && (
                                            <span
                                              className="ptree-filament-badge"
                                              title={filTip}
                                            >
                                              {fil?.primary_colour && (
                                                <i
                                                  className="ptree-swatch"
                                                  style={{ background: fil.primary_colour }}
                                                  aria-hidden="true"
                                                />
                                              )}
                                              <Weight size={10} aria-hidden="true" />
                                              <span>
                                                {filText}
                                                {fil?.primary_type ? ` ${fil.primary_type}` : ''}
                                                {fil?.has_multiplier && (() => {
                                                  const mps = (fil.plates || []).filter((pl) => !pl.optional && pl.multiplier > 1);
                                                  return mps.length === 1 ? ` (×${mps[0].multiplier}含)` : ' (複数回)';
                                                })()}
                                                {fil?.has_optional && fil.optional_grams > 0
                                                  ? ` +任意${formatFilamentGrams(fil.optional_grams, { approx: false })}`
                                                  : ''}
                                              </span>
                                            </span>
                                          )}
                                          {dimsText && <span className="ptree-mini-meta ptree-dims">{dimsText}</span>}
                                        </span>
                                      </span>
                                    </button>

                                    <div className="ptree-row-aside">
                                      {PrintedCheckbox && (
                                        <PrintedCheckbox kind="project" entity={p.id} compact />
                                      )}
                                      {isMasterSub && (
                                        <button
                                          type="button"
                                          className={`ptree-eye-btn is-part state-${isPartVisible ? 'all' : 'none'}`}
                                          aria-pressed={isPartVisible}
                                          aria-label={
                                            isPartVisible
                                              ? `${p.id} ${p.name} を非表示`
                                              : `${p.id} ${p.name} を表示`
                                          }
                                          title={
                                            isJigGroup
                                              ? (isPartVisible ? '3D 治具投影を非表示' : '3D 治具投影を固定表示')
                                              : (isPartVisible ? '3D モデルを非表示' : '3D モデルを表示')
                                          }
                                          onClick={() => togglePartVisibility(p.id, sub.id)}
                                        >
                                          {isPartVisible ? <Eye size={14} /> : <EyeOff size={14} />}
                                        </button>
                                      )}
                                      <StarButton entity={p.id} />
                                    </div>

                                    {Array.isArray(p.tags) && p.tags.length > 0 && (
                                      <div className="ptree-tags-bar">
                                        {p.tags.slice(0, 3).map(({ name, source }) => (
                                          <button
                                            key={name}
                                            type="button"
                                            className="chip"
                                            data-ai={source === 'ai'}
                                            aria-pressed={selectedTags.includes(name)}
                                            onClick={() => onToggleTag && onToggleTag(name)}
                                          >
                                            #{translateTagLabel(name)}
                                            {source === 'ai' && <small>AI</small>}
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                  </div>

                                  {isPartOpen && (
                                    <div className="ptree-detail" id={`ptree-detail-${p.id}`}>
                                      <div className="ptree-detail-top">
                                        <div className="ptree-detail-summary">
                                          <p>
                                            {p.summary || '説明はまだ登録されていません。'}
                                          </p>
                                          <div className="ptree-detail-specs">
                                            {dimsText && <span>外形: <strong>{dimsText}</strong></span>}
                                            {filText && (
                                              <span title={filTip}>
                                                フィラメント推定: <strong>{filText}</strong>
                                                {fil?.has_optional && fil.optional_grams > 0 && (
                                                  <> (+任意 {formatFilamentGrams(fil.optional_grams)})</>
                                                )}
                                              </span>
                                            )}
                                            <span>リビジョン: <strong>{p.revision_count || linkedRevs.length || 0} 版</strong></span>
                                            {printCount > 0 && <span>印刷履歴: <strong>{printCount} 回</strong></span>}
                                            {p.updated_at && <span>更新: <strong>{formatShortDate(p.updated_at)}</strong></span>}
                                          </div>
                                        </div>
                                        <div className="ptree-detail-actions">
                                          {canOpenCad && (
                                            <button
                                              type="button"
                                              className="ptree-sc-btn"
                                              disabled={isOpeningCad}
                                              title={cadTitle}
                                              onClick={() => handleOpenSolidCraft(
                                                p.id,
                                                canOpenProjCad ? { pid: p.id, latest: true } : { workspace_file: wsCadFile },
                                                cadTargetName,
                                              )}
                                            >
                                              {isOpeningCad ? <Loader2 size={13} className="spin" /> : <ExternalLink size={13} />}
                                              <span>
                                                {isOpeningCad
                                                  ? '起動中…'
                                                  : `SolidCraft で開く${cadRev ? ` (${cadRev})` : ''}`}
                                              </span>
                                            </button>
                                          )}
                                          <a className="ptree-detail-link" href={'#/projects/' + p.id}>
                                            <span>詳細を開く</span>
                                            <ArrowRight size={14} />
                                          </a>
                                        </div>
                                      </div>

                                      {scFeedback && (
                                        <p
                                          className={`ptree-sc-feedback ptree-feedback-${scFeedback.type}`}
                                          role={scFeedback.type === 'err' ? 'alert' : 'status'}
                                        >
                                          {scFeedback.type === 'ok' ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
                                          <span>{scFeedback.text}</span>
                                        </p>
                                      )}

                                      {linkedRevs.length > 0 && (
                                        <div className="ptree-detail-section">
                                          <h4>関連リビジョン ({linkedRevs.length})</h4>
                                          <ul className="ptree-revs">
                                            {linkedRevs.map((rev) => (
                                              <li key={rev.key || rev.revision}>
                                                <a href={'#/projects/' + p.id + '/' + rev.revision}>
                                                  <span className={`ptree-rev-pill${rev.is_current ? ' is-current' : ''}`}>
                                                    {rev.revision}
                                                    {rev.is_current ? ' · 現在' : ''}
                                                  </span>
                                                  <span className="ptree-rev-text">{rev.summary || p.name}</span>
                                                  {rev.built_at && (
                                                    <small className="ptree-rev-date">{formatShortDate(rev.built_at)}</small>
                                                  )}
                                                </a>
                                              </li>
                                            ))}
                                          </ul>
                                        </div>
                                      )}

                                      <div className="ptree-detail-section">
                                        <h4>
                                          印刷可能プレート (.3mf)
                                          {preparedPlates.length + crealityPlates.length > 0 && (
                                            <small> ({preparedPlates.length + crealityPlates.length})</small>
                                          )}
                                        </h4>

                                        {feedback && (
                                          <p
                                            className={`ptree-feedback ptree-feedback-${feedback.type}`}
                                            role={feedback.type === 'err' ? 'alert' : 'status'}
                                          >
                                            {feedback.type === 'ok' ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
                                            <span>{feedback.text}</span>
                                          </p>
                                        )}

                                        {preparedPlates.length > 0 && (
                                          <div className="ptree-plate-grid">
                                            {preparedPlates.map((plate) => (
                                              <article key={plate.job_id} className="ptree-plate-card is-prepared">
                                                <div className="ptree-plate-head">
                                                  <strong>{plate.title}</strong>
                                                  <span className="ptree-plate-badge ready">
                                                    <i aria-hidden="true" />
                                                    可発打
                                                  </span>
                                                </div>
                                                <div className="ptree-plate-meta">
                                                  <span>{plate.revision}</span>
                                                  <span>{estimateDuration(plate.estimates?.prediction_seconds) || tr('耗时待核实')}</span>
                                                  <span>{estimateWeight(plate.estimates?.weight_grams) || tr('用料待核实')}</span>
                                                </div>
                                                <div className="ptree-plate-actions">
                                                  <button
                                                    type="button"
                                                    className="button primary ptree-open-btn"
                                                    onClick={() => open(plate)}
                                                  >
                                                    <Printer size={13} />
                                                    <span>Creality Print で開く</span>
                                                  </button>
                                                </div>
                                              </article>
                                            ))}
                                          </div>
                                        )}

                                        {cachedPlates?.status === 'loading' && (
                                          <p className="ptree-loading-note">
                                            <Loader2 size={14} className="spin" />
                                            <span>.3mf プレートを読み込み中…</span>
                                          </p>
                                        )}

                                        {cachedPlates?.status === 'error' && (
                                          <p className="ptree-error-note" role="alert">
                                            <AlertCircle size={14} />
                                            <span>プレート情報を取得できませんでした: {cachedPlates.error}</span>
                                          </p>
                                        )}

                                        {cachedPlates?.status === 'ready' && crealityPlates.length > 0 && (
                                          <div className="ptree-plate-grid">
                                            {crealityPlates.map((plate) => {
                                              const openKey = `${p.id}:${plate.relative_path}`;
                                              const isOpening = openingPlate === openKey;
                                              return (
                                                <article key={plate.relative_path} className="ptree-plate-card">
                                                  {plate.preview_url && (
                                                    <a
                                                      className="ptree-plate-thumb"
                                                      href={plate.preview_url}
                                                      target="_blank"
                                                      rel="noreferrer"
                                                      title={tr('查看布局预览')}
                                                    >
                                                      <img src={plate.preview_url} alt={plate.name} loading="lazy" />
                                                    </a>
                                                  )}
                                                  <div className="ptree-plate-body">
                                                    <div className="ptree-plate-head">
                                                      <strong title={plate.name}>{plate.name}</strong>
                                                      <div className="ptree-plate-head-right">
                                                        {PrintedCheckbox && (
                                                          <PrintedCheckbox
                                                            kind="plate"
                                                            entity={`${p.id}:${plate.relative_path}`}
                                                            compact
                                                          />
                                                        )}
                                                        <span className={plate.ok ? 'creality-badge-ok' : 'creality-badge-err'}>
                                                          <CheckCircle2 size={11} />
                                                          {plate.ok ? tr('审计通过') : tr('审计异常')}
                                                        </span>
                                                      </div>
                                                    </div>
                                                    <div className="ptree-plate-meta">
                                                      {plate.optional && (
                                                        <span className="ptree-plate-opt-badge">{tr('任意')}</span>
                                                      )}
                                                      {plate.estimated_weight_grams != null && (
                                                        <span
                                                          className="ptree-plate-filament"
                                                          title={
                                                            plate.weight_method === 'slicer_estimate'
                                                              ? 'スライサー推定値'
                                                              : `3MF形状・設定からの推定値${plate.enable_support ? '（サポート材・パージ別途）' : '（パージ別途）'}`
                                                          }
                                                        >
                                                          {plate.filament_colour && (
                                                            <i
                                                              className="ptree-swatch"
                                                              style={{ background: plate.filament_colour }}
                                                              aria-hidden="true"
                                                            />
                                                          )}
                                                          <Weight size={10} aria-hidden="true" />
                                                          {formatFilamentGrams(plate.estimated_weight_grams, {
                                                            approx: plate.weight_method !== 'slicer_estimate',
                                                          })}
                                                          {plate.print_multiplier > 1
                                                            ? ` ×${plate.print_multiplier}回 = ${formatFilamentGrams(plate.total_estimated_weight_grams, {
                                                              approx: plate.weight_method !== 'slicer_estimate',
                                                            })}`
                                                            : ''}
                                                        </span>
                                                      )}
                                                      <span>{tr('{0} 个零件', plate.part_count ?? 0)}</span>
                                                      <span>{plate.enable_support ? tr('有支撑') : tr('无支撑')}</span>
                                                      {plate.layer_height && <span>{plate.layer_height} mm</span>}
                                                      {plate.infill && <span>{plate.infill}</span>}
                                                      {plate.filament && (
                                                        <span className="ptree-filament-chip">
                                                          {plate.filament_colour && (
                                                            <i
                                                              className="ptree-swatch"
                                                              style={{ background: plate.filament_colour }}
                                                              aria-hidden="true"
                                                            />
                                                          )}
                                                          {plate.filament.split('@')[0].trim()}
                                                        </span>
                                                      )}
                                                    </div>
                                                    <div className="ptree-plate-actions">
                                                      <button
                                                        type="button"
                                                        className="button primary ptree-open-btn"
                                                        disabled={!plate.ok || !crealityFound || isOpening}
                                                        onClick={() => handleOpenCrealityPlate(p.id, plate)}
                                                      >
                                                        <ExternalLink size={13} />
                                                        <span>
                                                          {isOpening ? tr('正在打开 Creality Print…') : 'Creality Print で開く'}
                                                        </span>
                                                      </button>
                                                      {plate.download_url && (
                                                        <a className="button secondary ptree-dl-btn" href={plate.download_url} download>
                                                          <Download size={13} />
                                                          <span>.3mf</span>
                                                        </a>
                                                      )}
                                                    </div>
                                                  </div>
                                                </article>
                                              );
                                            })}
                                          </div>
                                        )}

                                        {cachedPlates?.status === 'ready' &&
                                          crealityPlates.length === 0 &&
                                          preparedPlates.length === 0 && (
                                            <p className="ptree-empty-note">登録済みの .3mf プレートはまだありません。</p>
                                          )}
                                      </div>
                                    </div>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
          </ul>
          {printedFilter !== 'all' &&
            ((printedFilter === 'printed' && printedCount === 0) ||
              (printedFilter === 'unprinted' && printedCount === totalParts)) && (
              <p className="ptree-empty-note" style={{ padding: '14px 4px' }}>
                {printedFilter === 'printed'
                  ? '印刷済みにチェックされたパーツはまだありません。'
                  : 'すべてのパーツが印刷済みです。'}
              </p>
            )}
        </div>
        {hasMasterProduct && (
          <div
            className={`ptree-splitter${isDraggingSplit ? ' is-dragging' : ''}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="左ツリーと右3Dプレビューの幅を調整"
            aria-valuemin={splitMinPct}
            aria-valuemax={splitMaxPct}
            aria-valuenow={splitNowPct}
            tabIndex={0}
            title="ドラッグして左右の幅を調整 / ダブルクリックで初期比率に戻す（←→キー・Shift+←→キー対応）"
            onPointerDown={handleSplitterPointerDown}
            onPointerMove={handleSplitterPointerMove}
            onPointerUp={handleSplitterPointerUp}
            onPointerCancel={handleSplitterPointerCancel}
            onLostPointerCapture={handleSplitterPointerCancel}
            onDoubleClick={handleSplitterDoubleClick}
            onKeyDown={handleSplitterKeyDown}
          >
            <span className="ptree-splitter-grip" aria-hidden="true" />
          </div>
        )}
        {hasMasterProduct && (
          <aside ref={locatorColRef} className="ptree-locator-col" aria-label={selectedStandalone ? `${selectedStandalone.project.id} 3D モデルプレビュー` : '3D 組立位置マップ'} data-theme={theme}>
            {selectedStandalone ? (
              <Suspense
                fallback={
                  <div className="ptree-locator-loading">
                    <Loader2 size={18} className="spin" />
                    <span>3D モデルを読み込み中…</span>
                  </div>
                }
              >
                <StandaloneModelPane
                  project={selectedStandalone.project}
                  code={selectedStandalone.code}
                  masterLabel={selectedStandalone.master.label}
                  theme={theme}
                  filamentOverride={filamentOverrides.get(selectedStandalone.project.id) || null}
                  cadEntry={cadFilesCache[selectedStandalone.project.id] || null}
                  wsAppAvailable={wsCadState.appAvailable}
                  openingCad={openingCad === selectedStandalone.project.id}
                  cadFeedback={cadFeedback[selectedStandalone.project.id] || null}
                  onEnsureCadFiles={ensureCadFiles}
                  onOpenSolidCraft={handleOpenSolidCraft}
                  onBackToAssembly={() => setSelectedId(null)}
                />
              </Suspense>
            ) : (
              <Suspense
                fallback={
                  <div className="ptree-locator-loading">
                    <Loader2 size={18} className="spin" />
                    <span>3D 組立マップを読み込み中…</span>
                  </div>
                }
              >
                <AssemblyLocator
                  projects={projects}
                  filamentOverrides={filamentOverrides}
                  selectedId={selectedId}
                  hoveredId={hoveredId}
                  hiddenIds={hiddenIds}
                  pinnedJigIds={pinnedJigIds}
                  onSelect={handleSelectFromLocator}
                  onHover={setHoveredId}
                  onTogglePart={togglePartVisibility}
                  onToggleGroup={handleToggleGroupByKey}
                  onShowAll={showAllParts}
                  theme={theme}
                />
              </Suspense>
            )}
          </aside>
        )}
      </div>
    </section>
  );
}
