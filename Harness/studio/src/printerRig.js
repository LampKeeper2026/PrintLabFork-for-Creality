import * as T from 'three';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import {pose} from './printerMotion';

// Shared helper to create crisp Creality live LCD CanvasTexture (progress + temps + green ▲ badge)
function createCrealityScreen(modelLabel, compact = false) {
  const w = 320, h = compact ? 210 : 240;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const tex = new T.CanvasTexture(canvas);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  let lastSig = '';

  function paint(info = {}) {
    const pct = info.progress != null ? Math.round(info.progress) : null;
    const noz = info.nozzle != null ? Math.round(info.nozzle) : '--';
    const bedT = info.bed != null ? Math.round(info.bed) : '--';
    const running = info.state === 'RUNNING';
    const sig = `${pct}|${noz}|${bedT}|${info.state || ''}|${modelLabel}`;
    if (sig === lastSig) return;
    lastSig = sig;

    ctx.fillStyle = '#090c10';
    ctx.fillRect(0, 0, w, h);

    // Idle splash look matches real Creality Hi right-side LCD (green ▲ + CREALITY)
    if (pct == null && !running) {
      ctx.fillStyle = '#0c1015';
      ctx.fillRect(0, 0, w, h);
      // Green Creality triangle logo mark
      ctx.save();
      ctx.translate(64, h / 2);
      ctx.fillStyle = '#20d160';
      ctx.beginPath();
      ctx.moveTo(0, -24);
      ctx.lineTo(24, 22);
      ctx.lineTo(13, 22);
      ctx.lineTo(0, -3);
      ctx.lineTo(-13, 22);
      ctx.lineTo(-24, 22);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = '#f2f6fa';
      ctx.font = 'bold 34px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('CREALITY', 102, h / 2 + 2);
      ctx.fillStyle = '#7b8a99';
      ctx.font = '14px system-ui, sans-serif';
      ctx.fillText(`${modelLabel} · READY`, 104, h / 2 + 34);
      tex.needsUpdate = true;
      return;
    }

    // Active printing dashboard
    ctx.fillStyle = '#141a22';
    ctx.fillRect(0, 0, w, 34);
    ctx.fillStyle = '#20d160';
    ctx.beginPath(); ctx.moveTo(18, 10); ctx.lineTo(26, 25); ctx.lineTo(10, 25); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#e9f0f6';
    ctx.font = 'bold 15px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(modelLabel, 34, 18);
    ctx.fillStyle = running ? '#20d160' : '#94a6b6';
    ctx.font = 'bold 11px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(running ? 'PRINTING' : (info.state || 'READY'), w - 12, 18);

    // Circular progress ring
    const ax = 80, ay = compact ? 122 : 138, ar = compact ? 44 : 48;
    ctx.strokeStyle = '#202b36'; ctx.lineWidth = 9;
    ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2); ctx.stroke();
    if (pct != null && pct > 0) {
      ctx.strokeStyle = running ? '#ff7a00' : '#20d160';
      ctx.beginPath();
      ctx.arc(ax, ay, ar, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * Math.min(100, pct)) / 100);
      ctx.stroke();
    }
    ctx.fillStyle = '#f6f9fb';
    ctx.font = 'bold 28px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(pct != null ? `${pct}%` : '--', ax, ay + 2);

    // Nozzle / Bed cards
    ctx.textAlign = 'left';
    const tileY = compact ? 58 : 72;
    const tile = (y, label, val, col) => {
      ctx.fillStyle = '#151c24';
      ctx.fillRect(150, y, 152, 52);
      ctx.fillStyle = col;
      ctx.fillRect(150, y, 4, 52);
      ctx.fillStyle = '#8fa0af';
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.fillText(label, 164, y + 18);
      ctx.fillStyle = '#f4f8fb';
      ctx.font = 'bold 21px system-ui, sans-serif';
      ctx.fillText(`${val}°C`, 164, y + 38);
    };
    tile(tileY, 'NOZZLE', noz, '#ff8e3c');
    tile(tileY + 66, 'BED', bedT, '#20d160');
    tex.needsUpdate = true;
  }

  paint({});
  return {tex, paint};
}

