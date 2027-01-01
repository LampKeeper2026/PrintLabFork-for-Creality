/**
 * Lightweight client-side ASCII DXF parser for PrintLab Studio's 2D CAD viewer.
 * Supports HEADER ($INSUNITS), TABLES (LAYER colors), and ENTITIES:
 * LINE, CIRCLE, ARC, LWPOLYLINE, POLYLINE/VERTEX/SEQEND, POINT, TEXT, MTEXT.
 * Coordinates stay in CAD Y-up millimeter space; consumers negate Y for SVG rendering.
 */

const ACI_PALETTE = {
  1: '#ef4444', // Red
  2: '#eab308', // Yellow
  3: '#22c55e', // Green
  4: '#06b6d4', // Cyan
  5: '#3b82f6', // Blue
  6: '#d946ef', // Magenta
  7: null, // White/Black adaptive (depends on light/dark canvas)
  8: '#64748b', // Dark gray
  9: '#94a3b8', // Light gray
};

const INSUNITS_LABEL = {
  0: '単位なし',
  1: 'in',
  2: 'ft',
  4: 'mm',
  5: 'cm',
  6: 'm',
};

function aciToColor(aci, trueColor) {
  if (Number.isFinite(trueColor) && trueColor >= 0) {
    return `#${(trueColor & 0xffffff).toString(16).padStart(6, '0')}`;
  }
  if (!Number.isFinite(aci)) return null;
  const idx = Math.abs(Math.round(aci));
  if (idx in ACI_PALETTE) return ACI_PALETTE[idx];
  return null;
}

