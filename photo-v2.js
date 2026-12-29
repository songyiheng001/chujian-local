import {makeZip} from './zip.mjs';
import {openPhotoViewer,closePhotoViewer} from './photo-viewer.js';
import {translate as tr,translateError,getLanguage,localize,installUITranslations} from './photo-v2-i18n.js';
import {createSetsStudio} from './sets-studio.js';
import {SINGLE_TEMPLATES} from './sets-model.mjs';

const LOCAL_OWNER='local-owner';
const BASE=new URL('./',import.meta.url),API=new URL('api/photo-v2/',BASE),entryParams=new URL(location.href).searchParams,entryPath=location.pathname;
const $=selector=>document.querySelector(selector);
const escapeHTML=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icons={photo:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 16 5-5 4 4 4-6 5 7"/>',video:'<rect x="3" y="5" width="13" height="14" rx="3"/><path d="m16 10 5-3v10l-5-3"/>',grid:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',folder:'<path d="M3 7V5a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',user:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',plus:'<path d="M12 5v14M5 12h14"/>',arrow:'<path d="M4 12h16m-6-6 6 6-6 6"/>',save:'<path d="M5 3h12l4 4v14H3V3z"/><path d="M7 3v6h9V3M7 21v-8h10v8"/>',check:'<path d="m5 12 4 4L19 6"/>',download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'};
const icon=name=>'<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">'+(icons[name]||icons.photo)+'</svg>';
const roleLabel={reference:'本人参考照',base:'构图底图',daily:'日常照片',main:'人物主图',environment:'环境配图',repair:'修改版本'};
const materialCategories=[['all','全部'],['reference','本人照片'],['base','构图底图'],['daily','日常照片'],['output','生成结果']];
let tplGender='all',tplSelected='';
const materialCategory=item=>['reference','base','daily'].includes(item.role)?item.role:'output';
const material=id=>state.materials.find(item=>item.id===id);
const statusLabel={draft:'待生成',main_ready:'照片已保存',confirmed:'照片已保存',ready:'照片已保存',needs_revision:'本次未完成',blocked:'结果待核对'};
const actionLabel={reroll:'正在重新抽卡',main:'正在制作人物主图',environment:'正在制作环境配图',repair:'正在按要求修改照片',caption:'正在为所选照片配文','retry-review':'正在重新检查已保存照片','check-sources':'正在检查本人照与底图','check-selection':'正在检查所选照片'};
const isSetsEntry=!entryParams.get('project')&&entryParams.get('mode')!=='single';
const initialTemplate=entryParams.get('template')||'';
const state={owner:LOCAL_OWNER,epoch:0,started:false,project:null,projects:[],materials:[],draft:null,dirty:false,conflict:false,credits:999999,localConfig:null,view:'photo',photoMode:isSetsEntry?'sets':'single',worksTab:isSetsEntry?'sets':'single',assetsTab:isSetsEntry?'sets':'single',setsJobId:entryParams.get('job')||'',setsTemplateId:initialTemplate,phase:0,compare:'result',focusId:'',busy:false,busyText:'',error:'',errorCode:'',loading:false,uploadTicket:null,submittedPaid:false,filter:'all',pickerRole:'',pickerFilter:'all',pickerSelection:'',pollTimer:0,polling:false,controllers:new Set()};
let toastTimer,dialogHandler=null;
const setsStudio=createSetsStudio({
  dialog:$('#setsDialog'),
  photoInput:$('#setsPhotoInput'),
  toast,
  onCredits:credits=>{state.credits=credits},
  onSwitchToSingle:()=>{state.view='photo';state.photoMode='single';state.setsJobId='';setLocation();render()},
  onOpenConfig:()=>{openLocalConfigDialog()},
  onGoCreate:()=>{state.view='photo';state.photoMode='sets';state.setsJobId='';setLocation();render()},
  onGoWorks:()=>{state.view='projects';state.worksTab='sets';state.setsJobId='';setLocation();render()},
  onOpenJob:(jobId,{replace=false}={})=>{state.view='photo';state.photoMode='sets';state.setsJobId=jobId;const url=new URL('studio/v2',BASE);url.searchParams.set('job',jobId);if(replace)history.replaceState({},'',url.pathname+url.search);else history.pushState({},'',url.pathname+url.search);render()},
  onSelectTemplate:templateId=>{state.setsTemplateId=templateId||'';if(state.view==='photo'&&state.photoMode==='sets'&&!state.setsJobId)setLocation()},
});
const ownerId=()=>LOCAL_OWNER;
const asset=id=>state.project?.assets?.find(item=>item.id===id);
const latestRole=role=>state.project?.assets?.filter(item=>item.role===role).at(-1);
const reference=()=>asset(state.project?.referenceAssetId)||latestRole('reference');
const basePhoto=()=>asset(state.project?.baseAssetId)||latestRole('base');
const mainPhoto=()=>asset(state.focusId)||asset(state.project?.selectedMainAssetId)||asset(state.project?.mainAssetId)||latestRole('main');
const mainVersions=()=>state.project?.mainVersions||state.project?.assets?.filter(item=>item.role==='main')||[];
const versionLabel=item=>item.role==='repair'||item.legacy?'历史修改版':item.parentAssetId?'第2次结果':'第1次结果';
const isRunning=()=>Boolean(state.project?.activeAction);
const isBlocked=()=>state.project?.status==='blocked';
const locked=()=>state.busy||isRunning();
const generationStarted=()=>Number(state.project?.limits?.generated||0)>0||Boolean(state.project?.mainAssetId);
const disabled=condition=>condition?' disabled':'';
const idOK=id=>typeof id==='string'&&/^[A-Za-z0-9-]{8,100}$/.test(id);

function imageUrl(value){
  try{const url=new URL(value,BASE);return url.origin===location.origin&&url.pathname.startsWith(API.pathname+'assets/')&&/^[A-Za-z0-9-]{8,100}$/.test(url.pathname.slice((API.pathname+'assets/').length))?url.href:''}catch{return ''}
}
function img(item,alt='',extra=''){
  const src=imageUrl(item?.url);return src?'<img src="'+escapeHTML(src)+'" alt="'+escapeHTML(alt||roleLabel[item.role]||'照片')+'" '+extra+'>':'';
}
function toast(message){clearTimeout(toastTimer);$('#notice').textContent=message;localize($('#notice'));$('#notice').classList.add('show');toastTimer=setTimeout(()=>$('#notice').classList.remove('show'),5000)}
function openDialog(title,content,actions,handler){$('#dialog').classList.remove('material-picker');$('#dialogTitle').textContent=title;$('#dialogContent').innerHTML=content;$('#dialogActions').innerHTML=actions;dialogHandler=handler||null;localize($('#dialog'));$('#dialog').showModal()}
function closeDialog(){$('#dialog').close();$('#dialog').classList.remove('material-picker');dialogHandler=null}
function button(text,action,classes='secondary',off=false,attrs=''){return '<button class="btn '+classes+'" data-action="'+action+'"'+disabled(off)+' '+attrs+'>'+text+'</button>'}
function title(name,actions='',badge=''){return '<header class="page-heading"><div class="title-row"><h1>'+name+'</h1>'+badge+'</div><div class="heading-actions">'+actions+'</div></header>'}
function projectUrl(id){const url=new URL('studio/v2',BASE);if(id)url.searchParams.set('project',id);else if(state.photoMode==='sets'&&state.setsJobId)url.searchParams.set('job',state.setsJobId);else if(state.photoMode==='sets'){url.searchParams.set('mode','sets');const tpl=state.setsTemplateId||new URLSearchParams(location.search).get('template')||'';if(tpl)url.searchParams.set('template',tpl);
    const src=entryParams.get('src'),scene=entryParams.get('scene');
    if(/^(xhs|wx|ref|qa)(-[a-z0-9]{1,12}){0,3}$/.test(src))url.searchParams.set('src',src);
    if(!tpl&&['profile','intro','feed','all'].includes(scene))url.searchParams.set('scene',scene);
  }return url}
function setLocation(){const url=state.view==='projects'?new URL('works',BASE):projectUrl(state.photoMode==='single'?state.project?.id:'');if(!['photo','projects'].includes(state.view))url.hash=state.view;history.replaceState({},'',url.pathname+url.search+url.hash)}
function syncProject(project,{preserveDraft=false}={}){
 if(!project||!idOK(project.id)||!Array.isArray(project.assets))throw new Error('照片数据无法读取，请刷新重试。');
 const same=state.project?.id===project.id;
 if(!(same&&preserveDraft&&state.dirty)){state.draft={name:project.name||tr('我的照片'),goal:project.goal||''};state.dirty=false}
 state.project=project;
 state.focusId=project.selectedMainAssetId||project.mainAssetId||'';
 state.phase=state.focusId?1:0;setLocation();schedulePoll();
}
async function request(path,{method='GET',body,timeout=30000}={}){
  const epoch=state.epoch,owner=state.owner,controller=new AbortController();state.controllers.add(controller);
  try{
    const response=await fetch(new URL(path,API),{method,credentials:'same-origin',cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(timeout)]),...(body!==undefined?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
    let value;try{value=await response.json()}catch{throw new Error('服务器响应暂时无法读取，请取回方案确认结果。')}
    if(epoch!==state.epoch||owner!==ownerId())throw Object.assign(new Error('账户已切换'),{cancelled:true});
    if(Number.isSafeInteger(value.credits)){state.credits=value.credits;setsStudio.syncCredits(value.credits)}
    if(!response.ok)throw Object.assign(new Error(value.error||'操作未完成，请稍后重试。'),{status:response.status,code:value.code,project:value.project});
    return value;
  }finally{state.controllers.delete(controller)}
}
async function loadLocalConfig(){
  try{
    const res=await fetch(new URL('api/local-config',BASE),{credentials:'same-origin',cache:'no-store'});
    if(!res.ok)return null;
    state.localConfig=await res.json();
    renderLocalConfigChrome();
    return state.localConfig;
  }catch{return null}
}
function renderLocalConfigChrome(){
  const cfg=state.localConfig;
  const btn=$('#configStatusBtn'),label=$('#configStatusLabel'),banner=$('#localKeyBanner');
  if(!cfg||!btn||!label||!banner)return;
  const active=cfg.providers?.[cfg.provider];
  if(cfg.live){
    btn.classList.remove('needs-key');btn.classList.add('ready');
    label.textContent=(active?.shortLabel||cfg.providerLabel||'已连接')+' · 设置';
    banner.hidden=true;banner.innerHTML='';
  }else{
    btn.classList.remove('ready');btn.classList.add('needs-key');
    label.textContent='未配置 API Key';
    banner.hidden=false;
    banner.innerHTML='<div class="local-key-banner-copy"><strong>尚未配置生图 API Key（当前为本地浏览模式）</strong><span>支持阿里云百炼千问（推荐国内直连）、火山方舟 Seedream 5.5 或 OpenAI。你可以直接在这里填入 Key，或双击文件夹里的 1_填写API密钥.bat 完成配置。</span></div>'+button('立即设置 API Key','open-config','primary compact');
  }
}
function openLocalConfigDialog(){
  const cfg=state.localConfig;
  const current=cfg?.provider||'dashscope';
  const providers=cfg?.providers||{
    dashscope:{label:'阿里云百炼千问（推荐 · 国内直连）',configured:false,maskedKey:'',model:'qwen-image-2.1-pro'},
    seedream:{label:'火山方舟 Seedream 5.5（国内直连）',configured:false,maskedKey:'',model:'doubao-seedream-5-5'},
    openai:{label:'OpenAI 图片编辑（海外通道）',configured:false,maskedKey:'',model:'gpt-image-2.6-sunburst'},
  };
  const order=['dashscope','seedream','openai'];
  const optionsHtml=order.map(id=>{
    const item=providers[id]||{};
    const checked=id===current;
    const statusText=item.configured?`已保存密钥（${escapeHTML(item.maskedKey)}）`:'尚未填写密钥';
    return `<label class="local-provider-option ${checked?'selected':''}" data-provider-card="${id}">
      <input type="radio" name="localProvider" value="${id}" ${checked?'checked':''}>
      <span class="local-provider-meta">
        <strong>${escapeHTML(item.label||id)}</strong>
        <span>默认模型：${escapeHTML(item.model||'')}</span>
        <span class="local-provider-state ${item.configured?'':'unset'}">${statusText}</span>
      </span>
    </label>`;
  }).join('');
  const body=`<div class="local-config-form">
    <div class="local-provider-list">${optionsHtml}</div>
    <div>
      <label class="field" for="localApiKeyInput">API Key（留空表示保留当前已保存密钥，仅切换平台）</label>
      <input class="input" id="localApiKeyInput" type="password" autocomplete="off" placeholder="粘贴所选平台的 API Key，例如 sk-...">
    </div>
    <p class="local-config-hint">密钥仅保存在你电脑本目录下的 <code>.env</code> 文件中，生图请求由本机直连所选平台，不经过任何中转服务器。</p>
  </div>`;
  openDialog('设置生图引擎与 API Key',body,button('取消','close-dialog','secondary')+button('保存并立即生效','submit-paid','primary'),async()=>{
    const selected=$('#dialog input[name="localProvider"]:checked')?.value||'dashscope';
    const apiKey=$('#localApiKeyInput')?.value?.trim()||'';
    const res=await fetch(new URL('api/local-config',BASE),{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider:selected,apiKey})});
    const data=await res.json().catch(()=>({}));
    if(!res.ok){toast(data.error||'保存失败，请检查输入后重试。');return}
    state.localConfig=data;
    renderLocalConfigChrome();
    closeDialog();
    setsStudio.reload();
    toast(data.live?'配置已保存并生效，现在可以直接生图！':'已切换引擎，但该平台尚未填写 API Key。');
  });
  for(const radio of $('#dialog').querySelectorAll('input[name="localProvider"]')){
    radio.addEventListener('change',()=>{
      for(const card of $('#dialog').querySelectorAll('[data-provider-card]')){
        card.classList.toggle('selected',card.dataset.providerCard===radio.value);
      }
    });
  }
}
async function withBusy(label,fn){
  if(state.busy)return;
  const epoch=state.epoch;state.busy=true;state.busyText=label;state.error='';state.errorCode='';render();
  try{return await fn()}
  catch(error){
    if(epoch!==state.epoch||error.cancelled)return;
    if(error.code==='photo_v2_conflict')state.conflict=true;
    else if(error.project)syncProject(error.project,{preserveDraft:true});
    state.error=error.name==='TimeoutError'?'等待连接超时。请取回方案查看进度，不要重复提交生成。':error.message;state.errorCode=error.code||'';
    if(!refundedCheck())toast(translateError(state.error,state.errorCode));
  }finally{if(epoch===state.epoch){state.busy=false;state.busyText='';state.submittedPaid=false;render();schedulePoll()}}
}
function clearPoll(){clearTimeout(state.pollTimer);state.pollTimer=0}
function schedulePoll(){clearPoll();if(!state.started||!state.owner||state.polling)return;if(state.view==='projects'&&state.projects.some(p=>p.activeAction)){state.pollTimer=setTimeout(pollProjects,2500);return}if(state.project?.activeAction)state.pollTimer=setTimeout(poll,2500)}
async function pollProjects(){
  if(state.polling||state.view!=='projects')return;const epoch=state.epoch;state.polling=true;
  try{await loadProjects();if(epoch===state.epoch)render()}
  catch(error){if(epoch===state.epoch&&!error.cancelled){state.error='暂时无法读取进度。已保存内容会保留，请稍后取回。';render()}}
  finally{if(epoch===state.epoch){state.polling=false;schedulePoll()}}
}
async function poll(){
  if(!state.project||state.polling||!state.owner)return;
  state.polling=true;const id=state.project.id,epoch=state.epoch,wasActive=state.project.activeAction;
  try{const value=await request('projects/'+id);if(epoch===state.epoch&&state.project?.id===id){syncProject(value.project,{preserveDraft:true});if(wasActive&&!value.project.activeAction){state.error=value.project.error||'';state.errorCode=value.project.errorCode||'';toast(state.error?translateError(state.error,state.errorCode):'处理已结束，已保存的内容可以查看。')}render()}}
  catch(error){if(epoch===state.epoch&&!error.cancelled){state.error='暂时无法读取进度。已保存内容会保留，请稍后取回。';render()}}
  finally{if(epoch===state.epoch){state.polling=false;schedulePoll()}}
}
async function ensureProject(){
  if(state.project)return state.project;
  const value=await request('projects',{method:'POST',body:{name:state.draft?.name||tr('我的照片'),goal:state.draft?.goal||''}});syncProject(value.project);return state.project;
}
async function saveDraft(){
 await ensureProject();if(!state.dirty)return;
 const value=await request('projects/'+state.project.id,{method:'PATCH',body:{version:state.project.version,name:state.draft?.name||tr('我的照片'),goal:state.draft?.goal||''}});
 syncProject(value.project);state.dirty=false;
}
async function loadProject(id){
  if(!idOK(id))throw new Error('方案地址无效。');
  const value=await request('projects/'+id);syncProject(value.project);state.conflict=false;state.view='photo';state.photoMode='single';state.setsJobId='';state.error=value.project.error||'';state.errorCode=value.project.errorCode||'';setLocation();
}
async function loadProjects(){const value=await request('projects');state.projects=Array.isArray(value.projects)?value.projects:[]}
async function loadMaterials(){const value=await request('assets');state.materials=Array.isArray(value.assets)?value.assets:[]}
function previewPhoto(item){const src=imageUrl(item?.url);if(src)openPhotoViewer({src,alt:tr(roleLabel[item.role]||'照片')})}
function materialTabs(filter,attribute){return '<div class="material-tabs" role="group" aria-label="素材分类">'+materialCategories.map(([id,label])=>'<button type="button" '+attribute+'="'+id+'" aria-pressed="'+(filter===id)+'" class="'+(filter===id?'active':'')+'">'+label+'</button>').join('')+'</div>'}
function pickerContent(){
  const items=state.materials.filter(item=>state.pickerFilter==='all'||materialCategory(item)===state.pickerFilter);
  return materialTabs(state.pickerFilter,'data-material-filter')+'<div class="material-picker-grid">'+(items.length?items.map(item=>'<article><button class="material-choice '+(item.id===state.pickerSelection?'selected':'')+'" data-library-select="'+escapeHTML(item.id)+'" aria-pressed="'+(item.id===state.pickerSelection)+'">'+img(item)+'<span>'+escapeHTML(roleLabel[item.role]||'照片')+'</span><small data-user-content>'+escapeHTML(item.projectName||'')+'</small></button><button class="material-preview" data-library-preview="'+escapeHTML(item.id)+'">放大查看</button></article>').join(''):'<p class="material-empty">这个分类还没有素材，可切换“全部”或上传新照片。</p>')+'</div>';
}
function renderPicker(){openDialog('从素材库选择',pickerContent(),button('返回','close-dialog','secondary')+button('使用这张照片','use-picked','primary',!state.pickerSelection));$('#dialog').classList.add('material-picker')}
async function openMaterialPicker(role){
  if(locked())return;
  await withBusy('正在读取素材库',async()=>{await loadMaterials();state.pickerRole=role;state.pickerSelection='';state.pickerFilter=['reference','base'].includes(role)?role:'all';renderPicker()});
}
async function importMaterial(item,role){
  if(!item||!['reference','base'].includes(role))return;
  if(locked()||(generationStarted()&&role!=='daily')){
    openDialog('在新方案中使用','<p>当前方案已开始制作。换用素材将进入新方案，旧照片和已用次数保留；新方案首次制作时再使用创作次数。</p><p class="micro-help">如果当前仍有已提交的处理，它可能继续完成并产生费用。</p>',button('返回','close-dialog','secondary')+button('新建并使用','submit-paid','primary'),async()=>{closeDialog();await finishLeave(true);await importMaterial(item,role)});return;
  }
  if(locked())return;
  closeDialog();
  await withBusy('正在选用素材',async()=>{await saveDraft();const value=await request('projects/'+state.project.id+'/assets/import',{method:'POST',body:{sourceAssetId:item.id,role}});syncProject(value.project);state.view='photo';state.phase=role==='daily'&&state.project.confirmedAssetId?2:0;setLocation();toast('素材已加入当前方案')});
}
function chooseMaterialRole(item){
 if(!item)return;state.pickerSelection=item.id;
 openDialog('这张照片用于哪里？','<button class="material-role-preview" aria-label="放大查看" data-library-preview="'+escapeHTML(item.id)+'">'+img(item)+'</button>',button('作为本人照片','material-reference','secondary')+button('作为参考图片','material-base','primary'));
}
async function finishLeave(restart){
  // 退出只切换当前编辑上下文；已提交请求仍由服务端结算，晚到响应不得切回旧方案。
  closePhotoViewer();state.epoch++;clearPoll();state.submittedPaid=false;state.uploadTicket=null;state.project=null;state.draft=null;state.dirty=false;state.conflict=false;state.focusId='';state.phase=0;state.busy=false;state.busyText='';state.error='';state.errorCode='';state.pickerRole='';state.pickerSelection='';state.polling=false;
  if(restart){newProject();return}
  const epoch=state.epoch;state.view='projects';state.loading=true;setLocation();render();
  try{await loadProjects()}finally{if(epoch===state.epoch){state.loading=false;render();schedulePoll()}}
}
async function leaveEditor(restart=false){
  if(locked()){
    const paid=isRunning()||state.submittedPaid;
    const message=paid?'当前处理已经提交。离开后它可能继续完成并产生费用，已用次数不会因退出而退回；结果会保留在作品中。':'照片或文字仍在保存。退出不会新增生成或扣次；尚未保存完成的内容可能需要重新选择。';
    openDialog(restart?'重新开始':'退出制作','<p>'+message+'</p>',button('继续等待','close-dialog','secondary')+button(restart?'仍然重新开始':paid?'保存并退出':'退出，不等待','submit-paid','primary'),async()=>{closeDialog();await finishLeave(restart)});return;
  }
  await withBusy('正在保存当前方案',async()=>{if(state.dirty)await saveDraft();await finishLeave(restart)});
}
async function navigate(view){
  if(state.busy)return;
  if(state.dirty)await saveDraft();
  state.view=view;state.error='';if(view==='projects')await loadProjects();if(view==='assets')await loadMaterials();setLocation();render();schedulePoll();window.scrollTo({top:0,behavior:'instant'});
}
function refundedCheck(){
  const p=state.project;
  return p?.status==='needs_revision'&&!p.jobId&&!p.activeAction&&p.limits.generated===0
    &&['quality_review_unavailable','invalid_review'].includes(p.errorCode)&&state.error===p.error;
}
function progress(){
  const running=state.project?.activeAction,label=state.busy?state.busyText:actionLabel[running?.kind]||'正在保存处理结果';
  const recovery=state.project?.canRetryReview?button('只重新检查已保存照片','retry-review','secondary',locked()):'';
  if(state.error)return '<div class="status-message error" role="alert">'+escapeHTML(translateError(state.error,state.errorCode||state.project?.errorCode))+(state.project&&!refundedCheck()?button('取回方案','refresh','quiet',state.busy):'')+recovery+failureSupport()+'</div>';
  if(running||state.busy)return '<div class="status-message" role="status"><span class="spinner" aria-hidden="true"></span>'+escapeHTML(label)+'。'+(running?'可以刷新后取回进度，系统不会自动重复生成。':'请稍候。')+'</div>';
  if(isBlocked())return '<div class="status-message error">'+escapeHTML(translateError(state.project.error||'上一次处理结果尚未可靠确认，本方案已暂停后续生成。已保存照片仍可查看和下载。',state.project.errorCode))+button('取回方案','refresh','quiet')+recovery+failureSupport()+'</div>';
  return '';
}
function failureSupport(){return state.errorCode==='service_not_configured'?button('设置 API Key','open-config','secondary compact'):''}
function mountFailureSupport(){}
function gate(){return ''}
function sourceUpload(role,item,off){
  const person=role==='reference';
  const label=person?(item?'更换本人照片':'上传本人照片'):(item?'更换参考图片':'上传参考图片');
  const hint=person?'用于参考五官、发型与眼镜':'底图提供身体、服装、姿势与环境。';
  const control=item?'<div class="source-upload has-photo"><button class="source-upload-visual" data-preview-asset="'+escapeHTML(item.id)+'" aria-label="放大查看">'+img(item)+'</button><div class="source-upload-copy"><strong>'+label+'</strong><span class="small">'+hint+'</span>'+button(icon('plus')+'更换照片','upload-'+role,'upload-cta',off)+'</div></div>':'<button type="button" class="source-upload" data-action="upload-'+role+'" aria-label="'+label+'"'+disabled(off)+'><span class="source-upload-visual">'+icon(person?'user':'plus')+'</span><span class="source-upload-copy"><strong>'+label+'</strong><span class="small">'+hint+'</span><span class="upload-cta">'+icon('plus')+'点击上传</span></span></button>';
  const privacy=person?'<details class="single-privacy"><summary>照片如何保存和删除？</summary><p>照片保存在你电脑本地的 data 文件夹中，仅在点击生成时直接发送到你配置的生图接口。可随时在「作品与素材」中删除整个方案。</p></details>':'';
  return '<div class="source-control">'+control+privacy+(!person?button(icon('grid')+'从精选模板选择（男/女）','pick-single-template','secondary full',off):'')+button(icon('folder')+'从素材库选择','library-'+role,'quiet full',off)+'</div>';
}
function leftPanel(){
 const ref=reference(),base=basePhoto(),off=locked()||generationStarted();
 const goalPresets=['保留眼镜','自然光线','轻微微笑','安静松弛'];
 return '<aside class="left-panel"><div class="panel-title"><h2>本人照片</h2></div>'+sourceUpload('reference',ref,off)+'<div class="section-spacer"><div class="panel-title"><h2>参考图片</h2></div>'+sourceUpload('base',base,off)+'<p class="micro-help">选择你有权使用、人物姿势与身材适合自己的照片。</p>'+(generationStarted()?'<p class="micro-help">重新抽卡会沿用这两张素材。更换素材请新建照片。</p>':'')+'</div><label class="field" for="goal">光线与神态微调（选填，最多 100 字）</label><div class="goal-presets">'+goalPresets.map(p=>'<button type="button" class="goal-preset-chip" data-goal-preset="'+escapeHTML(p)+'"'+disabled(off)+'>'+escapeHTML(p)+'</button>').join('')+'</div><textarea class="textarea" id="goal" maxlength="100" placeholder="例如：保留自己的眼镜，光线柔和自然。"'+disabled(off)+'>'+escapeHTML(state.draft?.goal||'')+'</textarea><p class="micro-help">仅作光线与神态微调，不改变参考图的构图、穿搭与场景。</p></aside>';
}
function budget(){const count=Number(state.project?.limits?.generated||0);return count>1?'':'<p class="budget">'+(count===1?'本次还可重新抽卡 1 次':'每次创作包含1张主图和1次重新抽卡')+'</p>'}
function stage(){
 const main=mainPhoto(),base=basePhoto(),current=state.compare==='base'?base:main||base;
 const label=state.compare==='base'||!main?'参考图片 · 尚非生成结果':versionLabel(main);
 const versions=mainVersions();
 return '<section class="figure-panel"><div class="canvas-top"><h2>'+(main?'查看照片':'准备生成主图')+'</h2>'+(main?'<div class="segmented" aria-label="对照参考图与结果"><button data-compare="base" class="'+(state.compare==='base'?'active':'')+'">参考图</button><button data-compare="result" class="'+(state.compare==='result'?'active':'')+'">生成结果</button></div>':'')+'</div>'+(versions.length?'<div class="single-versions" aria-label="本次创作结果">'+versions.map(item=>'<button class="single-version '+(main?.id===item.id?'active':'')+'" data-version="'+escapeHTML(item.id)+'" aria-pressed="'+(main?.id===item.id)+'"'+disabled(locked())+'>'+img(item,versionLabel(item))+'<span>'+versionLabel(item)+'</span></button>').join('')+'</div>':'')+'<div class="canvas">'+(current?'<button class="canvas-preview" data-action="zoom" aria-label="放大查看">'+img(current,label)+'</button><span class="canvas-badge">'+label+'</span>':'<div class="canvas-empty">'+icon('photo')+'<h2>先选好两张素材</h2><p>本人照提供五官、发型与眼镜，参考图提供构图、穿搭和场景。</p>'+button('选择参考图片','upload-base','secondary',locked())+'</div>')+'</div><div class="canvas-foot"><span>'+(main?'结果已保存在我的作品':'照片仅在当前账户中读取')+'</span>'+(current?button('放大查看','zoom','quiet'):'')+'</div>'+'</section>';
}
function mainInspector(){
 const main=mainPhoto(),inputs=Boolean(reference()&&basePhoto()),off=locked(),blocked=isBlocked(),count=Number(state.project?.limits?.generated||0),canReroll=state.project?.canReroll===true;
 if(!main)return '<aside class="inspector single-inspector"><h2>'+(count?'本次制作结果':'生成主图')+'</h2><p class="micro-help">'+(inputs?'将本人特征融入参考图，保留现场构图、光线与摄影风格。':'选择本人照片和参考图片后即可开始。')+'</p><div class="action-stack">'+(canReroll?button('重新抽卡（剩1次）','reroll','primary full main-action',off||blocked):count?'<p class="micro-help">本次尚未得到可交付照片，处理记录会保留。请先查看上方结果说明。</p>':button('生成主图','generate-main','primary full main-action',off||blocked||!inputs))+'<p class="micro-help">本地免费直连生图，首次生成后还可免费重新抽卡 1 次。</p></div>'+budget()+'</aside>';
 return '<aside class="inspector single-inspector"><h2>'+versionLabel(main)+'</h2><p class="micro-help">检查五官、头身比例、倒影和光线。点击照片可放大查看。</p><div class="action-stack">'+button(icon('download')+'下载这张','download','primary full main-action',off)+(mainVersions().length>1?button('下载两次结果','download-all','secondary full',off):'')+'</div><div class="section-spacer"><h3>'+(canReroll?'想再试一张？':'本次结果已保存')+'</h3><p class="micro-help">'+(canReroll?'沿用同一套素材，重新生成一次。两次成功结果都会保留。':'可切换查看照片，或下载两次结果。')+'</p>'+button(canReroll?'重新抽卡（剩1次）':'本次抽卡机会已用完','reroll','secondary full',off||blocked||!canReroll)+'</div>'+budget()+'</aside>';
}
function modeSwitch(attr,current,items){
  return '<div class="studio-mode-switch" role="group">'+items.map(([id,label])=>'<button type="button" '+attr+'="'+id+'" aria-pressed="'+(current===id)+'" class="'+(current===id?'active':'')+'">'+label+'</button>').join('')+'</div>';
}
function photoView(){
  const switcher=modeSwitch('data-photo-mode',state.photoMode,[['single','单图与重抽'],['sets','套图模板']]);
  if(state.photoMode==='sets'){
    return title('图片创作',switcher)+'<div id="setsWorkspace" class="sets-panel-root"></div>';
  }
  return title('图片创作',switcher+button('返回作品','exit','quiet')+button(icon('plus')+'新建照片','new','secondary'))+progress()+'<div class="workspace single-photo-workspace '+(mainPhoto()?'has-result':'')+'">'+leftPanel()+stage()+mainInspector()+'</div>';
}