// High-res metallic faceplate texture for the Creality Hi toolhead
function createCrealityHiToolheadTexture() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 384;
  const ctx = c.getContext('2d');
  // Brushed titanium-silver metallic gradient
  const grad = ctx.createLinearGradient(0, 0, 256, 384);
  grad.addColorStop(0, '#c2c8ce');
  grad.addColorStop(0.28, '#9fa6ad');
  grad.addColorStop(0.75, '#868d95');
  grad.addColorStop(1, '#686e75');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 384);
  // Subtle rounded inner bevel frame
  ctx.strokeStyle = 'rgba(20,24,28,0.45)';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.roundRect(14, 14, 228, 356, 44);
  ctx.stroke();

  // Top-right circular black badge with glowing Creality green ▲ logo
  ctx.fillStyle = '#15191d';
  ctx.beginPath(); ctx.arc(166, 78, 38, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#d3dae0'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(166, 78, 37, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#20d160';
  ctx.beginPath();
  ctx.moveTo(166, 52); ctx.lineTo(188, 94); ctx.lineTo(177, 94);
  ctx.lineTo(166, 71); ctx.lineTo(155, 94); ctx.lineTo(144, 94);
  ctx.closePath(); ctx.fill();

  // Crisp CREALITY wordmark
  ctx.fillStyle = '#f2f5f8';
  ctx.font = 'bold 28px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('CREALITY', 38, 160);

  // Prominent circular cooling fan / turbine ring
  const fx = 128, fy = 228, fr = 52;
  ctx.fillStyle = '#111519';
  ctx.beginPath(); ctx.arc(fx, fy, fr, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#cbd2d8'; ctx.lineWidth = 6;
  ctx.beginPath(); ctx.arc(fx, fy, fr - 4, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = '#3b434b'; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.arc(fx, fy, fr - 18, 0, Math.PI * 2); ctx.stroke();
  // Fan spokes (3-way Y guard like real Creality Hi!)
  ctx.strokeStyle = '#c4cbd1'; ctx.lineWidth = 5;
  for (let i = 0; i < 3; i++) {
    const a = -Math.PI / 2 + i * (Math.PI * 2 / 3);
    ctx.beginPath();
    ctx.moveTo(fx + Math.cos(a) * 14, fy + Math.sin(a) * 14);
    ctx.lineTo(fx + Math.cos(a) * (fr - 5), fy + Math.sin(a) * (fr - 5));
    ctx.stroke();
  }
  ctx.fillStyle = '#262d34';
  ctx.beginPath(); ctx.arc(fx, fy, 14, 0, Math.PI * 2); ctx.fill();

  // Vertical curved lower cooling intake louvers
  for (let i = 0; i < 7; i++) {
    const lx = 68 + i * 19;
    const hSlot = 38 - Math.abs(i - 3) * 4;
    ctx.fillStyle = '#171b20';
    ctx.beginPath();
    ctx.roundRect(lx, 304 + (38 - hSlot) / 2, 9, hSlot, 4);
    ctx.fill();
  }

  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// High-res matte black Creality Hi build plate with authentic white front markings
function createBuildPlateTexture(w, d, labelTop = 'CAUTION: HOT', labelRight = 'BUILD VOLUME 260×260×300mm³') {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 1024;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 1024, 1024);
  grad.addColorStop(0, '#2a2f36');
  grad.addColorStop(0.5, '#1e2329');
  grad.addColorStop(1, '#171b20');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 1024);

  // Fine matte Epoxy/PEI micro-grain
  for (let i = 0; i < 4500; i++) {
    ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.022)' : 'rgba(0,0,0,0.09)';
    ctx.fillRect((i * 1973) % 1024, (i * 7919) % 1024, 2, 2);
  }
  const pitch = w >= 300 ? 50 : 20;
  for (let mm = 0; mm <= w; mm += 10) {
    const t = (mm / w) * 1024;
    const major = mm % pitch === 0 || mm === 0 || mm === w;
    ctx.strokeStyle = major ? 'rgba(218, 224, 230, 0.22)' : 'rgba(195, 208, 218, 0.08)';
    ctx.lineWidth = major ? 1.8 : 1;
    ctx.beginPath(); ctx.moveTo(t, 0); ctx.lineTo(t, 1024); ctx.stroke();
  }
  for (let mm = 0; mm <= d; mm += 10) {
    const t = (mm / d) * 1024;
    const major = mm % pitch === 0 || mm === 0 || mm === d;
    ctx.strokeStyle = major ? 'rgba(218, 224, 230, 0.22)' : 'rgba(195, 208, 218, 0.08)';
    ctx.lineWidth = major ? 1.8 : 1;
    ctx.beginPath(); ctx.moveTo(0, t); ctx.lineTo(1024, t); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(220, 226, 232, 0.42)';
  ctx.lineWidth = 3;
  ctx.strokeRect(10, 10, 1004, 1004);

  // Subtle front edge white Creality markings
  ctx.fillStyle = 'rgba(235, 240, 244, 0.85)';
  ctx.font = 'bold 20px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(labelTop, 30, 996);
  ctx.textAlign = 'right';
  ctx.fillText(labelRight, 994, 996);

  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// Reusable realistic vertical top spool holder + filament spool (Creality Hi & Ender-3 V3)
function buildTopSpoolAssembly(parent, u, mountY, mountZ, armMat, darkMat, initialColor = '#18ba52') {
  const spoolGroup = new T.Group();
  spoolGroup.position.set(0, mountY, mountZ);
  parent.add(spoolGroup);

  // Base clamp gripping the top crossbar
  const clamp = new T.Mesh(new RoundedBoxGeometry(24 * u, 16 * u, 30 * u, 2, 3 * u), darkMat);
  clamp.position.set(0, 2 * u, 0);
  clamp.castShadow = true; clamp.receiveShadow = true;
  spoolGroup.add(clamp);

  // Slim vertical support mast (shifted slightly left of spool, just like real photo!)
  const mast = new T.Mesh(new RoundedBoxGeometry(11 * u, 74 * u, 16 * u, 2, 2.5 * u), armMat);
  mast.position.set(-10 * u, 40 * u, 0);
  mast.castShadow = true; mast.receiveShadow = true;
  spoolGroup.add(mast);

  // Horizontal spool spindle arm extending right
  const spindle = new T.Mesh(new T.CylinderGeometry(7 * u, 7 * u, 52 * u, 18), darkMat);
  spindle.rotation.z = Math.PI / 2;
  spindle.position.set(14 * u, 72 * u, 0);
  spindle.castShadow = true;
  spoolGroup.add(spindle);

  // End retaining cap
  const cap = new T.Mesh(new T.CylinderGeometry(10 * u, 10 * u, 5 * u, 18), darkMat);
  cap.rotation.z = Math.PI / 2;
  cap.position.set(42 * u, 72 * u, 0);
  spoolGroup.add(cap);

  // Vertical filament spool (oriented sideways — iconic Creality Hi silhouette!)
  const flangeMat = new T.MeshStandardMaterial({color: 0x9b7a58, roughness: 0.85, metalness: 0.04});
  const coilMat = new T.MeshStandardMaterial({color: new T.Color(initialColor || '#18ba52'), roughness: 0.48, metalness: 0.05});
  const spoolX = 16 * u, spoolY = 72 * u;
  for (const dx of [-18 * u, 18 * u]) {
    const fl = new T.Mesh(new T.CylinderGeometry(44 * u, 44 * u, 3 * u, 36), flangeMat);
    fl.rotation.z = Math.PI / 2;
    fl.position.set(spoolX + dx, spoolY, 0);
    fl.castShadow = true; fl.receiveShadow = true;
    spoolGroup.add(fl);
  }
  const coil = new T.Mesh(new T.CylinderGeometry(39 * u, 39 * u, 33 * u, 36), coilMat);
  coil.rotation.z = Math.PI / 2;
  coil.position.set(spoolX, spoolY, 0);
  coil.castShadow = true;
  spoolGroup.add(coil);

  // Lower filament guide / runout sensor bracket under spool
  const guide = new T.Mesh(new RoundedBoxGeometry(28 * u, 8 * u, 14 * u, 2, 2 * u), darkMat);
  guide.position.set(4 * u, 22 * u, 6 * u);
  spoolGroup.add(guide);
  const eyelet = new T.Mesh(new T.CylinderGeometry(3.2 * u, 3.2 * u, 8 * u, 12), new T.MeshStandardMaterial({color: 0xd0d6dc, metalness: 0.7, roughness: 0.25}));
  eyelet.position.set(16 * u, 22 * u, 8 * u);
  spoolGroup.add(eyelet);

  return {
    spoolGroup,
    coilMat,
    feedWorldPos: new T.Vector3(16 * u, mountY + 20 * u, mountZ + 8 * u),
  };
}

// =============================================================================
// 1. Dedicated Creality Hi Rig (409×392×477 mm envelope, 260×260×300 mm volume)
//    Modeled directly from official Creality Hi product geometry:
//    - Titanium-gray anodized die-cast uprights & chunky base plinth
//    - Black chamfered top crossbar + top center spool holder & vertical spool
//    - Right-side extending 3.2" folding touch LCD (live progress & temps)
//    - Sculpted silver-gray toolhead with green ▲ logo, turbine fan, louvers
//    - Left X-gantry purge wiper / poop flipper arm
//    - Black curved umbilical cable + translucent white PTFE tube
//    - Extruder & X-gantry parked STATIC near the very top (unobstructed print!)
// =============================================================================
function buildCrealityHiRig(scene, layout, light) {
  const {width: w, depth: d, height: h, unit: u, cx, cy, outline} = layout;
  const group = new T.Group(), bed = new T.Group(), bridge = new T.Group();
  const beam = new T.Group(), carriage = new T.Group();
  group.add(bed, bridge);
  bridge.add(beam);
  beam.add(carriage);
  scene.add(group);

  // Authentic Creality Hi industrial titanium-gray & matte black palette
  const tiFrame = new T.MeshStandardMaterial({color: 0x7f868d, metalness: 0.50, roughness: 0.34});
  const tiBase = new T.MeshStandardMaterial({color: 0x676d74, metalness: 0.40, roughness: 0.40});
  const silverLight = new T.MeshStandardMaterial({color: 0xaab1b8, metalness: 0.54, roughness: 0.30});
  const graphite = new T.MeshStandardMaterial({color: 0x22262b, metalness: 0.16, roughness: 0.56});
  const matteBlack = new T.MeshStandardMaterial({color: 0x15181c, metalness: 0.10, roughness: 0.72});
  const ptfeMat = new T.MeshStandardMaterial({
    color: 0xe6edf0, metalness: 0.0, roughness: 0.38, transparent: true, opacity: 0.90,
  });
  const cableMat = new T.MeshStandardMaterial({color: 0x14171b, metalness: 0.08, roughness: 0.78});
  const accentLed = new T.MeshBasicMaterial({color: light ? 0x008959 : 0x20d160});

  const add = (parent, geom, mat, x = 0, y = 0, z = 0) => {
    const m = new T.Mesh(geom, mat);
    m.position.set(x, y, z);
    m.castShadow = true; m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const rbox = (parent, mat, bw, bh, bd, x, y, z, r = 0, seg = 3) =>
    add(parent, r > 0 ? new RoundedBoxGeometry(bw, bh, bd, seg, r) : new T.BoxGeometry(bw, bh, bd), mat, x, y, z);
  const cyl = (parent, mat, rt, rb, len, x, y, z, axis = 'y', segs = 22) => {
    const m = add(parent, new T.CylinderGeometry(rt, rb, len, segs), mat, x, y, z);
    if (axis === 'x') m.rotation.z = Math.PI / 2;
    if (axis === 'z') m.rotation.x = Math.PI / 2;
    return m;
  };

  // True compact Creality Hi proportions
  const columnX = w / 2 + 24 * u;          // ±154 mm
  const columnW = 30 * u;
  const columnD = 40 * u;
  const columnZ = -12 * u;
  const topY = h + 46 * u;                 // 346 mm
  const baseTopY = -20 * u;
  const baseH = 38 * u;                    // Chunky titanium-gray sculpted base plinth
  const baseCenterY = baseTopY - baseH / 2;
  const baseBottomY = baseTopY - baseH;
  const baseW = columnX * 2 - 4 * u;       // Compact base slightly narrower than outer uprights
  const baseD = d + 40 * u;

  // --- 1. Sculpted Chunky Titanium-Gray Base Plinth ---
  rbox(group, tiBase, baseW, baseH, baseD, 0, baseCenterY, -2 * u, 9 * u, 4);
  // Subtle recessed dark top bed-channel bay
  rbox(group, matteBlack, w - 32 * u, 4 * u, baseD - 14 * u, 0, baseTopY - 0.5 * u, -2 * u, 1.5 * u);
  // 4 black rubber feet tucked beneath base corners
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      cyl(group, matteBlack, 13 * u, 15 * u, 9 * u,
        sx * (baseW / 2 - 26 * u), baseBottomY - 4 * u, sz * (baseD / 2 - 28 * u) - 2 * u, 'y', 20);
    }
  }
  // Subtle front-right green LED power/status bar under the heated bed lip
  rbox(group, accentLed, 28 * u, 2.2 * u, 1.8 * u, 48 * u, baseTopY - 6 * u, baseD / 2 - 1.5 * u, 0.8 * u);
  // Side ventilation louver slots
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 6; i++) {
      rbox(group, matteBlack, 1.8 * u, 9 * u, 4.2 * u,
        sign * (baseW / 2 - 0.3 * u), baseCenterY - 2 * u, -48 * u + i * 18 * u, 0.7 * u);
    }
  }

  // Authentic "CREALITY [Hi]" white badge on lower-left front face of the base
  const logoCanvas = document.createElement('canvas');
  logoCanvas.width = 512; logoCanvas.height = 96;
  const lctx = logoCanvas.getContext('2d');
  lctx.clearRect(0, 0, 512, 96);
  lctx.fillStyle = '#f2f6fa';
  lctx.font = 'bold 54px system-ui, sans-serif';
  lctx.textAlign = 'left';
  lctx.textBaseline = 'middle';
  lctx.fillText('CREALITY', 16, 48);
  lctx.strokeStyle = '#f2f6fa';
  lctx.lineWidth = 6;
  lctx.strokeRect(306, 18, 92, 60);
  lctx.font = 'bold 48px system-ui, sans-serif';
  lctx.fillText('Hi', 326, 50);
  const logoTex = new T.CanvasTexture(logoCanvas);
  logoTex.colorSpace = T.SRGBColorSpace;
  const baseBadge = new T.Mesh(
    new T.PlaneGeometry(88 * u, 16.5 * u),
    new T.MeshBasicMaterial({map: logoTex, transparent: true, opacity: 0.94})
  );
  baseBadge.position.set(-baseW / 2 + 64 * u, baseCenterY - 2 * u, baseD / 2 - 1.5 * u);
  group.add(baseBadge);

  // --- 2. Right-Side Extending 3.2" Folding Color Touch LCD ---
  const screen = createCrealityScreen('Creality Hi', true);
  const screenMount = new T.Group();
  // Extending cleanly OUT to the RIGHT of the base, matching the real photo!
  screenMount.position.set(baseW / 2 + 44 * u, baseCenterY - 4 * u, baseD / 2 - 14 * u);
  group.add(screenMount);
  // Hinge arm attaching LCD to right side of base
  rbox(screenMount, matteBlack, 22 * u, 14 * u, 10 * u, -42 * u, 0, -4 * u, 2 * u);
  const screenPivot = new T.Group();
  screenPivot.rotation.x = -0.14; // Nearly upright facing viewer with slight ergonomic tilt
  screenMount.add(screenPivot);
  rbox(screenPivot, matteBlack, 86 * u, 56 * u, 7 * u, 0, 2 * u, 2 * u, 4 * u, 3);
  rbox(screenPivot, silverLight, 87 * u, 57 * u, 2 * u, 0, 2 * u, -1.8 * u, 4 * u, 2);
  const screenGlass = new T.Mesh(
    new T.PlaneGeometry(78 * u, 48 * u),
    new T.MeshBasicMaterial({map: screen.tex})
  );
  screenGlass.position.set(0, 2 * u, 5.7 * u);
  screenPivot.add(screenGlass);

  // --- 3. Sturdy Titanium-Gray Upright Columns + Black Top Crossbar ---
  const pillarH = topY - baseTopY + 12 * u;
  const pillarMidY = (topY + baseTopY) / 2;
  for (const sign of [-1, 1]) {
    const x = sign * columnX;
    // Lower integrated column foot blending cleanly into the base sides
    rbox(group, tiFrame, columnW + 4 * u, 44 * u, columnD + 16 * u, x, baseTopY - 12 * u, columnZ, 6 * u, 3);
    // Main vertical anodized aluminum upright
    rbox(group, tiFrame, columnW, pillarH, columnD, x, pillarMidY, columnZ, 5 * u, 3);
    // Dark inner Z linear guide strip
    rbox(group, matteBlack, 6 * u, pillarH - 28 * u, 15 * u,
      x - sign * (columnW / 2 - 1.4 * u), pillarMidY, columnZ, 1.5 * u);
    // Molded dark curved corner cap at top
    rbox(group, graphite, columnW + 2 * u, 14 * u, columnD + 2 * u, x, topY + 6 * u, columnZ, 5 * u, 3);
  }
  // Signature BLACK molded top crossbar connecting both uprights
  const archW = columnX * 2 + columnW;
  rbox(group, graphite, archW - 8 * u, 19 * u, 34 * u, 0, topY + 4 * u, columnZ, 5 * u, 3);

  // --- 4. Top-Center Spool Holder + Vertical Filament Spool (OR Side CFS Combo!) ---
  const spool = buildTopSpoolAssembly(group, u, topY + 14 * u, columnZ, graphite, matteBlack, '#17b84f');
  let cfs = null;
  let cfsLidGlass = null;
  if (layout.hasCfs) {
    cfsLidGlass = new T.MeshStandardMaterial({
      color: 0x8ea6b8, metalness: 0.10, roughness: 0.08,
      transparent: true, opacity: 0.26, depthWrite: false, side: T.DoubleSide,
    });
    cfs = buildCfsUnit(group, u, baseBottomY - 8 * u, tiBase, graphite, cfsLidGlass);
    cfs.cfs.position.set(-(baseW / 2 + 166 * u), baseBottomY - 2 * u, -8 * u);
    cfs.cfs.scale.setScalar(0.92);
    // Clean PTFE feeder tube curving from right side of CFS into Creality Hi gantry
    const cfsPtfe = new T.CatmullRomCurve3([
      new T.Vector3(-(baseW / 2 + 54 * u), baseBottomY + 86 * u, -4 * u),
      new T.Vector3(-(columnX + 34 * u), baseTopY + 140 * u, columnZ + 8 * u),
      new T.Vector3(-columnX + 6 * u, topY - 40 * u, columnZ + 12 * u),
      new T.Vector3(0, topY - 12 * u, columnZ + 2 * u),
    ]);
    add(group, new T.TubeGeometry(cfsPtfe, 28, 2.2 * u, 10, false), ptfeMat);
  }

  // --- 5. Authentic Matte Black Epoxy Resin Plate (y = -0.06u to prevent Z-fighting!) ---
  const plateTex = createBuildPlateTexture(w, d, 'CAUTION: HOT', `BUILD VOLUME ${w}×${d}×${h}mm³`);
  const shape = new T.Shape(outline.map(([x, y]) => new T.Vector2(x - cx, y - cy)));
  const face = new T.ShapeGeometry(shape);
  const posAttr = face.getAttribute('position'), uvAttr = face.getAttribute('uv');
  for (let i = 0; i < posAttr.count; i++) uvAttr.setXY(i, posAttr.getX(i) / w + 0.5, posAttr.getY(i) / d + 0.5);
  const plateMat = new T.MeshStandardMaterial({map: plateTex, roughness: 0.52, metalness: 0.14, side: T.FrontSide});
  const plate = add(bed, face, plateMat, 0, -0.06 * u, 0);
  plate.rotation.x = -Math.PI / 2;
  plate.castShadow = false;
  plate.receiveShadow = true;

  // Raised black magnetic sheet + heated aluminum bed carriage pedestal
  const steelDeck = add(bed, new T.ExtrudeGeometry(shape, {depth: 2.5 * u, bevelEnabled: false}), graphite, 0, -2.6 * u, 0);
  steelDeck.rotation.x = -Math.PI / 2;
  rbox(bed, matteBlack, w - 18 * u, 12 * u, d - 18 * u, 0, -10.5 * u, 0, 2 * u);
  // Subtle front silver edge bevel on bed carriage (matches photo reflection under front lip)
  rbox(bed, silverLight, 84 * u, 5 * u, 4 * u, 0, -10.5 * u, d / 2 - 8 * u, 1.5 * u);

  // Subtle thin perimeter border line
  const rim = new T.LineLoop(
    new T.BufferGeometry().setFromPoints(outline.map(([x, y]) => new T.Vector3(x - cx, 0.04 * u, cy - y))),
    new T.LineBasicMaterial({color: 0xcbd2d8, transparent: true, opacity: 0.35})
  );
  bed.add(rim);

  // --- 6. X-Axis Gantry Rail + Left Purge Wiper Arm (PARKED STATIC AT TOP!) ---
  const parkY = topY - 82 * u; // High near top crossbar — completely unobstructed model view!
  bridge.position.y = parkY;
  beam.position.z = columnZ;
  carriage.position.x = 0;

  // Left & Right black molded X-axis carriage blocks on vertical columns
  for (const sign of [-1, 1]) {
    const x = sign * columnX;
    rbox(beam, graphite, 22 * u, 46 * u, 36 * u, x - sign * 3 * u, 28 * u, 0, 4 * u);
  }
  // Anodized titanium-gray horizontal X-axis beam
  rbox(beam, tiFrame, columnX * 2 - 6 * u, 28 * u, 16 * u, 0, 30 * u, 0, 3 * u);
  rbox(beam, matteBlack, columnX * 2 - 20 * u, 4 * u, 3 * u, 0, 30 * u, 7.6 * u, 1 * u);

  // Signature Creality Hi LEFT-SIDE protruding purge wiper / poop flipper arm!
  const wiper = new T.Group();
  wiper.position.set(-columnX - 18 * u, 6 * u, 10 * u);
  beam.add(wiper);
  rbox(wiper, graphite, 22 * u, 44 * u, 18 * u, 14 * u, 18 * u, -2 * u, 3 * u);
  rbox(wiper, graphite, 44 * u, 12 * u, 20 * u, -2 * u, 2 * u, 0, 3 * u);
  rbox(wiper, matteBlack, 18 * u, 4 * u, 14 * u, -10 * u, 8.5 * u, 0, 1 * u);

  // --- 7. Sculpted Creality Hi Metallic Toolhead (Static Top-Center!) ---
  rbox(carriage, silverLight, 48 * u, 68 * u, 34 * u, 0, 32 * u, 4 * u, 6 * u, 4);
  rbox(carriage, graphite, 44 * u, 62 * u, 18 * u, 0, 32 * u, -9 * u, 6 * u, 3);
  // Crisp high-res Creality Hi front faceplate (green ▲, CREALITY, circular fan, vertical louvers)
  const toolFaceTex = createCrealityHiToolheadTexture();
  const toolFace = new T.Mesh(
    new T.PlaneGeometry(38 * u, 58 * u),
    new T.MeshBasicMaterial({map: toolFaceTex})
  );
  toolFace.position.set(0, 32 * u, 21.3 * u);
  carriage.add(toolFace);
  // Right-side filament cutter / tension button
  cyl(carriage, silverLight, 4.5 * u, 4.5 * u, 6 * u, 25 * u, 42 * u, 2 * u, 'x', 16);
  // Top black tapered rubber strain-relief collar
  cyl(carriage, matteBlack, 4.5 * u, 8.5 * u, 14 * u, 0, 72 * u, 2 * u, 'y', 18);
  // Minimal nozzle shroud underneath
  cyl(carriage, graphite, 5.5 * u, 2.2 * u, 7 * u, 0, -2.5 * u, 2 * u, 'y', 16);

  // Signature wide-arcing BLACK umbilical cable (toolhead top -> right X-carriage!)
  const headTopX = 0, headTopY = parkY + 78 * u, headTopZ = columnZ + 2 * u;
  const cableCurve = new T.CatmullRomCurve3([
    new T.Vector3(headTopX + 2 * u, headTopY, headTopZ),
    new T.Vector3(headTopX + 28 * u, topY - 4 * u, columnZ + 4 * u),
    new T.Vector3(columnX - 38 * u, topY + 2 * u, columnZ + 2 * u),
    new T.Vector3(columnX - 4 * u, parkY + 46 * u, columnZ + 2 * u),
  ]);
  add(group, new T.TubeGeometry(cableCurve, 32, 3.0 * u, 10, false), cableMat);

  // Translucent WHITE PTFE Bowden tube (toolhead top -> top spool holder guide!)
  const ptfeCurve = new T.CatmullRomCurve3([
    new T.Vector3(headTopX - 2 * u, headTopY, headTopZ),
    new T.Vector3(headTopX + 4 * u, topY - 8 * u, columnZ + 6 * u),
    new T.Vector3(spool.feedWorldPos.x - 4 * u, topY + 18 * u, spool.feedWorldPos.z),
    spool.feedWorldPos.clone(),
  ]);
  add(group, new T.TubeGeometry(ptfeCurve, 28, 2.1 * u, 10, false), ptfeMat);

  // Collect standard chassis materials for clean X-ray / 透過表示 toggle
  const materials = new Set();
  group.traverse(obj => {
    if (obj.material && obj.material !== cfsLidGlass &&
        obj !== screenGlass && obj !== baseBadge && obj !== toolFace && obj !== rim && obj !== cfs?.frontLcd) {
      materials.add(obj.material);
    }
  });

  // Subtle floor ring under the printer
  const floorRing = new T.Group();
  floorRing.position.y = baseBottomY - 8.5 * u;
  group.add(floorRing);
  const green = light ? 0x087b4f : 0x48de95;
  function band(parent, radius, bw, color, opacity) {
    const mat = new T.MeshBasicMaterial({color, transparent: true, opacity, depthWrite: false, side: T.DoubleSide});
    const r = add(parent, new T.RingGeometry(radius - bw, radius, 128), mat, 0, 0, 0);
    r.rotation.x = -Math.PI / 2;
    r.castShadow = false; r.receiveShadow = false;
    return r;
  }
  const fRad = Math.max(baseW, baseD) * 0.62;
  band(floorRing, fRad * 0.96, 0.7 * u, green, 0.16);
  const rimGlow = band(floorRing, fRad, 1.2 * u, light ? green : 0x6ce9bd, 0.30);

  // Subtle horizontal active-layer progress ring (NO floating spark ball on parked nozzle!)
  const cutRing = new T.Group();
  bed.add(cutRing);
  const cutBand = band(cutRing, 1, 0.015, 0xff9238, 0.75);
  band(cutRing, 1, 0.055, 0xff7a00, 0.12);

  function effects(active, t, cutY, bounds) {
    cutRing.visible = active && cutY != null && cutY > 0.2;
    accentLed.color.setHex(light ? 0x008959 : 0x20d160);
    if (!active) return;
    const pulse = Math.sin(t * 2.4);
    rimGlow.material.opacity = 0.24 + 0.10 * pulse;
    if (cutRing.visible) {
      cutBand.material.opacity = 0.56 + 0.22 * pulse;
      const {min, max} = bounds || {min: {x: -w * 0.35, z: -d * 0.35}, max: {x: w * 0.35, z: d * 0.35}};
      cutRing.position.set((max.x + min.x) / 2, cutY + 0.18, (max.z + min.z) / 2);
      cutRing.scale.set((max.x - min.x) / 2 + 5 * u, 1, (max.z - min.z) / 2 + 5 * u);
    }
    return t * 0.04;
  }

  // Extruder & X-gantry remain completely static parked at top for unobstructed viewing!
  function move() {
    bed.position.z = 0;
    bridge.position.y = parkY;
    beam.position.z = columnZ;
    carriage.position.x = 0;
  }

  function transparent(enabled) {
    for (const mat of materials) {
      mat.transparent = enabled;
      mat.opacity = enabled ? (mat === plateMat ? 0.14 : mat === ptfeMat ? 0.12 : 0.09) : (mat === ptfeMat ? 0.90 : 1);
      mat.depthWrite = !enabled;
      mat.needsUpdate = true;
    }
    plate.receiveShadow = !enabled;
    screenGlass.visible = !enabled;
    baseBadge.visible = !enabled;
    toolFace.visible = !enabled;
    if (cfs) cfs.frontLcd.visible = !enabled;
  }

  function setStatus(info) {
    screen.paint(info);
    if (info?.color) spool.coilMat.color.set(info.color);
  }

  move();
  return {bed, group, move, transparent, effects, setStatus};
}

