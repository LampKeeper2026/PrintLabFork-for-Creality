import * as T from 'three';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import {pose} from './printerMotion';

// Dedicated Creality Hi (260x260x300 mm, die-cast aluminum alloy unibody) rig.
// Decoupled X/Y/Z display: the Epoxy Resin Plate stays centered cleanly over the
// base housing while the toolhead moves smoothly in X/Z/Y above the live print.
function buildCrealityHiRig(scene, layout, light) {
  const {width: w, depth: d, height: h, unit: u, cx, cy, outline, tools} = layout;
  const group = new T.Group(), bed = new T.Group(), bridge = new T.Group();
  const beam = new T.Group(), carriage = new T.Group(), tips = [];
  group.add(bed, bridge);
  bridge.add(beam);
  beam.add(carriage);
  scene.add(group);

  // Authentic Creality Hi finishes: matte champagne/light-silver die-cast aluminum + charcoal trim
  const silver = new T.MeshStandardMaterial({color: 0xc2cbd2, metalness: 0.38, roughness: 0.38});
  const silverLight = new T.MeshStandardMaterial({color: 0xd9e0e5, metalness: 0.24, roughness: 0.36});
  const silverDark = new T.MeshStandardMaterial({color: 0x7e8891, metalness: 0.45, roughness: 0.40});
  const graphite = new T.MeshStandardMaterial({color: 0x262d35, metalness: 0.16, roughness: 0.56});
  const charcoal = new T.MeshStandardMaterial({color: 0x171c22, metalness: 0.10, roughness: 0.72});
  const chrome = new T.MeshStandardMaterial({color: 0xe1e7ec, metalness: 0.88, roughness: 0.16});
  const copper = new T.MeshStandardMaterial({color: 0xd99b52, metalness: 0.62, roughness: 0.28});
  const ptfeMat = new T.MeshStandardMaterial({
    color: 0xedf2f4, metalness: 0.0, roughness: 0.40, transparent: true, opacity: 0.86,
  });
  const accentLed = new T.MeshBasicMaterial({color: light ? 0x008959 : 0x59e5a5});
  const workLed = new T.MeshBasicMaterial({color: 0xfff5dc});

  const add = (parent, geom, mat, x = 0, y = 0, z = 0) => {
    const mesh = new T.Mesh(geom, mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const rbox = (parent, mat, bw, bh, bd, x, y, z, r = 0, seg = 3) =>
    add(parent, r > 0 ? new RoundedBoxGeometry(bw, bh, bd, seg, r) : new T.BoxGeometry(bw, bh, bd), mat, x, y, z);
  const cyl = (parent, mat, rt, rb, len, x, y, z, axis = 'y', segs = 24) => {
    const mesh = add(parent, new T.CylinderGeometry(rt, rb, len, segs), mat, x, y, z);
    if (axis === 'x') mesh.rotation.z = Math.PI / 2;
    if (axis === 'z') mesh.rotation.x = Math.PI / 2;
    return mesh;
  };

  // True Creality Hi overall envelope proportions (~409 W x 392 D x 477 H)
  const columnX = w / 2 + 28 * u;      // ±158 mm (inner clearance ~290 mm)
  const columnW = 30 * u;              // Sleek sculpted die-cast side upright
  const columnD = 42 * u;
  const columnZ = -14 * u;             // Balanced near center of base
  const topY = h + 46 * u;             // 346 mm
  const baseTopY = -18 * u;
  const baseH = 30 * u;                // Low, sleek integrated base shell
  const baseCenterY = baseTopY - baseH / 2;
  const baseBottomY = baseTopY - baseH;
  const baseW = columnX * 2 + columnW + 16 * u; // ~362 mm
  const baseD = d + 54 * u;                     // ~314 mm

  // --- 1. Low Sleek Die-Cast Aluminum Base Shell ---
  rbox(group, silver, baseW, baseH, baseD, 0, baseCenterY, -2 * u, 10 * u, 4);
  // Subtle recessed dark central Y-track bed bay
  rbox(group, charcoal, w - 34 * u, 4.5 * u, baseD - 18 * u, 0, baseTopY - 0.5 * u, -2 * u, 2 * u);
  // Thin dark lower rubber skirt & 4 low wide corner feet
  rbox(group, charcoal, baseW - 14 * u, 6 * u, baseD - 14 * u, 0, baseBottomY - 1.5 * u, -2 * u, 5 * u);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      cyl(group, charcoal, 16 * u, 18 * u, 6 * u,
        sx * (baseW / 2 - 34 * u), baseBottomY - 5 * u, sz * (baseD / 2 - 36 * u) - 2 * u, 'y', 24);
    }
  }
  // Subtle glowing status strip on front-left of base
  rbox(group, accentLed, 38 * u, 2.0 * u, 1.5 * u, -48 * u, baseCenterY + 2 * u, baseD / 2 - 2.2 * u, 0.8 * u);
  // Subtle side cooling vents
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 7; i++) {
      rbox(group, charcoal, 1.8 * u, 8 * u, 3.8 * u,
        sign * (baseW / 2 - 0.3 * u), baseCenterY, -58 * u + i * 16 * u, 0.7 * u);
    }
  }
  // Dual polished Y-rails tucked neatly inside the bed bay
  for (const sx of [-1, 1]) {
    cyl(group, chrome, 3.5 * u, 3.5 * u, baseD - 28 * u, sx * 72 * u, baseTopY + 2.5 * u, -2 * u, 'z', 18);
  }

  // --- 2. Compact Front-Right Folding 3.2" Color Touch LCD (Flush & Authentic) ---
  const screenCanvas = document.createElement('canvas');
  screenCanvas.width = 320;
  screenCanvas.height = 200;
  const sctx = screenCanvas.getContext('2d');
  const screenTex = new T.CanvasTexture(screenCanvas);
  screenTex.colorSpace = T.SRGBColorSpace;
  screenTex.anisotropy = 4;
  let lastScreenSig = '';
  function paintScreen(info = {}) {
    const pct = info.progress != null ? Math.round(info.progress) : null;
    const noz = info.nozzle != null ? Math.round(info.nozzle) : '--';
    const bedT = info.bed != null ? Math.round(info.bed) : '--';
    const running = info.state === 'RUNNING';
    const sig = `${pct}|${noz}|${bedT}|${info.state || ''}`;
    if (sig === lastScreenSig) return;
    lastScreenSig = sig;
    sctx.fillStyle = '#0f1419';
    sctx.fillRect(0, 0, 320, 200);
    sctx.fillStyle = '#1c242e';
    sctx.fillRect(0, 0, 320, 34);
    sctx.fillStyle = '#5ee6ac';
    sctx.beginPath(); sctx.arc(20, 17, 5, 0, Math.PI * 2); sctx.fill();
    sctx.fillStyle = '#f0f5f9';
    sctx.font = 'bold 16px system-ui, sans-serif';
    sctx.fillText('Creality Hi', 34, 23);
    sctx.fillStyle = '#92a4b4';
    sctx.font = '12px system-ui, sans-serif';
    sctx.fillText(running ? 'PRINTING' : (info.state || 'READY'), 228, 22);
    const ax = 78, ay = 118, ar = 44;
    sctx.strokeStyle = '#25313d'; sctx.lineWidth = 9;
    sctx.beginPath(); sctx.arc(ax, ay, ar, 0, Math.PI * 2); sctx.stroke();
    if (pct != null && pct > 0) {
      sctx.strokeStyle = running ? '#ff7a00' : '#5ee6ac';
      sctx.beginPath();
      sctx.arc(ax, ay, ar, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * Math.min(100, pct)) / 100);
      sctx.stroke();
    }
    sctx.fillStyle = '#f6f9fb';
    sctx.font = 'bold 26px system-ui, sans-serif';
    sctx.textAlign = 'center';
    sctx.fillText(pct != null ? `${pct}%` : 'Hi', ax, ay + 9);
    sctx.textAlign = 'left';
    const tile = (y, label, val, col) => {
      sctx.fillStyle = '#182028';
      sctx.fillRect(150, y, 150, 50);
      sctx.fillStyle = col;
      sctx.fillRect(150, y, 4, 50);
      sctx.fillStyle = '#8fa0af';
      sctx.font = '11px system-ui, sans-serif';
      sctx.fillText(label, 164, y + 17);
      sctx.fillStyle = '#f4f8fb';
      sctx.font = 'bold 20px system-ui, sans-serif';
      sctx.fillText(`${val}°C`, 164, y + 41);
    };
    tile(56, 'NOZZLE', noz, '#ff8e3c');
    tile(120, 'BED', bedT, '#4fd6a0');
    screenTex.needsUpdate = true;
  }
  paintScreen({});

  // Sleek compact screen folded smoothly along right front lip
  const screenMount = new T.Group();
  screenMount.position.set(baseW / 2 - 58 * u, baseCenterY + 6 * u, baseD / 2 + 2 * u);
  group.add(screenMount);
  const screenPivot = new T.Group();
  screenPivot.rotation.x = -0.48; // ~27 deg tilted neatly along front lip
  screenMount.add(screenPivot);
  rbox(screenPivot, charcoal, 84 * u, 54 * u, 6 * u, 0, 6 * u, 6 * u, 4 * u, 3);
  const screenGlass = new T.Mesh(
    new T.PlaneGeometry(74 * u, 46 * u),
    new T.MeshBasicMaterial({map: screenTex})
  );
  screenGlass.position.set(0, 6 * u, 9.2 * u);
  screenPivot.add(screenGlass);

  // --- 3. Sculpted Flared Die-Cast Gantry Columns & Slim Crossbar ---
  const pillarH = topY - baseTopY + 8 * u;
  const pillarMidY = (topY + baseTopY) / 2;
  for (const sign of [-1, 1]) {
    const x = sign * columnX;
    // Smooth tapered lower gusset leg blending column into base housing
    const footLeg = new T.Mesh(new RoundedBoxGeometry(columnW + 6 * u, 28 * u, columnD + 30 * u, 3, 7 * u), silver);
    footLeg.position.set(x, baseTopY + 8 * u, columnZ);
    footLeg.castShadow = true; footLeg.receiveShadow = true;
    group.add(footLeg);
    // Main sleek vertical rounded silver upright
    rbox(group, silver, columnW, pillarH, columnD, x, pillarMidY, columnZ, 8 * u, 4);
    // Dark inner recessed Z-channel housing (matches real Creality Hi dark rail strip)
    rbox(group, charcoal, 6 * u, pillarH - 26 * u, 16 * u,
      x - sign * (columnW / 2 - 1.5 * u), pillarMidY + 4 * u, columnZ, 1.5 * u);
    // Clean slim dark shoulder trim cap
    rbox(group, graphite, columnW + 1.5 * u, 8 * u, columnD + 1.5 * u, x, topY + 2 * u, columnZ, 3 * u);
  }
  // Sleek slim top arch crossbar (rounded brushed silver with dark front groove)
  const archW = columnX * 2 + columnW;
  rbox(group, silver, archW, 22 * u, 34 * u, 0, topY - 4 * u, columnZ, 6 * u, 4);
  rbox(group, graphite, archW - 36 * u, 3 * u, 35 * u, 0, topY - 12 * u, columnZ, 1 * u);

  // Subtle centered "Creality Hi" nameplate on top arch
  const badgeCanvas = document.createElement('canvas');
  badgeCanvas.width = 512;
  badgeCanvas.height = 80;
  const bctx = badgeCanvas.getContext('2d');
  bctx.fillStyle = '#242d36';
  bctx.font = 'bold 42px system-ui, sans-serif';
  bctx.textAlign = 'center';
  bctx.textBaseline = 'middle';
  bctx.fillText('Creality Hi', 256, 40);
  const badgeTex = new T.CanvasTexture(badgeCanvas);
  badgeTex.colorSpace = T.SRGBColorSpace;
  const badgeMesh = new T.Mesh(
    new T.PlaneGeometry(98 * u, 16 * u),
    new T.MeshBasicMaterial({map: badgeTex, transparent: true, opacity: 0.85})
  );
  badgeMesh.position.set(0, topY - 3 * u, columnZ + 17.5 * u);
  group.add(badgeMesh);

  // --- 4. Signature Creality Hi Epoxy Resin Plate (Centered Cleanly Over Base) ---
  const plateCanvas = document.createElement('canvas');
  plateCanvas.width = 1024;
  plateCanvas.height = 1024;
  const pctx = plateCanvas.getContext('2d');
  const pgrad = pctx.createLinearGradient(0, 0, 1024, 1024);
  pgrad.addColorStop(0, '#2c333b');
  pgrad.addColorStop(0.5, '#232931');
  pgrad.addColorStop(1, '#1d2228');
  pctx.fillStyle = pgrad;
  pctx.fillRect(0, 0, 1024, 1024);
  for (let i = 0; i < 4000; i++) {
    const sx = (i * 1973) % 1024;
    const sy = (i * 7919) % 1024;
    pctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.08)';
    pctx.fillRect(sx, sy, 2, 2);
  }
  for (let mm = 0; mm <= 260; mm += 10) {
    const t = (mm / 260) * 1024;
    const major = mm % 50 === 0 || mm === 0 || mm === 260;
    pctx.strokeStyle = major ? 'rgba(220, 190, 128, 0.34)' : 'rgba(210, 224, 228, 0.11)';
    pctx.lineWidth = major ? 2 : 1;
    pctx.beginPath(); pctx.moveTo(t, 0); pctx.lineTo(t, 1024); pctx.stroke();
    pctx.beginPath(); pctx.moveTo(0, t); pctx.lineTo(1024, t); pctx.stroke();
  }
  pctx.strokeStyle = 'rgba(232, 194, 114, 0.55)';
  pctx.lineWidth = 4;
  pctx.strokeRect(8, 8, 1008, 1008);
  pctx.fillStyle = 'rgba(232, 198, 126, 0.88)';
  pctx.font = 'bold 26px system-ui, sans-serif';
  pctx.fillText('CREALITY Hi · EPOXY RESIN PLATE  260×260', 30, 994);

  const plateTex = new T.CanvasTexture(plateCanvas);
  plateTex.colorSpace = T.SRGBColorSpace;
  plateTex.anisotropy = 4;

  const shape = new T.Shape(outline.map(([x, y]) => new T.Vector2(x - cx, y - cy)));
  const face = new T.ShapeGeometry(shape);
  const posAttr = face.getAttribute('position');
  const uvAttr = face.getAttribute('uv');
  for (let i = 0; i < posAttr.count; i++) {
    uvAttr.setXY(i, posAttr.getX(i) / w + 0.5, posAttr.getY(i) / d + 0.5);
  }
  const plateMat = new T.MeshStandardMaterial({map: plateTex, roughness: 0.44, metalness: 0.16, side: T.DoubleSide});
  const plate = add(bed, face, plateMat, 0, 0, 0);
  plate.rotation.x = -Math.PI / 2;
  plate.castShadow = false;
  plate.receiveShadow = true;

  // Spring-steel magnetic backing + front grip ear tabs
  const steelDeck = add(bed, new T.ExtrudeGeometry(shape, {depth: 2.2 * u, bevelEnabled: false}), silverDark, 0, -2.3 * u, 0);
  steelDeck.rotation.x = -Math.PI / 2;
  for (const sx of [-1, 1]) {
    rbox(bed, charcoal, 44 * u, 2.4 * u, 12 * u, sx * 74 * u, -1.1 * u, d / 2 + 5 * u, 2.5 * u);
  }
  // Heated bed aluminum carriage & leveling standoffs beneath plate
  rbox(bed, graphite, w - 16 * u, 5.5 * u, d - 16 * u, 0, -6.2 * u, 0, 3 * u);
  for (const sx of [-1, 1]) {
    rbox(bed, charcoal, 16 * u, 9 * u, d * 0.62, sx * 72 * u, -12.5 * u, 0, 2 * u);
  }
  const rim = new T.LineLoop(
    new T.BufferGeometry().setFromPoints(outline.map(([x, y]) => new T.Vector3(x - cx, 0.15 * u, cy - y))),
    new T.LineBasicMaterial({color: 0xd8b97a, transparent: true, opacity: 0.55})
  );
  bed.add(rim);

  // Clean umbilical heated-bed cable curving gently behind the plate
  const cableCurve = new T.CatmullRomCurve3([
    new T.Vector3(-42 * u, -7 * u, -d / 2 + 12 * u),
    new T.Vector3(-62 * u, -9 * u, -d / 2 - 20 * u),
    new T.Vector3(-72 * u, -28 * u, -d / 2 - 14 * u),
    new T.Vector3(-56 * u, baseCenterY, -baseD / 2 + 8 * u),
  ]);
  add(bed, new T.TubeGeometry(cableCurve, 22, 3.2 * u, 10, false), charcoal);

  // --- 5. Sleek X-Axis Rail Beam (FIXED to gantry columns at columnZ!) ---
  // Notice: beam stays visually mounted on the two columns in Z while carriage
  // glides horizontally in X (decoupled X/Y/Z display for crisp silhouette).
  const fixedBeam = new T.Group();
  bridge.add(fixedBeam);
  for (const sign of [-1, 1]) {
    const x = sign * columnX;
    rbox(fixedBeam, graphite, 22 * u, 32 * u, 38 * u, x - sign * 8 * u, 30 * u, columnZ, 4 * u);
  }
  const beamW = columnX * 2 - 8 * u;
  rbox(fixedBeam, silverLight, beamW, 22 * u, 16 * u, 0, 30 * u, columnZ, 3.5 * u, 3);
  rbox(fixedBeam, charcoal, beamW - 18 * u, 6.5 * u, 3 * u, 0, 30 * u, columnZ + 7.5 * u, 1 * u);
  // Signature Creality Hi left-side purge wiper / poop flipper arm
  const wiper = new T.Group();
  wiper.position.set(-w / 2 - 15 * u, 12 * u, columnZ + 6 * u);
  fixedBeam.add(wiper);
  rbox(wiper, charcoal, 22 * u, 9 * u, 24 * u, 0, 0, 0, 2 * u);
  rbox(wiper, silverDark, 12 * u, 2.5 * u, 14 * u, 3 * u, 5.2 * u, 0, 0.7 * u);

  // --- 6. Sculptural Two-Tone Creality Hi Direct-Drive Toolhead ---
  // Clean compact pearl-silver outer shell with rounded matte-black front cover
  rbox(carriage, silverLight, 46 * u, 54 * u, 36 * u, 0, 32 * u, -2 * u, 9 * u, 4);
  rbox(carriage, charcoal, 40 * u, 32 * u, 10 * u, 0, 24 * u, 13 * u, 5 * u, 3);
  for (let i = 0; i < 3; i++) {
    rbox(carriage, silverDark, 24 * u, 1.8 * u, 2 * u, 0, 16 * u + i * 5.2 * u, 17.8 * u, 0.6 * u);
  }
  rbox(carriage, accentLed, 14 * u, 2.0 * u, 1.4 * u, 0, 46 * u, 16.2 * u, 0.7 * u);
  rbox(carriage, silverDark, 4.5 * u, 14 * u, 8 * u, -24.5 * u, 22 * u, 0, 1.2 * u);
  rbox(carriage, workLed, 20 * u, 2.0 * u, 3.5 * u, 0, 9.5 * u, 9.5 * u, 0.8 * u);
  cyl(carriage, charcoal, 6.2 * u, 6.2 * u, 9 * u, 0, 61 * u, -1 * u, 'y', 18);

  const scale = Math.min(u, 0.76 * w / Math.max(1, tools.length) / 12);
  for (const tool of tools) {
    const [tx, ty] = tool.offset;
    const size = T.MathUtils.clamp(Math.sqrt((tool.diameter_mm || 0.4) / 0.4), 0.7, 1.35);
    cyl(carriage, silverDark, 4.2 * scale, 4.2 * scale, 7 * u, tx, 11 * u, -ty, 'y', 18);
    rbox(carriage, charcoal, 10.5 * scale, 5 * u, 10.5 * scale, tx, 7.2 * u, -ty, 1 * u);
    const tip = cyl(carriage, copper, 3.2 * scale, size * scale, 5 * u, tx, 2.5 * u, -ty, 'y', 18);
    const ring = cyl(carriage, accentLed, 4.3 * scale, 4.3 * scale, 1.3 * u, tx, 10.6 * u, -ty, 'y', 18);
    tips.push({tip, ring});
  }

  // Sweeping translucent white PTFE Bowden tube from gantry left shoulder to toolhead
  let ptfeMesh = null;
  function updatePtfe() {
    if (ptfeMesh) {
      group.remove(ptfeMesh);
      ptfeMesh.geometry.dispose();
    }
    const hx = carriage.position.x;
    const hy = bridge.position.y + 65 * u;
    const hz = beam.position.z - 1 * u;
    const curve = new T.CatmullRomCurve3([
      new T.Vector3(hx, hy, hz),
      new T.Vector3(hx * 0.65 - 24 * u, Math.max(hy + 44 * u, topY - 48 * u), columnZ + 20 * u),
      new T.Vector3(-columnX + 46 * u, Math.max(hy + 54 * u, topY - 26 * u), columnZ + 12 * u),
      new T.Vector3(-columnX + 2 * u, topY - 8 * u, columnZ),
    ]);
    ptfeMesh = new T.Mesh(new T.TubeGeometry(curve, 26, 2.4 * u, 10, false), ptfeMat);
    group.add(ptfeMesh);
  }

  const point = add(carriage, new T.SphereGeometry(2.3 * u, 16, 12),
    new T.MeshBasicMaterial({color: 0xfff0c8, depthTest: false, transparent: true}), 0, 0, 0);
  point.renderOrder = 12;
  const halo = add(point, new T.SphereGeometry(6.8 * u, 20, 14),
    new T.MeshBasicMaterial({color: 0xff8c38, transparent: true, opacity: 0.42, depthTest: false, depthWrite: false}), 0, 0, 0);
  halo.renderOrder = 11;
  const lamp = new T.PointLight(0xffcb8c, 0, 62 * u, 0);
  point.add(lamp);
  lamp.position.y = 6 * u;

  const materials = new Set();
  group.traverse(obj => {
    if (obj.material && obj !== point && obj !== halo && obj !== screenGlass && obj !== badgeMesh) {
      materials.add(obj.material);
    }
  });

  // Minimal subtle ground ring under the printer
  const floorRing = new T.Group();
  floorRing.position.y = baseBottomY - 8 * u;
  group.add(floorRing);
  const green = light ? 0x087b4f : 0x48de95;
  function band(parent, radius, bw, color, opacity) {
    const mat = new T.MeshBasicMaterial({color, transparent: true, opacity, depthWrite: false, side: T.DoubleSide});
    const r = add(parent, new T.RingGeometry(radius - bw, radius, 128), mat, 0, 0, 0);
    r.rotation.x = -Math.PI / 2;
    r.castShadow = false;
    r.receiveShadow = false;
    return r;
  }
  const fRad = Math.max(baseW, baseD) * 0.60;
  band(floorRing, fRad * 0.96, 0.8 * u, green, 0.18);
  const rimGlow = band(floorRing, fRad, 1.3 * u, light ? green : 0x6ce9bd, 0.36);

  const cutRing = new T.Group();
  bed.add(cutRing);
  const cut = band(cutRing, 1, 0.016, 0xff9d4a, 0.85);
  band(cutRing, 1, 0.06, 0xff7a00, 0.14);

  function effects(active, t, cutY, bounds, extruding) {
    point.visible = cutRing.visible = active;
    lamp.intensity = 0;
    accentLed.color.setHex(light ? 0x008959 : 0x59e5a5);
    if (!active) return;
    const pulse = Math.sin(t * 2.6);
    const heat = Math.sin(t * (extruding ? 18 : 7));
    rimGlow.material.opacity = 0.28 + 0.12 * pulse;
    cut.material.opacity = 0.62 + 0.24 * pulse;
    const {min, max} = bounds || {min: {x: -w * 0.35, z: -d * 0.35}, max: {x: w * 0.35, z: d * 0.35}};
    cutRing.position.set((max.x + min.x) / 2, cutY + 0.18 * u, (max.z + min.z) / 2);
    cutRing.scale.set((max.x - min.x) / 2 + 6 * u, 1, (max.z - min.z) / 2 + 6 * u);
    halo.scale.setScalar(1 + 0.20 * heat);
    lamp.intensity = 1.6 + 0.4 * heat;
    return t * 0.05;
  }

  let lastPtfeKey = '';
  const home = [cx - w * 0.34, cy + d * 0.24, h * 0.48];
  function move(xyz, active) {
    const here = xyz || home;
    const p = pose(layout, here, active);
    // Decoupled X/Y/Z display: bed stays cleanly centered on the base housing!
    bed.position.z = 0;
    carriage.position.x = p.blockX;
    bridge.position.y = p.beamY;
    beam.position.z = p.beamZ;
    point.visible = !!xyz;
    const [dx, dy] = tools[active]?.offset || [0, 0];
    point.position.set(dx, 0, -dy);
    tips.forEach(({ring}, i) => { if (ring) ring.visible = i === active; });
    const pkey = `${Math.round(p.blockX / 3)}_${Math.round(p.beamY / 3)}_${Math.round(p.beamZ / 3)}`;
    if (pkey !== lastPtfeKey) {
      lastPtfeKey = pkey;
      updatePtfe();
    }
  }

  function transparent(enabled) {
    for (const mat of materials) {
      mat.transparent = enabled;
      mat.opacity = enabled ? (mat === plateMat ? 0.14 : mat === rim.material ? 0.45 : mat === ptfeMat ? 0.12 : 0.10) : (mat === ptfeMat ? 0.86 : 1);
      mat.depthWrite = !enabled;
      mat.needsUpdate = true;
    }
    plate.receiveShadow = !enabled;
    screenGlass.visible = !enabled;
    badgeMesh.visible = !enabled;
  }

  function setStatus(info) {
    paintScreen(info);
  }

  move(null, null);
  return {bed, group, move, transparent, effects, setStatus};
}

