import {t as tr} from './i18n.js';
import React, {useEffect, useRef, useState} from 'react';
import * as T from 'three';
import {atTime, drawing, motionSource, track} from './printerMotion';
import {createRig} from './printerRig';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {RotateCcw} from 'lucide-react';

function free(scene){
  const resources = new Set();
  scene.traverse(item=>{
    if(item.geometry)resources.add(item.geometry);
    item.shadow?.dispose();
    for(const mat of [item.material].flat().filter(Boolean)){
      resources.add(mat);
      for(const v of Object.values(mat))if(v?.isTexture)resources.add(v);
    }
  });
  resources.forEach(item=>item.dispose());
}


function scanMaterial(light){
  // Face derivatives keep contours crisp even on position-only plate GLBs.
  return new T.ShaderMaterial({
    transparent:true,side:T.DoubleSide,depthWrite:false,
    uniforms:{color:{value:new T.Color(light?0x05775f:0x6ce9bd)}},
    vertexShader:'varying vec3 eye; void main(){vec4 v=modelViewMatrix*vec4(position,1.);eye=-v.xyz;gl_Position=projectionMatrix*v;}',
    fragmentShader:[
      'varying vec3 eye; uniform vec3 color;',
      'void main(){',
      'vec3 n=normalize(cross(dFdx(eye),dFdy(eye)));',
      'float edge=1.-abs(dot(n,normalize(eye)));',
      'gl_FragColor=vec4(color,.035+.37*pow(edge,2.5));',
      '#include <colorspace_fragment>',
      '}'
    ].join('\n')
  });
}

function makeInfillCapTexture(solidColor){
  const c=document.createElement('canvas');
  c.width=c.height=256;
  const ctx=c.getContext('2d');
  const bright=solidColor.clone().offsetHSL(0,0.03,0.11);
  const dark=solidColor.clone().offsetHSL(0,0.02,-0.06);
  ctx.fillStyle='#'+bright.getHexString();
  ctx.fillRect(0,0,256,256);
  // Subtle crisp slicer rectilinear hatching so the live cut looks like a real print cross-section.
  ctx.strokeStyle='#'+dark.getHexString();
  ctx.globalAlpha=0.22;
  ctx.lineWidth=3;
  for(let i=-256;i<512;i+=16){
    ctx.beginPath();ctx.moveTo(i,0);ctx.lineTo(i+256,256);ctx.stroke();
  }
  ctx.globalAlpha=0.10;
  ctx.lineWidth=2;
  for(let i=-256;i<512;i+=32){
    ctx.beginPath();ctx.moveTo(i+256,0);ctx.lineTo(i,256);ctx.stroke();
  }
  const tex=new T.CanvasTexture(c);
  tex.colorSpace=T.SRGBColorSpace;
  tex.wrapS=tex.wrapT=T.RepeatWrapping;
  tex.repeat.set(6,6);
  return tex;
}