// Reusable realistic Creality Filament System (CFS) 4-spool dry box for Combo models
function buildCfsUnit(parent, u, mountY, silverMat, darkMat, lidGlassMat) {
  const cfs = new T.Group();
  // Real CFS dimensions ~379 W × 314 D × 276 H (scaled proportionally)
  const cw = 296 * u, cd = 230 * u, chBase = 86 * u, chLid = 104 * u;
  cfs.position.set(0, mountY, -6 * u);
  parent.add(cfs);

  const tub = new T.Mesh(new RoundedBoxGeometry(cw, chBase, cd, 3, 12 * u), silverMat);
  tub.position.set(0, chBase / 2, 0);
  tub.castShadow = true; tub.receiveShadow = true;
  cfs.add(tub);

  const seam = new T.Mesh(new RoundedBoxGeometry(cw + 2 * u, 8 * u, cd + 2 * u, 2, 4 * u), darkMat);
  seam.position.set(0, chBase, 0);
  cfs.add(seam);

  const lcdCanvas = document.createElement('canvas');
  lcdCanvas.width = 256; lcdCanvas.height = 96;
  const ctx = lcdCanvas.getContext('2d');
  ctx.fillStyle = '#0c1116'; ctx.fillRect(0, 0, 256, 96);
  ctx.fillStyle = '#20d160'; ctx.font = 'bold 22px system-ui, sans-serif'; ctx.fillText('CFS', 18, 34);
  ctx.fillStyle = '#92a5b6'; ctx.font = '14px system-ui, sans-serif'; ctx.fillText('4-SLOT DRY BOX', 18, 66);
  ctx.fillStyle = '#f2f6fa'; ctx.font = 'bold 24px system-ui, sans-serif'; ctx.textAlign = 'right';
  ctx.fillText('24°C  19%', 240, 56);
  const lcdTex = new T.CanvasTexture(lcdCanvas); lcdTex.colorSpace = T.SRGBColorSpace;
  const frontBezel = new T.Mesh(new RoundedBoxGeometry(108 * u, 36 * u, 5 * u, 2, 4 * u), darkMat);
  frontBezel.position.set(0, chBase * 0.56, cd / 2 + 1.5 * u);
  cfs.add(frontBezel);
  const frontLcd = new T.Mesh(new T.PlaneGeometry(98 * u, 28 * u), new T.MeshBasicMaterial({map: lcdTex}));
  frontLcd.position.set(0, chBase * 0.56, cd / 2 + 4.3 * u);
  cfs.add(frontLcd);

  const spoolColors = ['#18ba52', '#ff7a00', '#e6ebf0', '#2b82f6'];
  const flangeMat = new T.MeshStandardMaterial({color: 0x262b31, roughness: 0.65, metalness: 0.15});
  const slotSpacing = (cw - 56 * u) / 4;
  for (let i = 0; i < 4; i++) {
    const sx = -(3 * slotSpacing) / 2 + i * slotSpacing;
    const sy = chBase + 38 * u;
    const coilMat = new T.MeshStandardMaterial({color: spoolColors[i], roughness: 0.48, metalness: 0.04});
    const coil = new T.Mesh(new T.CylinderGeometry(62 * u, 62 * u, 39 * u, 28), coilMat);
    coil.rotation.z = Math.PI / 2; coil.position.set(sx, sy, -8 * u);
    cfs.add(coil);
    for (const dx of [-20.5 * u, 20.5 * u]) {
      const fl = new T.Mesh(new T.CylinderGeometry(70 * u, 70 * u, 3 * u, 28), flangeMat);
      fl.rotation.z = Math.PI / 2; fl.position.set(sx + dx, sy, -8 * u);
      cfs.add(fl);
    }
    const led = new T.Mesh(new T.BoxGeometry(10 * u, 2.5 * u, 1.5 * u),
      new T.MeshBasicMaterial({color: i === 0 ? 0x20d160 : 0x5c6f7e}));
    led.position.set(sx, chBase - 14 * u, cd / 2 + 1.2 * u);
    cfs.add(led);
  }

  const lid = new T.Mesh(new RoundedBoxGeometry(cw - 4 * u, chLid, cd - 4 * u, 4, 18 * u), lidGlassMat);
  lid.position.set(0, chBase + chLid / 2 + 2 * u, 0);
  lid.castShadow = false;
  cfs.add(lid);

  const lip = new T.Mesh(new RoundedBoxGeometry(cw * 0.45, 5 * u, 8 * u, 2, 2 * u), darkMat);
  lip.position.set(0, chBase + 10 * u, cd / 2 + 2 * u);
  cfs.add(lip);

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const ft = new T.Mesh(new T.CylinderGeometry(10 * u, 11 * u, 6 * u, 16), darkMat);
      ft.position.set(sx * (cw / 2 - 26 * u), -2.5 * u, sz * (cd / 2 - 26 * u));
      cfs.add(ft);
    }
  }
  return {cfs, frontLcd};
}

