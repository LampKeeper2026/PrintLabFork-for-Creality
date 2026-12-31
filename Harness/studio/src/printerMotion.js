// Millimetres, with the plate in the XZ plane and its front edge at +Z.
// The viewport fallback is a drawing scale only. Never send it to a printer.
export function classifyCrealityVariant(modelName = '') {
  const s = String(modelName || '').trim();
  if (/creality\s*hi/i.test(s)) return 'creality_hi';
  if (/cr[- ]?30/i.test(s)) return 'cr30_belt';
  if (/(k2|k3|gs[- ]?0[1-4])/i.test(s)) return 'k2_combo';
  if (/k1\s*se/i.test(s)) return 'k1_open';
  if (/(k1|k1c)/i.test(s)) return 'k1_enclosed';
  if (/(sermoon|\bz2\b|mbox)/i.test(s)) return 'sermoon_pro';
  if (/ender[- ]?5/i.test(s)) return 'ender5_cube';
  if (/(ender[- ]?3\s*v3(\s*plus|\s*mega)?$|ender[- ]?3\s*v4|sparkx)/i.test(s)) return 'ender3_v3_corexz';
  if (/(cr[- ]?m4|cr[- ]?10|cr[- ]?6|cr[- ]?20)/i.test(s)) return 'cr_m4_large';
  if (/creality/i.test(s)) return 'ender3_classic';
  return 'generic';
}

export function drawing(machine={}, model=''){
  const bed=machine.bed;
  const rawW=bed?.width||240, rawD=bed?.depth||240;
  const rawModel = String(model || machine.model || '');
  const variant = classifyCrealityVariant(rawModel);
  // CR-30 has an infinite conveyor belt (9999 mm in slicer profiles); clamp for 3D display.
  const width=Math.min(rawW, 550);
  const depth=(variant==='cr30_belt'||rawD>1000)?340:Math.min(rawD, 550);
  const height=Math.min(machine.height_mm||Math.max(width,depth), 550);
  const [ox,oy]=bed?.origin||[0,0], cx=ox+width/2, cy=oy+depth/2;
  const span=Math.max(width,depth,height);
  const unit=Math.min(2.4,Math.max(.2,Math.min(width,depth,height)/240));
  const tools=machine.tools||[];
  const spacing=Math.min(18*unit, width*.73/Math.max(1,tools.length));
  const mounts=tools.map((tool,i)=>({
    ...tool, offset:tool.offset_mm || [(i-(tools.length-1)/2)*spacing,0],
  }));
  const isCreality = variant !== 'generic';
  const isCrealityHi = variant === 'creality_hi';
  const isCrealityK2 = variant === 'k2_combo';
  const isCrealityCoreXY = ['k2_combo','k1_enclosed','k1_open','sermoon_pro'].includes(variant);
  const isCrealityBedSlinger = ['ender3_v3_corexz','cr_m4_large','ender3_classic'].includes(variant);
  const defaultCfs = /combo|_cfs/i.test(rawModel) || variant === 'k2_combo';
  const hasCfs = machine.cfs === true ? true : (machine.cfs === false ? false : defaultCfs);
  const outline=(variant==='cr30_belt'||rawD>1000)?[[ox,oy],[ox+width,oy],[ox+width,oy+depth],[ox,oy+depth]]
    :(bed?.outline||[[ox,oy],[ox+width,oy],[ox+width,oy+depth],[ox,oy+depth]]);
  return {width,depth,height,rawWidth:rawW,rawDepth:rawD,span,unit,cx,cy,tools:mounts,
    bedMoves:machine.kinematics==='bed_y',
    variant,
    isCreality,
    isCrealityHi,
    isCrealityCoreXY,
    isCrealityK2,
    isCrealityBedSlinger,
    hasCfs,
    modelName: rawModel,
    outline,
    local:(x,y,z)=>[x-cx,z,cy-y]};
}

export function pose(layout, position, active){
  const [x,y,z]=layout.local(...position);
  const [dx,dy]=layout.tools[active]?.offset||[0,0];
  // Keep the build table centered cleanly (X/Y/Z decoupled) so the bed never
  // overhangs off the base chassis; move the toolhead smoothly over the plate.
  return {blockX:x-dx, beamY:y, beamZ:layout.isCrealityHi?z+dy:(layout.bedMoves?0:z+dy),
          bedZ:0};
}

export function track(segments){
  let duration=0;
  const moves=[];
  for(const s of segments||[]){
    if(!Array.isArray(s)||s.length<6||!s.slice(0,6).every(Number.isFinite))continue;
    const distance=Math.hypot(s[3]-s[0],s[4]-s[1],s[5]-s[2]);
    if(!distance)continue;
    const speed=Number.isFinite(s[7])&&s[7]>0?s[7]:90;
    const start=duration;
    duration+=distance/speed;
    moves.push({s,start,end:duration});
  }
  // One cycle is illustrative. A machine layer update replaces it immediately.
  const period=Math.min(32,Math.max(4,duration));
  return {duration,period,moves};
}

export function atTime(trace,seconds){
  const {moves,period,duration}=trace;
  if(!moves.length)return null;
  const t=Math.max(0,seconds)%period/period*duration;
  let left=0,right=moves.length-1;
  while(left<right){
    const i=(left+right)>>1;
    if(moves[i].end<=t)left=i+1;
    else right=i;
  }
  const {s,start,end}=moves[left];
  const f=Math.max(0,Math.min(1,(t-start)/(end-start)));
  return {position:[0,1,2].map(i=>s[i]+(s[i+3]-s[i])*f),index:left,kind:s[6]??1};
}

export function motionSource(machine,job,state,printing){
  if(state!=='RUNNING'||!printing)return 'idle';
  if(machine?.position_mm)return 'position';
  if(job?.segments?.length&&job.height_mm!=null)return 'replay';
  return 'idle';
}
