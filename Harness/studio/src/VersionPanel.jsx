import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  GitBranch,
  GitCommitHorizontal,
  CloudUpload,
  CloudDownload,
  RefreshCw,
  Tag,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  FileDiff,
  Clock3,
  X,
  FolderGit2,
  ShieldCheck,
  Layers,
} from 'lucide-react';
import { requestJson } from './request-json';
import './version-panel.css';

async function postVersioning(path, body = {}) {
  const session = await requestJson('/api/prepared/session');
  return requestJson(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-PrintLab-CSRF': session.csrf_token,
    },
    body: JSON.stringify(body),
  });
}

function formatCommitTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(+d)) return iso;
  try {
    return d.toLocaleString('ja-JP', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function statusBadgeLabel(file) {
  if (file.untracked) return { code: 'NEW', cls: 'vp-badge-new', label: '新規' };
  const s = (file.status || 'M').trim();
  if (s.includes('D')) return { code: 'DEL', cls: 'vp-badge-del', label: '削除' };
  if (s.includes('A')) return { code: 'ADD', cls: 'vp-badge-new', label: '追加' };
  if (s.includes('R')) return { code: 'REN', cls: 'vp-badge-mod', label: '改名' };
  return { code: 'MOD', cls: 'vp-badge-mod', label: '変更' };
}

/**
 * Standalone Git / GitHub Project Version Control drawer for PrintLab Studio.
 *
 * Props:
 * - open: boolean
 * - onClose: () => void
 * - selectedProjectId?: string | null (e.g. "P001")
 * - theme?: "light" | "dark"
 */
export default function VersionPanel({ open, onClose, selectedProjectId = null, theme }) {
  const [scope, setScope] = useState(selectedProjectId || 'all');
  const [status, setStatus] = useState(null);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [message, setMessage] = useState('');
  const [tag, setTag] = useState('');
  const [notice, setNotice] = useState(null); // { tone: 'ok' | 'error', text: string }

  // Keep scope aligned when panel opens on a project page
  useEffect(() => {
    if (open) {
      setScope(selectedProjectId || 'all');
      setNotice(null);
    }
  }, [open, selectedProjectId]);

  const activeProjectId = scope !== 'all' ? scope : null;

  const loadData = useCallback(async (projId) => {
    setLoading(true);
    try {
      const qs = projId ? `?project_id=${encodeURIComponent(projId)}` : '';
      const [st, hist] = await Promise.all([
        requestJson('/api/versioning/status'),
        requestJson(`/api/versioning/history${qs ? `${qs}&limit=30` : '?limit=30'}`),
      ]);
      setStatus(st);
      setHistory(Array.isArray(hist?.commits) ? hist.commits : []);
    } catch (err) {
      setNotice({ tone: 'error', text: err?.message || 'Git 状態の取得に失敗しました。' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    loadData(activeProjectId);
  }, [open, activeProjectId, loadData]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const projects = status?.projects || [];
  const activeProjectMeta = useMemo(
    () => (activeProjectId ? status?.by_project?.[activeProjectId] || null : null),
    [status, activeProjectId]
  );

  const visibleFiles = useMemo(() => {
    const all = status?.changed_files || [];
    if (!activeProjectId) return all;
    return all.filter((f) => f.project_id === activeProjectId);
  }, [status, activeProjectId]);

  const visibleTags = useMemo(() => {
    const all = status?.tags || [];
    if (!activeProjectId) return all.slice(0, 12);
    return all.filter((t) => t.project_id === activeProjectId).slice(0, 12);
  }, [status, activeProjectId]);

  const suggestedTag = useMemo(() => {
    if (!activeProjectId || !activeProjectMeta?.current_revision) return '';
    return `${activeProjectId}/${activeProjectMeta.current_revision}`;
  }, [activeProjectId, activeProjectMeta]);

  const handleCommit = async (e) => {
    e?.preventDefault();
    if (busyAction) return;
    setBusyAction('commit');
    setNotice(null);
    try {
      const payload = {
        project_id: activeProjectId,
        message: message.trim(),
        tag: tag.trim() || null,
      };
      const res = await postVersioning('/api/versioning/commit', payload);
      setMessage('');
      setTag('');
      setNotice({
        tone: 'ok',
        text: `コミット完了: ${res.short_hash} — ${res.message}${res.tag ? ` (タグ: ${res.tag})` : ''}`,
      });
      await loadData(activeProjectId);
    } catch (err) {
      setNotice({ tone: 'error', text: err?.message || 'コミットに失敗しました。' });
    } finally {
      setBusyAction('');
    }
  };

  const handlePush = async () => {
    if (busyAction) return;
    setBusyAction('push');
    setNotice(null);
    try {
      const res = await postVersioning('/api/versioning/push', {
        remote: 'origin',
        include_tags: true,
      });
      setNotice({
        tone: 'ok',
        text: `GitHub へ Push 完了 (${res.repo_slug || res.remote} / ${res.branch})`,
      });
      await loadData(activeProjectId);
    } catch (err) {
      setNotice({ tone: 'error', text: err?.message || 'Push に失敗しました。' });
    } finally {
      setBusyAction('');
    }
  };

  const handlePull = async () => {
    if (busyAction) return;
    setBusyAction('pull');
    setNotice(null);
    try {
      const res = await postVersioning('/api/versioning/pull', { remote: 'origin' });
      setNotice({
        tone: 'ok',
        text: res.already_up_to_date
          ? 'リモートと同期済みです (最新状態)'
          : `GitHub から Pull 完了 (${res.head?.short_hash || res.branch})`,
      });
      await loadData(activeProjectId);
    } catch (err) {
      setNotice({ tone: 'error', text: err?.message || 'Pull に失敗しました。' });
    } finally {
      setBusyAction('');
    }
  };

  if (!open) return null;

  const remote = status?.remote || {};
  const isClean = visibleFiles.length === 0;
  const totalDirty = status?.dirty_count || 0;
  const ahead = status?.ahead || 0;
  const behind = status?.behind || 0;

  return (
    <div
      className="vp-backdrop"
      data-theme={theme || undefined}
      role="dialog"
      aria-modal="true"
      aria-label="Git / GitHub プロジェクトバージョン管理"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <aside className="vp-drawer">
        {/* Header */}
        <header className="vp-header">
          <div className="vp-header-title">
            <div className="vp-icon-badge">
              <FolderGit2 size={18} />
            </div>
            <div>
              <h2>Git / GitHub バージョン管理</h2>
              <div className="vp-meta-row">
                <span className="vp-pill vp-pill-branch">
                  <GitBranch size={12} />
                  {status?.branch || 'main'}
                </span>
                <span className="vp-pill vp-pill-scope">
                  <ShieldCheck size={12} />
                  {status?.repo_scope === 'projects' ? 'Project 専用リポジトリ' : 'Workspace リポジトリ'}
                </span>
                {ahead > 0 && <span className="vp-pill vp-pill-ahead">↑ {ahead} 未Push</span>}
                {behind > 0 && <span className="vp-pill vp-pill-behind">↓ {behind} 未取得</span>}
              </div>
            </div>
          </div>
          <div className="vp-header-actions">
            <button
              type="button"
              className="vp-icon-btn"
              onClick={() => loadData(activeProjectId)}
              disabled={loading || !!busyAction}
              title="状態を更新"
              aria-label="状態を更新"
            >
              <RefreshCw size={16} className={loading ? 'vp-spin' : ''} />
            </button>
            <button
              type="button"
              className="vp-icon-btn"
              onClick={onClose}
              title="閉じる"
              aria-label="閉じる"
            >
              <X size={18} />
            </button>
          </div>
        </header>

        {/* Remote + Sync toolbar */}
        <div className="vp-remote-bar">
          <div className="vp-remote-info">
            {remote.configured ? (
              remote.web_url ? (
                <a
                  className="vp-remote-link"
                  href={remote.web_url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <span className="vp-dot-online" />
                  <strong>{remote.repo_slug || remote.web_url}</strong>
                  <ExternalLink size={13} />
                </a>
              ) : (
                <span className="vp-remote-link">
                  <span className="vp-dot-online" />
                  <strong>{remote.fetch_url}</strong>
                </span>
              )
            ) : (
              <span className="vp-remote-missing">GitHub リモート未設定</span>
            )}
          </div>
          <div className="vp-sync-actions">
            <button
              type="button"
              className="vp-btn vp-btn-secondary"
              onClick={handlePull}
              disabled={!remote.configured || !!busyAction}
            >
              <CloudDownload size={15} />
              {busyAction === 'pull' ? '同期中...' : 'Pull (同期)'}
            </button>
            <button
              type="button"
              className="vp-btn vp-btn-primary"
              onClick={handlePush}
              disabled={!remote.configured || remote.push_blocked_upstream || !!busyAction}
            >
              <CloudUpload size={15} />
              {busyAction === 'push'
                ? 'Push 中...'
                : ahead > 0
                  ? `GitHub へ Push (${ahead})`
                  : 'GitHub へ Push'}
            </button>
          </div>
        </div>

        {/* Scope selector */}
        <div className="vp-scope-bar">
          <div className="vp-scope-label">
            <Layers size={14} />
            <span>対象スコープ</span>
          </div>
          <div className="vp-scope-controls">
            <button
              type="button"
              className={`vp-chip ${scope === 'all' ? 'active' : ''}`}
              onClick={() => setScope('all')}
            >
              全プロジェクト ({totalDirty} 変更)
            </button>
            {selectedProjectId && (
              <button
                type="button"
                className={`vp-chip ${scope === selectedProjectId ? 'active' : ''}`}
                onClick={() => setScope(selectedProjectId)}
              >
                選択中: {selectedProjectId}
                {status?.by_project?.[selectedProjectId]?.changed_count
                  ? ` (${status.by_project[selectedProjectId].changed_count})`
                  : ''}
              </button>
            )}
            <select
              className="vp-project-select"
              aria-label="プロジェクトで絞り込み"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
            >
              <option value="all">すべて (Project/)</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id} · {p.name}
                  {p.changed_count ? ` [${p.changed_count}変更]` : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Feedback notice */}
        {notice && (
          <div className={`vp-notice ${notice.tone === 'error' ? 'vp-notice-error' : 'vp-notice-ok'}`} role="status">
            {notice.tone === 'error' ? <AlertCircle size={16} /> : <CheckCircle2 size={16} />}
            <span>{notice.text}</span>
          </div>
        )}

        {/* Scrollable body */}
        <div className="vp-body">
          {/* Dirty files + Commit form */}
          <section className="vp-card">
            <div className="vp-card-head">
              <h3>
                <FileDiff size={15} />
                変更ファイル
              </h3>
              <span className={`vp-status-pill ${isClean ? 'clean' : 'dirty'}`}>
                {isClean ? 'クリーン (変更なし)' : `${visibleFiles.length} 件の変更`}
              </span>
            </div>

            {visibleFiles.length > 0 ? (
              <ul className="vp-file-list">
                {visibleFiles.slice(0, 60).map((f) => {
                  const badge = statusBadgeLabel(f);
                  return (
                    <li key={`${f.status}:${f.path}`} className="vp-file-row">
                      <span className={`vp-file-badge ${badge.cls}`}>{badge.code}</span>
                      <span className="vp-file-path" title={f.path}>
                        {f.path}
                      </span>
                      {f.project_id && <span className="vp-file-proj">{f.project_id}</span>}
                    </li>
                  );
                })}
                {visibleFiles.length > 60 && (
                  <li className="vp-file-more">他 {visibleFiles.length - 60} ファイル...</li>
                )}
              </ul>
            ) : (
              <p className="vp-empty-inline">
                未コミットの変更はありません。CAD (.sc) やレビュー・3MF プレートを更新するとここに表示されます。
              </p>
            )}

            <form className="vp-commit-form" onSubmit={handleCommit}>
              <label className="vp-field">
                <span>コミットメモ</span>
                <input
                  type="text"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder={
                    activeProjectId
                      ? `例: ${activeProjectMeta?.current_revision || 'v001'} クリアランス調整・3MF プレート更新`
                      : '例: Creality Hi エンクロージャー設計スナップショット'
                  }
                  disabled={!!busyAction}
                />
              </label>

              <div className="vp-tag-row">
                <label className="vp-field vp-field-tag">
                  <span>
                    <Tag size={12} /> オプションタグ
                  </span>
                  <input
                    type="text"
                    value={tag}
                    onChange={(e) => setTag(e.target.value)}
                    placeholder={suggestedTag || '例: P001/v002'}
                    disabled={!!busyAction}
                  />
                </label>
                {suggestedTag && !tag && (
                  <button
                    type="button"
                    className="vp-suggest-tag"
                    onClick={() => setTag(suggestedTag)}
                    disabled={!!busyAction}
                  >
                    + {suggestedTag}
                  </button>
                )}
              </div>

              <div className="vp-commit-actions">
                <button
                  type="submit"
                  className="vp-btn vp-btn-primary vp-btn-full"
                  disabled={isClean || !!busyAction}
                >
                  <GitCommitHorizontal size={16} />
                  {busyAction === 'commit'
                    ? 'コミット中...'
                    : activeProjectId
                      ? `${activeProjectId} をコミット (${visibleFiles.length}件)`
                      : `プロジェクトをコミット (${visibleFiles.length}件)`}
                </button>
              </div>
            </form>
          </section>

          {/* Tags strip */}
          {visibleTags.length > 0 && (
            <section className="vp-card">
              <div className="vp-card-head">
                <h3>
                  <Tag size={15} />
                  リビジョンタグ
                </h3>
                <span className="vp-muted-count">{visibleTags.length} 件</span>
              </div>
              <div className="vp-tag-list">
                {visibleTags.map((tg) => (
                  <span key={tg.name} className="vp-tag-chip" title={tg.message || tg.name}>
                    <Tag size={11} />
                    <strong>{tg.name}</strong>
                    <small>{tg.hash}</small>
                  </span>
                ))}
              </div>
            </section>
          )}

          {/* Commit history timeline */}
          <section className="vp-card">
            <div className="vp-card-head">
              <h3>
                <Clock3 size={15} />
                コミット履歴 {activeProjectId ? `(${activeProjectId})` : '(全体)'}
              </h3>
              <span className="vp-muted-count">{history.length} 件</span>
            </div>

            {history.length === 0 ? (
              <p className="vp-empty-inline">まだコミット履歴がありません。</p>
            ) : (
              <ol className="vp-timeline">
                {history.map((c) => (
                  <li key={c.hash} className="vp-commit-item">
                    <div className="vp-commit-dot" />
                    <div className="vp-commit-content">
                      <div className="vp-commit-top">
                        <code className="vp-hash">{c.short_hash}</code>
                        <span className="vp-commit-date">{formatCommitTime(c.date)}</span>
                      </div>
                      <p className="vp-commit-subject">{c.subject}</p>
                      <div className="vp-commit-meta">
                        <span>{c.author}</span>
                        {c.tags?.map((tg) => (
                          <span key={tg} className="vp-mini-tag">
                            <Tag size={10} />
                            {tg}
                          </span>
                        ))}
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}