// =============================================================================
// 2. Dedicated Creality CoreXY Rig
//    Covers: k2_combo, k1_enclosed, k1_open (K1 SE), sermoon_pro (D3/V1/M300/Z2/mBox)
// =============================================================================
function buildCrealityCoreXYRig(scene, layout, light) {
  const {width: w, depth: d, height: h, unit: u, cx, cy, outline, modelName, variant, hasCfs} = layout;
  const isK2 = variant === 'k2_combo';
  const isK1Open = variant === 'k1_open';
  const isSermoon = variant === 'sermoon_pro';
  const group = new T.Group(), bed = new T.Group(), bridge = new T.Group();
  const beam = new T.Group(), carriage = new T.Group();
  group.add(bed, bridge);
  bridge.add(beam);
  beam.add(carriage);
  scene.add(group);

  const tiBody = new T.MeshStandardMaterial({
    color: isSermoon ? 0xd2d8de : (isK2 ? 0x61676f : (isK1Open ? 0x262b31 : 0x3b414a)),
    metalness: isSermoon ? 0.25 : (isK2 ? 0.50 : 0.42),
    roughness: isSermoon ? 0.36 : (isK2 ? 0.34 : 0.38),
  });
  const sidePanel = new T.MeshStandardMaterial({
    color: isSermoon ? 0xe1e6eb : (isK2 ? 0x454b53 : 0x2c3239),
    metalness: isSermoon ? 0.14 : 0.40,
    roughness: isSermoon ? 0.42 : 0.42,
  });
  const silver = new T.MeshStandardMaterial({color: 0xb2bac2, metalness: 0.68, roughness: 0.26});
  const graphite = new T.MeshStandardMaterial({color: 0x1b1f25, metalness: 0.16, roughness: 0.62});
  const glass = new T.MeshStandardMaterial({
    color: 0x708b9e, metalness: 0.16, roughness: 0.08,
    transparent: true, opacity: isK2 ? 0.16 : 0.20, depthWrite: false, side: T.DoubleSide,
  });
  const cfsLidGlass = new T.MeshStandardMaterial({
    color: 0x8ea6b8, metalness: 0.10, roughness: 0.08,
    transparent: true, opacity: 0.26, depthWrite: false, side: T.DoubleSide,
  });
  const accentLed = new T.MeshBasicMaterial({color: light ? 0x008959 : 0x20d160});
  const whiteLed = new T.MeshBasicMaterial({color: 0xf0f7ff});

  const add = (parent, geom, mat, x = 0, y = 0, z = 0) => {
    const m = new T.Mesh(geom, mat);
    m.position.set(x, y, z);
    m.castShadow = true; m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const rbox = (parent, mat, bw, bh, bd, x, y, z, r = 0) =>
    add(parent, r > 0 ? new RoundedBoxGeometry(bw, bh, bd, 3, r) : new T.BoxGeometry(bw, bh, bd), mat, x, y, z);
  const cyl = (parent, mat, rt, rb, len, x, y, z, axis = 'y') => {
    const m = add(parent, new T.CylinderGeometry(rt, rb, len, 18), mat, x, y, z);
    if (axis === 'x') m.rotation.z = Math.PI / 2;
    if (axis === 'z') m.rotation.x = Math.PI / 2;
    return m;
  };

  const ow = w + (isK2 ? 82 : isSermoon ? 86 : 66) * u;
  const od = d + (isK2 ? 78 : isSermoon ? 82 : 60) * u;
  const topY = h + 60 * u;
  const baseY = -28 * u;
  const colW = (isK2 ? 32 : isSermoon ? 34 : 20) * u;
  const innerH = topY - baseY - 24 * u;
  const midY = (topY + baseY) / 2;

  rbox(group, isSermoon ? tiBody : graphite, ow, isK2 ? 40 * u : 28 * u, od, 0, baseY - 12 * u, 0, isSermoon ? 14 * u : (isK2 ? 10 * u : 6 * u));
  rbox(group, tiBody, ow, isK2 ? 32 * u : 24 * u, od, 0, topY, 0, isSermoon ? 14 * u : (isK2 ? 8 * u : 5 * u));
  rbox(group, graphite, ow - 44 * u, 4 * u, od - 44 * u, 0, topY + 15 * u, 0, 2 * u);

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      rbox(group, tiBody, colW, topY - baseY + 12 * u, colW,
        sx * (ow / 2 - colW / 2), midY, sz * (od / 2 - colW / 2), isSermoon ? 12 * u : (isK2 ? 8 * u : 4 * u));
      cyl(group, graphite, 14 * u, 16 * u, 10 * u,
        sx * (ow / 2 - 28 * u), baseY - (isK2 ? 35 : 29) * u, sz * (od / 2 - 28 * u));
    }
  }

  // Side/Rear enclosures differ authentically across K2, K1, K1 SE (open), Sermoon (white cabinet)!
  if (isK2 || isSermoon) {
    for (const sx of [-1, 1]) {
      rbox(group, sidePanel, 5 * u, innerH + 6 * u, od - colW * 1.6, sx * (ow / 2 - 6 * u), midY, 0, 2 * u);
      if (isK2) {
        for (let i = 0; i < 4; i++) {
          rbox(group, graphite, 2 * u, innerH * 0.24, 6 * u, sx * (ow / 2 - 3 * u), baseY + 58 * u, -42 * u + i * 24 * u, 1 * u);
        }
      }
    }
    rbox(group, sidePanel, ow - colW * 1.6, innerH + 6 * u, 6 * u, 0, midY, -(od / 2 - 6 * u), 2 * u);
    rbox(group, whiteLed, ow * 0.62, 3.5 * u, 5 * u, 0, topY - 18 * u, od / 2 - 24 * u, 1 * u);
  } else if (!isK1Open) {
    for (const sx of [-1, 1]) {
      const sg = add(group, new T.PlaneGeometry(od - colW * 2, innerH), glass, sx * (ow / 2 - 4 * u), midY, 0);
      sg.rotation.y = Math.PI / 2; sg.castShadow = false;
    }
    const bg = add(group, new T.PlaneGeometry(ow - colW * 2, innerH), glass, 0, midY, -(od / 2 - 4 * u));
    bg.castShadow = false;
  }

  // Dual Z leadscrews inside chamber
  for (const sx of [-1, 1]) {
    cyl(group, silver, 4.2 * u, 4.2 * u, innerH, sx * (w / 2 + 12 * u), midY - 6 * u, 0, 'y');
  }

  // Framed front glass door (skipped on open-frame K1 SE!)
  if (!isK1Open) {
    const doorW = ow - colW * 2 - 4 * u;
    const doorH = innerH + 2 * u;
    const doorZ = od / 2 - 1.5 * u;
    const frontGlass = add(group, new T.PlaneGeometry(doorW, doorH), glass, 0, midY, doorZ);
    frontGlass.castShadow = false;
    const fThick = isSermoon ? 10 * u : 7 * u;
    rbox(group, graphite, doorW + fThick, fThick, 4 * u, 0, midY + doorH / 2 - fThick / 2, doorZ, 1 * u);
    rbox(group, graphite, doorW + fThick, fThick, 4 * u, 0, midY - doorH / 2 + fThick / 2, doorZ, 1 * u);
    rbox(group, graphite, fThick, doorH, 4 * u, -doorW / 2 + fThick / 2, midY, doorZ, 1 * u);
    rbox(group, graphite, fThick, doorH, 4 * u, doorW / 2 - fThick / 2, midY, doorZ, 1 * u);

    if (isK2) {
      for (const hy of [midY + doorH * 0.30, midY - doorH * 0.30]) {
        rbox(group, tiBody, 14 * u, 28 * u, 10 * u, -doorW / 2 - 1 * u, hy, doorZ + 2 * u, 2 * u);
      }
      const hx = doorW / 2 - 10 * u;
      rbox(group, tiBody, 14 * u, 138 * u, 12 * u, hx, midY, doorZ + 12 * u, 4 * u);
      rbox(group, silver, 8 * u, 124 * u, 4 * u, hx, midY, doorZ + 18 * u, 2 * u);
      for (const hy of [midY + 52 * u, midY - 52 * u]) {
        rbox(group, graphite, 10 * u, 12 * u, 14 * u, hx, hy, doorZ + 6 * u, 2 * u);
      }
    } else if (isSermoon) {
      rbox(group, graphite, 10 * u, 54 * u, 10 * u, doorW / 2 - 10 * u, midY, doorZ + 6 * u, 3 * u);
    } else {
      rbox(group, silver, ow * 0.40, 6 * u, 8 * u, 0, topY + 14 * u, od / 2 - 14 * u, 2 * u);
      rbox(group, silver, 8 * u, 74 * u, 10 * u, doorW / 2 - 8 * u, midY, doorZ + 7 * u, 2 * u);
    }
  }

  const screenLabel = modelName || (isK2 ? 'Creality K2 Plus' : isSermoon ? 'Sermoon' : 'Creality K1');
  const screen = createCrealityScreen(screenLabel, false);
  const screenMount = new T.Group();
  if (isK2) {
    screenMount.position.set(ow * 0.25, topY + 2 * u, od / 2 + 12 * u);
    screenMount.rotation.x = -0.22;
  } else {
    screenMount.position.set(ow * 0.25, baseY - 12 * u, od / 2 + 12 * u);
    screenMount.rotation.x = -0.35;
  }
  group.add(screenMount);
  rbox(screenMount, graphite, 88 * u, 56 * u, 8 * u, 0, 0, 0, 4 * u);
  const screenGlass = new T.Mesh(new T.PlaneGeometry(80 * u, 48 * u), new T.MeshBasicMaterial({map: screen.tex}));
  screenGlass.position.set(0, 0, 4.4 * u);
  screenMount.add(screenGlass);

  const bc = document.createElement('canvas'); bc.width = 512; bc.height = 80;
  const bctx = bc.getContext('2d');
  bctx.fillStyle = isSermoon ? '#1c242c' : '#f2f6fa'; bctx.font = 'bold 36px system-ui, sans-serif';
  bctx.textAlign = 'left'; bctx.textBaseline = 'middle';
  bctx.fillText(screenLabel.toUpperCase(), 16, 40);
  const btex = new T.CanvasTexture(bc); btex.colorSpace = T.SRGBColorSpace;
  const badgeMesh = new T.Mesh(new T.PlaneGeometry(156 * u, 24 * u), new T.MeshBasicMaterial({map: btex, transparent: true, opacity: 0.94}));
  badgeMesh.position.set(-ow * 0.22, topY + 1 * u, od / 2 + 1.2 * u);
  group.add(badgeMesh);

  let cfs = null;
  if (hasCfs && !isSermoon) {
    cfs = buildCfsUnit(group, u, topY + 19 * u, tiBody, graphite, cfsLidGlass);
    const backPtfe = new T.CatmullRomCurve3([
      new T.Vector3(0, topY + 60 * u, -(od / 2 - 28 * u)),
      new T.Vector3(0, topY + 42 * u, -(od / 2 + 26 * u)),
      new T.Vector3(0, topY - 40 * u, -(od / 2 + 18 * u)),
      new T.Vector3(0, topY - 72 * u, -(od / 2 + 2 * u)),
    ]);
    add(group, new T.TubeGeometry(backPtfe, 24, 2.4 * u, 8, false), new T.MeshStandardMaterial({color: 0xdde5ea, roughness: 0.4, transparent: true, opacity: 0.85}));
  }

  const plateTex = createBuildPlateTexture(w, d, 'CAUTION: HOT', `${w}×${d}×${h}mm³`);
  const shape = new T.Shape(outline.map(([x, y]) => new T.Vector2(x - cx, y - cy)));
  const face = new T.ShapeGeometry(shape);
  const posAttr = face.getAttribute('position'), uvAttr = face.getAttribute('uv');
  for (let i = 0; i < posAttr.count; i++) uvAttr.setXY(i, posAttr.getX(i) / w + 0.5, posAttr.getY(i) / d + 0.5);
  const plateMat = new T.MeshStandardMaterial({map: plateTex, roughness: 0.52, metalness: 0.14, side: T.FrontSide});
  const plate = add(bed, face, plateMat, 0, -0.06 * u, 0);
  plate.rotation.x = -Math.PI / 2; plate.castShadow = false; plate.receiveShadow = true;
  const deck = add(bed, new T.ExtrudeGeometry(shape, {depth: 7 * u, bevelEnabled: false}), graphite, 0, -7.2 * u, 0);
  deck.rotation.x = -Math.PI / 2;

  const parkY = topY - 66 * u;
  bridge.position.y = parkY;
  beam.position.z = -d * 0.20;
  carriage.position.x = 0;
  rbox(beam, silver, ow - colW * 2 - 4 * u, 13 * u, 13 * u, 0, 26 * u, 0, 2 * u);
  rbox(carriage, graphite, 48 * u, 56 * u, 40 * u, 0, 26 * u, 0, 8 * u);
  rbox(carriage, silver, 40 * u, 38 * u, 6 * u, 0, 26 * u, 19 * u, 4 * u);
  rbox(carriage, accentLed, 16 * u, 4 * u, 1.5 * u, 0, 40 * u, 22.4 * u, 1 * u);

  const materials = new Set();
  group.traverse(obj => {
    if (obj.material && obj.material !== glass && obj.material !== cfsLidGlass &&
        obj !== screenGlass && obj !== badgeMesh && obj !== cfs?.frontLcd) {
      materials.add(obj.material);
    }
  });

  function effects(active, t) {
    accentLed.color.setHex(light ? 0x008959 : 0x20d160);
    return active ? t * 0.04 : undefined;
  }
  function move() {
    bed.position.z = 0;
    bridge.position.y = parkY;
    beam.position.z = -d * 0.20;
    carriage.position.x = 0;
  }
  function transparent(enabled) {
    for (const mat of materials) {
      mat.transparent = enabled;
      mat.opacity = enabled ? (mat === plateMat ? 0.14 : 0.10) : 1;
      mat.depthWrite = !enabled;
      mat.needsUpdate = true;
    }
    plate.receiveShadow = !enabled;
    screenGlass.visible = !enabled;
    badgeMesh.visible = !enabled;
    if (cfs) cfs.frontLcd.visible = !enabled;
  }
  function setStatus(info) { screen.paint(info); }

  move();
  return {bed, group, move, transparent, effects, setStatus};
}

