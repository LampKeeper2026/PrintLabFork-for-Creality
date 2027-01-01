import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  X,
  Search,
  BookOpen,
  FileText,
  Image as ImageIcon,
  Table2,
  Compass,
  ExternalLink,
  Download,
  RefreshCw,
  Sparkles,
  FolderOpen,
  AlertCircle,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
  Moon,
  ChevronLeft,
  ChevronRight,
  Info,
  Filter,
  File,
} from 'lucide-react';
import CadViewport from './CadViewport';
import PdfCadViewer from './PdfCadViewer';
import { parseDxf } from './dxfParser';
import { manualsUrl } from './manualsRouting';
import './manuals-drawer.css';

const KIND_META = {
  pdf: { label: 'PDF', icon: FileText, tone: 'pdf' },
  image: { label: '2D図', icon: ImageIcon, tone: 'image' },
  markdown: { label: 'MD', icon: BookOpen, tone: 'md' },
  csv: { label: 'CSV', icon: Table2, tone: 'csv' },
  dxf: { label: 'DXF', icon: Compass, tone: 'dxf' },
};

const EXT_ORDER = ['md', 'pdf', 'dxf', 'png', 'jpg', 'jpeg', 'webp', 'csv'];

const EXT_META = {
  md: { label: 'Markdown (.md)', tone: 'md', icon: BookOpen },
  pdf: { label: 'PDF (.pdf)', tone: 'pdf', icon: FileText },
  dxf: { label: 'DXF 図面 (.dxf)', tone: 'dxf', icon: Compass },
  png: { label: 'PNG 画像 (.png)', tone: 'image', icon: ImageIcon },
  jpg: { label: 'JPEG 画像 (.jpg)', tone: 'image', icon: ImageIcon },
  jpeg: { label: 'JPEG 画像 (.jpeg)', tone: 'image', icon: ImageIcon },
  webp: { label: 'WebP 画像 (.webp)', tone: 'image', icon: ImageIcon },
  csv: { label: 'CSV 表 (.csv)', tone: 'csv', icon: Table2 },
};

function normalizeExt(raw) {
  if (!raw) return 'all';
  const cleaned = String(raw).trim().toLowerCase().replace(/^\./, '');
  return cleaned || 'all';
}

