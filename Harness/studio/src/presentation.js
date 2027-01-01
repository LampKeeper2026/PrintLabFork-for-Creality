import {t as tr, formatDuration} from './i18n.js';
export function trustedBambuddyOrigin(referrer, currentOrigin) {
  try {
    const parent = new URL(referrer), current = new URL(currentOrigin);
    const localParent = ['localhost', '127.0.0.1'].includes(parent.hostname);
    if (!['http:', 'https:'].includes(parent.protocol) || parent.port !== '8017') return null;
    return parent.hostname === current.hostname || localParent ? parent.origin : null;
  } catch { return null; }
}
export const estimateDuration = formatDuration;
export function estimateWeight(grams) {
  return typeof grams === 'number' && Number.isFinite(grams) && grams >= 0 ? `${Number(grams.toFixed(2))} g` : null;
}

export function formatFilamentGrams(grams, { approx = true, preferKg = false } = {}) {
  if (typeof grams !== 'number' || !Number.isFinite(grams) || grams < 0) return null;
  const prefix = approx ? '約 ' : '';
  if (preferKg && grams >= 1000) {
    return `${prefix}${(grams / 1000).toFixed(2)} kg`;
  }
  return `${prefix}${Math.round(grams).toLocaleString()} g`;
}

export function filamentTooltip(filament) {
  if (!filament || !Array.isArray(filament.plates) || !filament.plates.length) return '';
  const isSlicer = filament.method === 'slicer_estimate';
  const lines = [isSlicer ? 'フィラメント使用量（スライサー推定値）' : '推定フィラメント使用量（3MF形状・スライス設定から算出）'];
  for (const pl of filament.plates) {
    const tag = pl.optional ? '[任意] ' : '';
    const gTxt = formatFilamentGrams(pl.grams, { approx: !isSlicer }) || '—';
    const multTxt = pl.multiplier > 1
      ? ` × ${pl.multiplier}回 = ${formatFilamentGrams(pl.total_grams, { approx: !isSlicer })}`
      : '';
    const supTxt = pl.enable_support ? ' ※サポート別途' : '';
    lines.push(`・${tag}${pl.name}: ${gTxt}${multTxt} (${pl.filament_type || ''})${supTxt}`);
  }
  const reqTxt = formatFilamentGrams(filament.estimated_grams, { approx: !isSlicer });
  if (reqTxt) {
    const optTxt = filament.has_optional && filament.optional_grams > 0
      ? ` / 任意含: ${formatFilamentGrams(filament.total_with_optional_grams, { approx: !isSlicer })}`
      : '';
    lines.push(`必須合計: ${reqTxt}${optTxt}`);
  }
  if (!isSlicer) {
    lines.push('※サポート材・パージ量は別途（実測・スライサー結果優先）');
  }
  return lines.join('\n');
}

// A product name or spool family alone cannot establish the user's actual RGB.
export function materialDisplayColor(material = {}) {
  const name = material?.color_name || tr("颜色待记录");
  const stored = [material?.rgba, material?.color_hex, material?.color]
    .find(value => typeof value === 'string' && /^#?[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value));
  return {hex: stored ? '#' + stored.replace('#', '').slice(0, 6) : null, name};
}

// Packaging labels stay in English; Chinese can be a secondary explanation.
export function materialEnglishLabel(material) {
  if (material.english_label) return material.english_label;
  const brand = material.brand || 'Brand not identified';
  const materialName = material.material || material.tray_type || 'Material not identified';
  const subtype = material.subtype;
  const family = !subtype || materialName.toLowerCase().includes(subtype.toLowerCase()) ? materialName : `${materialName} ${subtype}`;
  return `${brand} ${family} — ${material.color_name || 'Color not identified'}`;
}
export function deviceRemainingLabel(slot) {
  const value = slot.reported_remaining_percent;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) return tr("设备余量未知");
  return tr("{0} {1}% · 可能滞后", slot.fresh ? tr("设备报告") : tr("上次设备报告"), value);
}
export function inventoryRemainingLabel(material) {
  const grams = material.estimated_remaining_weight ?? material.remaining_weight;
  const percent = material.estimated_remaining_percent ?? material.remaining_percent;
  if (typeof grams !== 'number' || !Number.isFinite(grams) || grams < 0) return tr("账面估算不可用");
  const pct = typeof percent === 'number' && Number.isFinite(percent) ? ` / ${Number(percent.toFixed(1))}%` : '';
  return tr("台账估算 {0} g{1}", Number(grams.toFixed(1)), pct);
}