function attachPlate(model, rig, layout, light, known, initialColor, initialUnprinted=true){
  const {cx,cy,width,depth,height,local}=layout;
  const lower = new T.Plane(new T.Vector3(0,-1,0),0);
  const upper = new T.Plane(new T.Vector3(0,1,0),0);
  const assembly = new T.Group();
  // Lift assembly slightly above build plate (plate sits <= 0) to guarantee zero coplanar z-fighting.
  assembly.position.set(-cx,0.14,cy);
  assembly.scale.setScalar(1000);
  assembly.add(model);
  const bounds = new T.Box3().setFromObject(assembly,true);
  if(bounds.isEmpty()||!bounds.min.toArray().concat(bounds.max.toArray()).every(Number.isFinite)||
     bounds.min.y < -3 || (known.height_mm && bounds.max.y>height+3) ||
     (known.bed&&(Math.max(-bounds.min.x,bounds.max.x)>width/2+3||
      Math.max(-bounds.min.z,bounds.max.z)>depth/2+3)))throw Error('outside plate');
  const meshes=[];
  model.traverse(mesh=>{if(mesh.isMesh)meshes.push(mesh)});
  const scan=scanMaterial(light),outlines=[];
  const solidColor=new T.Color(initialColor||'#FF7A00');
  const ghostColor=solidColor.clone().lerp(new T.Color(light?0xd8e5e1:0xd6eaf2),0.58);
  const ghostEmissive=solidColor.clone().lerp(new T.Color(0xffffff),0.65);
  const capTex=makeInfillCapTexture(solidColor);
  const capW=Math.max(4,bounds.max.x-bounds.min.x+8);
  const capD=Math.max(4,bounds.max.z-bounds.min.z+8);
  const capCx=(bounds.min.x+bounds.max.x)/2;
  const capCz=(bounds.min.z+bounds.max.z)/2;

  const stencilBackMat=new T.MeshBasicMaterial({
    depthWrite:false,depthTest:false,colorWrite:false,side:T.BackSide,
    stencilWrite:true,stencilFunc:T.AlwaysStencilFunc,
    stencilFail:T.IncrementWrapStencilOp,stencilZFail:T.IncrementWrapStencilOp,stencilZPass:T.IncrementWrapStencilOp,
    clippingPlanes:[lower],
  });
  const stencilFrontMat=new T.MeshBasicMaterial({
    depthWrite:false,depthTest:false,colorWrite:false,side:T.FrontSide,
    stencilWrite:true,stencilFunc:T.AlwaysStencilFunc,
    stencilFail:T.DecrementWrapStencilOp,stencilZFail:T.DecrementWrapStencilOp,stencilZPass:T.DecrementWrapStencilOp,
    clippingPlanes:[lower],
  });

  const parts=meshes.map(mesh=>{
    const hadNormals=!!mesh.geometry.getAttribute('normal');
    if(!hadNormals)mesh.geometry.computeVertexNormals();
    mesh.castShadow=true;
    mesh.receiveShadow=true;
    mesh.renderOrder=1;
    if(layout.isCreality){
      mesh.material=new T.MeshStandardMaterial({
        color:solidColor.clone(),roughness:0.38,metalness:0.04,
        flatShading:!hadNormals,
        clippingPlanes:[lower],clipShadows:true,side:T.FrontSide,
      });
    }else{
      [mesh.material].flat().forEach(mat=>{
        mat.clippingPlanes=[lower];mat.clipShadows=true;mat.side=T.FrontSide;mat.needsUpdate=true;
      });
    }
    const stencilBack=new T.Mesh(mesh.geometry,stencilBackMat);
    const stencilFront=new T.Mesh(mesh.geometry,stencilFrontMat);
    stencilBack.renderOrder=0;stencilFront.renderOrder=0;
    stencilBack.frustumCulled=stencilFront.frustumCulled=false;
    stencilBack.matrixAutoUpdate=stencilFront.matrixAutoUpdate=true;
    stencilBack.position.copy(mesh.position);stencilBack.quaternion.copy(mesh.quaternion);stencilBack.scale.copy(mesh.scale);
    stencilFront.position.copy(mesh.position);stencilFront.quaternion.copy(mesh.quaternion);stencilFront.scale.copy(mesh.scale);

    const ghost=mesh.clone(false);
    ghost.castShadow=false;ghost.receiveShadow=false;ghost.renderOrder=4;
    ghost.visible=initialUnprinted!==false;
    ghost.material=new T.MeshStandardMaterial({
      flatShading:!hadNormals,color:ghostColor,
      emissive:ghostEmissive,emissiveIntensity:light?0.04:0.10,
      roughness:0.58,metalness:0.02,
      clippingPlanes:[upper],transparent:true,opacity:light?.30:.26,side:T.FrontSide,depthWrite:false,
    });
    let ghostEdge=null;
    if(layout.isCreality){
      const vc=mesh.geometry.index?.count||mesh.geometry.attributes.position.count;
      if(vc<=450000){
        ghostEdge=new T.LineSegments(
          new T.EdgesGeometry(mesh.geometry,32),
          new T.LineBasicMaterial({
            color:light?0x1f5f4e:0x8be2c4,transparent:true,opacity:light?0.36:0.40,
            clippingPlanes:[upper],depthWrite:false,
          })
        );
        ghostEdge.renderOrder=5;
        ghost.add(ghostEdge);
      }
    }
    const xray=mesh.clone(false);
    xray.castShadow=false;xray.receiveShadow=false;
    xray.material=scan;xray.renderOrder=4;xray.visible=false;
    mesh.parent.add(stencilBack,stencilFront,ghost,xray);
    return {mesh,stencilBack,stencilFront,ghost,ghostEdge,xray};
  });

  // Solid cross-section cap plane rendered strictly through non-zero stencil pixels.
  const capMat=new T.MeshStandardMaterial({
    map:capTex,color:0xffffff,roughness:0.55,metalness:0.02,side:T.FrontSide,
    polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1,
    stencilWrite:true,stencilRef:0,stencilFunc:T.NotEqualStencilFunc,
    stencilFail:T.KeepStencilOp,stencilZFail:T.ReplaceStencilOp,stencilZPass:T.ReplaceStencilOp,
  });
  const cap=new T.Mesh(new T.PlaneGeometry(capW,capD),capMat);
  cap.rotation.x=-Math.PI/2;
  cap.position.set(capCx,0,capCz);
  cap.renderOrder=2;
  cap.receiveShadow=true;
  cap.visible=false;
  rig.bed.add(cap);
  rig.bed.add(assembly);
  function lines(color,opacity,order){
    const line=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({
      color,transparent:true,opacity,depthWrite:false,depthTest:false,
    }));
    line.renderOrder=order;
    rig.bed.add(line);
    return line;
  }
  const path=lines(light?0x008958:0x52ffa4,.85,8);
  const inner=lines(light?0x005864:0x49cbb6,light?.45:.39,6);
  const supports=lines(light?0xa56422:0xf4ba74,.56,7);
  const trail=lines(light?0x013e31:0xf7ffe3,1,9);
  function setLines(line,segments,offset=0){
    const points=[];
    for(const [x,y,z,a,b,c] of segments){
      points.push(...local(x,y,z+offset),...local(a,b,c+offset));
    }
    line.geometry.dispose();
    line.geometry=new T.BufferGeometry();
    line.geometry.setAttribute('position',new T.Float32BufferAttribute(points,3));
    line.visible=points.length>0;
  }
  let transparent=false,unprintedVisible=initialUnprinted!==false,lastLayer=null;
  function show(enabled){
    if(enabled===transparent)return;
    transparent=enabled;
    if(enabled&&!outlines.length){
      let budget=750000;
      for(const {xray} of parts){
        // Avoid a large synchronous edge extraction on high-poly models.
        const count=xray.geometry.index?.count||xray.geometry.attributes.position.count;
        budget-=count;
        if(budget<0)break;
        const edge=new T.LineSegments(new T.EdgesGeometry(xray.geometry,34),
          new T.LineBasicMaterial({color:light?0x076452:0x91f8cf,
            transparent:true,opacity:light ? .46 : .53,depthWrite:false}));
        edge.renderOrder=5;
        xray.add(edge);outlines.push(edge);
      }
    }
    const showCap=!enabled && capActive;
    parts.forEach(({mesh,stencilBack,stencilFront,ghost,xray})=>{
      mesh.visible=!enabled;
      ghost.visible=!enabled && unprintedVisible;
      stencilBack.visible=stencilFront.visible=showCap;
      xray.visible=enabled;
    });
    cap.visible=showCap;
    inner.visible=supports.visible=enabled;
  }
  function setUnprinted(enabled){
    const next=enabled!==false;
    if(next===unprintedVisible)return;
    unprintedVisible=next;
    parts.forEach(({ghost})=>{
      ghost.visible=!transparent && unprintedVisible;
    });
  }
  let capActive=false;
  function update(job,state){
    const done=['FINISH','COMPLETED','AWAITING_PLATE_CLEAR'].includes(state);
    const cut=done?null:job?.height_mm;
    const key=[job?.layer,cut,done,job?.segments?.length,job?.interior?.length].join('/');
    if(lastLayer===key)return false;
    lastLayer=key;
    const worldCut=cut==null?(bounds.max.y+5):(cut+0.14);
    lower.constant=worldCut;
    // Slight gap prevents coplanar z-fighting between solid cut cap and ghost bottom.
    upper.constant=-(worldCut+0.06);
    capActive=cut!=null && cut>0.05 && cut<(bounds.max.y-0.14);
    cap.position.y=worldCut;
    cap.visible=!transparent && capActive;
    parts.forEach(({stencilBack,stencilFront})=>{
      stencilBack.visible=stencilFront.visible=!transparent && capActive;
    });
    const rows=cut==null?[]:job.segments||[];
    setLines(path,rows.filter(seg=>seg[6]!==0),.14);
    setLines(inner,(job.interior||[]).filter(s=>s[6]===2));
    setLines(supports,(job.interior||[]).filter(s=>s[6]===3));
    inner.visible=supports.visible=transparent;
    setLines(trail,[]);
    return true;
  }
  // Reuse one buffer for the short highlighted section of the current move.
  const tail=new T.Float32BufferAttribute(new Float32Array(12*6),3);
  trail.frustumCulled=false;
  function highlight(trace,now){
    if(!now||!now.kind){trail.visible=false;return}
    if(trail.geometry.getAttribute('position')!==tail)trail.geometry.setAttribute('position',tail);
    let count=0;
    for(let i=Math.max(0,now.index-11);i<=now.index;i++){
      const {s}=trace.moves[i];
      if(!s[6])continue;
      tail.setXYZ(count++,...local(...s));
      tail.setXYZ(count++,...(i===now.index?local(...now.position):local(s[3],s[4],s[5])));
    }
    tail.needsUpdate=true;
    trail.geometry.setDrawRange(0,count);
    trail.visible=count>0;
  }
  return {update,show,setUnprinted,highlight,bounds};
}

