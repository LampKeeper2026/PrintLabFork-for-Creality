import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  ExternalLink,
  GitBranch,
  Layers,
  Loader2,
  Printer,
  Wrench,
} from 'lucide-react';
import { t as tr, translateTagLabel, formatDate } from './i18n.js';
import { requestJson } from './request-json';
import { estimateDuration, estimateWeight } from './presentation';
import './project-tree.css';

const AssemblyLocator = lazy(() => import('./AssemblyLocator'));

async function postJson(path, body) {
  const session = await requestJson('/api/prepared/session');
  return requestJson(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-PrintLab-CSRF': session.csrf_token },
    body: JSON.stringify(body),
  });
}

const MASTER_ID = 'master-creality-hi';
const OTHER_ID = 'master-other';

const SUB_ASSEMBLIES = [
  {
    id: 'sub-a',
    code: 'a',
    label: 'a. エンクロージャー',
    enHint: 'Enclosure',
    accent: 'enclosure',
    icon: Box,
    match: (p) => {
      const name = String(p?.name || '');
      const slug = String(p?.slug || '');
      return (
        /^crealityhi_enclosure/i.test(name) ||
        /^enc_/i.test(name) ||
        slug.toLowerCase() === 'crealityhi_enclosure_poopchute'
      );
    },
  },
  {
    id: 'sub-b',
    code: 'b',
    label: 'b. デスク（イレクタースタンド）',
    enHint: 'Erector Stand',
    accent: 'stand',
    icon: Layers,
    match: (p) => /^stand_/i.test(String(p?.name || '')),
  },
  {
    id: 'sub-c',
    code: 'c',
    label: 'c. 治具・カットガイド',
    enHint: 'Jigs & Cut Guides',
    accent: 'jig',
    icon: Wrench,
    match: (p) => {
      const name = String(p?.name || '');
      return /^jig_/i.test(name) || /^placutjig_/i.test(name);
    },
  },
];

function compareProjectsNatural(a, b) {
  const numA = /^P(\d+)$/i.test(a.id) ? Number(a.id.slice(1)) : Number.MAX_SAFE_INTEGER;
  const numB = /^P(\d+)$/i.test(b.id) ? Number(b.id.slice(1)) : Number.MAX_SAFE_INTEGER;
  if (numA !== numB) return numA - numB;
  const byId = String(a.id || '').localeCompare(String(b.id || ''), undefined, { numeric: true });
  if (byId !== 0) return byId;
  return String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true });
}