function projectsView(){
  const switcher=modeSwitch('data-works-tab',state.worksTab,[['sets','套图作品'],['single','单图作品'],['sets-assets','套图本人照'],['single-assets','单图素材库']]);
  if(state.worksTab==='sets'){
    return title('作品与素材',switcher)+'<div id="setsWorkspace" class="sets-panel-root"></div>';
  }
  if(state.worksTab==='sets-assets'){
    return title('作品与素材',switcher+button('进入图片创作','go-photo','secondary',state.busy))+'<div id="setsWorkspace" class="sets-panel-root"></div>';
  }
  if(state.worksTab==='single-assets'){
    const items=state.materials.filter(item=>state.filter==='all'||materialCategory(item)===state.filter);
    return title('作品与素材',switcher+button('进入图片创作','go-photo','secondary',state.busy))+'<div class="library-tools">'+materialTabs(state.filter,'data-filter')+'<span class="small">当前账户的全部单图素材</span></div>'+progress()+'<div class="asset-grid">'+(items.length?items.map(item=>'<article class="library-asset"><button class="asset-card" data-library-preview="'+escapeHTML(item.id)+'"><div class="asset-image">'+img(item)+'</div><span class="pill">'+escapeHTML(roleLabel[item.role]||'照片')+'</span><strong>'+escapeHTML(roleLabel[item.role]||'照片')+'</strong><small data-user-content>'+escapeHTML(item.projectName||'')+'</small></button><div class="library-asset-actions"><button class="material-preview" data-library-preview="'+escapeHTML(item.id)+'">放大查看</button><button class="btn secondary" data-use-material="'+escapeHTML(item.id)+'">选用这张</button></div></article>').join(''):'<section class="empty">'+icon('folder')+'<h2>这个分类还没有素材</h2><p>上传的本人照片、底图、日常照和生成结果会按用途保存在这里。</p>'+button('进入图片创作','go-photo','primary')+'</section>')+'</div>';
  }
  return title('作品与素材',switcher+button(icon('plus')+'新建单图','new','primary',locked()))+'<div class="library-tools"><h2>单图作品</h2></div>'+progress()+'<div class="works-grid">'+(state.projects.length?state.projects.map(p=>{const cover=p.assets?.find(a=>a.id===p.confirmedAssetId)||p.assets?.find(a=>a.id===p.mainAssetId)||p.cover;return '<article class="single-entry"><button class="work-card" '+(p.removalPending?'disabled ':'')+'data-project="'+escapeHTML(p.id)+'"><div class="work-cover">'+(cover?img(cover):icon('photo'))+'</div><strong data-user-content>'+escapeHTML(p.name||tr('未命名方案'))+'</strong><p><span>'+escapeHTML(p.activeAction?(actionLabel[p.activeAction.kind]||'正在保存处理结果'):(statusLabel[p.status]||'已保存'))+'</span> · '+escapeHTML(p.updatedAt?new Date(p.updatedAt).toLocaleDateString(getLanguage()==='zh'?'zh-CN':'en-US'):'')+'</p></button><button type="button" class="btn quiet compact" data-remove-project="'+escapeHTML(p.id)+'">'+(p.removalPending?'重试删除':'删除方案')+'</button></article>'}).join(''):'<section class="empty">'+icon('grid')+'<h2>从第一张主图开始</h2><p>保存后的单图方案会出现在这里。</p>'+button('新建单图','new','primary')+'</section>')+'</div>';
}
function liveView(){
  return title('Live 实况切割',button('去视频创作生成短片','go-video','secondary',state.busy))+'<div id="liveWorkspace"></div>';
}
function assetsView(){
  const switcher=modeSwitch('data-assets-tab',state.assetsTab,[['single','单图素材库'],['sets','套图本人照']]);
  if(state.assetsTab==='sets'){
    return title('我的素材',switcher)+'<div id="setsWorkspace" class="sets-panel-root"></div>';
  }
  const items=state.materials.filter(item=>state.filter==='all'||materialCategory(item)===state.filter);
  return title('我的素材',switcher+button('进入图片创作','go-photo','secondary',state.busy))+'<div class="library-tools">'+materialTabs(state.filter,'data-filter')+'<span class="small">当前账户的全部方案素材</span></div>'+progress()+'<div class="asset-grid">'+(items.length?items.map(item=>'<article class="library-asset"><button class="asset-card" data-library-preview="'+escapeHTML(item.id)+'"><div class="asset-image">'+img(item)+'</div><span class="pill">'+escapeHTML(roleLabel[item.role]||'照片')+'</span><strong>'+escapeHTML(roleLabel[item.role]||'照片')+'</strong><small data-user-content>'+escapeHTML(item.projectName||'')+'</small></button><div class="library-asset-actions"><button class="material-preview" data-library-preview="'+escapeHTML(item.id)+'">放大查看</button><button class="btn secondary" data-use-material="'+escapeHTML(item.id)+'">选用这张</button></div></article>').join(''):'<section class="empty">'+icon('folder')+'<h2>这个分类还没有素材</h2><p>上传的本人照片、底图、日常照和生成结果会按用途保存在这里。</p>'+button('进入图片创作','go-photo','primary')+'</section>')+'</div>';
}
function videoView(){return title('视频创作')+'<div id="videoWorkspace"></div>'}