function createStage(host,light,machine,modelName,onFailure){
  const layout=drawing(machine, modelName);
  const {span,depth,height,unit}=layout;
  const renderer=new T.WebGLRenderer({antialias:true,alpha:true,stencil:true,powerPreference:'low-power'});
  const canvas=renderer.domElement;
  renderer.setClearColor(0,0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio,1.65));
  renderer.localClippingEnabled=true;
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=T.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate=false;
  renderer.shadowMap.needsUpdate=true;
  renderer.outputColorSpace=T.SRGBColorSpace;
  canvas.tabIndex=0;
  canvas.setAttribute('aria-label',tr("打印机三维视图，可拖动或用方向键旋转，用滚轮或加减键缩放"));
  canvas.setAttribute('role','img');
  canvas.dataset.nozzles=String(layout.tools.length);
  canvas.dataset.motion=layout.bedMoves?'bed_y':'gantry';
  host.appendChild(canvas);
  const scene=new T.Scene();
  const camera=new T.PerspectiveCamera(32,1,Math.max(.01,span/1000),span*22);
  const controls=new OrbitControls(camera,canvas);
  controls.enablePan=true;
  controls.screenSpacePanning=true;
  controls.minPolarAngle=.07;controls.maxPolarAngle=Math.PI*.63;
  controls.minDistance=span*.09;controls.maxDistance=span*12;
  controls.zoomSpeed=.84;
  function applyControlMode(mode){
    if(mode==='cad'){
      // CAD-like: Middle-drag = Pan, Right-drag = Rotate, Left-drag = Rotate, Wheel = Zoom
      controls.mouseButtons={LEFT:T.MOUSE.ROTATE,MIDDLE:T.MOUSE.PAN,RIGHT:T.MOUSE.ROTATE};
    }else{
      // Standard: Left-drag = Rotate, Middle-drag = Pan, Right-drag = Pan, Wheel = Zoom
      controls.mouseButtons={LEFT:T.MOUSE.ROTATE,MIDDLE:T.MOUSE.PAN,RIGHT:T.MOUSE.PAN};
    }
    canvas.dataset.controlMode=mode||'standard';
  }
  applyControlMode('standard');
  // Prevent default browser auto-scroll icon on middle-button press over 3D canvas
  const blockMiddle=e=>{if(e.button===1)e.preventDefault()};
  canvas.addEventListener('mousedown',blockMiddle);
  canvas.addEventListener('auxclick',blockMiddle);
  const rig=createRig(scene,layout,light);
  scene.add(new T.HemisphereLight(0xeef6ff,0xcad2cc,light?1.75:1.43));
  const sun=(color,power,x,y,z,shadow=false)=>{
    const lamp=new T.DirectionalLight(color,power);
    lamp.position.set(x*span,y*span,z*span);scene.add(lamp);
    if(shadow){
      lamp.castShadow=true;
      Object.assign(lamp.shadow.camera,{left:-span,right:span,top:1.5*span,bottom:-span,near:.1,far:span*5});
      lamp.shadow.mapSize.set(1024,1024);
      lamp.shadow.normalBias=.55*unit;
    }
  };
  sun(0xfff4e1,2.2,-1,1.64,1.24,true);
  sun(0xefffff,2.5,.4,1,-1.6);
  sun(0xb7d4e2,1.15,1.65,.33,.18);
  let clock=0;
  let frame=0,dead=false,plate,trace=track([]),previous=0,elapsed=0;
  let current=null,scan=false,running=false,source='idle',lastPose=null,restore=null;
  function draw(){
    if(!dead&&!frame&&!document.hidden)frame=requestAnimationFrame(paint);
  }
  function paint(time){
    frame=0;
    if(dead||document.hidden)return;
    if(running&&previous&&time-previous<1000/48){draw();return}
    if(running&&previous){const dt=Math.min(.15,(time-previous)/1000);elapsed+=dt;clock+=dt}
    previous=running?time:0;
    if(current){
      const machine=current.machine;
      const step=source==='replay'?atTime(trace,elapsed):null;
      const hold=['PAUSE','PAUSED'].includes(current.state);
      lastPose=step?.position||(source==='position'?machine.position_mm:null)||
        (hold?(lastPose||trace.moves[0]?.s.slice(0,3)):null);
      const active=current.printing && current.state==='RUNNING';
      const bounds=plate?.bounds;
      const cutY=current.job?.height_mm??lastPose?.[2]??0;
      if(source==='sweep'){
        const x=bounds?(bounds.min.x+bounds.max.x)/2:0;
        const z=bounds?(bounds.min.z+bounds.max.z)/2:0;
        const w=bounds?bounds.max.x-bounds.min.x:layout.width;
        const d=bounds?bounds.max.z-bounds.min.z:layout.depth;
        lastPose=[layout.cx+x+w*.32*Math.cos(clock*1.8),layout.cy-z+d*.29*Math.sin(clock*2.7),cutY];
      }
      rig.move(lastPose,machine.active);
      rig.setStatus?.({
        state: current.state,
        progress: current.progress,
        nozzle: current.temperatures?.nozzle,
        bed: current.temperatures?.bed,
        color: current.job?.color,
      });
      const angle=rig.effects(active,clock,cutY,bounds,step?.kind||source==='sweep');
      canvas.dataset.radar=angle?.toFixed(5)??'';
      rig.group.position.z=scan?-rig.bed.position.z:0;
      plate?.highlight(trace,step);
      // Coordinates visible in local diagnostic tools are explicitly labelled
      // with their source. These cannot be sent back to the printer.
      canvas.dataset.xyz=lastPose?.map(n=>n.toFixed(2)).join(',')||'';
      canvas.dataset.bedZ=rig.bed.position.z.toFixed(2);
    }
    renderer.render(scene,camera);
    if(running)draw();
  }
  function visibility(){
    previous=0;
    if(document.hidden){cancelAnimationFrame(frame);frame=0}
    else draw();
  }
  function frameView(focus,resetDirection){
    const direction=resetDirection?new T.Vector3(.98,.75,1.93):camera.position.clone().sub(controls.target);
    let distance;
    if(focus&&plate){
      const box=plate.bounds;
      const size=box.getSize(new T.Vector3());
      box.getCenter(controls.target);
      const extent=Math.max(size.x,size.y,size.z,span*.12);
      distance=extent*3.23;
    }else if(layout.isCrealityHi){
      const cfsOffset=layout.hasCfs?-58*unit:16*unit;
      controls.target.set(cfsOffset,height*.46,6*unit);
      distance=Math.max(span*(layout.hasCfs?4.45:3.85),(height+155*unit)*2.95,depth*4.2);
    }else if(layout.isCrealityBedSlinger){
      controls.target.set(12*unit,height*.45,4*unit);
      distance=Math.max(span*3.75,(height+145*unit)*2.85,depth*4.0);
    }else if(layout.variant==='ender5_cube'){
      controls.target.set(0,height*.48,0);
      distance=Math.max(span*3.85,(height+130*unit)*2.95,depth*4.05);
    }else if(layout.variant==='cr30_belt'){
      controls.target.set(0,height*.42,0);
      distance=Math.max(span*3.55,depth*3.45,(height+160*unit)*3.25);
    }else if(layout.isCrealityK2){
      const cfsH=layout.hasCfs?265*unit:75*unit;
      controls.target.set(0,layout.hasCfs?height*.64+55*unit:height*.50,0);
      distance=Math.max(span*(layout.hasCfs?4.25:3.65),(height+cfsH)*3.15,depth*(layout.hasCfs?4.35:3.85));
    }else if(layout.isCrealityCoreXY){
      const cfsH=layout.hasCfs?255*unit:110*unit;
      controls.target.set(0,layout.hasCfs?height*.62+48*unit:height*.48,0);
      distance=Math.max(span*(layout.hasCfs?4.15:3.6),(height+cfsH)*3.0,depth*(layout.hasCfs?4.2:3.7));
    }else{
      controls.target.set(0,height*.41,0);
      distance=Math.max(span*3.14,(height+65*unit)*2.41,depth*(layout.bedMoves?3.65:3.08));
    }
    camera.position.copy(direction.normalize().multiplyScalar(distance/Math.min(1,camera.aspect))).add(controls.target);
    controls.update();draw();
  }
  function reset(){frameView(scan,true);restore=null}
  function size(){
    const w=host.clientWidth,h=host.clientHeight;
    if(!w||!h)return;
    renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();
    reset();
  }
  function keyboard(event){
    const s=new T.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    if(event.key==='ArrowLeft')s.theta-=.13;
    else if(event.key==='ArrowRight')s.theta+=.13;
    else if(event.key==='ArrowUp')s.phi-=.1;
    else if(event.key==='ArrowDown')s.phi+=.1;
    else if(event.key==='+'||event.key==='=')s.radius*=.88;
    else if(event.key==='-')s.radius*=1.12;
    else if(event.key==='Home'){reset();return}
    else return;
    event.preventDefault();
    camera.position.setFromSpherical(s).add(controls.target);
    controls.update();draw();
  }
  const resize=new ResizeObserver(size);
  resize.observe(host);size();
  controls.addEventListener('change',draw);
  document.addEventListener('visibilitychange',visibility);
  canvas.addEventListener('keydown',keyboard);
  canvas.addEventListener('webglcontextlost',onFailure);
  return {
    update(next){
      if(dead)return;
      const {job,state,machine,printing,transparent,showUnprinted,play,controlMode}=next;
      applyControlMode(controlMode||'standard');
      current=next;
      const wantUnprinted=showUnprinted!==false;
      const changed=plate?.update(job,state);
      if(changed){
        trace=track(job.segments);
        elapsed=previous=0;
        lastPose=null;
        renderer.shadowMap.needsUpdate=true;
      }
      if(plate){
        plate.setUnprinted(wantUnprinted);
      }
      if(plate&&scan!==transparent){
        scan=transparent;plate.show(scan);rig.transparent(scan);
        if(scan){
          restore={eye:camera.position.clone(),target:controls.target.clone()};
          frameView(true,false);
        }else if(restore){
          camera.position.copy(restore.eye);controls.target.copy(restore.target);
          controls.update();restore=null;
        }else frameView(false,false);
        renderer.shadowMap.needsUpdate=true;
      }
      source=motionSource(machine,plate?job:null,state,printing);
      if(printing&&state==='RUNNING'&&!trace.moves.length&&!machine.position_mm)source='sweep';
      running=printing&&state==='RUNNING'&&play!==false;
      canvas.dataset.view=scan?'transparent':'solid';
      canvas.dataset.unprinted=String(wantUnprinted);
      canvas.dataset.source=source;
      canvas.dataset.playing=String(running);
      canvas.dataset.interior=String(scan?job?.interior?.length||0:0);
      if(!running)previous=0;
      draw();
    },
    reset,
    async load(url,signal){
      const response=await fetch(url,{cache:'no-store',signal,redirect:'error'});
      if(!response.ok)throw Error('plate unavailable');
      const manager=new T.LoadingManager();
      manager.setURLModifier(url=>{
        if(!/^(blob:|data:)/.test(url))throw Error('external resource');
        return url;
      });
      const result=await new GLTFLoader(manager).parseAsync(await response.arrayBuffer(),'');
      if(dead){free(result.scene);return}
      try{plate=attachPlate(result.scene,rig,layout,light,machine,current?.job?.color,current?.showUnprinted!==false)}
      catch(error){free(result.scene);throw error}
    },
    dispose(){
      dead=true;cancelAnimationFrame(frame);resize.disconnect();
      canvas.removeEventListener('keydown',keyboard);
      canvas.removeEventListener('mousedown',blockMiddle);
      canvas.removeEventListener('auxclick',blockMiddle);
      canvas.removeEventListener('webglcontextlost',onFailure);
      document.removeEventListener('visibilitychange',visibility);
      controls.removeEventListener('change',draw);controls.dispose();
      free(scene);renderer.dispose();canvas.remove();
    }
  };
}