// =============================================================================
// 3. Dedicated Creality Ender-5 Open-Frame Extrusion Cube Rig
//    Covers: Ender-5 Max / Plus / S1 / Sonic_Ender-5 S1
// =============================================================================
function buildCrealityEnder5Rig(scene, layout, light) {
  const {width: w, depth: d, height: h, unit: u, cx, cy, outline, modelName} = layout;
  const group = new T.Group(), bed = new T.Group(), bridge = new T.Group();
  const beam = new T.Group(), carriage = new T.Group();
  group.add(bed, bridge); bridge.add(beam); beam.add(carriage); scene.add(group);

  const blackAlu = new T.MeshStandardMaterial({color: 0x20242a, metalness: 0.42, roughness: 0.46});
  const silver = new T.MeshStandardMaterial({color: 0xaab2ba, metalness: 0.68, roughness: 0.28});
  const accentLed = new T.MeshBasicMaterial({color: light ? 0x008959 : 0x20d160});
  const add = (parent, geom, mat, x = 0, y = 0, z = 0) => {
    const m = new T.Mesh(geom, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m;
  };
  const rbox = (p, m, bw, bh, bd, x, y, z, r = 0) => add(p, r ? new RoundedBoxGeometry(bw, bh, bd, 2, r) : new T.BoxGeometry(bw, bh, bd), m, x, y, z);

  const ow = w + 76 * u, od = d + 76 * u, topY = h + 46 * u, baseY = -26 * u, ex = 16 * u;
  const midY = (topY + baseY) / 2;
  // 4 vertical corner extrusions
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      rbox(group, blackAlu, ex, topY - baseY + ex, ex, sx * (ow / 2 - ex / 2), midY, sz * (od / 2 - ex / 2), 2 * u);
    }
    // Top & bottom side rails
    rbox(group, blackAlu, ex, ex, od, sx * (ow / 2 - ex / 2), topY, 0, 2 * u);
    rbox(group, blackAlu, ex, ex, od, sx * (ow / 2 - ex / 2), baseY, 0, 2 * u);
  }
  // Top & bottom front/rear crossbeams
  for (const sz of [-1, 1]) {
    rbox(group, blackAlu, ow, ex, ex, 0, topY, sz * (od / 2 - ex / 2), 2 * u);
    rbox(group, blackAlu, ow, ex, ex, 0, baseY, sz * (od / 2 - ex / 2), 2 * u);
  }
  // Lower control plinth box
  rbox(group, blackAlu, ow - 8 * u, 38 * u, od * 0.42, 0, baseY - 22 * u, od * 0.24, 5 * u);
  // Dual Z leadscrews at left/right middle
  for (const sx of [-1, 1]) {
    const rod = add(group, new T.CylinderGeometry(4 * u, 4 * u, topY - baseY - 24 * u, 16), silver, sx * (w / 2 + 16 * u), midY, -8 * u);
    rod.castShadow = true;
  }
  // Right-side angled 4.3" touchscreen
  const screen = createCrealityScreen(modelName || 'Ender-5', false);
  const sm = new T.Group(); sm.position.set(ow * 0.26, baseY - 12 * u, od / 2 + 14 * u); sm.rotation.x = -0.42; group.add(sm);
  rbox(sm, blackAlu, 78 * u, 50 * u, 6 * u, 0, 0, 0, 3 * u);
  const screenGlass = new T.Mesh(new T.PlaneGeometry(70 * u, 42 * u), new T.MeshBasicMaterial({map: screen.tex}));
  screenGlass.position.set(0, 0, 3.3 * u); sm.add(screenGlass);

  // Build plate (y = -0.06u)
  const plateTex = createBuildPlateTexture(w, d, 'CAUTION: HOT', `${w}×${d}×${h}mm³`);
  const shape = new T.Shape(outline.map(([x, y]) => new T.Vector2(x - cx, y - cy)));
  const face = new T.ShapeGeometry(shape);
  const posAttr = face.getAttribute('position'), uvAttr = face.getAttribute('uv');
  for (let i = 0; i < posAttr.count; i++) uvAttr.setXY(i, posAttr.getX(i) / w + 0.5, posAttr.getY(i) / d + 0.5);
  const plateMat = new T.MeshStandardMaterial({map: plateTex, roughness: 0.52, metalness: 0.14, side: T.FrontSide});
  const plate = add(bed, face, plateMat, 0, -0.06 * u, 0); plate.rotation.x = -Math.PI / 2; plate.castShadow = false;
  const deck = add(bed, new T.ExtrudeGeometry(shape, {depth: 6 * u, bevelEnabled: false}), blackAlu, 0, -6.2 * u, 0); deck.rotation.x = -Math.PI / 2;

  // Top CoreXY gantry & toolhead parked static
  const parkY = topY - 40 * u;
  bridge.position.y = parkY; beam.position.z = -d * 0.22; carriage.position.x = 0;
  rbox(beam, silver, ow - ex * 2, 12 * u, 12 * u, 0, 26 * u, 0, 2 * u);
  rbox(carriage, blackAlu, 42 * u, 48 * u, 34 * u, 0, 24 * u, 0, 6 * u);
  rbox(carriage, accentLed, 14 * u, 3 * u, 1.5 * u, 0, 38 * u, 18 * u, 1 * u);

  const materials = new Set(); group.traverse(obj => { if (obj.material && obj !== screenGlass) materials.add(obj.material); });
  return {
    bed, group,
    move() { bed.position.z = 0; bridge.position.y = parkY; beam.position.z = -d * 0.22; carriage.position.x = 0; },
    effects(active, t) { return active ? t * 0.04 : undefined; },
    transparent(en) {
      for (const mat of materials) { mat.transparent = en; mat.opacity = en ? (mat === plateMat ? 0.14 : 0.10) : 1; mat.depthWrite = !en; mat.needsUpdate = true; }
      plate.receiveShadow = !en; screenGlass.visible = !en;
    },
    setStatus(info) { screen.paint(info); },
  };
}

