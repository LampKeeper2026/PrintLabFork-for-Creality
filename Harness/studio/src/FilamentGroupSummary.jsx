import React, { useMemo } from 'react';
import { Box, CheckCircle2, GitBranch, Layers, Weight, Wrench } from 'lucide-react';
import { formatFilamentGrams } from './presentation';
import './filament-summary.css';

export const MASTER_ID = 'master-creality-hi';
export const BATH_PLUG_MASTER_ID = 'master-bath-plug';
export const OTHER_ID = 'master-other';

export const SUB_ASSEMBLIES = [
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

export function buildHierarchy(projects) {
  const sorted = [...projects].sort(compareProjectsNatural);
  const buckets = new Map(SUB_ASSEMBLIES.map((s) => [s.id, []]));
  const bathPlugItems = [];
  const others = [];

  for (const p of sorted) {
    const matched = SUB_ASSEMBLIES.find((s) => s.match(p));
    if (matched) {
      buckets.get(matched.id).push(p);
    } else if (/^bathplug/i.test(String(p?.name || '')) || /^bathplug/i.test(String(p?.slug || ''))) {
      bathPlugItems.push(p);
    } else {
      others.push(p);
    }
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

  if (bathPlugItems.length > 0) {
    masters.push({
      id: BATH_PLUG_MASTER_ID,
      label: '② 風呂の栓のブラケット',
      subtitle: 'BathPlug C-Hook Ring Adapter',
      accent: 'bathplug',
      groups: [
        {
          id: 'sub-bath-plug',
          code: '2',
          label: '風呂の栓のブラケット',
          enHint: 'Bath Plug Bracket',
          accent: 'bathplug',
          icon: Box,
          items: bathPlugItems.map((project, idx) => ({
            code: `2-${idx + 1}`,
            project,
          })),
        },
      ],
      totalParts: bathPlugItems.length,
    });
  }

  if (others.length > 0) {
    const otherNum = bathPlugItems.length > 0 ? 3 : 2;
    const otherBadge = bathPlugItems.length > 0 ? '③' : '②';
    masters.push({
      id: OTHER_ID,
      label: `${otherBadge} その他のプロジェクト`,
      subtitle: 'Other Projects',
      accent: 'other',
      groups: [
        {
          id: 'sub-other',
          code: String(otherNum),
          label: 'その他',
          enHint: 'General',
          accent: 'other',
          icon: GitBranch,
          items: others.map((project, idx) => ({
            code: `${otherNum}-${idx + 1}`,
            project,
          })),
        },
      ],
      totalParts: others.length,
    });
  }

  return masters;
}

export function sumFilament(projectList) {
  let required = 0;
  let optional = 0;
  let anyData = false;
  let hasOptional = false;
  let hasMultiplier = false;
  let hasSupport = false;
  const byMat = new Map();
  for (const p of projectList) {
    const f = p?.filament;
    if (!f || f.estimated_grams == null) continue;
    anyData = true;
    required += Number(f.estimated_grams) || 0;
    if (f.has_optional) {
      hasOptional = true;
      optional += Number(f.optional_grams) || 0;
    }
    if (f.has_multiplier) hasMultiplier = true;
    if (f.has_support) hasSupport = true;
    for (const m of f.by_material || []) {
      const key = String(m.type || 'OTHER').toUpperCase();
      const prev = byMat.get(key) || { type: key, grams: 0, optional_grams: 0, colour: m.colour || null };
      prev.grams += Number(m.grams) || 0;
      prev.optional_grams += Number(m.optional_grams) || 0;
      if (!prev.colour && m.colour) prev.colour = m.colour;
      byMat.set(key, prev);
    }
  }
  return {
    anyData,
    required,
    optional,
    totalWithOptional: required + optional,
    hasOptional,
    hasMultiplier,
    hasSupport,
    materials: [...byMat.values()].sort((a, b) => (b.grams + b.optional_grams) - (a.grams + a.optional_grams)),
  };
}

export function formatGroupFilamentTooltip(title, stats) {
  if (!stats?.anyData) return '';
  const lines = [`${title} — 推定フィラメント使用量（3MF形状・設定ベース）`];
  for (const m of stats.materials) {
    const req = formatFilamentGrams(m.grams) || '0 g';
    const opt = m.optional_grams > 0 ? ` (+任意 ${formatFilamentGrams(m.optional_grams)})` : '';
    lines.push(`・${m.type}: ${req}${opt}`);
  }
  lines.push(`必須合計: ${formatFilamentGrams(stats.required, { preferKg: true })}`);
  if (stats.hasOptional && stats.optional > 0) {
    lines.push(`任意盤含む: ${formatFilamentGrams(stats.totalWithOptional, { preferKg: true })} (+${formatFilamentGrams(stats.optional)})`);
  }
  if (stats.hasSupport) {
    lines.push('※サポート材・パージ量は別途');
  } else {
    lines.push('※パージ量は別途（実測・スライサー結果優先）');
  }
  return lines.join('\n');
}

export default function FilamentGroupSummary({
  projects = [],
  isPrinted,
  onFocusGroup,
}) {
  const summary = useMemo(() => {
    const checkPrinted = (pid) => (typeof isPrinted === 'function' ? isPrinted('project', pid) : false);
    const masters = buildHierarchy(projects);
    const groups = [];
    const allProjects = [];
    for (const m of masters) {
      for (const g of m.groups) {
        const list = g.items.map((it) => it.project);
        allProjects.push(...list);
        const total = sumFilament(list);
        const printedList = list.filter((p) => checkPrinted(p.id));
        const unprintedList = list.filter((p) => !checkPrinted(p.id));
        const done = sumFilament(printedList);
        const rem = sumFilament(unprintedList);
        const pct = total.required > 0 ? Math.min(100, Math.round((done.required / total.required) * 100)) : 0;
        groups.push({
          id: g.id,
          masterId: m.id,
          label: g.label,
          enHint: g.enHint,
          accent: g.accent,
          icon: g.icon,
          count: list.length,
          printedCount: printedList.length,
          total,
          done,
          rem,
          pct,
        });
      }
    }
    const grandTotal = sumFilament(allProjects);
    const grandDone = sumFilament(allProjects.filter((p) => checkPrinted(p.id)));
    const grandRem = sumFilament(allProjects.filter((p) => !checkPrinted(p.id)));
    const grandPrintedCount = allProjects.filter((p) => checkPrinted(p.id)).length;
    const grandPct = grandTotal.required > 0 ? Math.min(100, Math.round((grandDone.required / grandTotal.required) * 100)) : 0;
    return {
      groups,
      count: allProjects.length,
      grandPrintedCount,
      grandTotal,
      grandDone,
      grandRem,
      grandPct,
    };
  }, [projects, isPrinted]);

  if (!summary.groups.length || !summary.grandTotal.anyData) return null;

  return (
    <section className="filsum-panel" aria-label="グループ別フィラメント使用合計">
      <div className="filsum-head">
        <div className="filsum-title-wrap">
          <span className="filsum-icon" aria-hidden="true">
            <Weight size={15} />
          </span>
          <div className="filsum-title-text">
            <strong>グループ別フィラメント使用合計</strong>
            <small>3MF形状・スライス設定からの推定値（サポート・パージ別途）</small>
          </div>
        </div>
        <div className="filsum-grand">
          <div className="filsum-grand-nums">
            <span className="filsum-grand-label">全体合計</span>
            <strong className="filsum-grand-val" title={formatGroupFilamentTooltip('全体合計', summary.grandTotal)}>
              {formatFilamentGrams(summary.grandTotal.required, { preferKg: true })}
            </strong>
            {summary.grandTotal.hasOptional && summary.grandTotal.optional > 0 && (
              <span className="filsum-opt-note">
                +任意 {formatFilamentGrams(summary.grandTotal.optional)}
              </span>
            )}
          </div>
          <div className="filsum-grand-mats">
            {summary.grandTotal.materials.map((m) => (
              <span key={m.type} className="filsum-mat-chip" title={`${m.type} 合計${m.optional_grams > 0 ? ` (+任意 ${formatFilamentGrams(m.optional_grams)})` : ''}`}>
                {m.colour && <i className="filsum-swatch" style={{ background: m.colour }} aria-hidden="true" />}
                <span>{m.type}</span>
                <strong>{formatFilamentGrams(m.grams, { preferKg: true, approx: false })}</strong>
              </span>
            ))}
            <span className="filsum-mat-chip is-rem" title="未印刷分の残りフィラメント推定量">
              <CheckCircle2 size={11} aria-hidden="true" />
              <span>済 {summary.grandPrintedCount}/{summary.count}</span>
              <span className="filsum-sep">·</span>
              <span>残 <strong>{formatFilamentGrams(summary.grandRem.required, { preferKg: true, approx: false })}</strong></span>
            </span>
          </div>
        </div>
      </div>

      <div className="filsum-grid">
        {summary.groups.map((g) => {
          const Icon = g.icon;
          const isComplete = g.count > 0 && g.printedCount === g.count;
          const clickable = typeof onFocusGroup === 'function';
          const Tag = clickable ? 'button' : 'div';
          return (
            <Tag
              key={g.id}
              type={clickable ? 'button' : undefined}
              className={`filsum-card filsum-accent-${g.accent}${isComplete ? ' is-complete' : ''}${clickable ? ' is-clickable' : ''}`}
              onClick={clickable ? () => onFocusGroup(g.masterId, g.id) : undefined}
              title={clickable ? `${g.label} を表示・移動\n${formatGroupFilamentTooltip(g.label, g.total)}` : formatGroupFilamentTooltip(g.label, g.total)}
            >
              <div className="filsum-card-top">
                <span className="filsum-card-icon" aria-hidden="true">
                  <Icon size={13} />
                </span>
                <span className="filsum-card-name">{g.label}</span>
                <span className="filsum-card-count">{g.count}点</span>
              </div>

              <div className="filsum-card-main">
                <strong className="filsum-card-val">
                  {formatFilamentGrams(g.total.required, { preferKg: true })}
                </strong>
                {g.total.hasOptional && g.total.optional > 0 && (
                  <span className="filsum-card-opt">+任意 {formatFilamentGrams(g.total.optional, { approx: false })}</span>
                )}
              </div>

              <div className="filsum-bar" aria-hidden="true">
                <span className="filsum-bar-fill" style={{ width: `${g.pct}%` }} />
              </div>

              <div className="filsum-card-foot">
                <div className="filsum-card-mats">
                  {g.total.materials.map((m) => (
                    <span key={m.type} className="filsum-mini-mat">
                      {m.colour && <i className="filsum-swatch" style={{ background: m.colour }} aria-hidden="true" />}
                      {m.type} {formatFilamentGrams(m.grams, { preferKg: true, approx: false })}
                    </span>
                  ))}
                </div>
                <span className={`filsum-card-rem${g.printedCount > 0 ? ' has-done' : ''}`}>
                  {g.printedCount}/{g.count}済 · 残 {formatFilamentGrams(g.rem.required, { preferKg: true, approx: false })}
                </span>
              </div>
            </Tag>
          );
        })}
      </div>
    </section>
  );
}