export default function PrinterCabin(props){
  const {job,theme,machine={},model='',onPhase}=props;
  const host=useRef(null),stage=useRef(null),current=useRef(props);
  const [phase,setPhase]=useState('loading');
  const [attempt,retry]=useState(0);
  current.current=props;
  const url=job?.url;
  // Live telemetry changes never re-create the WebGL context or restart a path.
  const geometry=JSON.stringify([model,machine.bed,machine.height_mm,machine.kinematics,machine.tools]);
  useEffect(()=>{
    const controller=new AbortController();
    function failed(){
      if(controller.signal.aborted)return;
      stage.current?.dispose();stage.current=null;
      setPhase('fallback');
    }
    try{
      const cabin=createStage(host.current,theme==='light',machine,model,failed);
      stage.current=cabin;
      if(url){
        setPhase('loading');
        cabin.load(url,controller.signal).then(()=>{
          if(!controller.signal.aborted&&stage.current===cabin){
            cabin.update(current.current);
            setPhase('ready');
          }
        }).catch(failed);
      }else{cabin.update(current.current);setPhase('empty')}
    }catch{failed()}
    return ()=>{controller.abort();stage.current?.dispose();stage.current=null};
  },[url,theme,geometry,attempt]);
  useEffect(()=>{onPhase(phase)},[phase,onPhase]);
  useEffect(() => {
    host.current?.querySelector('canvas')?.setAttribute('aria-label', tr("打印机三维视图，可拖动或用方向键旋转，用滚轮或加减键缩放"));
  });
  useEffect(()=>stage.current?.update(props),[job,props.state,machine,props.progress,props.temperatures,props.play,props.transparent,props.showUnprinted,props.printing,props.controlMode]);
  return <div className="cabin-wrap" data-phase={phase}>
    <div ref={host} className="cabin-host" hidden={phase==='fallback'||phase==='failed'}/>
    {phase==='loading'&&<span className="cabin-message">{tr("读取当前切片…")}</span>}
    {['fallback','failed'].includes(phase)?
      <div className="cabin-fallback">
        {phase==='fallback'&&job?.cover&&<img src={job.cover} onError={()=>setPhase('failed')} alt={tr("本次切片整盘预览")}/>}
        <span>{phase==='fallback'&&job?.cover?tr("当前切片 · 静态预览"):tr("三维视图暂时不可用")}</span>
        <button onClick={()=>retry(n=>n+1)}>{tr("重试")}</button>
      </div>:
      <button className="cabin-reset" onClick={()=>stage.current?.reset()} title={tr("重置机舱视角")} aria-label={tr("重置机舱视角")}><RotateCcw size={17}/></button>}
  </div>;
}