function toNum(v, fallback = 0) {
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

function angleInSweepCCW(angleDeg, startDeg, endDeg) {
  const norm = (a) => ((a % 360) + 360) % 360;
  const s = norm(startDeg);
  const e = norm(endDeg);
  const a = norm(angleDeg);
  const sweep = norm(e - s);
  if (sweep === 0) return true;
  return norm(a - s) <= sweep + 1e-6;
}

function cleanMText(raw) {
  if (!raw) return '';
  return raw
    .replace(/\\P/g, '\n')
    .replace(/\\[A-Za-z][^;]*;/g, '')
    .replace(/[{}]/g, '')
    .trim();
}

export function parseDxf(source) {
  const rawLines = String(source || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs = [];
  for (let i = 0; i + 1 < rawLines.length; i += 2) {
    const code = Number.parseInt(rawLines[i].trim(), 10);
    if (!Number.isFinite(code)) continue;
    pairs.push([code, rawLines[i + 1].trim()]);
  }

  let section = null;
  let insunits = 4; // Default mm for PrintLab drawings
  let lastHeaderVar = null;

  const layerMap = new Map(); // name -> { name, color, aci, trueColor }
  const entities = [];

  const ensureLayer = (name) => {
    const key = name || '0';
    if (!layerMap.has(key)) {
      layerMap.set(key, { name: key, color: null, aci: 7, trueColor: -1, count: 0 });
    }
    return layerMap.get(key);
  };

  let curTable = null;
  let curLayer = null;
  let curEntity = null;
  let curPolyline = null;

  const finalizeEntity = (ent) => {
    if (!ent) return;
    if (ent.type === 'POLYLINE') return; // Handled on SEQEND
    const layer = ensureLayer(ent.layer);
    layer.count += 1;
    ent.layer = layer.name;
    ent.resolvedColor = aciToColor(ent.aci, ent.trueColor) || layer.color || null;
    entities.push(ent);
  };

  const finalizeLayer = () => {
    if (!curLayer || !curLayer.name) return;
    const entry = ensureLayer(curLayer.name);
    entry.aci = Number.isFinite(curLayer.aci) ? curLayer.aci : 7;
    entry.trueColor = Number.isFinite(curLayer.trueColor) ? curLayer.trueColor : -1;
    entry.color = aciToColor(entry.aci, entry.trueColor);
    curLayer = null;
  };

  for (let i = 0; i < pairs.length; i += 1) {
    const [code, val] = pairs[i];

    if (code === 0 && val === 'SECTION') {
      section = 'PENDING';
      continue;
    }
    if (section === 'PENDING' && code === 2) {
      section = val.toUpperCase();
      continue;
    }
    if (code === 0 && val === 'ENDSEC') {
      if (section === 'TABLES' && curLayer) finalizeLayer();
      if (section === 'ENTITIES' && curEntity) {
        finalizeEntity(curEntity);
        curEntity = null;
      }
      section = null;
      curTable = null;
      continue;
    }

    if (section === 'HEADER') {
      if (code === 9) {
        lastHeaderVar = val.toUpperCase();
      } else if (lastHeaderVar === '$INSUNITS' && code === 70) {
        insunits = Math.round(toNum(val, 4));
      }
      continue;
    }

    if (section === 'TABLES') {
      if (code === 0 && val === 'TABLE') {
        curTable = 'PENDING';
        continue;
      }
      if (curTable === 'PENDING' && code === 2) {
        curTable = val.toUpperCase();
        continue;
      }
      if (code === 0 && val === 'ENDTAB') {
        if (curLayer) finalizeLayer();
        curTable = null;
        continue;
      }
      if (curTable === 'LAYER') {
        if (code === 0 && val === 'LAYER') {
          if (curLayer) finalizeLayer();
          curLayer = { name: '', aci: 7, trueColor: -1 };
        } else if (curLayer) {
          if (code === 2) curLayer.name = val;
          else if (code === 62) curLayer.aci = Math.abs(Math.round(toNum(val, 7)));
          else if (code === 420) curLayer.trueColor = Math.round(toNum(val, -1));
        }
      }
      continue;
    }

    if (section === 'ENTITIES') {
      if (code === 0) {
        const type = val.toUpperCase();
        if (type === 'VERTEX' && curPolyline) {
          curEntity = { type: 'VERTEX', x: 0, y: 0, bulge: 0 };
          continue;
        }
        if (type === 'SEQEND') {
          if (curEntity?.type === 'VERTEX' && curPolyline) {
            curPolyline.points.push({ x: curEntity.x, y: curEntity.y, bulge: curEntity.bulge || 0 });
            curEntity = null;
          }
          if (curPolyline) {
            const poly = curPolyline;
            curPolyline = null;
            if (poly.points.length >= 2) {
              poly.type = 'LWPOLYLINE';
              finalizeEntity(poly);
            }
          }
          continue;
        }
        if (curEntity?.type === 'VERTEX' && curPolyline) {
          curPolyline.points.push({ x: curEntity.x, y: curEntity.y, bulge: curEntity.bulge || 0 });
          curEntity = null;
        } else if (curEntity) {
          finalizeEntity(curEntity);
          curEntity = null;
        }

        if (type === 'POLYLINE') {
          curPolyline = { type: 'POLYLINE', layer: '0', closed: false, points: [], aci: null, trueColor: -1 };
          curEntity = curPolyline;
        } else if (
          type === 'LINE' ||
          type === 'CIRCLE' ||
          type === 'ARC' ||
          type === 'LWPOLYLINE' ||
          type === 'POINT' ||
          type === 'TEXT' ||
          type === 'MTEXT'
        ) {
          curEntity = {
            type,
            layer: '0',
            aci: null,
            trueColor: -1,
            points: type === 'LWPOLYLINE' ? [] : undefined,
            closed: false,
          };
        } else {
          curEntity = null;
        }
        continue;
      }

      if (!curEntity) continue;

      if (curEntity.type === 'VERTEX') {
        if (code === 10) curEntity.x = toNum(val);
        else if (code === 20) curEntity.y = toNum(val);
        else if (code === 42) curEntity.bulge = toNum(val);
        continue;
      }

      if (code === 8) curEntity.layer = val;
      else if (code === 62) curEntity.aci = Math.abs(Math.round(toNum(val, 7)));
      else if (code === 420) curEntity.trueColor = Math.round(toNum(val, -1));
      else if (curEntity.type === 'LINE') {
        if (code === 10) curEntity.x1 = toNum(val);
        else if (code === 20) curEntity.y1 = toNum(val);
        else if (code === 11) curEntity.x2 = toNum(val);
        else if (code === 21) curEntity.y2 = toNum(val);
      } else if (curEntity.type === 'CIRCLE') {
        if (code === 10) curEntity.cx = toNum(val);
        else if (code === 20) curEntity.cy = toNum(val);
        else if (code === 40) curEntity.r = toNum(val);
      } else if (curEntity.type === 'ARC') {
        if (code === 10) curEntity.cx = toNum(val);
        else if (code === 20) curEntity.cy = toNum(val);
        else if (code === 40) curEntity.r = toNum(val);
        else if (code === 50) curEntity.startAngle = toNum(val);
        else if (code === 51) curEntity.endAngle = toNum(val);
      } else if (curEntity.type === 'LWPOLYLINE') {
        if (code === 70) curEntity.closed = (Math.round(toNum(val)) & 1) === 1;
        else if (code === 10) curEntity.points.push({ x: toNum(val), y: 0, bulge: 0 });
        else if (code === 20 && curEntity.points.length) {
          curEntity.points[curEntity.points.length - 1].y = toNum(val);
        } else if (code === 42 && curEntity.points.length) {
          curEntity.points[curEntity.points.length - 1].bulge = toNum(val);
        }
      } else if (curEntity.type === 'POLYLINE') {
        if (code === 70) curEntity.closed = (Math.round(toNum(val)) & 1) === 1;
      } else if (curEntity.type === 'POINT') {
        if (code === 10) curEntity.x = toNum(val);
        else if (code === 20) curEntity.y = toNum(val);
      } else if (curEntity.type === 'TEXT' || curEntity.type === 'MTEXT') {
        if (code === 10) curEntity.x = toNum(val);
        else if (code === 20) curEntity.y = toNum(val);
        else if (code === 40) curEntity.height = toNum(val, 4);
        else if (code === 50) curEntity.rotation = toNum(val, 0);
        else if (code === 1 || code === 3) {
          curEntity.text = (curEntity.text || '') + val;
        }
      }
    }
  }

  // Compute exact geometric bounding box + OSNAP points
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const expand = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  const snapPoints = [];
  const entityCounts = {};

  for (const ent of entities) {
    entityCounts[ent.type] = (entityCounts[ent.type] || 0) + 1;
    if (ent.type === 'LINE') {
      const { x1 = 0, y1 = 0, x2 = 0, y2 = 0 } = ent;
      expand(x1, y1);
      expand(x2, y2);
      snapPoints.push({ x: x1, y: y1, kind: 'endpoint', label: '端点', layer: ent.layer });
      snapPoints.push({ x: x2, y: y2, kind: 'endpoint', label: '端点', layer: ent.layer });
      snapPoints.push({ x: (x1 + x2) / 2, y: (y1 + y2) / 2, kind: 'midpoint', label: '中点', layer: ent.layer });
    } else if (ent.type === 'CIRCLE') {
      const { cx = 0, cy = 0, r = 0 } = ent;
      expand(cx - r, cy - r);
      expand(cx + r, cy + r);
      snapPoints.push({ x: cx, y: cy, kind: 'center', label: `中心 Ø${+(r * 2).toFixed(2)}`, layer: ent.layer });
      snapPoints.push({ x: cx + r, y: cy, kind: 'quadrant', label: '四分円', layer: ent.layer });
      snapPoints.push({ x: cx - r, y: cy, kind: 'quadrant', label: '四分円', layer: ent.layer });
      snapPoints.push({ x: cx, y: cy + r, kind: 'quadrant', label: '四分円', layer: ent.layer });
      snapPoints.push({ x: cx, y: cy - r, kind: 'quadrant', label: '四分円', layer: ent.layer });
    } else if (ent.type === 'ARC') {
      const { cx = 0, cy = 0, r = 0, startAngle = 0, endAngle = 0 } = ent;
      const sr = (startAngle * Math.PI) / 180;
      const er = (endAngle * Math.PI) / 180;
      const sx = cx + r * Math.cos(sr);
      const sy = cy + r * Math.sin(sr);
      const ex = cx + r * Math.cos(er);
      const ey = cy + r * Math.sin(er);
      expand(sx, sy);
      expand(ex, ey);
      for (const card of [0, 90, 180, 270]) {
        if (angleInSweepCCW(card, startAngle, endAngle)) {
          const cr = (card * Math.PI) / 180;
          expand(cx + r * Math.cos(cr), cy + r * Math.sin(cr));
        }
      }
      snapPoints.push({ x: cx, y: cy, kind: 'center', label: `中心 R${+r.toFixed(2)}`, layer: ent.layer });
      snapPoints.push({ x: sx, y: sy, kind: 'endpoint', label: '端点', layer: ent.layer });
      snapPoints.push({ x: ex, y: ey, kind: 'endpoint', label: '端点', layer: ent.layer });
    } else if (ent.type === 'LWPOLYLINE') {
      const pts = ent.points || [];
      for (let k = 0; k < pts.length; k += 1) {
        const p = pts[k];
        expand(p.x, p.y);
        snapPoints.push({ x: p.x, y: p.y, kind: 'endpoint', label: '端点', layer: ent.layer });
        if (k + 1 < pts.length || ent.closed) {
          const next = pts[(k + 1) % pts.length];
          snapPoints.push({
            x: (p.x + next.x) / 2,
            y: (p.y + next.y) / 2,
            kind: 'midpoint',
            label: '中点',
            layer: ent.layer,
          });
        }
      }
    } else if (ent.type === 'POINT') {
      expand(ent.x || 0, ent.y || 0);
      snapPoints.push({ x: ent.x || 0, y: ent.y || 0, kind: 'endpoint', label: '点', layer: ent.layer });
    } else if (ent.type === 'TEXT' || ent.type === 'MTEXT') {
      ent.cleanText = cleanMText(ent.text || '');
      expand(ent.x || 0, ent.y || 0);
    }
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 100;
    maxY = 100;
  }

  const layers = Array.from(layerMap.values()).sort((a, b) => a.name.localeCompare(b.name));

  return {
    unit: INSUNITS_LABEL[insunits] || 'mm',
    entities,
    layers,
    entityCounts,
    entityTotal: entities.length,
    snapPoints,
    bbox: {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(1e-3, maxX - minX),
      height: Math.max(1e-3, maxY - minY),
    },
  };
}

/**
 * Convert a DXF ARC (CCW degrees in Y-up CAD space) to SVG path `d` in Y-down space.
 */
export function dxfArcToSvgPath(ent) {
  const { cx = 0, cy = 0, r = 0, startAngle = 0, endAngle = 0 } = ent;
  const norm = (a) => ((a % 360) + 360) % 360;
  const sweep = norm(endAngle - startAngle);
  if (r <= 0) return '';
  const sr = (startAngle * Math.PI) / 180;
  const er = (endAngle * Math.PI) / 180;
  const x1 = cx + r * Math.cos(sr);
  const y1 = -(cy + r * Math.sin(sr));
  const x2 = cx + r * Math.cos(er);
  const y2 = -(cy + r * Math.sin(er));
  const largeArc = sweep > 180 ? 1 : 0;
  // Because SVG flips Y relative to CAD Y-up, CCW in CAD = sweepFlag 0 on screen.
  return `M ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 0 ${x2} ${y2}`;
}

/**
 * Convert a DXF LWPOLYLINE (with optional bulge arcs) to SVG path `d` in Y-down space.
 */
export function dxfPolylineToSvgPath(ent) {
  const pts = ent.points || [];
  if (pts.length < 2) return '';
  const parts = [`M ${pts[0].x} ${-pts[0].y}`];
  const segCount = ent.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < segCount; i += 1) {
    const p1 = pts[i];
    const p2 = pts[(i + 1) % pts.length];
    const bulge = p1.bulge || 0;
    if (Math.abs(bulge) < 1e-6) {
      parts.push(`L ${p2.x} ${-p2.y}`);
    } else {
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const chord = Math.hypot(dx, dy);
      if (chord < 1e-6) continue;
      const r = (chord * (1 + bulge * bulge)) / (4 * Math.abs(bulge));
      const largeArc = Math.abs(bulge) > 1 ? 1 : 0;
      // Positive bulge = CCW in CAD Y-up = sweepFlag 0 in SVG Y-down
      const sweepFlag = bulge > 0 ? 0 : 1;
      parts.push(`A ${r} ${r} 0 ${largeArc} ${sweepFlag} ${p2.x} ${-p2.y}`);
    }
  }
  if (ent.closed) parts.push('Z');
  return parts.join(' ');
}