function render(){
  document.querySelectorAll('[data-view]').forEach(n=>{n.classList.toggle('active',n.dataset.view===state.view);if(n.dataset.view===state.view)n.setAttribute('aria-current','page');else n.removeAttribute('aria-current')});
  const crumbMap={photo:state.photoMode==='sets'?'图片创作 · 套图模板':'图片创作 · 单图与重抽',projects:'我的作品',assets:'我的素材'};
  $('#crumb').textContent=crumbMap[state.view]||'图片创作';
  const app=$('#app');app.setAttribute('aria-busy',String(state.loading||state.busy));
  if(state.loading){setsStudio.unmount();app.innerHTML='<section class="empty"><h2>正在读取方案</h2><p>请稍候。</p></section>';return}
  app.innerHTML=({photo:photoView,projects:projectsView,assets:assetsView}[state.view]||photoView)();
  document.title=tr(({projects:'作品与素材 · 初见本地版',assets:'我的素材 · 初见本地版'})[state.view]||'初见 · 本地开源版');
  if(state.view==='photo'&&state.photoMode==='sets'){setsStudio.mount($('#setsWorkspace'),{view:state.setsJobId?'result':'create',jobId:state.setsJobId})}
  else if(state.view==='projects'&&state.worksTab==='sets'){setsStudio.mount($('#setsWorkspace'),{view:'works'})}
  else if(state.view==='projects'&&state.worksTab==='sets-assets'){setsStudio.mount($('#setsWorkspace'),{view:'assets'})}
  else if(state.view==='assets'&&state.assetsTab==='sets'){setsStudio.mount($('#setsWorkspace'),{view:'assets'})}
  else{setsStudio.unmount()}
  app.classList.remove('has-sticky');
  for(const image of app.querySelectorAll('img'))image.addEventListener('error',()=>{image.setAttribute('alt','照片暂时无法读取，请取回方案后重试。');image.closest('.canvas')?.classList.add('image-unavailable')},{once:true});
}
function resetPrivate(){
  setsStudio.reset();
  closePhotoViewer();state.materials=[];state.pickerRole="";state.pickerSelection="";state.uploadTicket=null;state.submittedPaid=false;
  $('#dialogTitle').textContent='';$('#dialogContent').replaceChildren();$('#dialogActions').replaceChildren();
  state.epoch++;clearPoll();for(const controller of state.controllers)controller.abort();state.controllers.clear();state.project=null;state.projects=[];state.draft=null;state.dirty=false;state.conflict=false;state.phase=0;state.focusId='';state.busy=false;state.busyText='';state.error='';state.polling=false;state.loading=false;
  if($('#dialog').open)closeDialog();$('#photoUpload').value='';
}
async function bootAccount(){
  resetPrivate();state.owner=LOCAL_OWNER;state.credits=999999;state.started=true;
  const urlParams=new URL(location.href).searchParams;
  const id=urlParams.get('project');
  const jobId=urlParams.get('job');
  const setsSubView=urlParams.get('view');
  if(jobId){state.view='photo';state.photoMode='sets';state.setsJobId=jobId}
  else if(id){state.view='photo';state.photoMode='single';state.setsJobId=''}
  else if(setsSubView==='works'){state.view='projects';state.worksTab='sets'}
  else if(setsSubView==='assets'){state.view='projects';state.worksTab='sets-assets'}
  state.loading=true;render();
  const view=['/works','/works.html'].includes(entryPath)?'projects':location.hash.slice(1);
  if(!jobId&&!id&&!setsSubView&&['photo','projects','assets'].includes(view))state.view=view;
  const epoch=state.epoch;
  try{
    await loadLocalConfig();
    if(id)await loadProject(id);
    if(state.view==='projects'&&state.worksTab==='single')await loadProjects();
    else if(state.view==='assets'&&state.assetsTab==='single')await loadMaterials();
  }catch(error){if(epoch===state.epoch&&!error.cancelled)state.error=error.message}
  finally{if(epoch===state.epoch){state.loading=false;setLocation();render();schedulePoll()}}
}
function newProject(){state.uploadTicket=null;state.project=null;state.draft={name:tr('我的照片'),goal:'',};state.dirty=false;state.conflict=false;state.phase=0;state.focusId='';state.view='photo';state.photoMode='single';state.setsJobId='';state.error='';state.errorCode='';clearPoll();setLocation();render();window.scrollTo({top:0,behavior:'instant'})}
function chooseUpload(role){if(locked()||!['reference','base'].includes(role))return;state.uploadTicket={role,epoch:state.epoch,owner:ownerId(),projectId:state.project?.id||''};$('#photoUpload').value='';$('#photoUpload').click()}
async function prepareImage(file){
  if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw new Error('请选择 JPG、PNG 或 WebP 图片。');
  if(file.size>25*1024*1024)throw new Error('原图超过 25MB，请先缩小后上传。');
  const src=URL.createObjectURL(file),image=new Image();
  try{
    image.src=src;await image.decode();
    if(!image.naturalWidth||!image.naturalHeight||image.naturalWidth*image.naturalHeight>100000000)throw new Error('图片尺寸无法处理，请先缩小后上传。');
    const scale=Math.min(1,2048/Math.max(image.naturalWidth,image.naturalHeight));
    const canvas=document.createElement('canvas');canvas.width=Math.round(image.naturalWidth*scale);canvas.height=Math.round(image.naturalHeight*scale);const ctx=canvas.getContext('2d');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
    let encoded='';for(const quality of [.9,.8,.68,.55]){encoded=canvas.toDataURL('image/jpeg',quality);if(encoded.length<=2*1024*1024)break}
    if(encoded.length>2*1024*1024)throw new Error('图片压缩后仍偏大，请换一张较小的原图。');return encoded;
  }catch(error){throw error.name==='EncodingError'?new Error('图片无法解码，请换一张照片。'):error}finally{URL.revokeObjectURL(src)}
}
async function upload(file,role){
  return withBusy('正在保存照片',async()=>{const epoch=state.epoch,image=await prepareImage(file);if(epoch!==state.epoch)throw Object.assign(new Error('账户已切换'),{cancelled:true});await saveDraft();const value=await request('projects/'+state.project.id+'/assets',{method:'POST',body:{role,image}});syncProject(value.project);toast('照片已保存在当前方案');});
}
function confirmPaid(kind){
 if(locked()||isBlocked())return;
 if(kind==='retry-review'){
  openDialog('核对已保存照片','<p>仅重新检查已保存的照片，不再生图。此操作会调用一次视觉检查并产生服务费用。</p>',button('返回','close-dialog','secondary')+button('确认检查一次','submit-paid','primary'),async()=>{closeDialog();await withBusy('正在检查已保存照片',async()=>{const value=await request('projects/'+state.project.id+'/retry-review',{method:'POST',body:{requestId:crypto.randomUUID()},timeout:120000});syncProject(value.project)})});return;
 }
 if(kind==='main'||kind==='reroll')runGeneration(kind).catch(error=>{if(!error.cancelled){state.error=error.message;render()}});
}
function sourcePair(){
 return {referenceAssetId:reference()?.id,baseAssetId:basePhoto()?.id};
}
async function runGeneration(kind, approved=false){
 const check=kind==='main'&&!approved;
 await withBusy(check?'正在检查照片角度…':kind==='reroll'?'正在重新抽卡':'正在生成主图',async()=>{
  await saveDraft();
  const id=state.project.id,generationEpoch=state.epoch,pair=sourcePair();
  const current=()=>generationEpoch===state.epoch&&state.project?.id===id&&state.view==='photo'&&state.photoMode==='single'
    &&reference()?.id===pair.referenceAssetId&&basePhoto()?.id===pair.baseAssetId;
  if(check){
   let warning;
   try{warning=await request('projects/'+id+'/pose-check',{method:'POST',body:pair,timeout:9000})}
   catch(error){
    if(error.cancelled||error.status<500)throw error;
    warning={unavailable:true};
   }
   if(!current())return;
   if(warning.advice||warning.unavailable){
    const message=warning.unavailable?'<p>可以返回重试，也可以按当前照片继续。</p>':
     '<div class="pose-pair"><figure>'+img(reference())+'<figcaption>本人照片</figcaption></figure><figure>'+img(basePhoto())+'<figcaption>参考图片</figcaption></figure></div>'+
     '<p>建议换一张本人照。</p><p>'+escapeHTML(warning.advice)+'</p>';
    openDialog(warning.unavailable?'暂时无法检查角度':'本人照和模板的角度相差较大',message+'<small>本地开源版免扣次，可直接按当前照片继续。</small>',
     button('仍用原照生成','submit-paid','secondary')+
     (warning.unavailable?button('返回','close-dialog','primary'):button('换模板','pose-pick','secondary')+button('更换本人照','pose-replace','primary')),
     async()=>{closeDialog();if(current()&&!locked()&&!isBlocked())await runGeneration('main',true)});
    return;
   }
   state.busyText='正在生成主图';render();
  }
  state.submittedPaid=true;
  try{const value=await request('projects/'+id+'/'+kind,{method:'POST',body:{requestId:crypto.randomUUID(),...pair},timeout:750000});syncProject(value.project);state.compare='result';if(generationEpoch!==state.epoch)return;toast('处理结果已保存，请检查照片细节。')}
  catch(error){if(error.cancelled||generationEpoch!==state.epoch)throw Object.assign(error,{cancelled:true});try{const value=await request('projects/'+id);error.project=value.project;syncProject(value.project);if(value.project.activeAction){state.error='请求连接已中断，正在取回原任务进度。';return}}catch{}throw error}
 });
}
async function selectVersion(id){
 if(locked()||!mainVersions().some(item=>item.id===id))return;
 await withBusy('正在选用照片',async()=>{await saveDraft();const value=await request('projects/'+state.project.id,{method:'PATCH',body:{version:state.project.version,selectedMainAssetId:id}});syncProject(value.project);state.compare='result'});
}
async function download(all=false){
 const items=all?mainVersions():[mainPhoto()].filter(Boolean);if(!items.length)return;
 await withBusy('正在准备下载',async()=>{
  const epoch=state.epoch,owner=state.owner,id=state.project.id,files=[];
  const valid=()=>epoch===state.epoch&&owner===ownerId()&&state.project?.id===id;
  for(const item of items){const url=imageUrl(item.url);if(!url)throw Error('照片地址无效，请重新取回。');const response=await fetch(url,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(30000)});if(!valid())throw Object.assign(Error('照片已切换，下载已取消。'),{cancelled:true});if(!response.ok)throw Error('照片暂时无法读取，请稍后重试。');const mime=response.headers.get('content-type')?.split(';')[0],ext=({'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[mime]);if(!ext)throw Error('照片格式无法识别。');const bytes=new Uint8Array(await response.arrayBuffer());if(!valid())throw Object.assign(Error('照片已切换'),{cancelled:true});if(!bytes.length)throw Error('照片内容为空。');files.push({name:'初见_'+versionLabel(item)+'.'+ext,data:bytes,mime})}
  if(!valid())return;const blob=files.length===1?new Blob([files[0].data],{type:files[0].mime}):makeZip(files),href=URL.createObjectURL(blob),link=document.createElement('a');link.href=href;link.download=files.length===1?files[0].name:'初见_两次结果.zip';link.click();setTimeout(()=>URL.revokeObjectURL(href),30000);toast(files.length===1?'照片已准备下载':'两次结果已准备下载');
 });
}
async function action(name){
  if(name==='open-config'){openLocalConfigDialog();return}
  if(name==='close-dialog'){closeDialog();return}
  if(name==='submit-paid'||name==='confirm-remove-project'){await dialogHandler?.();return}
  if(name==='download'){await download();return}
  if(name==='download-all'){await download(true);return}
  if(name==='reroll'){await runGeneration('reroll');return}
  if(name==='new'){await leaveEditor(true);return}
  if(name==='exit'){await leaveEditor(false);return}
  if(name.startsWith('library-')){await openMaterialPicker(name.slice(8));return}
  if(name==='pose-pick'){closeDialog();openSingleTemplatePicker();return}
  if(name==='pose-replace'){closeDialog();chooseUpload('reference');return}
  if(name==='pick-single-template'){openSingleTemplatePicker();return}
  if(name==='apply-single-template'){await applySingleTemplate();return}
  if(name==='use-picked'){const item=material(state.pickerSelection),role=state.pickerRole;await importMaterial(item,role);return}
  if(name.startsWith('material-')){await importMaterial(material(state.pickerSelection),name.slice(9));return}
  if(name==='go-photo'){await navigate('photo');return}
  if(name==='go-video'){await navigate('video');return}
  if(name==='save'){await withBusy('正在保存方案',async()=>{await saveDraft();toast('方案已保存在当前账户')});return}
  if(name==='refresh'){
    const refresh=async()=>withBusy('正在取回方案',async()=>{if(state.project){const value=await request('projects/'+state.project.id);state.conflict=false;syncProject(value.project);state.error=value.project.error||''}else await loadProjects()});
    if(state.dirty){openDialog('取回最新方案','<p>取回后会显示服务器保存的最新版本，并替换本页尚未保存的修改。需要保留的文字，请先返回复制。</p>',button('返回保留修改','close-dialog','secondary')+button('取回最新版本','submit-paid','primary'),async()=>{closeDialog();await refresh()})}else await refresh();return;
  }
  if(name.startsWith('upload-')){chooseUpload(name.slice(7));return}
  if(name==='zoom'){const current=state.compare==='base'?basePhoto():mainPhoto()||basePhoto();if(current)previewPhoto(current);return}
  if(name==='generate-main'){confirmPaid('main');return}
  if(name==='retry-review'){confirmPaid('retry-review');return}
  if(name==='current-version'){state.focusId=state.project.mainAssetId;state.compare='result';render();return}
}

document.querySelectorAll('[data-icon]').forEach(n=>n.innerHTML=icon(n.dataset.icon));
document.querySelectorAll('[data-view]').forEach(n=>n.addEventListener('click',()=>navigate(n.dataset.view).catch(error=>{state.error=error.message;render()})));
$('#closeDialog').addEventListener('click',closeDialog);
$('#dialog').addEventListener('close',()=>dialogHandler=null);
document.addEventListener('click',async event=>{
  const target=event.target.closest('button');if(!target||target.disabled)return;
  if(target.closest('#setsWorkspace, #setsDialog'))return;
  try{
    if(target.dataset.goalPreset){const input=$('#goal');if(input&&!input.disabled){const chip=target.dataset.goalPreset,cur=(input.value||'').trim();const next=cur.includes(chip)?cur:(cur?cur+'，'+chip:chip).slice(0,100);input.value=next;if(!state.draft)state.draft={name:tr('我的照片'),goal:''};state.draft.goal=next;state.dirty=true}return}
    if(target.dataset.photoMode){state.photoMode=target.dataset.photoMode;if(state.photoMode==='single')state.setsJobId='';setLocation();render();return}
    if(target.dataset.worksTab){state.worksTab=target.dataset.worksTab;if(state.worksTab==='single'&&state.owner)await loadProjects();if(state.worksTab==='single-assets'&&state.owner)await loadMaterials();render();return}
    if(target.dataset.assetsTab){state.assetsTab=target.dataset.assetsTab;if(state.assetsTab==='single'&&state.owner)await loadMaterials();render();return}
    if(target.dataset.previewAsset){const item=asset(target.dataset.previewAsset);if(item)previewPhoto(item);return}
    if(target.dataset.materialFilter){state.pickerFilter=target.dataset.materialFilter;state.pickerSelection='';renderPicker();return}
    if(target.dataset.librarySelect){state.pickerSelection=target.dataset.librarySelect;renderPicker();return}
    if(target.dataset.libraryPreview){previewPhoto(material(target.dataset.libraryPreview));return}
    if(target.dataset.tplGender){tplGender=target.dataset.tplGender;tplSelected='';renderSingleTemplatePicker();return}
    if(target.dataset.tplSelect){tplSelected=target.dataset.tplSelect;renderSingleTemplatePicker();return}
    if(target.dataset.tplPreview){const t=SINGLE_TEMPLATES.find(x=>x.id===target.dataset.tplPreview);if(t)openPhotoViewer({src:t.url,alt:t.name});return}
    if(target.dataset.useMaterial){chooseMaterialRole(material(target.dataset.useMaterial));return}
    if(target.dataset.action){await action(target.dataset.action);return}
    if(target.dataset.compare){state.compare=target.dataset.compare;render();return}
    if(target.dataset.version){await selectVersion(target.dataset.version);return}
    if(target.dataset.removeProject){
      const p=state.projects.find(item=>item.id===target.dataset.removeProject);
      if(!p || state.busy)return;
      openDialog('删除这份单图方案？','<p>将删除本方案的原照、底图和结果，无法恢复。其他方案正在使用的素材、独立视频、已下载文件和订单会保留，不退回已用次数。</p>',
        button('取消','close-dialog','secondary')+button('确认删除','confirm-remove-project','secondary'),async()=>{
          closeDialog();
          await withBusy('正在删除照片',async()=>{
            await request('projects/'+p.id+'/remove',{method:'POST',body:{version:p.version,confirmed:true}});
            if(state.project?.id===p.id){state.project=null;state.draft=null;state.dirty=false;state.focusId=''}
            state.materials=[];state.projects=state.projects.filter(item=>item.id!==p.id);
            await loadProjects();
            toast('已删除这份单图方案。');
          });
        });
      return;
    }
    if(target.dataset.project){await withBusy('正在读取方案',async()=>{if(state.dirty)await saveDraft();await loadProject(target.dataset.project)});window.scrollTo({top:0,behavior:'instant'});return}
    if(target.dataset.filter){state.filter=target.dataset.filter;render();return}
      }catch(error){if(!error.cancelled){state.error=error.message;state.errorCode=error.code||'';toast(translateError(error.message,error.code));render()}}
});
$('#app').addEventListener('input',event=>{
  const key=event.target.id==='goal'?'goal':null;if(!key)return;
  if(!state.draft)state.draft={name:tr('我的照片'),goal:'',};state.draft[key]=event.target.value;state.dirty=true;
  const save=$('[data-action="save"]');if(save)save.innerHTML=icon('save')+'保存修改';
});
$('#photoUpload').addEventListener('change',event=>{const file=event.target.files[0],ticket=state.uploadTicket;state.uploadTicket=null;event.target.value='';if(!file)return;if(!ticket||ticket.epoch!==state.epoch||ticket.owner!==ownerId()||ticket.projectId!==(state.project?.id||'')){toast('账户或方案已切换，请重新选择照片。');return}upload(file,ticket.role)});
function renderSingleTemplatePicker(){
  const items=SINGLE_TEMPLATES.filter(t=>tplGender==='all'||t.gender===tplGender);
  const tabs=[['all','全部 ('+SINGLE_TEMPLATES.length+')'],['male','男生 ('+SINGLE_TEMPLATES.filter(t=>t.gender==='male').length+')'],['female','女生 ('+SINGLE_TEMPLATES.filter(t=>t.gender==='female').length+')']];
  const html='<div class="material-tabs" role="group">'+tabs.map(([id,label])=>'<button type="button" data-tpl-gender="'+id+'" aria-pressed="'+(tplGender===id)+'">'+label+'</button>').join('')+'</div><div class="material-picker-grid">'+items.map(t=>'<article><button type="button" class="material-choice '+(tplSelected===t.id?'selected':'')+'" data-tpl-select="'+t.id+'" aria-pressed="'+(tplSelected===t.id)+'"><img src="'+t.url+'" alt="'+escapeHTML(t.name)+'" loading="lazy"><span>'+escapeHTML(t.name)+'</span><small>'+t.tag+'单图参考模板</small></button><button type="button" class="material-preview" data-tpl-preview="'+t.id+'">放大查看</button></article>').join('')+'</div>';
  const dialog=$('#dialog');dialog.classList.add('material-picker');
  $('#dialogTitle').textContent='选择单图参考模板（男 / 女）';
  $('#dialogContent').innerHTML=html;
  $('#dialogActions').innerHTML=button('取消','close-dialog','secondary')+button('使用这张作参考图','apply-single-template','primary',!tplSelected||locked());
  localize(dialog);
  if(!dialog.open)dialog.showModal();
}
function openSingleTemplatePicker(){if(locked()||generationStarted())return;tplGender='all';tplSelected='';renderSingleTemplatePicker();}
async function applySingleTemplate(){
  const tpl=SINGLE_TEMPLATES.find(t=>t.id===tplSelected);if(!tpl)return;
  closeDialog();
  const res=await fetch(tpl.url,{cache:'no-store'});if(!res.ok)throw new Error('模板图片读取失败，请重试。');
  const blob=await res.blob();
  const ext=blob.type==='image/webp'?'.webp':blob.type==='image/png'?'.png':'.jpg';
  const file=new File([blob],tpl.id+ext,{type:blob.type||'image/jpeg'});
  await upload(file,'base');
}
window.addEventListener('pagehide',()=>{setsStudio.reset()});
window.addEventListener('beforeunload',event=>{if(state.dirty){event.preventDefault();event.returnValue=''}});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&state.project&&state.owner&&!state.busy){clearPoll();if(isRunning())poll()}});
window.addEventListener('chujian:language',()=>render());
installUITranslations();
await bootAccount();