// Dedicated Creality K1/K2/Sermoon/Ender-5 enclosed CoreXY rig
function buildCrealityCoreXYRig(scene, layout, light) {
  const {width: w, depth: d, height: h, unit: u, cx, cy, outline, tools, modelName} = layout;
  const group = new T.Group(), bed = new T.Group(), bridge = new T.Group();
  const beam = new T.Group(), carriage = new T.Group(), tips = [];
  group.add(bed, bridge);
  bridge.add(beam);
  beam.add(carriage);
  scene.add(group);

  const frameDark = new T.MeshStandardMaterial({color: 0x3b434d, metalness: 0.44, roughness: 0.36});
  const silver = new T.MeshStandardMaterial({color: 0x9aa4ae, metalness: 0.50, roughness: 0.34});
  const graphite = new T.MeshStandardMaterial({color: 0x222830, metalness: 0.20, roughness: 0.58});
  const glass = new T.MeshStandardMaterial({color: 0x8fb0c4, metalness: 0.1, roughness: 0.1, transparent: true, opacity: 0.16, depthWrite: false, side: T.DoubleSide});
  const copper = new T.MeshStandardMaterial({color: 0xd99b52, metalness: 0.62, roughness: 0.28});
  const accentLed = new T.MeshBasicMaterial({color: light ? 0x008959 : 0x59e5a5});
  const add = (parent, geom, mat, x = 0, y = 0, z = 0) => {
    const m = new T.Mesh(geom, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const rbox = (parent, mat, bw, bh, bd, x, y, z, r = 0) =>
    add(parent, r > 0 ? new RoundedBoxGeometry(bw, bh, bd, 3, r) : new T.BoxGeometry(bw, bh, bd), mat, x, y, z);
  const cyl = (parent, mat, rt, rb, len, x, y, z, axis = 'y') => {
    const m = add(parent, new T.CylinderGeometry(rt, rb, len, 20), mat, x, y, z);
    if (axis === 'x') m.rotation.z = Math.PI / 2;
    if (axis === 'z') m.rotation.x = Math.PI / 2;
    return m;
  };

  const ow = w + 56 * u, od = d + 56 * u, topY = h + 58 * u, baseY = -28 * u;
  const colW = 18 * u;
  rbox(group, graphite, ow, 26 * u, od, 0, baseY - 10 * u, 0, 6 * u);
  rbox(group, frameDark, ow, 18 * u, od, 0, topY, 0, 5 * u);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      rbox(group, frameDark, colW, topY - baseY, colW, sx * (ow / 2 - colW / 2), (topY + baseY) / 2, sz * (od / 2 - colW / 2), 4 * u);
      cyl(group, graphite, 11 * u, 13 * u, 8 * u, sx * (ow / 2 - 22 * u), baseY - 26 * u, sz * (od / 2 - 22 * u));
    }
  }
  for (const sx of [-1, 1]) {
    const sg = add(group, new T.PlaneGeometry(od - colW * 2, topY - baseY - 22 * u), glass, sx * (ow / 2 - 3 * u), (topY + baseY) / 2, 0);
    sg.rotation.y = Math.PI / 2;
    sg.castShadow = false;
  }
  const bg = add(group, new T.PlaneGeometry(ow - colW * 2, topY - baseY - 22 * u), glass, 0, (topY + baseY) / 2, -(od / 2 - 3 * u));
  bg.castShadow = false;
  rbox(group, silver, ow * 0.42, 6 * u, 8 * u, 0, topY + 12 * u, od / 2 - 12 * u, 2 * u);
  rbox(group, graphite, 72 * u, 42 * u, 8 * u, ow * 0.24, baseY - 12 * u, od / 2 + 2 * u, 4 * u);
  rbox(group, accentLed, 36 * u, 2.2 * u, 2 * u, -ow * 0.22, baseY - 10 * u, od / 2 + 1 * u, 0.8 * u);

  const bc = document.createElement('canvas'); bc.width = 512; bc.height = 80;
  const bctx = bc.getContext('2d');
  bctx.fillStyle = '#d8e4ec'; bctx.font = 'bold 34px system-ui, sans-serif';
  bctx.textAlign = 'center'; bctx.textBaseline = 'middle';
  bctx.fillText(modelName || 'Creality CoreXY', 256, 40);
  const btex = new T.CanvasTexture(bc); btex.colorSpace = T.SRGBColorSpace;
  add(group, new T.PlaneGeometry(118 * u, 18 * u), new T.MeshBasicMaterial({map: btex, transparent: true, opacity: 0.9}), 0, topY, od / 2 + 0.8 * u);

  const pc = document.createElement('canvas'); pc.width = pc.height = 512;
  const pctx = pc.getContext('2d');
  pctx.fillStyle = '#262d35'; pctx.fillRect(0, 0, 512, 512);
  pctx.strokeStyle = 'rgba(218,190,125,0.28)';
  for (let i = 0; i <= 10; i++) {
    const t = (i / 10) * 512;
    pctx.beginPath(); pctx.moveTo(t, 0); pctx.lineTo(t, 512); pctx.stroke();
    pctx.beginPath(); pctx.moveTo(0, t); pctx.lineTo(512, t); pctx.stroke();
  }
  const ptex = new T.CanvasTexture(pc); ptex.colorSpace = T.SRGBColorSpace;
  const shape = new T.Shape(outline.map(([x, y]) => new T.Vector2(x - cx, y - cy)));
  const face = new T.ShapeGeometry(shape);
  const posAttr = face.getAttribute('position'), uvAttr = face.getAttribute('uv');
  for (let i = 0; i < posAttr.count; i++) uvAttr.setXY(i, posAttr.getX(i) / w + 0.5, posAttr.getY(i) / d + 0.5);
  const plateMat = new T.MeshStandardMaterial({map: ptex, roughness: 0.45, metalness: 0.16, side: T.DoubleSide});
  const plate = add(bed, face, plateMat, 0, 0, 0);
  plate.rotation.x = -Math.PI / 2; plate.castShadow = false;
  const deck = add(bed, new T.ExtrudeGeometry(shape, {depth: 5 * u, bevelEnabled: false}), graphite, 0, -5.2 * u, 0);
  deck.rotation.x = -Math.PI / 2;

  rbox(beam, silver, w + 18 * u, 10 * u, 10 * u, 0, 26 * u, 0, 2 * u);
  rbox(carriage, graphite, 40 * u, 48 * u, 36 * u, 0, 28 * u, 0, 7 * u);
  rbox(carriage, silver, 34 * u, 28 * u, 6 * u, 0, 28 * u, 17 * u, 3 * u);
  const tip = cyl(carriage, copper, 3.2 * u, 1.0 * u, 5 * u, 0, 2.5 * u, 0);
  tips.push({tip, ring: null});
  const point = add(carriage, new T.SphereGeometry(2.3 * u, 14, 10), new T.MeshBasicMaterial({color: 0xfff0c8, depthTest: false, transparent: true}), 0, 0, 0);
  point.renderOrder = 12;
  const lamp = new T.PointLight(0xffcb8c, 0, 58 * u, 0);
  point.add(lamp); lamp.position.y = 6 * u;

  const materials = new Set();
  group.traverse(obj => { if (obj.material && obj !== point && obj.material !== glass) materials.add(obj.material); });
  function effects(active, t) {
    point.visible = active;
    lamp.intensity = active ? 1.5 + 0.3 * Math.sin(t * 9) : 0;
    return t * 0.04;
  }
  const home = [cx - w * 0.3, cy + d * 0.3, h * 0.5];
  function move(xyz, active) {
    const here = xyz || home;
    const p = pose(layout, here, active);
    bed.position.z = 0;
    carriage.position.x = p.blockX;
    bridge.position.y = p.beamY;
    beam.position.z = p.beamZ;
    point.visible = !!xyz;
  }
  function transparent(enabled) {
    for (const mat of materials) {
      mat.transparent = enabled;
      mat.opacity = enabled ? (mat === plateMat ? 0.14 : 0.12) : 1;
      mat.depthWrite = !enabled;
      mat.needsUpdate = true;
    }
    plate.receiveShadow = !enabled;
  }
  move(null, null);
  return {bed, group, move, transparent, effects};
}

