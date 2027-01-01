import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Box,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import { requestJson } from './request-json';
import { formatFilamentGrams, filamentTooltip } from './presentation';

const ModelViewer = lazy(() => import('./ModelViewer'));

function normalizeHex(raw) {
  const s = String(raw || '').trim();
  const m = /^#?([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/.exec(s);
  return m ? `#${m[1].toUpperCase()}` : null;
}

function formatDims(dims) {
  if (!Array.isArray(dims) || dims.length !== 3) return '';
  return dims
    .map((n) => (Number.isFinite(Number(n)) ? Number(n).toFixed(1).replace(/\.0$/, '') : String(n)))
    .join(' × ') + ' mm';
}

export default function StandaloneModelPane({
  project,
  code,
  masterLabel,
  theme = 'dark',
  filamentOverride = null,
  cadEntry = null,
  wsAppAvailable = false,
  openingCad = false,
  cadFeedback = null,
  onEnsureCadFiles,
  onOpenSolidCraft,
  onBackToAssembly,
}) {
  const [detail, setDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const pid = project?.id || '';
  const curRev = project?.current_revision || '';

  useEffect(() => {
    if (!pid) return;
    if (typeof onEnsureCadFiles === 'function') {
      onEnsureCadFiles(pid);
    }
  }, [pid, onEnsureCadFiles]);

  useEffect(() => {
    if (!pid) {
      setDetail(null);
      return undefined;
    }
    let alive = true;
    setLoadingDetail(true);
    setDetail(null);
    requestJson('/api/projects/' + encodeURIComponent(pid))
      .then((data) => {
        if (alive) setDetail(data);
      })
      .catch(() => {
        if (alive) setDetail(null);
      })
      .finally(() => {
        if (alive) setLoadingDetail(false);
      });
    return () => {
      alive = false;
    };
  }, [pid, curRev]);

  const currentRow = useMemo(() => {
    const rows = Array.isArray(detail?.timeline) ? detail.timeline : [];
    return (
      rows.find((r) => r.revision === (curRev || detail?.current_revision)) ||
      rows.at(-1) ||
      null
    );
  }, [detail, curRev]);

  const revision = currentRow?.revision || curRev || '';
  const modelUrl = currentRow?.model_url || project?.model_url || null;
  const coverUrl = currentRow?.cover_url || project?.cover_url || null;
  const upAxis = currentRow?.up || 'y';
  const dimsText = formatDims(currentRow?.dimensions_mm || project?.dimensions_mm);

  const fil = filamentOverride || project?.filament || null;
  const filHex =
    normalizeHex(fil?.primary_colour) ||
    normalizeHex(fil?.plates?.[0]?.filament_colour) ||
    normalizeHex(fil?.by_material?.[0]?.colour) ||
    null;
  const filType = String(
    fil?.primary_type ||
    fil?.plates?.[0]?.filament_type ||
    fil?.by_material?.[0]?.type ||
    '',
  ).trim().toUpperCase();
  const filText = formatFilamentGrams(fil?.estimated_grams);
  const filTip = filamentTooltip(fil);

  const latestCad = cadEntry?.status === 'ready' && cadEntry.files.length > 0 ? cadEntry.files[0] : null;
  const canOpenCad = Boolean(latestCad && (cadEntry?.appAvailable ?? wsAppAvailable));
  const cadRev = canOpenCad ? (latestCad.revision || '') : '';
  const cadTargetName = canOpenCad ? (latestCad.name || latestCad.relative_path) : '';

  const summaryText =
    String(currentRow?.summary || '').trim() ||
    String(project?.summary || '').trim() ||
    String(detail?.summary || '').trim() ||
    String(masterLabel || '').trim() ||
    '';

  return (
    <section
      className={`smodel-root smodel-theme-${theme === 'light' ? 'light' : 'dark'}`}
      aria-label={`${pid} ${project?.name || ''} 3D モデルプレビュー`}
    >
      <header className="smodel-header">
        <div className="smodel-title-group">
          <span className="smodel-eyebrow">
            <Box size={13} />
            3D MODEL PREVIEW
          </span>
          <h3 title={`${pid} ${project?.name || ''}`}>
            {pid} {project?.name || ''}
          </h3>
        </div>
        <button
          type="button"
          className="smodel-back-btn"
          onClick={onBackToAssembly}
          title="① CrealityHiエンクロージャー＋デスクの全体組立プレビューへ戻す"
        >
          <ArrowLeft size={13} />
          <span>全体組立へ戻す</span>
        </button>
      </header>

      <div className="smodel-viewport">
        {loadingDetail && !modelUrl ? (
          <div className="smodel-loading">
            <Loader2 className="spin" size={20} />
            <span>3D モデルを読み込み中…</span>
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="smodel-loading">
                <Loader2 className="spin" size={20} />
                <span>3D ビューアを読み込み中…</span>
              </div>
            }
          >
            <ModelViewer
              key={modelUrl || `${pid}:${revision}`}
              url={modelUrl}
              cover={coverUrl}
              name={[project?.name || pid, revision].filter(Boolean).join(' ')}
              up={upAxis}
            />
          </Suspense>
        )}

        <div className="smodel-float-badges">
          {revision && <span className="smodel-badge smodel-rev">{revision}</span>}
          {(filHex || filType) && (
            <span className="smodel-badge smodel-fil" title={filTip || undefined}>
              {filHex && (
                <i
                  className="smodel-swatch"
                  style={{ backgroundColor: filHex }}
                  aria-hidden="true"
                />
              )}
              <span>{[filType, filHex].filter(Boolean).join(' ')}</span>
            </span>
          )}
        </div>
      </div>

      <div className="smodel-action-bar">
        <div className="smodel-action-buttons">
          {canOpenCad && (
            <button
              type="button"
              className="ptree-sc-btn smodel-sc-btn"
              disabled={openingCad}
              title={`最新の SolidCraft モデルを開く: ${cadTargetName}${cadRev ? ` (${cadRev})` : ''}`}
              onClick={() => onOpenSolidCraft?.(pid, { pid, latest: true }, cadTargetName)}
            >
              {openingCad ? <Loader2 size={13} className="spin" /> : <ExternalLink size={13} />}
              <span>
                {openingCad
                  ? '起動中…'
                  : `SolidCraft で開く${cadRev ? ` (${cadRev})` : ''}`}
              </span>
            </button>
          )}
          <a className="smodel-detail-link" href={'#/projects/' + pid}>
            <span>詳細を開く</span>
            <ArrowRight size={13} />
          </a>
          {modelUrl && (
            <a className="smodel-dl-link" href={modelUrl} download title="GLB ファイルをダウンロード">
              <Download size={13} />
              <span>GLB</span>
            </a>
          )}
        </div>
        {cadFeedback && (
          <span
            className={`smodel-sc-feedback ptree-feedback-${cadFeedback.type}`}
            role={cadFeedback.type === 'err' ? 'alert' : 'status'}
          >
            {cadFeedback.type === 'ok' ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
            <span>{cadFeedback.text}</span>
          </span>
        )}
      </div>

      <footer className="smodel-hud">
        <div className="smodel-hud-inner">
          <div className="smodel-hud-badges">
            {code && <span className="smodel-hud-code">{code}</span>}
            <span className="smodel-hud-pid">{pid}</span>
            {revision && <span className="smodel-hud-pill">{revision}</span>}
            {dimsText && <span className="smodel-hud-pill">{dimsText}</span>}
            {filText && (
              <span className="smodel-hud-pill" title={filTip || undefined}>
                {filText}{filType ? ` ${filType}` : ''}
              </span>
            )}
          </div>
          <strong className="smodel-hud-title">{project?.name || pid}</strong>
          {summaryText && <p className="smodel-hud-summary">{summaryText}</p>}
        </div>
      </footer>
    </section>
  );
}