// =============================================================================
// 4. Dedicated Creality CR-30 45° Infinite Conveyor-Belt Printer Rig
// =============================================================================
function buildCrealityCR30Rig(scene, layout, light) {
  const {width: w, depth: d, height: h, unit: u, cx, cy, outline} = layout;
  const group = new T.Group(), bed = new T.Group();
  group.add(bed); scene.add(group);
  const blackAlu = new T.MeshStandardMaterial({color: 0x1e2228, metalness: 0.36, roughness: 0.48});
  const beltMat = new T.MeshStandardMaterial({color: 0x252a30, metalness: 0.08, roughness: 0.85});
  const redAccent = new T.MeshStandardMaterial({color: 0xc93b3b, roughness: 0.45});
  const silver = new T.MeshStandardMaterial({color: 0xaab2ba, metalness: 0.68, roughness: 0.28});
  const add = (p, g, m, x = 0, y = 0, z = 0) => { const mesh = new T.Mesh(g, m); mesh.position.set(x, y, z); mesh.castShadow = true; mesh.receiveShadow = true; p.add(mesh); return mesh; };
  const rbox = (p, m, bw, bh, bd, x, y, z, r = 0) => add(p, r ? new RoundedBoxGeometry(bw, bh, bd, 2, r) : new T.BoxGeometry(bw, bh, bd), m, x, y, z);

  // Heavy lower conveyor base frame + nylon rollers
  rbox(group, blackAlu, w + 88 * u, 44 * u, d + 40 * u, 0, -24 * u, 0, 6 * u);
  rbox(group, beltMat, w, 6 * u, d + 20 * u, 0, -3.2 * u, 0, 2 * u);
  for (const sz of [-1, 1]) {
    const roller = add(group, new T.CylinderGeometry(18 * u, 18 * u, w + 8 * u, 24), silver, 0, -14 * u, sz * (d / 2 + 12 * u));
    roller.rotation.z = Math.PI / 2;
  }
  // Iconic 45° tilted CoreXY gantry arch
  const tilt = new T.Group(); tilt.position.set(0, 6 * u, -d * 0.24); tilt.rotation.x = Math.PI / 4; group.add(tilt);
  for (const sx of [-1, 1]) {
    rbox(tilt, blackAlu, 22 * u, 240 * u, 24 * u, sx * (w / 2 + 24 * u), 110 * u, 0, 3 * u);
    rbox(tilt, redAccent, 6 * u, 210 * u, 25 * u, sx * (w / 2 + 24 * u), 110 * u, 0, 1 * u);
  }
  rbox(tilt, blackAlu, w + 70 * u, 24 * u, 24 * u, 0, 230 * u, 0, 3 * u);
  // Parked 45° printhead
  rbox(tilt, silver, w + 42 * u, 14 * u, 14 * u, 0, 180 * u, 14 * u, 2 * u);
  rbox(tilt, blackAlu, 42 * u, 46 * u, 36 * u, 0, 178 * u, 28 * u, 6 * u);

  // Subtle front control knob + screen
  const screen = createCrealityScreen('CR-30 Belt', true);
  const sm = new T.Group(); sm.position.set(w * 0.34, -22 * u, d / 2 + 24 * u); sm.rotation.x = -0.35; group.add(sm);
  rbox(sm, blackAlu, 72 * u, 44 * u, 6 * u, 0, 0, 0, 3 * u);
  const screenGlass = new T.Mesh(new T.PlaneGeometry(64 * u, 36 * u), new T.MeshBasicMaterial({map: screen.tex}));
  screenGlass.position.set(0, 0, 3.3 * u); sm.add(screenGlass);

  const materials = new Set(); group.traverse(obj => { if (obj.material && obj !== screenGlass) materials.add(obj.material); });
  return {
    bed, group, move() {}, effects(a, t) { return a ? t * 0.04 : undefined; },
    transparent(en) { for (const mat of materials) { mat.transparent = en; mat.opacity = en ? 0.12 : 1; mat.depthWrite = !en; mat.needsUpdate = true; } screenGlass.visible = !en; },
    setStatus(info) { screen.paint(info); },
  };
}