// Replace this factory to change the mechanical styling. All dimensions and
// motions are local to the drawing. Nothing here describes a printable machine.
export function createRig(scene, layout, light) {
  if (layout.isCrealityHi) {
    return buildCrealityHiRig(scene, layout, light);
  }
  if (layout.isCrealityCoreXY) {
    return buildCrealityCoreXYRig(scene, layout, light);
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
  const plate=part(bed,face,new T.MeshStandardMaterial({map:texture,roughness:.8,side:T.DoubleSide}),0,0,0);
  plate.rotation.x=-Math.PI/2;plate.receiveShadow=true;
  const deck=part(bed,new T.ExtrudeGeometry(shape,{depth:5*u,bevelEnabled:false}),graphite,0,-5.1*u,0);
  deck.rotation.x=-Math.PI/2;
  const rim=new T.LineLoop(new T.BufferGeometry().setFromPoints(outline.map(([x,y])=>
    new T.Vector3(x-cx,.12*u,cy-y))),new T.LineBasicMaterial({color:0x9eafb1}));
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
  const point=part(carriage,new T.SphereGeometry(2.35*u,16,12),
    new T.MeshBasicMaterial({color:0xfff4d6,depthTest:false,transparent:true}),0,0,0);
  point.renderOrder=12;
  const materials=new Set();
  group.traverse(obj=>{if(obj.material&&obj!==point)materials.add(obj.material)});
  const radarGroup=new T.Group(), outerRadarRing=new T.Group();
  group.add(radarGroup);radarGroup.add(outerRadarRing);
  radarGroup.position.y=base-9*u;
  const green=light?0x087b4f:0x48de95;
  function band(parent,radius,width,color,opacity){
    const mat=new T.MeshBasicMaterial({color,transparent:true,opacity,depthWrite:false,side:T.DoubleSide});
    const ring=part(parent,new T.RingGeometry(radius-width,radius,192),mat,0,0,0);
    ring.rotation.x=-Math.PI/2;
    return ring;
  }
  const radius=Math.max(w,d)*.79;
  band(radarGroup,radius*.84,.7*u,green,.21);
  band(radarGroup,radius*.94,.8*u,green,.42);
  const rimGlow=band(outerRadarRing,radius,1.6*u,light?green:0x6ce9bd,.5);
  const indexArc=part(outerRadarRing,new T.RingGeometry(radius-2.4*u,radius,32,1,-1.47,.29),
    new T.MeshBasicMaterial({color:light?green:0x91f8cf,side:T.DoubleSide,transparent:true,depthWrite:false,opacity:.94}),0,.1*u,0);
  indexArc.rotation.x=-Math.PI/2;
  const ticks=[];
  for(let i=0;i<72;i++){
    const a=i*Math.PI/36;
    for(const r of [radius-2*u,radius-(i%6?7:15)*u])
      ticks.push(new T.Vector3(r*Math.cos(a),0,r*Math.sin(a)));
  }
  outerRadarRing.add(new T.LineSegments(new T.BufferGeometry().setFromPoints(ticks),
    new T.LineBasicMaterial({color:green,transparent:true,opacity:.88,depthWrite:false})));
  const cutRing=new T.Group();
  bed.add(cutRing);
  const cut=band(cutRing,1,.018,light?0x05775f:0x91f8cf,.8);
  band(cutRing,1,.08,green,.12);
  band(cutRing,1,1,green,.045);
  const halo=part(point,new T.SphereGeometry(6*u,20,14),
    new T.MeshBasicMaterial({color:0xffbf72,transparent:true,opacity:.36,depthTest:false,depthWrite:false}),0,0,0);
  halo.renderOrder=11;
  const lamp=new T.PointLight(0xffd7a8,0,46*u,0);
  point.add(lamp);lamp.position.y=5*u;
  function effects(active,t,cutY,bounds,extruding){
    point.visible=cutRing.visible=radarGroup.visible=active;
    lamp.intensity=0;
    detail.color.setHex(light?0x008959:0x59e5a5);
    if(!active)return;
    const pulse=Math.sin(t*2.6),heat=Math.sin(t*(extruding?18:7));
    outerRadarRing.rotation.y=t*Math.PI/50;
    rimGlow.material.opacity=.52+.16*pulse;
    cut.material.opacity=.78+.18*pulse;
    const {min,max}=bounds||{min:{x:-w*.39,z:-d*.39},max:{x:w*.39,z:d*.39}};
    cutRing.position.set((max.x+min.x)/2,cutY+.25*u,(max.z+min.z)/2);
    cutRing.scale.set((max.x-min.x)/2+9*u,1,(max.z-min.z)/2+9*u);
    halo.scale.setScalar(1+.17*heat);
    lamp.intensity=1.2+.3*heat;
    detail.color.multiplyScalar(1.2+.6*pulse);
    return outerRadarRing.rotation.y;
  }
  const home=[cx-w*.33,cy+d*.36,h*.90];
  function move(xyz,active){
    const here=xyz||home;
    const p=pose(layout,here,active);
    bed.position.z=0;
    carriage.position.x=p.blockX;
    bridge.position.y=p.beamY;
    beam.position.z=p.beamZ;
    point.visible=!!xyz;
    const [dx,dy]=tools[active]?.offset||[0,0];
    point.position.set(dx,0,-dy);
    tips.forEach(({ring},i)=>{ring.visible=i===active});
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
  move(null,null);
  return {bed,group,move,transparent,effects};
}