function getItemExt(item) {
  if (item?.ext) {
    const normalized = normalizeExt(item.ext);
    if (normalized !== 'all') return normalized;
  }
  const name = item?.filename || item?.relative_path || '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatUpdated(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('ja-JP', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function ManualsDrawer({
  open = true,
  onClose,
  selectedProjectId = null,
  selectedGroupId = null,
  selectedGroupLabel = null,
  selectedGroupProjectIds = null,
  scopeLoading = false,
  initialCategory = 'all',
  initialExt = 'all',
  initialItemId = null,
  theme = 'dark',
  standalone = false,
  onToggleTheme = null,
}) {
  const isOpen = standalone || open;
  const hasGroupScope = Boolean(!selectedProjectId && selectedGroupId);
  const hasScope = Boolean(selectedProjectId || hasGroupScope);
  const [catalog, setCatalog] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [category, setCategory] = useState(initialCategory === 'related' ? 'all' : (initialCategory || 'all'));
  const [extFilter, setExtFilter] = useState(() => normalizeExt(initialExt));
  const [query, setQuery] = useState('');
  const [onlyRelated, setOnlyRelated] = useState(Boolean(hasScope && initialCategory === 'related'));
  const [selectedId, setSelectedId] = useState(initialItemId || null);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  // Preview pane states
  const [textDoc, setTextDoc] = useState(null);
  const [textLoading, setTextLoading] = useState(false);
  const [textError, setTextError] = useState('');
  const [csvFilter, setCsvFilter] = useState('');
  const [csvRaw, setCsvRaw] = useState(false);
  const [canvasMode, setCanvasMode] = useState('light'); // 'light' | 'dark' | 'blueprint'
  const [dxfCanvasMode, setDxfCanvasMode] = useState('blueprint'); // 'blueprint' | 'light'
  const [dxfTab, setDxfTab] = useState('cad'); // 'cad' | 'meta'
  const [dxfParsed, setDxfParsed] = useState(null);
  const [dxfLoading, setDxfLoading] = useState(false);
  const [dxfError, setDxfError] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);

  const searchRef = useRef(null);
  const cadRef = useRef(null);

  // Sync initial filters when opening or when URL params change
  useEffect(() => {
    if (!isOpen) return;
    if (initialCategory === 'related') {
      setCategory('all');
      setOnlyRelated(hasScope);
    } else {
      setCategory(initialCategory || 'all');
      setOnlyRelated(false);
    }
    setExtFilter(normalizeExt(initialExt));
    if (initialItemId) {
      setSelectedId(initialItemId);
    }
  }, [isOpen, initialCategory, initialExt, initialItemId, hasScope]);

  // Fetch manuals catalog whenever opened or refreshed
  useEffect(() => {
    if (!isOpen) return;
    let alive = true;
    setLoading(true);
    setError('');
    fetch('/api/manuals', { cache: 'no-store' })
      .then((res) => {
        if (!res.ok) throw new Error(`マニュアル一覧の取得に失敗しました (HTTP ${res.status})`);
        return res.json();
      })
      .then((data) => {
        if (!alive) return;
        setCatalog(data);
        setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err.message || '読み込みエラー');
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [isOpen, refreshTick]);

  // Keyboard ESC (cancels active CAD tool/measurement before closing drawer) & body scroll lock
  useEffect(() => {
    if (!isOpen || standalone) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (cadRef.current?.handleEscape?.()) {
          e.preventDefault();
          return;
        }
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [isOpen, standalone, onClose]);

  // Also allow ESC to cancel CAD tool/measurement in standalone mode
  useEffect(() => {
    if (!isOpen || !standalone) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        cadRef.current?.handleEscape?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, standalone]);

  const allItems = catalog?.items || [];
  const categories = catalog?.categories || [];

  const scopeLabel = useMemo(() => {
    if (selectedProjectId) return selectedProjectId.toUpperCase();
    if (hasGroupScope) return selectedGroupLabel || selectedGroupId;
    return null;
  }, [selectedProjectId, hasGroupScope, selectedGroupLabel, selectedGroupId]);

  const scopeProjectSet = useMemo(() => {
    if (selectedProjectId) return new Set([selectedProjectId.toUpperCase()]);
    if (hasGroupScope && Array.isArray(selectedGroupProjectIds)) {
      return new Set(selectedGroupProjectIds.map((pid) => String(pid).toUpperCase()));
    }
    return null;
  }, [selectedProjectId, hasGroupScope, selectedGroupProjectIds]);

  const isItemRelated = useCallback(
    (item) => {
      if (!scopeProjectSet || scopeProjectSet.size === 0) return false;
      return (
        Array.isArray(item.related_projects) &&
        item.related_projects.some((pid) => scopeProjectSet.has(String(pid).toUpperCase()))
      );
    },
    [scopeProjectSet],
  );

  const relatedCount = useMemo(() => {
    if (!hasScope || scopeLoading) return 0;
    return allItems.filter(isItemRelated).length;
  }, [allItems, hasScope, scopeLoading, isItemRelated]);

  const matchesCommonFilters = useCallback(
    (item) => {
      const q = query.trim().toLowerCase();
      if (onlyRelated && hasScope) {
        if (scopeLoading || !isItemRelated(item)) return false;
      }
      if (q) {
        const hay = `${item.title} ${item.subtitle || ''} ${item.filename} ${item.relative_path} ${item.category_label || ''} ${getItemExt(item)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    },
    [onlyRelated, query, hasScope, scopeLoading, isItemRelated],
  );

  // Items matching category + search + related (used for extension facet counts)
  const baseFilteredItems = useMemo(
    () => allItems.filter((item) => (category === 'all' || item.category === category) && matchesCommonFilters(item)),
    [allItems, category, matchesCommonFilters],
  );

  // Category facet counts respecting extension + search + related filters
  const categoryFacet = useMemo(() => {
    const counts = {};
    let total = 0;
    for (const item of allItems) {
      if (!matchesCommonFilters(item)) continue;
      if (extFilter !== 'all' && getItemExt(item) !== extFilter) continue;
      total += 1;
      counts[item.category] = (counts[item.category] || 0) + 1;
    }
    return { total, counts };
  }, [allItems, extFilter, matchesCommonFilters]);

  // All discovered extensions in deterministic order with counts under current category/search/related
  const extensionOptions = useMemo(() => {
    const map = new Map();
    for (const item of allItems) {
      const ext = getItemExt(item);
      if (!ext) continue;
      if (!map.has(ext)) {
        map.set(ext, { ext, kind: item.kind || 'file', count: 0 });
      }
    }
    for (const item of baseFilteredItems) {
      const ext = getItemExt(item);
      if (ext && map.has(ext)) {
        map.get(ext).count += 1;
      }
    }
    return [...map.values()].sort((a, b) => {
      const ia = EXT_ORDER.indexOf(a.ext);
      const ib = EXT_ORDER.indexOf(b.ext);
      if (ia !== -1 || ib !== -1) {
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      }
      return a.ext.localeCompare(b.ext);
    });
  }, [allItems, baseFilteredItems]);

  const hasUnknownExtFilter = extFilter !== 'all' && !extensionOptions.some((o) => o.ext === extFilter);

  const filteredItems = useMemo(() => {
    const matched = extFilter === 'all'
      ? baseFilteredItems
      : baseFilteredItems.filter((item) => getItemExt(item) === extFilter);

    if (!hasScope || scopeLoading) return matched;
    return [...matched].sort((a, b) => {
      const aRel = isItemRelated(a) ? 0 : 1;
      const bRel = isItemRelated(b) ? 0 : 1;
      return aRel - bRel;
    });
  }, [baseFilteredItems, extFilter, hasScope, scopeLoading, isItemRelated]);

  const hasActiveFilters = Boolean(query.trim() || onlyRelated || category !== 'all' || extFilter !== 'all');

  // Auto-select first matching item when needed
  useEffect(() => {
    if (!isOpen || !filteredItems.length) return;
    if (selectedId && filteredItems.some((item) => item.id === selectedId)) return;
    setSelectedId(filteredItems[0].id);
  }, [isOpen, filteredItems, selectedId]);

  const activeItem = useMemo(
    () => filteredItems.find((item) => item.id === selectedId) || allItems.find((item) => item.id === selectedId) || null,
    [filteredItems, allItems, selectedId],
  );

  // Sync standalone tab title & URL query cleanly
  useEffect(() => {
    if (!standalone) return;
    const baseTitle = 'マニュアル・2D図面 | PrintLab';
    document.title = activeItem ? `${activeItem.title} — ${baseTitle}` : baseTitle;
    const nextHash = manualsUrl({
      project: selectedProjectId,
      group: selectedGroupId,
      category: onlyRelated && hasScope ? 'related' : category,
      ext: extFilter,
      item: activeItem?.id,
    });
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextHash);
    }
  }, [standalone, activeItem, selectedProjectId, selectedGroupId, hasScope, category, extFilter, onlyRelated]);

  // Reset CSV & DXF tab when switching documents
  useEffect(() => {
    setCsvFilter('');
    setCsvRaw(false);
    setDxfTab('cad');
  }, [activeItem?.id]);

  // Fetch & parse full vector DXF for interactive CAD preview
  useEffect(() => {
    if (!isOpen || !activeItem || activeItem.kind !== 'dxf') {
      setDxfParsed(null);
      setDxfError('');
      setDxfLoading(false);
      return;
    }
    let alive = true;
    setDxfLoading(true);
    setDxfError('');
    setDxfParsed(null);
    fetch(activeItem.url, { cache: 'no-store' })
      .then((res) => {
        if (!res.ok) throw new Error(`DXF データ取得エラー (HTTP ${res.status})`);
        return res.text();
      })
      .then((raw) => {
        if (!alive) return;
        setDxfParsed(parseDxf(raw));
        setDxfLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setDxfError(err.message || 'DXF 解析エラー');
        setDxfLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [isOpen, activeItem]);

  const activeIndex = useMemo(
    () => (activeItem ? filteredItems.findIndex((item) => item.id === activeItem.id) : -1),
    [filteredItems, activeItem],
  );
  const canPrev = activeIndex > 0;
  const canNext = activeIndex >= 0 && activeIndex < filteredItems.length - 1;
  const goPrev = useCallback(() => {
    if (canPrev) setSelectedId(filteredItems[activeIndex - 1].id);
  }, [activeIndex, canPrev, filteredItems]);
  const goNext = useCallback(() => {
    if (canNext) setSelectedId(filteredItems[activeIndex + 1].id);
  }, [activeIndex, canNext, filteredItems]);

  // PageUp / PageDown sheet switching (deferred to PdfCadViewer when viewing multi-page PDFs)
  useEffect(() => {
    if (!isOpen || activeItem?.kind === 'pdf') return;
    const onKey = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
      if (e.key === 'PageUp' && canPrev) {
        e.preventDefault();
        goPrev();
      } else if (e.key === 'PageDown' && canNext) {
        e.preventDefault();
        goNext();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, activeItem?.kind, canPrev, canNext, goPrev, goNext]);

  // Fetch markdown/csv/dxf JSON payload when needed
  useEffect(() => {
    if (!isOpen || !activeItem) {
      setTextDoc(null);
      setTextError('');
      return;
    }
    if (!['markdown', 'csv', 'dxf'].includes(activeItem.kind) || !activeItem.markdown_url) {
      setTextDoc(null);
      setTextError('');
      setTextLoading(false);
      return;
    }
    let alive = true;
    setTextLoading(true);
    setTextError('');
    fetch(activeItem.markdown_url, { cache: 'no-store' })
      .then((res) => {
        if (!res.ok) throw new Error(`ドキュメント取得エラー (HTTP ${res.status})`);
        return res.json();
      })
      .then((data) => {
        if (!alive) return;
        setTextDoc(data);
        setTextLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setTextError(err.message || '読み込みエラー');
        setTextLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [isOpen, activeItem]);

  if (!isOpen) return null;

  const activeKind = activeItem ? KIND_META[activeItem.kind] || KIND_META.pdf : null;

  const csvRowsFiltered = (() => {
    if (!textDoc?.csv?.rows) return [];
    const q = csvFilter.trim().toLowerCase();
    if (!q) return textDoc.csv.rows;
    return textDoc.csv.rows.filter((row) => row.join(' ').toLowerCase().includes(q));
  })();

  const viewerContent = (
    <section
      className={`manuals-drawer ${standalone ? 'is-standalone' : ''}`}
      role={standalone ? 'main' : 'dialog'}
      aria-modal={standalone ? undefined : 'true'}
      aria-label="マニュアル・2D図面ビューア"
    >
      <header className="manuals-topbar">
        <div className="manuals-topbar-title">
          <button
            type="button"
            className={`manuals-sidebar-toggle ${sidebarOpen ? 'is-open' : ''}`}
            onClick={() => setSidebarOpen((v) => !v)}
            title={sidebarOpen ? '資料一覧サイドバーを隠してプレビューを画面幅100%に広げる' : '資料一覧サイドバーを表示'}
            aria-label={sidebarOpen ? '資料一覧を隠す' : '資料一覧を表示'}
            aria-expanded={sidebarOpen}
          >
            {sidebarOpen ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
            <span>{sidebarOpen ? '一覧を隠す' : '一覧を表示'}</span>
          </button>
          <BookOpen size={19} />
          <div className="manuals-topbar-heading">
            <h2>マニュアル・2D製作図面ビューア</h2>
            <span>
              {catalog
                ? hasActiveFilters
                  ? `${catalog.catalog_total} 件中 ${filteredItems.length} 件を表示`
                  : `${catalog.catalog_total} 件を自動検出`
                : '読み込み中…'}
              {scopeLabel ? ` · 選択中プロジェクト: ${scopeLabel}` : ''}
            </span>
          </div>
        </div>
        <div className="manuals-topbar-actions">
          {standalone && onToggleTheme && (
            <button
              type="button"
              className="manuals-icon-btn"
              onClick={onToggleTheme}
              title={theme === 'light' ? 'ダークテーマに切替' : 'ライトテーマに切替'}
              aria-label="テーマ切替"
            >
              {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
            </button>
          )}
          <button
            type="button"
            className="manuals-icon-btn"
            onClick={() => setRefreshTick((t) => t + 1)}
            title="最新ファイルを再スキャン"
            aria-label="再スキャン"
          >
            <RefreshCw size={16} className={loading ? 'spin' : ''} />
          </button>
          {!standalone && onClose && (
            <button
              type="button"
              className="manuals-icon-btn"
              onClick={onClose}
              title="閉じる (ESC)"
              aria-label="閉じる"
            >
              <X size={19} />
            </button>
          )}
        </div>
      </header>

      <div className={`manuals-body ${sidebarOpen ? '' : 'sidebar-collapsed'}`}>
        {/* Left Navigation Sidebar */}
        {sidebarOpen && (
          <aside className="manuals-sidebar" aria-label="ドキュメント一覧">
            <div className="manuals-controls">
              <label className="manuals-search">
                <Search size={15} />
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="図面・マニュアル・BOMを検索…"
                  aria-label="マニュアルを検索"
                />
                {query && (
                  <button type="button" className="manuals-clear" onClick={() => setQuery('')} aria-label="検索をクリア">
                    <X size={13} />
                  </button>
                )}
              </label>

              <div className="manuals-cat-tabs" role="tablist" aria-label="カテゴリ絞り込み">
                <button
                  type="button"
                  role="tab"
                  aria-selected={category === 'all'}
                  className={category === 'all' ? 'active' : ''}
                  onClick={() => setCategory('all')}
                >
                  すべて
                  <span>{categoryFacet.total}</span>
                </button>
                {categories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    role="tab"
                    aria-selected={category === cat.id}
                    className={category === cat.id ? 'active' : ''}
                    onClick={() => setCategory(cat.id)}
                  >
                    {cat.short_label || cat.label}
                    <span>{categoryFacet.counts[cat.id] ?? 0}</span>
                  </button>
                ))}
              </div>

              {(extensionOptions.length > 0 || hasUnknownExtFilter) && (
                <div className="manuals-ext-filter">
                  <div className="manuals-ext-header">
                    <span>
                      <Filter size={11} aria-hidden="true" />
                      拡張子
                    </span>
                    {extFilter !== 'all' && (
                      <button
                        type="button"
                        className="manuals-ext-clear"
                        onClick={() => setExtFilter('all')}
                      >
                        解除
                      </button>
                    )}
                  </div>
                  <div className="manuals-ext-tabs" role="tablist" aria-label="拡張子絞り込み">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={extFilter === 'all'}
                      className={extFilter === 'all' ? 'active' : ''}
                      onClick={() => setExtFilter('all')}
                    >
                      すべて
                      <span className="manuals-chip-count">{baseFilteredItems.length}</span>
                    </button>
                    {extensionOptions.map((opt) => {
                      const meta = EXT_META[opt.ext] || {
                        label: `.${opt.ext.toUpperCase()}`,
                        tone: KIND_META[opt.kind]?.tone || 'default',
                        icon: KIND_META[opt.kind]?.icon || File,
                      };
                      const Icon = meta.icon;
                      const isActive = extFilter === opt.ext;
                      const isEmpty = opt.count === 0;
                      return (
                        <button
                          key={opt.ext}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          disabled={isEmpty && !isActive}
                          className={`manuals-ext-chip tone-${meta.tone} ${isActive ? 'active' : ''} ${isEmpty ? 'is-empty' : ''}`}
                          title={isEmpty ? `現在の絞り込み条件に該当する .${opt.ext} ファイルはありません` : `${meta.label} のみ表示`}
                          onClick={() => setExtFilter((prev) => (prev === opt.ext ? 'all' : opt.ext))}
                        >
                          <Icon size={11} aria-hidden="true" />
                          <span className="manuals-ext-code">.{opt.ext}</span>
                          <span className="manuals-chip-count">{opt.count}</span>
                        </button>
                      );
                    })}
                    {hasUnknownExtFilter && (
                      <button
                        type="button"
                        role="tab"
                        aria-selected="true"
                        className="manuals-ext-chip tone-default active is-empty"
                        title={`該当する .${extFilter} ファイルはありません（クリックで解除）`}
                        onClick={() => setExtFilter('all')}
                      >
                        <File size={11} aria-hidden="true" />
                        <span className="manuals-ext-code">.{extFilter}</span>
                        <span className="manuals-chip-count">0</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {scopeLabel && relatedCount > 0 && (
                <button
                  type="button"
                  className={`manuals-related-toggle ${onlyRelated ? 'active' : ''}`}
                  onClick={() => setOnlyRelated((v) => !v)}
                >
                  <Sparkles size={14} />
                  <span>{scopeLabel} 関連のみ表示</span>
                  <strong>{relatedCount}</strong>
                </button>
              )}
            </div>

            <div className="manuals-list">
              {error ? (
                <div className="manuals-empty-list">
                  <AlertCircle size={22} />
                  <p>{error}</p>
                </div>
              ) : (loading && !catalog) || (onlyRelated && hasScope && scopeLoading) ? (
                <div className="manuals-empty-list">
                  <RefreshCw size={20} className="spin" />
                  <p>ワークスペースをスキャン中…</p>
                </div>
              ) : filteredItems.length === 0 ? (
                <div className="manuals-empty-list">
                  <FolderOpen size={24} />
                  <p>
                    {extFilter !== 'all'
                      ? `現在の条件に一致する .${extFilter} ファイルが見つかりません`
                      : '該当する資料が見つかりません'}
                  </p>
                  {hasActiveFilters && (
                    <div className="manuals-empty-actions">
                      {extFilter !== 'all' && (category !== 'all' || onlyRelated || query.trim()) && (
                        <button
                          type="button"
                          className="manuals-reset-btn"
                          onClick={() => setExtFilter('all')}
                        >
                          .{extFilter} の絞り込みを解除
                        </button>
                      )}
                      <button
                        type="button"
                        className="manuals-reset-btn"
                        onClick={() => {
                          setQuery('');
                          setCategory('all');
                          setExtFilter('all');
                          setOnlyRelated(false);
                        }}
                      >
                        絞り込みをリセット
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                filteredItems.map((item) => {
                  const km = KIND_META[item.kind] || KIND_META.pdf;
                  const Icon = km.icon;
                  const isRelated = isItemRelated(item);
                  const isSelected = activeItem?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`manuals-item ${isSelected ? 'selected' : ''} ${isRelated ? 'related' : ''}`}
                      onClick={() => setSelectedId(item.id)}
                    >
                      <div className="manuals-item-head">
                        <span className={`manuals-pill pill-${km.tone}`}>
                          <Icon size={11} />
                          {km.label}
                        </span>
                        {isRelated && (
                          <span className="manuals-rel-badge">
                            <Sparkles size={10} />
                            選択中プロジェクト関連
                          </span>
                        )}
                      </div>
                      <strong className="manuals-item-title">{item.title}</strong>
                      <span className="manuals-item-sub" title={item.relative_path}>
                        {item.subtitle || item.filename}
                      </span>
                      <div className="manuals-item-meta">
                        <span>{item.category_label}</span>
                        <span>{formatSize(item.size)}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>
        )}

        {/* Right Preview Pane */}
        <div className="manuals-preview">
          {!activeItem ? (
            <div className="manuals-preview-empty">
              <BookOpen size={40} strokeWidth={1.3} />
              <h3>資料を選択してください</h3>
              <p>左の一覧から PDF マニュアル、2D 製作図面、BOM、仕様書をすぐにプレビューできます。</p>
            </div>
          ) : (
            <>
              <div className="manuals-preview-bar">
                <div className="manuals-preview-info">
                  <div className="manuals-preview-title-row">
                    {activeKind && (
                      <span className={`manuals-pill pill-${activeKind.tone}`}>{activeKind.label}</span>
                    )}
                    <h3 title={activeItem.title}>{activeItem.title}</h3>
                  </div>
                  <div className="manuals-preview-meta">
                    <span title={activeItem.relative_path}>{activeItem.filename}</span>
                    <span>·</span>
                    <span>{formatSize(activeItem.size)}</span>
                    <span>·</span>
                    <span>更新: {formatUpdated(activeItem.updated_at)}</span>
                  </div>
                </div>
                <div className="manuals-preview-actions">
                  {filteredItems.length > 1 && (
                    <div className="manuals-nav-group" role="group" aria-label="資料の前後移動">
                      <button
                        type="button"
                        onClick={goPrev}
                        disabled={!canPrev}
                        title="前の資料・シート (PageUp)"
                        aria-label="前の資料"
                      >
                        <ChevronLeft size={15} />
                      </button>
                      <span className="manuals-nav-pos">
                        {activeIndex >= 0 ? `${activeIndex + 1}/${filteredItems.length}` : '—'}
                      </span>
                      <button
                        type="button"
                        onClick={goNext}
                        disabled={!canNext}
                        title="次の資料・シート (PageDown)"
                        aria-label="次の資料"
                      >
                        <ChevronRight size={15} />
                      </button>
                    </div>
                  )}
                  {activeItem.kind === 'dxf' && (
                    <div className="manuals-zoom-group" role="tablist" aria-label="DXF表示切替">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={dxfTab === 'cad'}
                        className={dxfTab === 'cad' ? 'active' : ''}
                        onClick={() => setDxfTab('cad')}
                      >
                        <Compass size={13} />
                        <span>CADビュー</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={dxfTab === 'meta'}
                        className={dxfTab === 'meta' ? 'active' : ''}
                        onClick={() => setDxfTab('meta')}
                      >
                        <Info size={13} />
                        <span>仕様・ヘッダ</span>
                      </button>
                    </div>
                  )}
                  {activeItem.kind !== 'dxf' && (
                    <a
                      className="manuals-action-btn"
                      href={activeItem.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <ExternalLink size={14} />
                      <span>別タブで単体表示</span>
                    </a>
                  )}
                  <a
                    className="manuals-action-btn primary"
                    href={activeItem.download_url}
                    download={activeItem.filename}
                  >
                    <Download size={14} />
                    <span>ダウンロード</span>
                  </a>
                </div>
              </div>

              <div className="manuals-preview-stage">
                {activeItem.kind === 'pdf' && (
                  <PdfCadViewer
                    ref={cadRef}
                    key={`${activeItem.id}-${activeItem.updated_at}`}
                    itemId={activeItem.id}
                    url={activeItem.url}
                    title={activeItem.title}
                    canvasMode={canvasMode}
                    onCanvasModeChange={setCanvasMode}
                  />
                )}

                {activeItem.kind === 'image' && (
                  <CadViewport
                    ref={cadRef}
                    itemId={activeItem.id}
                    mode="image"
                    imageUrl={activeItem.url}
                    imageAlt={activeItem.title}
                    canvasMode={canvasMode}
                    onCanvasModeChange={setCanvasMode}
                  />
                )}

                {activeItem.kind === 'markdown' && (
                  <div className="manuals-doc-scroll">
                    {textLoading ? (
                      <div className="manuals-preview-empty">
                        <RefreshCw size={22} className="spin" />
                        <p>Markdown を読み込み中…</p>
                      </div>
                    ) : textError ? (
                      <div className="manuals-preview-empty">
                        <AlertCircle size={24} />
                        <p>{textError}</p>
                      </div>
                    ) : (
                      <article className="markdown manuals-markdown">
                        <ReactMarkdown>{textDoc?.content || ''}</ReactMarkdown>
                      </article>
                    )}
                  </div>
                )}

                {activeItem.kind === 'csv' && (
                  <div className="manuals-doc-scroll">
                    {textLoading ? (
                      <div className="manuals-preview-empty">
                        <RefreshCw size={22} className="spin" />
                        <p>BOM データを読み込み中…</p>
                      </div>
                    ) : textError ? (
                      <div className="manuals-preview-empty">
                        <AlertCircle size={24} />
                        <p>{textError}</p>
                      </div>
                    ) : (
                      <div className="manuals-csv-wrap">
                        <div className="manuals-csv-toolbar">
                          <label className="manuals-search compact">
                            <Search size={14} />
                            <input
                              type="search"
                              value={csvFilter}
                              onChange={(e) => setCsvFilter(e.target.value)}
                              placeholder="部品名・型番・仕様で絞り込み…"
                            />
                          </label>
                          <span className="manuals-csv-count">
                            {csvRowsFiltered.length} / {textDoc?.csv?.row_count ?? 0} 行
                          </span>
                          <button
                            type="button"
                            className="manuals-action-btn"
                            onClick={() => setCsvRaw((v) => !v)}
                          >
                            {csvRaw ? 'テーブル表示' : 'CSV 原文'}
                          </button>
                        </div>
                        {csvRaw ? (
                          <pre className="source-text">{textDoc?.content || ''}</pre>
                        ) : (
                          <div className="manuals-table-scroll">
                            <table className="manuals-csv-table">
                              <thead>
                                <tr>
                                  {(textDoc?.csv?.headers || []).map((h, i) => (
                                    <th key={i}>{h}</th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {csvRowsFiltered.map((row, rIdx) => (
                                  <tr key={rIdx}>
                                    {row.map((cell, cIdx) => (
                                      <td key={cIdx}>{cell}</td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {activeItem.kind === 'dxf' && dxfTab === 'cad' && (
                  dxfLoading ? (
                    <div className="manuals-preview-empty">
                      <RefreshCw size={22} className="spin" />
                      <p>DXF ベクター図形を読み込み中…</p>
                    </div>
                  ) : dxfError ? (
                    <div className="manuals-preview-empty">
                      <AlertCircle size={24} />
                      <p>{dxfError}</p>
                    </div>
                  ) : (
                    <CadViewport
                      ref={cadRef}
                      itemId={activeItem.id}
                      mode="dxf"
                      dxfData={dxfParsed}
                      canvasMode={dxfCanvasMode}
                      onCanvasModeChange={setDxfCanvasMode}
                    />
                  )
                )}

                {activeItem.kind === 'dxf' && dxfTab === 'meta' && (
                  <div className="manuals-doc-scroll">
                    {textLoading ? (
                      <div className="manuals-preview-empty">
                        <RefreshCw size={22} className="spin" />
                        <p>DXF メタデータを解析中…</p>
                      </div>
                    ) : textError ? (
                      <div className="manuals-preview-empty">
                        <AlertCircle size={24} />
                        <p>{textError}</p>
                      </div>
                    ) : (
                      <div className="manuals-dxf-card">
                        <div className="manuals-dxf-hero">
                          <Compass size={32} />
                          <div>
                            <h4>1:1 CAD 加工データ (DXF)</h4>
                            <p>{activeItem.subtitle || activeItem.filename}</p>
                          </div>
                          <a
                            className="manuals-action-btn primary"
                            href={activeItem.download_url}
                            download={activeItem.filename}
                          >
                            <Download size={15} />
                            <span>DXF をダウンロード</span>
                          </a>
                        </div>

                        <div className="manuals-dxf-metrics">
                          <div>
                            <span>外形寸法 (W × H)</span>
                            <strong>
                              {textDoc?.dxf?.bbox
                                ? `${textDoc.dxf.bbox.width_mm} × ${textDoc.dxf.bbox.height_mm} mm`
                                : '—'}
                            </strong>
                          </div>
                          <div>
                            <span>エンティティ数</span>
                            <strong>{textDoc?.dxf?.entity_total ?? 0}</strong>
                          </div>
                          <div>
                            <span>レイヤー数</span>
                            <strong>{textDoc?.dxf?.layers?.length ?? 0}</strong>
                          </div>
                          <div>
                            <span>ファイルサイズ</span>
                            <strong>{formatSize(activeItem.size)}</strong>
                          </div>
                        </div>

                        {textDoc?.dxf?.entity_counts && Object.keys(textDoc.dxf.entity_counts).length > 0 && (
                          <div className="manuals-dxf-section">
                            <h5>
                              <Layers size={14} /> エンティティ内訳
                            </h5>
                            <div className="manuals-dxf-tags">
                              {Object.entries(textDoc.dxf.entity_counts).map(([k, v]) => (
                                <span key={k}>
                                  {k}: <strong>{v}</strong>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {textDoc?.dxf?.layers?.length > 0 && (
                          <div className="manuals-dxf-section">
                            <h5>レイヤー一覧</h5>
                            <div className="manuals-dxf-tags">
                              {textDoc.dxf.layers.map((layer) => (
                                <span key={layer}>{layer}</span>
                              ))}
                            </div>
                          </div>
                        )}

                        <details className="manuals-dxf-raw">
                          <summary>DXF ヘッダ・先頭プレビュー（先頭 120 行）</summary>
                          <pre className="source-text">{textDoc?.content || ''}</pre>
                        </details>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );

  if (standalone) {
    return (
      <div className="manuals-standalone-shell" data-theme={theme}>
        {viewerContent}
      </div>
    );
  }

  return (
    <div
      className="manuals-backdrop"
      data-theme={theme}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      {viewerContent}
    </div>
  );
}