// =============================================================================
// 3. Dedicated Creality Bed-Slinger Rig (Ender-3 V3 / V3 Plus / SE / KE / CR-10)
//    Researched exterior specs:
//    - V3 / V3 Plus: matte dark-gray/black sculpted die-cast CoreXZ portal
//    - SE / KE / CR-10: clean matte black extruded dual-Z gantry
//    - Top spool holder + vertical filament spool
//    - Right-side angled 4.3" touchscreen (live progress & temps)
//    - Extruder parked STATIC at the top for unobstructed live model view
// =============================================================================
function buildCrealityBedSlingerRig(scene, layout, light) {
  const {width: w, depth: d, height: h, unit: u, cx, cy, outline, modelName} = layout;
  const isV3Unibody = /ender[- ]?3\s*v3(\s*plus)?$/i.test(modelName.trim());
  const group = new T.Group(), bed = new T.Group(), bridge = new T.Group();
  const beam = new T.Group(), carriage = new T.Group();
  group.add(bed, bridge);
  bridge.add(beam);
  beam.add(carriage);
  scene.add(group);

  const frameMat = new T.MeshStandardMaterial({
    color: isV3Unibody ? 0x3a4048 : 0x22262c,
    metalness: isV3Unibody ? 0.42 : 0.30,
    roughness: isV3Unibody ? 0.38 : 0.50,
  });
  const baseMat = new T.MeshStandardMaterial({color: 0x1b1f25, metalness: 0.16, roughness: 0.58});
  const silver = new T.MeshStandardMaterial({color: 0x9aa4ae, metalness: 0.65, roughness: 0.28});
  const ptfeMat = new T.MeshStandardMaterial({color: 0xe6edf0, roughness: 0.4, transparent: true, opacity: 0.88});
  const accentLed = new T.MeshBasicMaterial({color: light ? 0x008959 : 0x20d160});

  const add = (parent, geom, mat, x = 0, y = 0, z = 0) => {
    const m = new T.Mesh(geom, mat);
    m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true;
    parent.add(m); return m;
  };
  const rbox = (parent, mat, bw, bh, bd, x, y, z, r = 0) =>
    add(parent, r > 0 ? new RoundedBoxGeometry(bw, bh, bd, 3, r) : new T.BoxGeometry(bw, bh, bd), mat, x, y, z);

  const columnX = w / 2 + 22 * u, columnW = isV3Unibody ? 28 * u : 20 * u, columnD = 32 * u;
  const topY = h + 44 * u, baseTopY = -20 * u, baseH = 34 * u, baseBottomY = baseTopY - baseH;
  const baseW = columnX * 2 + 12 * u, baseD = d + 46 * u;

  rbox(group, baseMat, baseW, baseH, baseD, 0, baseTopY - baseH / 2, 0, 8 * u);
  rbox(group, accentLed, 26 * u, 2 * u, 1.5 * u, -baseW * 0.24, baseTopY - 8 * u, baseD / 2 - 1 * u, 0.8 * u);

  for (const sign of [-1, 1]) {
    rbox(group, frameMat, columnW, topY - baseTopY + 8 * u, columnD, sign * columnX, (topY + baseTopY) / 2, -6 * u, isV3Unibody ? 7 * u : 2 * u);
    // Iconic diagonal rear A-frame reinforcement tie-rods on large CR-10 / CR-M4 series!
    if (layout.variant === 'cr_m4_large') {
      const rodLen = Math.hypot(topY - baseTopY - 24 * u, d * 0.56);
      const rod = add(group, new T.CylinderGeometry(3.2 * u, 3.2 * u, rodLen, 12), silver,
        sign * (columnX - 2 * u), (topY + baseTopY) / 2 - 12 * u, d * 0.20);
      rod.rotation.x = Math.atan2(d * 0.56, topY - baseTopY - 24 * u);
    }
  }
  rbox(group, frameMat, columnX * 2 + columnW, 18 * u, 26 * u, 0, topY + 2 * u, -6 * u, isV3Unibody ? 6 * u : 2 * u);

  const spool = buildTopSpoolAssembly(group, u, topY + 12 * u, -6 * u, frameMat, baseMat, '#17b84f');

  // Right-side portrait 4.3" touchscreen
  const screen = createCrealityScreen(modelName || 'Ender-3 V3', true);
  const screenMount = new T.Group();
  screenMount.position.set(baseW / 2 + 34 * u, baseTopY - 8 * u, baseD / 2 - 18 * u);
  screenMount.rotation.x = -0.30;
  group.add(screenMount);
  rbox(screenMount, baseMat, 60 * u, 74 * u, 6 * u, 0, 0, 0, 4 * u);
  const screenGlass = new T.Mesh(new T.PlaneGeometry(52 * u, 66 * u), new T.MeshBasicMaterial({map: screen.tex}));
  screenGlass.position.set(0, 0, 3.3 * u);
  screenMount.add(screenGlass);

  // Build plate (y = -0.06u to prevent Z-fighting!)
  const plateTex = createBuildPlateTexture(w, d, 'CAUTION: HOT', `${w}×${d}×${h}mm³`);
  const shape = new T.Shape(outline.map(([x, y]) => new T.Vector2(x - cx, y - cy)));
  const face = new T.ShapeGeometry(shape);
  const posAttr = face.getAttribute('position'), uvAttr = face.getAttribute('uv');
  for (let i = 0; i < posAttr.count; i++) uvAttr.setXY(i, posAttr.getX(i) / w + 0.5, posAttr.getY(i) / d + 0.5);
  const plateMat = new T.MeshStandardMaterial({map: plateTex, roughness: 0.54, metalness: 0.14, side: T.FrontSide});
  const plate = add(bed, face, plateMat, 0, -0.06 * u, 0);
  plate.rotation.x = -Math.PI / 2; plate.castShadow = false; plate.receiveShadow = true;
  const deck = add(bed, new T.ExtrudeGeometry(shape, {depth: 4 * u, bevelEnabled: false}), baseMat, 0, -4.2 * u, 0);
  deck.rotation.x = -Math.PI / 2;

  // X-rail + toolhead parked STATIC at the top
  const parkY = topY - 76 * u;
  bridge.position.y = parkY;
  beam.position.z = -6 * u;
  carriage.position.x = 0;
  rbox(beam, silver, columnX * 2 - 4 * u, 14 * u, 12 * u, 0, 26 * u, 0, 2 * u);
  rbox(carriage, baseMat, 42 * u, 50 * u, 32 * u, 0, 28 * u, 4 * u, 7 * u);
  rbox(carriage, frameMat, 34 * u, 34 * u, 6 * u, 0, 28 * u, 18 * u, 4 * u);
  rbox(carriage, accentLed, 14 * u, 2.5 * u, 1.5 * u, 0, 42 * u, 21.5 * u, 1 * u);

  const ptfeCurve = new T.CatmullRomCurve3([
    new T.Vector3(0, parkY + 54 * u, -2 * u),
    new T.Vector3(4 * u, topY - 6 * u, 4 * u),
    spool.feedWorldPos.clone(),
  ]);
  add(group, new T.TubeGeometry(ptfeCurve, 24, 2.0 * u, 10, false), ptfeMat);

  const materials = new Set();
  group.traverse(obj => { if (obj.material && obj !== screenGlass) materials.add(obj.material); });

  const cutRing = new T.Group();
  bed.add(cutRing);
  const cutBand = add(cutRing, new T.RingGeometry(0.985, 1, 128), new T.MeshBasicMaterial({color: 0xff9238, transparent: true, opacity: 0.72, depthWrite: false, side: T.DoubleSide}), 0, 0, 0);
  cutBand.rotation.x = -Math.PI / 2;

  function effects(active, t, cutY, bounds) {
    cutRing.visible = active && cutY != null && cutY > 0.2;
    if (cutRing.visible) {
      const {min, max} = bounds || {min: {x: -w * 0.35, z: -d * 0.35}, max: {x: w * 0.35, z: d * 0.35}};
      cutRing.position.set((max.x + min.x) / 2, cutY + 0.18, (max.z + min.z) / 2);
      cutRing.scale.set((max.x - min.x) / 2 + 5 * u, 1, (max.z - min.z) / 2 + 5 * u);
    }
    return active ? t * 0.04 : undefined;
  }
  function move() {
    bed.position.z = 0;
    bridge.position.y = parkY;
    beam.position.z = -6 * u;
    carriage.position.x = 0;
  }
  function transparent(enabled) {
    for (const mat of materials) {
      mat.transparent = enabled;
      mat.opacity = enabled ? (mat === plateMat ? 0.14 : 0.10) : 1;
      mat.depthWrite = !enabled;
      mat.needsUpdate = true;
    }
    plate.receiveShadow = !enabled;
    screenGlass.visible = !enabled;
  }
  function setStatus(info) {
    screen.paint(info);
    if (info?.color) spool.coilMat.color.set(info.color);
  }

  move();
  return {bed, group, move, transparent, effects, setStatus};
}

