// 只读图片查看器：缩放和平移只改变显示，不改原图或账户素材。
let viewer;

function sourceUrl(value) {
  if(typeof value!=='string'||!value.trim())throw new Error('图片地址无效，无法打开预览。');
  const url = new URL(value, location.href);
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== location.origin || url.username || url.password) {
    throw new Error('图片地址无效，无法打开预览。');
  }
  return url.href;
}

function createViewer() {
  const dialog = document.createElement('dialog');
  dialog.className = 'photo-viewer';
  dialog.setAttribute('aria-label', '图片查看');
  dialog.innerHTML = '<div class="pv-header"><h2 class="pv-title" data-user-content></h2><button type="button" class="pv-close" data-pv="close">×</button></div><div class="pv-toolbar" role="group"><button type="button" data-pv="fit"></button><button type="button" data-pv="actual">100%</button><span class="pv-divider" aria-hidden="true"></span><button type="button" data-pv="out">−</button><output class="pv-scale" aria-live="polite">—</output><button type="button" data-pv="in">＋</button></div><div class="pv-viewport" tabindex="0"><img class="pv-image" draggable="false" data-user-content><p class="pv-message" role="status"></p></div><p class="pv-help"></p>';
  document.body.append(dialog);
  const find = selector => dialog.querySelector(selector);
  const image = find('.pv-image'), viewport = find('.pv-viewport'), ratio = find('.pv-scale'), message = find('.pv-message');
  const controls = [...dialog.querySelectorAll('[data-pv]:not([data-pv="close"])')];
  const pointers = new Map();
  const state = {ready:false, scale:1, x:0, y:0, width:0, height:0, mode:'fit', previousFocus:null, pan:null, pinch:null};
  let activeSource = '';
  const fitScale = () => Math.min(1, Math.max(1, viewport.clientWidth - 24) / state.width, Math.max(1, viewport.clientHeight - 24) / state.height);
  const boundedScale = value => Math.min(4, Math.max(fitScale(), value));
  function constrain() {
    const limitX = Math.max(0, (state.width * state.scale - viewport.clientWidth) / 2);
    const limitY = Math.max(0, (state.height * state.scale - viewport.clientHeight) / 2);
    state.x = Math.max(-limitX, Math.min(limitX, state.x));
    state.y = Math.max(-limitY, Math.min(limitY, state.y));
  }
  function render() {
    if (!state.ready || !dialog.open) return;
    constrain();
    image.style.width = state.width + 'px'; image.style.height = state.height + 'px';
    image.style.transform = `translate(${viewport.clientWidth / 2 + state.x - state.width * state.scale / 2}px, ${viewport.clientHeight / 2 + state.y - state.height * state.scale / 2}px) scale(${state.scale})`;
    ratio.textContent = Math.round(state.scale * 100) + '%';
    find('[data-pv="out"]').disabled = state.scale <= fitScale() + .0001;
    find('[data-pv="in"]').disabled = state.scale >= 4 - .0001;
    find('[data-pv="fit"]').setAttribute('aria-pressed', String(state.mode === 'fit'));
    find('[data-pv="actual"]').setAttribute('aria-pressed', String(state.mode === 'actual'));
    viewport.classList.toggle('pv-can-pan', state.width * state.scale > viewport.clientWidth || state.height * state.scale > viewport.clientHeight);
  }
  function fit() {
    if (!state.ready) return;
    state.scale = fitScale(); state.x = 0; state.y = 0; state.mode = 'fit'; render();
  }
  function zoomAt(value, px = 0, py = 0, mode = 'custom') {
    if (!state.ready) return;
    const next = boundedScale(value), factor = next / state.scale;
    state.x = px - (px - state.x) * factor;
    state.y = py - (py - state.y) * factor;
    state.scale = next; state.mode = mode; render();
  }
  function point(event) {
    const rect = viewport.getBoundingClientRect();
    return {x:event.clientX - rect.left - rect.width / 2, y:event.clientY - rect.top - rect.height / 2};
  }
  function resetGesture() {
    state.pan = null; state.pinch = null;
    const values = [...pointers.values()];
    if (values.length >= 2) {
      const [a,b] = values;
      state.pinch = {distance:Math.max(1, Math.hypot(a.x-b.x,a.y-b.y)), cx:(a.x+b.x)/2, cy:(a.y+b.y)/2, scale:state.scale, x:state.x, y:state.y};
    } else if (values.length === 1) {
      state.pan = {point:values[0], x:state.x, y:state.y};
    }
  }
  viewport.addEventListener('pointerdown', event => {
    if (!state.ready || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault(); viewport.focus({preventScroll:true});
    pointers.set(event.pointerId, point(event));
    try {viewport.setPointerCapture(event.pointerId);} catch {/* 指针失效时由下一次手势恢复。 */}
    resetGesture(); viewport.classList.add('pv-dragging');
  });
  viewport.addEventListener('pointermove', event => {
    if (!pointers.has(event.pointerId) || !state.ready) return;
    event.preventDefault(); pointers.set(event.pointerId, point(event));
    const values = [...pointers.values()];
    if (values.length >= 2 && state.pinch) {
      const [a,b] = values, start = state.pinch;
      const scale = boundedScale(start.scale * Math.hypot(a.x-b.x,a.y-b.y) / start.distance);
      state.x = (a.x+b.x)/2 - (start.cx-start.x) * scale / start.scale;
      state.y = (a.y+b.y)/2 - (start.cy-start.y) * scale / start.scale;
      state.scale = scale; state.mode = 'custom'; render();
    } else if (state.pan) {
      const current = values[0], start = state.pan;
      state.x = start.x + current.x - start.point.x;
      state.y = start.y + current.y - start.point.y;
      render();
    }
  });
  function release(event) {
    pointers.delete(event.pointerId);
    try {if(viewport.hasPointerCapture(event.pointerId))viewport.releasePointerCapture(event.pointerId);} catch {}
    resetGesture(); if(!pointers.size)viewport.classList.remove('pv-dragging');
  }
  for (const event of ['pointerup','pointercancel','lostpointercapture']) viewport.addEventListener(event,release);
  viewport.addEventListener('wheel', event => {
    if (!state.ready) return;
    event.preventDefault(); const at = point(event);
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
    zoomAt(state.scale * Math.exp(-delta * .002), at.x, at.y);
  }, {passive:false});
  viewport.addEventListener('dblclick', event => {
    if (!state.ready) return;
    event.preventDefault();
    if (state.scale > fitScale() + .001) fit();
    else {const at=point(event);zoomAt(Math.max(1,state.scale*2),at.x,at.y);}
  });
  dialog.addEventListener('click', event => {
    const action = event.target.closest('[data-pv]')?.dataset.pv;
    if(action==='close')dialog.close();
    else if(action==='fit')fit();
    else if(action==='actual')zoomAt(1,0,0,'actual');
    else if(action==='out')zoomAt(state.scale/1.35);
    else if(action==='in')zoomAt(state.scale*1.35);
    else if(event.target===dialog){const rect=dialog.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)dialog.close();}
  });
  dialog.addEventListener('keydown', event => {
    if(!state.ready)return;
    if(['+','=','-','0','1','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))event.preventDefault();
    if(event.key==='+'||event.key==='=')zoomAt(state.scale*1.35);
    else if(event.key==='-')zoomAt(state.scale/1.35);
    else if(event.key==='0')fit();
    else if(event.key==='1')zoomAt(1,0,0,'actual');
    else if(event.key.startsWith('Arrow')){state.x+=event.key==='ArrowLeft'?60:event.key==='ArrowRight'?-60:0;state.y+=event.key==='ArrowUp'?60:event.key==='ArrowDown'?-60:0;render();}
  });
  dialog.addEventListener('close', () => {
    // close 事件排队送达；若同一轮已重新打开，不清理新的图片。
    if(dialog.open)return;
    state.ready=false; pointers.clear(); state.pan=null; state.pinch=null;
    image.onload=null; image.onerror=null; image.removeAttribute('src'); image.removeAttribute('style');
    viewport.classList.remove('pv-can-pan','pv-dragging');
    const target=state.previousFocus;state.previousFocus=null;
    if(target?.isConnected&&!target.disabled&&!target.closest('dialog:not([open])'))target.focus({preventScroll:true});
  });
  new ResizeObserver(() => {if(!state.ready||!dialog.open)return;if(state.mode==='fit')fit();else{state.scale=boundedScale(state.scale);render();}}).observe(viewport);
  return {
    dialog,
    open(src,alt) {
      const en=document.documentElement.lang.toLowerCase().startsWith('en');
      const labels=en?{title:'Photo preview',close:'Close image viewer',fit:'Fit to window',actual:'Original size, 100%',out:'Zoom out',in:'Zoom in',tools:'Image zoom controls',canvas:'Photo. Drag to pan, use the wheel or two fingers to zoom.',loading:'Loading photo…',error:'The photo could not be loaded. Close this view and try again.',help:'Drag to pan · Wheel or pinch to zoom · Double-click to fit · Esc to close'}:{title:'照片预览',close:'关闭大图',fit:'适应窗口',actual:'原始尺寸，100%',out:'缩小',in:'放大',tools:'图片缩放操作',canvas:'照片。拖动平移，滚轮或双指缩放。',loading:'正在读取照片…',error:'照片暂时无法读取，请关闭后重新打开。',help:'拖动查看 · 滚轮或双指缩放 · 双击适应窗口 · Esc 关闭'};
      if(!dialog.open){state.previousFocus=document.activeElement;dialog.showModal();}
      state.ready=false;state.scale=1;state.x=0;state.y=0;state.mode='fit';pointers.clear();state.pan=null;state.pinch=null;
      activeSource=src;
      dialog.setAttribute('aria-label',labels.title);find('.pv-title').textContent=alt||labels.title;
      find('[data-pv="close"]').setAttribute('aria-label',labels.close);
      find('[data-pv="fit"]').textContent=labels.fit;
      for(const key of ['actual','out','in'])find('[data-pv="'+key+'"]').setAttribute('aria-label',labels[key]);
      find('.pv-toolbar').setAttribute('aria-label',labels.tools);viewport.setAttribute('aria-label',labels.canvas);
      find('.pv-help').textContent=labels.help;ratio.textContent='—';message.textContent=labels.loading;message.hidden=false;image.hidden=true;
      for(const control of controls)control.disabled=true;
      image.alt=alt||labels.title;
      image.onload=()=>{if(!dialog.open||image.currentSrc!==activeSource)return;state.width=image.naturalWidth;state.height=image.naturalHeight;if(!state.width||!state.height){image.onerror();return;}state.ready=true;message.hidden=true;image.hidden=false;for(const control of controls)control.disabled=false;fit();};
      image.onerror=()=>{if(!dialog.open)return;state.ready=false;image.hidden=true;message.textContent=labels.error;message.hidden=false;for(const control of controls)control.disabled=true;};
      image.src=src;find('[data-pv="close"]').focus({preventScroll:true});
    },
  };
}

export function openPhotoViewer({src,alt=''}={}) {
  const safe=sourceUrl(src);
  if(!viewer)viewer=createViewer();
  viewer.open(safe,String(alt||''));
  return {close:()=>viewer.dialog.open&&viewer.dialog.close(),element:viewer.dialog};
}

// 账户切换或主页面卸载私有内容时，可同时关掉独立查看器。
export function closePhotoViewer(){if(viewer?.dialog.open)viewer.dialog.close();}