function buildHierarchy(projects) {
  const sorted = [...projects].sort(compareProjectsNatural);
  const buckets = new Map(SUB_ASSEMBLIES.map((s) => [s.id, []]));
  const others = [];

  for (const p of sorted) {
    const matched = SUB_ASSEMBLIES.find((s) => s.match(p));
    if (matched) buckets.get(matched.id).push(p);
    else others.push(p);
  }

  const masters = [];
  const subGroups = SUB_ASSEMBLIES.map((s) => ({
    ...s,
    items: (buckets.get(s.id) || []).map((project, idx) => ({
      code: `${s.code}-${idx + 1}`,
      project,
    })),
  })).filter((g) => g.items.length > 0);

  if (subGroups.length > 0) {
    const totalParts = subGroups.reduce((sum, g) => sum + g.items.length, 0);
    masters.push({
      id: MASTER_ID,
      label: '① CrealityHiエンクロージャー＋デスク',
      subtitle: 'Creality Hi Enclosure + Erector Stand',
      accent: 'master',
      groups: subGroups,
      totalParts,
    });
  }

  if (others.length > 0) {
    masters.push({
      id: OTHER_ID,
      label: '② その他のプロジェクト',
      subtitle: 'Other Projects',
      accent: 'other',
      groups: [
        {
          id: 'sub-other',
          code: '2',
          label: 'その他',
          enHint: 'General',
          accent: 'other',
          icon: GitBranch,
          items: others.map((project, idx) => ({
            code: `2-${idx + 1}`,
            project,
          })),
        },
      ],
      totalParts: others.length,
    });
  }

  return masters;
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

export default function ProjectTree({
  projects = [],
  groups = new Map(),
  models,
  open,
  Cover,
  StarButton,
  selectedTags = [],
  onToggleTag,
}) {
  const masters = useMemo(() => buildHierarchy(projects), [projects]);

  const [openNodes, setOpenNodes] = useState(() => new Set([
    MASTER_ID,
    OTHER_ID,
    ...SUB_ASSEMBLIES.map((s) => s.id),
    'sub-other',
  ]));
  const [openParts, setOpenParts] = useState(() => new Set());
  const [selectedId, setSelectedId] = useState(null);
  const [hoveredId, setHoveredId] = useState(null);
  const [theme, setTheme] = useState(() => (
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
  ));
  const [plateCache, setPlateCache] = useState(() => ({}));
  const [openingPlate, setOpeningPlate] = useState('');
  const [plateFeedback, setPlateFeedback] = useState({});

  const mountedRef = useRef(true);
  const queueRef = useRef([]);
  const activeFetchesRef = useRef(0);
  const requestedRef = useRef(new Set());
  const partRefs = useRef(new Map());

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
    };
  }, []);

  const drainQueue = useCallback(() => {
    const MAX_CONCURRENT = 4;
    while (mountedRef.current && activeFetchesRef.current < MAX_CONCURRENT && queueRef.current.length > 0) {
      const pid = queueRef.current.shift();
      activeFetchesRef.current += 1;
      setPlateCache((prev) => (
        prev[pid]?.status === 'ready'
          ? prev
          : { ...prev, [pid]: { status: 'loading', data: null, error: '' } }
      ));
      requestJson('/api/projects/' + encodeURIComponent(pid) + '/creality-plates')
        .then((data) => {
          if (!mountedRef.current) return;
          setPlateCache((prev) => ({
            ...prev,
            [pid]: { status: 'ready', data, error: '' },
          }));
        })
        .catch((err) => {
          if (!mountedRef.current) return;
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
    queueRef.current.push(pid);
    drainQueue();
  }, [drainQueue]);

  const toggleNode = useCallback((nodeId) => {
    setOpenNodes((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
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
      }
      return next;
    });
  }, [ensurePlates]);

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
    requestAnimationFrame(() => {
      const el = partRefs.current.get(pid);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }, [masters, ensurePlates]);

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
    for (const pid of allPartIds) ensurePlates(pid);
  }, [allNodeIds, allPartIds, ensurePlates]);

  const collapseAll = useCallback(() => {
    setOpenNodes(new Set());
    setOpenParts(new Set());
  }, []);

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
  const anyExpanded = openNodes.size > 0 || openParts.size > 0;
  const allExpanded = allNodeIds.every((id) => openNodes.has(id)) && allPartIds.every((id) => openParts.has(id));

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
        </div>
        <div className="ptree-actions">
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

      <div className={hasMasterProduct ? 'ptree-layout' : 'ptree-layout is-single'}>
        <div className="ptree-tree-col">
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
          return (
            <li
              key={master.id}
              className={`ptree-master ptree-accent-${master.accent}`}
              role="treeitem"
              aria-expanded={masterOpen}
            >
              <div className="ptree-master-header">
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
                  <span className="ptree-branch-counts">
                    <span className="ptree-count-chip">{master.totalParts} 部品</span>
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
                </button>
              </div>

              {masterOpen && (
                <ul className="ptree-sublist" id={`ptree-panel-${master.id}`} role="group">
                  {master.groups.map((sub) => {
                    const subOpen = openNodes.has(sub.id);
                    const SubIcon = sub.icon;
                    const subReadyCount = sub.items.filter((it) => (groups.get(it.project.id)?.length || 0) > 0).length;
                    return (
                      <li
                        key={sub.id}
                        className={`ptree-sub ptree-accent-${sub.accent}`}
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
                              <strong>{sub.label}</strong>
                              <small>{sub.enHint}</small>
                            </span>
                            <span className="ptree-branch-counts">
                              <span className="ptree-count-chip">{sub.items.length} 点</span>
                              {subReadyCount > 0 && (
                                <span className="ptree-count-chip ready">
                                  <i aria-hidden="true" />
                                  {subReadyCount} 盤待機
                                </span>
                              )}
                            </span>
                          </button>
                        </div>

                        {subOpen && (
                          <ul className="ptree-parts" id={`ptree-panel-${sub.id}`} role="group">
                            {sub.items.map(({ code, project: p }) => {
                              const isPartOpen = openParts.has(p.id);
                              const isSelected = selectedId === p.id;
                              const isHovered = hoveredId === p.id;
                              const preparedPlates = groups.get(p.id) || [];
                              const cachedPlates = plateCache[p.id];
                              const crealityPlates = cachedPlates?.data?.plates || [];
                              const crealityFound = cachedPlates?.data?.creality_print?.found;
                              const printCount = models?.print_counts_by_project?.[p.id] || 0;
                              const linkedRevs = revisionsByProject.get(p.id) || [];
                              const feedback = plateFeedback[p.id];
                              const plateTotalBadge =
                                preparedPlates.length > 0
                                  ? `${preparedPlates.length} 盤`
                                  : cachedPlates?.status === 'ready' && crealityPlates.length > 0
                                    ? `${crealityPlates.length} 盤`
                                    : null;
                              const dimsText = formatDims(p.dimensions_mm);

                              return (
                                <li
                                  key={p.id}
                                  ref={(el) => {
                                    if (el) partRefs.current.set(p.id, el);
                                    else partRefs.current.delete(p.id);
                                  }}
                                  className={`ptree-part ptree-accent-${sub.accent}${isPartOpen ? ' is-open' : ''}${isSelected ? ' is-selected' : ''}${isHovered ? ' is-hovered' : ''}`}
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
                                          {dimsText && <span className="ptree-mini-meta ptree-dims">{dimsText}</span>}
                                        </span>
                                      </span>
                                    </button>

                                    <div className="ptree-row-aside">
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
                                            <span>リビジョン: <strong>{p.revision_count || linkedRevs.length || 0} 版</strong></span>
                                            {printCount > 0 && <span>印刷履歴: <strong>{printCount} 回</strong></span>}
                                            {p.updated_at && <span>更新: <strong>{formatShortDate(p.updated_at)}</strong></span>}
                                          </div>
                                        </div>
                                        <a className="ptree-detail-link" href={'#/projects/' + p.id}>
                                          <span>詳細を開く</span>
                                          <ArrowRight size={14} />
                                        </a>
                                      </div>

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
                                                      <span className={plate.ok ? 'creality-badge-ok' : 'creality-badge-err'}>
                                                        <CheckCircle2 size={11} />
                                                        {plate.ok ? tr('审计通过') : tr('审计异常')}
                                                      </span>
                                                    </div>
                                                    <div className="ptree-plate-meta">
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
        </div>
        {hasMasterProduct && (
          <aside className="ptree-locator-col" aria-label="3D 組立位置マップ" data-theme={theme}>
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
                selectedId={selectedId}
                hoveredId={hoveredId}
                onSelect={handleSelectFromLocator}
                onHover={setHoveredId}
                theme={theme}
              />
            </Suspense>
          </aside>
        )}
      </div>
    </section>
  );
}