// Replace this factory to change the mechanical styling. All dimensions and
// motions are local to the drawing. Nothing here describes a printable machine.
export function createRig(scene, layout, light) {
  if (layout.variant === 'creality_hi' || layout.isCrealityHi) {
    return buildCrealityHiRig(scene, layout, light);
  }
  if (layout.variant === 'cr30_belt') {
    return buildCrealityCR30Rig(scene, layout, light);
  }
  if (layout.variant === 'ender5_cube') {
    return buildCrealityEnder5Rig(scene, layout, light);
  }
  if (layout.isCrealityCoreXY) {
    return buildCrealityCoreXYRig(scene, layout, light);
  }
  if (layout.isCrealityBedSlinger) {
    return buildCrealityBedSlingerRig(scene, layout, light);
  }
  const {width:w,depth:d,height:h,unit:u,cx,cy,outline,tools,bedMoves}=layout;
  const group=new T.Group(), bed=new T.Group(), bridge=new T.Group();
  const beam=new T.Group(), carriage=new T.Group(), tips=[];
  group.add(bed,bridge);bridge.add(beam);beam.add(carriage);scene.add(group);
  const metal=(color,m=.36,r=.51)=>new T.MeshStandardMaterial({color,metalness:m,roughness:r});
  const aluminium=metal(0xaab6bb,.51,.35),facing=metal(0xdbe2e2,.28,.41);
  const graphite=metal(0x424c53),rubber=metal(0x19232a,.12,.72);
  const groove=metal(0x27323a),copper=metal(0xd79e58,.46,.35);
  const detail=new T.MeshBasicMaterial({color:light?0x008959:0x59e5a5});
  const part=(parent,geometry,material,x,y,z)=>{
    const mesh=new T.Mesh(geometry,material);
    mesh.position.set(x,y,z);parent.add(mesh);return mesh;
  };
  const box=(parent,mat,width,height,depth,x,y,z,r=0)=>
    part(parent,r?new RoundedBoxGeometry(width,height,depth,2,r):new T.BoxGeometry(width,height,depth),mat,x,y,z);
  const rod=(parent,mat,r,length,x,y,z,axis='y')=>{
    const mesh=part(parent,new T.CylinderGeometry(r,r,length,20),mat,x,y,z);
    if(axis==='x')mesh.rotation.z=Math.PI/2;
    if(axis==='z')mesh.rotation.x=Math.PI/2;
    return mesh;
  };

  const trackWidth=w+37*u, columnX=w/2+18*u, columnZ=bedMoves?0:-d/2+5*u;
  const top=h+46*u, base=-20*u;
  const deckWidth=w+16*u, deckDepth=d+11*u;
  for(const sign of [-1,1]){
    const x=sign*columnX;
    box(group,graphite,16*u,top-base,17*u,x,(top+base)/2,columnZ,2*u);
    box(group,aluminium,12*u,top-base-6*u,2*u,x,(top+base)/2,columnZ+8*u);
    box(group,groove,5*u,top-base-6*u,1*u,x,(top+base)/2,columnZ+9.4*u);
    rod(group,aluminium,1.7*u,top-base-11*u,x,top/2+base/2,columnZ+11*u);
    box(group,rubber,18*u,5*u,20*u,x,top,columnZ,1.4*u);
    box(group,rubber,22*u,15*u,32*u,x,base+3*u,columnZ,2*u);
    box(group,graphite,12*u,13*u,deckDepth,x,base,0,1.5*u);
    for(const front of [-1,1]){
      box(group,rubber,19*u,8*u,24*u,x,base-8*u,front*(d/2-7*u),2*u);
      if(sign<0)box(group,graphite,trackWidth,15*u,13*u,0,base,front*(d/2-u),2*u);
    }
    box(bridge,graphite,21*u,22*u,26*u,x,26*u,columnZ+4*u,2*u);
    box(bridge,aluminium,15*u,13*u,2*u,x,27*u,columnZ+17*u,1*u);
    if(bedMoves){
      rod(group,aluminium,2*u,deckDepth,sign*w*.32,-10*u,0,'z');
      box(bed,graphite,14*u,9*u,d*.6,sign*w*.32,-9*u,0,2*u);
    }else{
      box(bridge,graphite,9*u,10*u,d+9*u,x,28*u,0,1.5*u);
      rod(bridge,aluminium,2.3*u,d+12*u,x,34*u,0,'z');
      box(bridge,rubber,13*u,16*u,12*u,x,29*u,d/2+2*u,1.8*u);
    }
    box(beam,groove,17*u,20*u,22*u,x,30*u,0,2*u);
    rod(beam,aluminium,3.6*u,1.5*u,x,31*u,11*u,'z');
    rod(beam,rubber,1.4*u,2*u,x,31*u,11*u,'z');
  }
  box(group,aluminium,trackWidth,8*u,10*u,0,top-4*u,columnZ-3*u,1.2*u);
  box(group,groove,trackWidth-12*u,2*u,2*u,0,top-4*u,columnZ+2.3*u);
  box(group,groove,deckWidth,4*u,deckDepth*.94,0,base+1*u,0,2*u);
  box(group,rubber,w*.4,3*u,2*u,0,base,d/2+6*u,.9*u);
  box(group,detail,16*u,1.5*u,1*u,w*.4,base,d/2+6*u,.3*u);

  const surface=document.createElement('canvas');surface.width=surface.height=768;
  const c=surface.getContext('2d');
  const fill=c.createLinearGradient(0,0,700,768);
  fill.addColorStop(0,'#68767b');fill.addColorStop(1,'#343f46');
  c.fillStyle=fill;c.fillRect(0,0,768,768);
  const step=Math.pow(10,Math.floor(Math.log10(Math.min(w,d)/9)));
  for(const [len,axis] of [[w,0],[d,1]]){
    const pitch=Math.max(step, Math.ceil(len/(21*step))*step);
    for(let j=0;j<len/pitch;j++){
      const t=j*pitch/len*768;
      c.strokeStyle=j%5?'#d6e4e544':'#d6e4e588';c.lineWidth=j%5?1:1.6;
      c.beginPath();c.moveTo(axis?0:t,axis?768-t:0);c.lineTo(axis?768:t,axis?768-t:768);c.stroke();
    }
  }
  const texture=new T.CanvasTexture(surface);texture.colorSpace=T.SRGBColorSpace;
  texture.anisotropy=4;
  const shape=new T.Shape(outline.map(([x,y])=>new T.Vector2(x-cx,y-cy)));
  const face=new T.ShapeGeometry(shape);
  const pos=face.getAttribute('position'),uv=face.getAttribute('uv');
  for(let i=0;i<pos.count;i++)uv.setXY(i,pos.getX(i)/w+.5,pos.getY(i)/d+.5);
  const plate=part(bed,face,new T.MeshStandardMaterial({map:texture,roughness:.8,side:T.FrontSide}),0,-0.06*u,0);
  plate.rotation.x=-Math.PI/2;plate.receiveShadow=true;
  const deck=part(bed,new T.ExtrudeGeometry(shape,{depth:5*u,bevelEnabled:false}),graphite,0,-5.2*u,0);
  deck.rotation.x=-Math.PI/2;
  const rim=new T.LineLoop(new T.BufferGeometry().setFromPoints(outline.map(([x,y])=>
    new T.Vector3(x-cx,.05*u,cy-y))),new T.LineBasicMaterial({color:0x9eafb1}));
  bed.add(rim);

  box(beam,graphite,trackWidth,10*u,8*u,0,29*u,-4*u,1.1*u);
  rod(beam,aluminium,2.6*u,trackWidth,0,36*u,0,'x');
  rod(beam,aluminium,1.65*u,trackWidth,0,24*u,1*u,'x');
  const allX=tools.map(t=>t.offset[0]), allY=tools.map(t=>t.offset[1]);
  const left=Math.min(0,...allX), right=Math.max(0,...allX);
  const front=Math.min(0,...allY),back=Math.max(0,...allY);
  const cw=Math.max(33*u,right-left+19*u), cd=Math.max(21*u,back-front+15*u);
  const midX=(left+right)/2,midZ=-(front+back)/2;
  box(carriage,rubber,cw+3*u,25*u,cd+4*u,midX,28*u,midZ,3.5*u);
  box(carriage,facing,cw,21*u,cd,midX,28*u,midZ+3.8*u,2.5*u);
  box(carriage,groove,cw-5*u,16*u,2*u,midX,28*u,midZ+cd/2+4*u,1*u);
  const vents=Math.min(18,Math.round(cw/u/4));
  for(let i=0;i<vents;i++)box(carriage,graphite,1.3*u,10*u,1.2*u,
    midX+(i-(vents-1)/2)*3*u,28*u,midZ+cd/2+5.4*u,.4*u);
  box(carriage,detail,10*u,1.3*u,1*u,midX,38*u,midZ+cd/2+4*u,.4*u);
  const scale=Math.min(u,.76*w/Math.max(1,tools.length)/12);
  for(const tool of tools){
    const [x,y]=tool.offset;
    const size=T.MathUtils.clamp(Math.sqrt((tool.diameter_mm||.4)/.4),.65,1.4);
    rod(carriage,aluminium,4.1*scale,8*u,x,13*u,-y);
    box(carriage,graphite,10*scale,5.5*u,10*scale,x,8.4*u,-y,1*u);
    const tip=part(carriage,new T.CylinderGeometry(3.6*scale,size*scale,5.5*u,18),copper,x,2.75*u,-y);
    const ring=rod(carriage,detail,4.4*scale,1.5*u,x,12.4*u,-y);
    tips.push({tip,ring});
  }
  const materials=new Set();
  group.traverse(obj=>{if(obj.material)materials.add(obj.material)});
  const cutRing=new T.Group();
  bed.add(cutRing);
  const cut=part(cutRing,new T.RingGeometry(0.985,1,128),new T.MeshBasicMaterial({color:0xff9238,transparent:true,opacity:0.75,depthWrite:false,side:T.DoubleSide}),0,0,0);
  cut.rotation.x=-Math.PI/2;
  function effects(active,t,cutY,bounds){
    cutRing.visible=active&&cutY!=null&&cutY>0.2;
    if(cutRing.visible){
      const {min,max}=bounds||{min:{x:-w*.39,z:-d*.39},max:{x:w*.39,z:d*.39}};
      cutRing.position.set((max.x+min.x)/2,cutY+.18,(max.z+min.z)/2);
      cutRing.scale.set((max.x-min.x)/2+6*u,1,(max.z-min.z)/2+6*u);
    }
    return active?t*.04:undefined;
  }
  const parkY=top-76*u;
  function move(){
    bed.position.z=0;
    carriage.position.x=0;
    bridge.position.y=parkY;
    beam.position.z=columnZ;
  }
  function transparent(enabled){
    for(const mat of materials){
      mat.transparent=enabled;
      mat.opacity=enabled ? (mat===plate.material ? .12 : mat===rim.material ? .46 : .105) : 1;
      mat.depthWrite=!enabled;
      mat.needsUpdate=true;
    }
    plate.receiveShadow=!enabled;
  }
  move();
  return {bed,group,move,transparent,effects};
}
