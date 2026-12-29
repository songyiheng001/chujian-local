import {checkPoses,measurePoses,poseFit} from './photo-pose.mjs';
import {reserveJob,finishJob,getCredits} from './access.mjs';
import {NOT_CONFIGURED_MESSAGE,resolveImageProviderState} from './local-config.mjs';
import {createQualityHooks} from './quality-store.mjs';
import {inspectImageDataUrl} from './image-validation.mjs';
import {resolveVisionModel, reviewReference,referenceQualityFailure} from './photo-quality.mjs';
import {generatePhotoV2,reviewPhotoV2Person,reviewPhotoV2Environment} from './photo-v2-generation.mjs';
import {photoChecksView,runPhotoCheck} from './photo-checks.mjs';
import {editRegion,weakenBaseFace,REPAIR_TARGETS} from './photo-edit.mjs';

const now=()=>new Date().toISOString();
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const fail=(message,status=400,code='invalid_photo_v2_request')=>Object.assign(new Error(message),{status,code});
const json=(value,status=200,cookie)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',...(cookie?{'Set-Cookie':cookie}:{})}});
const rows=async(db,sql,...args)=>(await db.prepare(sql).bind(...args).run()).results;
const digest=async value=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))).toString('hex');
const selected=p=>JSON.parse(p.selected_ids_json);
function mainVersionsOf(assets){
  const ids=new Set(assets.filter(a=>a.role==='main').map(a=>a.id));let changed=true;
  while(changed){changed=false;for(const a of assets)if(a.role==='repair'&&ids.has(a.parentAssetId??a.parent_asset_id)&&!ids.has(a.id)){ids.add(a.id);changed=true}}
  return assets.filter(a=>ids.has(a.id)).map(a=>({...a,...(a.role==='repair'?{legacy:true}:{})}));
}
const renderable=a=>a.state==='accepted'&&!['reference','base'].includes(a.role);
const safeCode=code=>typeof code==='string'&&/^[a-z][a-z0-9_]{0,79}$/.test(code)?code:'photo_v2_failed';
const errorText=error=>error?.status&&typeof error.message==='string'?error.message.slice(0,300):'处理未完成，已保存的内容会保留，请刷新查看。';

async function body(request){
  if(!request.headers.get('content-type')?.startsWith('application/json'))throw fail('请求格式无效。',415);
  const reader=request.body?.getReader();if(!reader)throw fail('请求内容为空。');let length=0;const chunks=[];
  while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>4*1024*1024){await reader.cancel();throw fail('上传内容过大，请缩小图片后再试。',413)}chunks.push(value)}
  try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!value||typeof value!=='object'||Array.isArray(value))throw Error();return value}catch{throw fail('请求内容无效。')}
}
function text(value,name,max,empty=true){if(typeof value!=='string'||value.length>max||(!empty&&!value.trim()))throw fail(name+'无效。');return value.trim()}
async function project(env,owner,id){
  if(!uuid(id))throw fail('找不到这份照片方案。',404,'photo_v2_not_found');
  const p=await env.DB.prepare('SELECT * FROM photo_v2_projects WHERE id=? AND token_hash=?').bind(id,owner).first();
  if(!p||p.media_removal)throw fail('找不到这份照片方案。',404,'photo_v2_not_found');return p;
}
async function expire(env,p){
  const active=await env.DB.prepare("SELECT * FROM photo_v2_actions WHERE project_id=? AND state='running'").bind(p.id).first()
    ||await env.DB.prepare("SELECT * FROM photo_v2_review_retries WHERE project_id=? AND state='running'").bind(p.id).first();
  if(active&&Date.now()-Date.parse(active.created_at)>20*60*1000){
    const table=active.original_action_id?'photo_v2_review_retries':'photo_v2_actions';
    const stamp=now(),message='这一步的执行结果暂无法确认，已停止自动处理；已保存的照片仍可查看。';
    await env.DB.batch([
      env.DB.prepare(`UPDATE ${table} SET state='unknown',error_code='action_interrupted',error=?,finished_at=? WHERE id=? AND state='running'`).bind(message,stamp,active.id),
      env.DB.prepare(`UPDATE photo_v2_projects SET status='blocked',error_code='action_interrupted',error=?,version=version+1,updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM ${table} WHERE id=? AND state='unknown')`).bind(message,stamp,p.id,active.id),
    ]);
    return env.DB.prepare('SELECT * FROM photo_v2_projects WHERE id=?').bind(p.id).first();
  }return p;
}
async function rerollSource(env,p){
  if(p.generated_count!==1||p.status==='blocked'||!p.job_id)return null;
  const paid=await env.DB.prepare("SELECT j.id FROM jobs j WHERE j.id=? AND j.token_hash=? AND NOT EXISTS(SELECT 1 FROM job_credit_refunds WHERE job_id=j.id) AND NOT EXISTS(SELECT 1 FROM generation_calls WHERE job_id=j.id AND stage IN ('image_generation','photo_v2_main') AND state IN ('started','unknown')) AND NOT EXISTS(SELECT 1 FROM photo_v2_actions WHERE project_id=? AND state='unknown')").bind(p.job_id,p.token_hash,p.id).first();
  if(!paid)return null;
  const accepted=await env.DB.prepare("SELECT * FROM photo_v2_assets WHERE project_id=? AND role='main' AND state='accepted' ORDER BY rowid LIMIT 1").bind(p.id).first();
  if(accepted)return accepted;
  // 明确初筛拒绝也已消耗一次生图，剩余的一次可由用户显式抽卡；未知候选不能走这里。
  return env.DB.prepare("SELECT s.* FROM photo_v2_assets s JOIN photo_v2_actions a ON a.asset_id=s.id WHERE s.project_id=? AND s.role='main' AND s.state='rejected' AND a.kind='main' AND a.state='failed' AND a.error_code='photo_quality_rejected' AND EXISTS(SELECT 1 FROM generation_calls c WHERE c.job_id=? AND c.stage IN ('image_generation','photo_v2_main') AND c.state='succeeded' AND c.created_at>=a.created_at AND c.created_at<=a.finished_at) AND NOT EXISTS(SELECT 1 FROM generation_calls c WHERE c.job_id=? AND c.stage IN ('image_generation','photo_v2_main') AND c.state IN ('started','unknown')) ORDER BY s.rowid LIMIT 1").bind(p.id,p.job_id,p.job_id).first();
}
async function view(env,p){
  if(p.media_removal)return {id:p.id,version:p.version,name:p.name,removalPending:true,assets:[]};
  p=await expire(env,p);
  const qualityChecks=await photoChecksView(env,p);
  const assets=(await rows(env.DB,"SELECT * FROM photo_v2_assets WHERE project_id=? AND state='accepted' ORDER BY created_at,rowid",p.id)).map(a=>({id:a.id,role:a.role,url:'/api/photo-v2/assets/'+a.id,width:a.width,height:a.height,parentAssetId:a.parent_asset_id,createdAt:a.created_at}));
  const a=await env.DB.prepare("SELECT id,kind,state,created_at FROM photo_v2_actions WHERE project_id=? AND state='running'").bind(p.id).first()
    ||await env.DB.prepare("SELECT id,'retry-review' AS kind,state,created_at FROM photo_v2_review_retries WHERE project_id=? AND state='running'").bind(p.id).first()
    ||await env.DB.prepare("SELECT id,'check-'||kind AS kind,state,created_at FROM photo_v2_checks WHERE project_id=? AND state='running'").bind(p.id).first();
  const retries=Number((await env.DB.prepare('SELECT COUNT(*) AS n FROM photo_v2_review_retries WHERE project_id=?').bind(p.id).first()).n);
  const mainVersions=mainVersionsOf(assets),selectedMainAssetId=mainVersions.some(a=>a.id===p.confirmed_asset_id)?p.confirmed_asset_id:mainVersions.some(a=>a.id===p.main_asset_id)?p.main_asset_id:null;
  const mainAttempts=await rows(env.DB,"SELECT a.id,a.state,a.error_code AS errorCode,CASE WHEN s.state='accepted' THEN s.id ELSE NULL END AS assetId FROM photo_v2_actions a LEFT JOIN photo_v2_assets s ON s.id=a.asset_id WHERE a.project_id=? AND a.kind='main' ORDER BY a.rowid",p.id);
  // 对已退次的旧方案按最后一次操作核实台账，保留历史记录原文。
  let displayError=p.error;
  const last=mainAttempts.at(-1);
  if(!a&&!p.job_id&&!p.generated_count&&p.status==='needs_revision'&&p.error_code==='quality_review_unavailable'
      &&last?.state==='failed'&&last.errorCode===p.error_code&&p.error==='照片质量检查暂不可用，请稍后再试。'){
    const refund=await env.DB.prepare('SELECT 1 FROM jobs j JOIN job_credit_refunds r ON r.job_id=j.id WHERE j.request_id=? AND j.token_hash=?').bind('photo-v2-'+last.id,p.token_hash).first();
    if(refund)displayError=refundedCheckMessage();
  }
  return {id:p.id,name:p.name,goal:p.goal,status:p.status,version:p.version,jobId:p.job_id||null,referenceAssetId:p.reference_asset_id,baseAssetId:p.base_asset_id,mainAssetId:p.main_asset_id,confirmedAssetId:p.confirmed_asset_id,selectedMainAssetId,mainVersions,mainAttempts,canReroll:!a&&Boolean(await rerollSource(env,p)),selectedAssetIds:selected(p),caption:p.caption,captionAssetIds:JSON.parse(p.caption_selection_json),assets,qualityChecks,limits:{generated:p.generated_count,maxGenerated:2,repairs:p.repair_count,maxRepairs:0,captions:p.caption_count,maxCaptions:0,reviewRetries:retries,maxReviewRetries:1},canRetryReview:!a&&Boolean(await recoverable(env,p)),activeAction:a?{id:a.id,kind:a.kind==='main'&&p.generated_count===2?'reroll':a.kind,state:a.state,startedAt:a.created_at}:null,error:displayError,errorCode:p.error_code,createdAt:p.created_at,updatedAt:p.updated_at};
}
async function result(env,wallet,id,status=200,extra={}){return json({project:await view(env,await project(env,wallet.tokenHash,id)),credits:await getCredits(env.DB,wallet.tokenHash),...extra},status,wallet.cookieHeader)}
async function unlocked(env,p){await photoChecksView(env,p);if(await env.DB.prepare("SELECT id FROM photo_v2_checks WHERE project_id=? AND state='running'").bind(p.id).first()||await env.DB.prepare("SELECT id FROM photo_v2_actions WHERE project_id=? AND state='running'").bind(p.id).first()||await env.DB.prepare("SELECT id FROM photo_v2_review_retries WHERE project_id=? AND state='running'").bind(p.id).first())throw fail('这份方案正在处理，请完成后再修改。',409,'photo_v2_busy')}
async function asset(env,p,id,{visible=true}={}){
  const a=uuid(id)?await env.DB.prepare('SELECT * FROM photo_v2_assets WHERE id=? AND project_id=?').bind(id,p.id).first():null;
  if(!a||(visible&&a.state!=='accepted'))throw fail('找不到可用的照片素材。',404,'photo_v2_asset_not_found');return a;
}
async function storedAsset(env,a){const stored=await env.BUCKET.get(a.storage_key);if(!stored)throw fail('这张照片暂时无法读取，请稍后再试。',503,'photo_v2_asset_unavailable');let value;try{value=JSON.parse(await stored.text());inspectImageDataUrl(value.image,{reference:true})}catch{throw fail('这张照片暂时无法读取，请稍后再试。',503,'photo_v2_asset_unavailable')}return value}
async function image(env,a){return(await storedAsset(env,a)).image}
function savedReviewContext(value,fallbackGoal){
  const context=value?.reviewContext;
  // 旧候选没有修改意图，不能从现在的方案字段反推历史修改要求。
  return context?.contextComplete===true&&typeof context.goal==='string'&&context.goal.length<=500&&typeof context.instructions==='string'&&context.instructions.length<=600
    ?{goal:context.goal,instructions:context.instructions,contextComplete:true}
    :{goal:fallbackGoal,instructions:'',contextComplete:false};
}
async function validateSelection(env,p,ids){
  if(!Array.isArray(ids)||ids.length>6||new Set(ids).size!==ids.length)throw fail('请选择最多六张不同的照片。');
  const list=[];for(const id of ids){const a=await asset(env,p,id);if(!renderable(a))throw fail('本人参考照与底图不能作为交付照片。');list.push(a)}return list;
}
async function putAsset(env,p,role,value,{state='accepted',parentAssetId=null,reviewContext=null,generationContext=null}={}){
  const info=inspectImageDataUrl(value,{reference:true}),id=crypto.randomUUID(),key='photo-v2/'+id+'.json',stamp=now();
  await env.BUCKET.put(key,JSON.stringify({image:value,...(reviewContext?{reviewContext:{goal:text(reviewContext.goal,'展示方向',500),instructions:text(reviewContext.instructions,'修改要求',600),contextComplete:true}}:{}),...(generationContext?{generationContext}:{})}));
  try{
    await env.DB.prepare('INSERT INTO photo_v2_assets(id,project_id,role,state,storage_key,width,height,parent_asset_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)').bind(id,p.id,role,state,key,info.width,info.height,parentAssetId,stamp).run();
  }catch(error){
    if(String(error.message).includes('photo_removed'))await env.BUCKET.delete(key);
    throw error;
  }
  return {id,project_id:p.id,role,state,storage_key:key,width:info.width,height:info.height,parent_asset_id:parentAssetId,created_at:stamp};
}

async function library(env,owner){
  // 导入只引用原来的私有字节；素材库按存储对象合并，保留首次收录的用途和来源。
  const accepted=await rows(env.DB,"SELECT a.*,p.name AS project_name FROM photo_v2_assets a JOIN photo_v2_projects p ON p.id=a.project_id WHERE p.token_hash=? AND p.media_removal IS NULL AND a.state='accepted' ORDER BY a.rowid",owner);
  const unique=new Map();
  for(const a of accepted)if(!unique.has(a.storage_key))unique.set(a.storage_key,{id:a.id,role:a.role,url:'/api/photo-v2/assets/'+a.id,width:a.width,height:a.height,createdAt:a.created_at,projectId:a.project_id,projectName:a.project_name});
  return [...unique.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id));
}
async function importAsset(env,wallet,p,input){
  await unlocked(env,p);
  if(input.role==='daily')throw fail('当前创作只使用本人照和参考底图。',410,'photo_v2_operation_retired');
  if(!['reference','base','daily'].includes(input.role))throw fail('素材类型无效。');
  if(input.role!=='daily'&&p.generated_count>0)throw fail('开始生图后本人照和底图已锁定，请新建方案更换。',409,'photo_v2_source_locked');
  if(input.version!==undefined&&input.version!==p.version)throw fail('方案已在其他页面更新，请刷新后再保存。',409,'photo_v2_conflict');
  const source=uuid(input.sourceAssetId)?await env.DB.prepare("SELECT a.* FROM photo_v2_assets a JOIN photo_v2_projects p ON p.id=a.project_id WHERE a.id=? AND p.token_hash=? AND p.media_removal IS NULL AND a.state='accepted'").bind(input.sourceAssetId,wallet.tokenHash).first():null;
  if(!source)throw fail('找不到可用的照片素材。',404,'photo_v2_asset_not_found');
  await image(env,source);
  const existing=await env.DB.prepare("SELECT * FROM photo_v2_assets WHERE project_id=? AND storage_key=? AND role=? AND state='accepted' ORDER BY created_at,id LIMIT 1").bind(p.id,source.storage_key,input.role).first();
  const count=await env.DB.prepare('SELECT COUNT(*) AS n FROM photo_v2_assets WHERE project_id=?').bind(p.id).first();
  if(!existing&&count.n>=20)throw fail('本方案素材数量已达到上限。');
  const id=existing?.id||crypto.randomUUID(),stamp=now(),column=input.role==='reference'?'reference_asset_id':input.role==='base'?'base_asset_id':null;
  const oldIds=selected(p),ids=input.role==='daily'?[...new Set([...oldIds,id])].slice(0,6):oldIds;
  if(input.role==='daily'&&!oldIds.includes(id)&&oldIds.length>=6)throw fail('最多选择六张照片，请先取消一张后再加入。');
  // 每个写入条件都在同一事务中重查归属、源状态、版本、生成锁和容量，阻止读取后的竞态。
  const guard=`p.id=? AND p.token_hash=? AND p.version=? AND (?='daily' OR p.generated_count=0) AND NOT EXISTS(SELECT 1 FROM photo_v2_actions WHERE project_id=p.id AND state='running') AND NOT EXISTS(SELECT 1 FROM photo_v2_review_retries WHERE project_id=p.id AND state='running') AND EXISTS(SELECT 1 FROM photo_v2_assets s JOIN photo_v2_projects sp ON sp.id=s.project_id WHERE s.id=? AND s.state='accepted' AND sp.token_hash=? AND sp.media_removal IS NULL AND s.storage_key=?)`;
  const args=[p.id,wallet.tokenHash,p.version,input.role,source.id,wallet.tokenHash,source.storage_key];
  const statements=[];
  if(!existing)statements.push(env.DB.prepare(`INSERT INTO photo_v2_assets(id,project_id,role,state,storage_key,width,height,parent_asset_id,created_at) SELECT ?,p.id,?,'accepted',?,?,?,?,? FROM photo_v2_projects p WHERE ${guard} AND (SELECT COUNT(*) FROM photo_v2_assets WHERE project_id=p.id)<20`).bind(id,input.role,source.storage_key,source.width,source.height,source.id,stamp,...args));
  statements.push(env.DB.prepare(`UPDATE photo_v2_projects AS p SET ${column?column+'=?,':''}selected_ids_json=?,caption=?,caption_selection_json=?,version=version+1,updated_at=? WHERE ${guard} AND EXISTS(SELECT 1 FROM photo_v2_assets WHERE id=? AND project_id=p.id AND role=? AND state='accepted')`).bind(...(column?[id]:[]),JSON.stringify(ids),input.role==='daily'&&oldIds.includes(id)?p.caption:'',input.role==='daily'&&oldIds.includes(id)?p.caption_selection_json:'[]',stamp,...args,id,input.role));
  const changed=await env.DB.batch(statements);
  if(changed.at(-1).meta.changes!==1)throw fail('方案状态已变化，素材未应用，请刷新后再试。',409,'photo_v2_conflict');
  return result(env,wallet,p.id,existing?200:201);
}

function refundedCheckMessage(reason) {
  if (['review_quota','review_http_401','review_http_403','review_http_404'].includes(reason)) return '照片检查服务暂时无法使用，已退回 1 次。请联系客服，无需换照片。';
  if (reason==='review_invalid_image') return '检查服务无法读取本人照，已退回 1 次。请重新上传清晰的本人照。';
  if (['review_http_429','review_overloaded','review_http_503'].includes(reason)) return '照片检查服务繁忙，已退回 1 次。请稍后用原照片重试。';
  if (['review_connect_failed','review_connection_closed','review_transport_timeout','review_transport_failed'].includes(reason)) return '照片检查服务暂时无法连接，已退回 1 次。请稍后用原照片重试。';
  return '本人照检查未完成，已退回 1 次。请稍后用原照片重试。';
}

// 仅连接建立前失败或上游明确拒绝受理时补试一次。已发出但结果未知时禁止自动重发。
async function checkReference(reference,env,options,hooks,actionId) {
  try { return await review('reference',reference,env,options,hooks); }
  catch (error) {
    if (error.code!=='quality_review_unavailable'||!['review_connect_failed','review_overloaded'].includes(error.diagnosticCode)) throw error;
    await new Promise(resolve=>setTimeout(resolve,800));
    await stillRunning(env,actionId);
    return review('reference',reference,env,options,hooks,1);
  }
}

async function review(kind,payload,env,options,hooks,attempt=0){
  const id=crypto.randomUUID(),stage=kind==='reference'?'reference_review':'generated_review',model=resolveVisionModel(env.CHUJIAN_QUALITY_MODEL || undefined);
  const call={id,stage,model,attempt,sceneIndex:null};await hooks.onCall({...call,state:'started'});
  const reviewer=env.QUALITY_REVIEWERS?.[kind]||(kind==='reference'?reviewReference:kind==='environment'?reviewPhotoV2Environment:reviewPhotoV2Person);
  let usage={};
  try{
    const collectUsage=value=>{
      for(const key of ['input_tokens','output_tokens','total_tokens','text_input_tokens','image_input_tokens','cached_input_tokens','reasoning_tokens'])if(Number.isSafeInteger(value[key])&&value[key]>=0)usage[key]=value[key];
      if(typeof value.requestId==='string')usage.requestId=value.requestId;
    };
    // 不同检查器分别提供 onUsage 或 onCall；统一记一条检查，避免重复计量。
    const report=await reviewer(payload,{...options,model,onCall:collectUsage,onUsage:collectUsage});
    if(!report||!['pass','reject','uncertain'].includes(report.decision))throw fail('图片检查暂时无法完成。',502,'quality_review_unavailable');
    await hooks.onCall({...call,...usage,state:'succeeded'});await hooks.onQuality({stage,sceneIndex:null,attempt,...report});return report;
  }catch(error){
    const reason=typeof error.diagnosticCode==='string'&&/^review_(?:connect_failed|connection_closed|transport_timeout|transport_failed|http_[1-5]\d\d|invalid_image|quota|overloaded|failed)$/.test(error.diagnosticCode)?error.diagnosticCode:null;
    const rawId=usage.requestId||error.requestId;
    const requestId=typeof rawId==='string'&&/^req_[A-Za-z0-9_-]{1,190}$/.test(rawId)&&!rawId.includes(options.apiKey)?rawId:undefined;
    const rejected=reason&&(/^review_http_4/.test(reason)||['review_quota','review_invalid_image','review_connect_failed','review_overloaded','review_failed'].includes(reason));
    await hooks.onCall({...call,...usage,requestId,state:rejected?'failed':'unknown',errorCode:reason||safeCode(error.code)});
    await hooks.onQuality({stage,sceneIndex:null,attempt,decision:'error',issues:['review_unavailable'],checks:{},version:'photo-review-v1'});
    throw error;
  }
}

async function acceptCandidate(env,wallet,p,candidate,{id,kind,table='photo_v2_actions',originalActionId=null}){
  if(!['photo_v2_actions','photo_v2_review_retries'].includes(table))throw Error('Invalid action ledger');
  const current=await project(env,wallet.tokenHash,p.id),ids=selected(current);
  // 同次重新抽卡另存主图版本，保留首张文件与编号，并默认展示新结果。
  const addingMain=kind==='main'&&current.main_asset_id&&candidate.parent_asset_id;
  const replacingMain=kind==='main'&&!addingMain||kind==='repair'&&candidate.parent_asset_id===current.main_asset_id;
  const nextIds=kind==='main'?[candidate.id]:(kind==='repair'?ids.map(a=>a===candidate.parent_asset_id?candidate.id:a):[...ids,candidate.id]).slice(0,6);
  const accepted=await rows(env.DB,"SELECT id FROM photo_v2_assets WHERE project_id=? AND role IN ('main','environment','repair') AND state='accepted'",p.id);
  const running=`EXISTS(SELECT 1 FROM ${table} WHERE id=? AND state='running')`;
  const statements=[
    env.DB.prepare(`UPDATE photo_v2_assets SET state='accepted' WHERE id=? AND state='candidate' AND ${running}`).bind(candidate.id,id),
    env.DB.prepare(`UPDATE photo_v2_projects SET status=?,main_asset_id=?,confirmed_asset_id=?,selected_ids_json=?,caption='',caption_selection_json='[]',error=NULL,error_code=NULL,version=version+1,updated_at=? WHERE id=? AND ${running}`).bind(replacingMain||addingMain?'main_ready':'ready',replacingMain?candidate.id:current.main_asset_id,addingMain?candidate.id:replacingMain?null:current.confirmed_asset_id,JSON.stringify(nextIds),now(),p.id,id),
    env.DB.prepare(`UPDATE jobs SET status='completed',error=NULL WHERE id=? AND ${running}`).bind(current.job_id,id),
    env.DB.prepare(`INSERT INTO job_stats(job_id,image_count,caption_count) SELECT ?,?,0 WHERE ${running} ON CONFLICT(job_id) DO UPDATE SET image_count=excluded.image_count,caption_count=0`).bind(current.job_id,accepted.length+1,id),
  ];
  if(originalActionId)statements.push(env.DB.prepare(`UPDATE photo_v2_actions SET state='completed',asset_id=?,error_code=NULL,error=NULL,finished_at=? WHERE id=? AND state='failed' AND ${running}`).bind(candidate.id,now(),originalActionId,id));
  // 动作最后结算；同一事务前面的每项写入均以 running 为条件。
  statements.push(table==='photo_v2_actions'
    ?env.DB.prepare("UPDATE photo_v2_actions SET state='completed',asset_id=?,finished_at=? WHERE id=? AND state='running'").bind(candidate.id,now(),id)
    :env.DB.prepare("UPDATE photo_v2_review_retries SET state='completed',finished_at=? WHERE id=? AND state='running'").bind(now(),id));
  const committed=await env.DB.batch(statements);
  if(committed.at(-1).meta.changes!==1)throw fail('这一步的执行结果待确认，未继续交付。',409,'action_interrupted');
}

async function recoverable(env,p){
  if(p.status!=='blocked'||!['invalid_review','quality_review_unavailable'].includes(p.error_code)||!p.job_id)return null;
  if(await env.DB.prepare('SELECT id FROM photo_v2_review_retries WHERE project_id=?').bind(p.id).first())return null;
  const original=await env.DB.prepare("SELECT * FROM photo_v2_actions WHERE project_id=? AND state='failed' AND kind IN ('main','environment','repair') AND error_code IN ('invalid_review','quality_review_unavailable') ORDER BY finished_at DESC,id DESC LIMIT 1").bind(p.id).first();
  if(!original?.finished_at)return null;
  let candidate=original.asset_id?await env.DB.prepare("SELECT * FROM photo_v2_assets WHERE id=? AND project_id=? AND role=? AND state='candidate'").bind(original.asset_id,p.id,original.kind).first():null;
  if(!original.asset_id){
    // 兼容本轮已经落盘但尚未关联 asset_id 的故障动作；仅接受时间窗口内唯一候选。
    const candidates=await rows(env.DB,"SELECT * FROM photo_v2_assets WHERE project_id=? AND role=? AND state='candidate' AND created_at>=? AND created_at<=?",p.id,original.kind,original.created_at,original.finished_at);
    if(candidates.length===1)candidate=candidates[0];
  }
  if(!candidate)return null;
  const calls=await rows(env.DB,"SELECT state FROM generation_calls WHERE job_id=? AND stage IN (?,?) AND created_at>=? AND created_at<=?",p.job_id,'photo_v2_'+original.kind,'image_generation',original.created_at,original.finished_at);
  // 已收到有效图片也要有确定的上游成功记录；图片调用未知不能借检查恢复重新收费。
  if(!calls.some(c=>c.state==='succeeded')||calls.some(c=>['started','unknown'].includes(c.state)))return null;
  return {original,candidate};
}

async function retryReview(env,wallet,p,input,fetchImpl){
  const kind='retry-review';
  if(typeof input.requestId!=='string'||!/^[A-Za-z0-9-]{16,128}$/.test(input.requestId))throw fail('操作编号无效，请刷新后重试。');
  const old=await env.DB.prepare('SELECT * FROM photo_v2_review_retries WHERE project_id=? AND request_id=?').bind(p.id,input.requestId).first();
  if(old)return result(env,wallet,p.id,old.state==='running'?202:old.state==='completed'?200:409,{action:{id:old.id,kind,state:old.state},...(old.error?{error:old.error,code:old.error_code}:{})});
  if(!resolveImageProviderState(env).live)throw fail(NOT_CONFIGURED_MESSAGE,503,'service_not_configured');
  p=await expire(env,p);await unlocked(env,p);const eligible=await recoverable(env,p);
  if(!eligible)throw fail('这份方案目前不能再次检查；未知的生图请求不会重新提交。',409,'photo_v2_review_retry_unavailable');
  const {original,candidate}=eligible,id=crypto.randomUUID(),stamp=now();
  const claimed=await env.DB.batch([
    env.DB.prepare("INSERT INTO photo_v2_review_retries(id,project_id,request_id,original_action_id,candidate_asset_id,state,created_at) SELECT ?,id,?,?,?,'running',? FROM photo_v2_projects WHERE id=? AND token_hash=? AND version=? AND status='blocked' AND error_code IN ('invalid_review','quality_review_unavailable') AND NOT EXISTS(SELECT 1 FROM photo_v2_review_retries WHERE project_id=?) AND NOT EXISTS(SELECT 1 FROM photo_v2_actions WHERE project_id=? AND state='running') ON CONFLICT(project_id) DO NOTHING").bind(id,input.requestId,original.id,candidate.id,stamp,p.id,wallet.tokenHash,p.version,p.id,p.id),
    env.DB.prepare('UPDATE photo_v2_projects SET version=version+1,updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM photo_v2_review_retries WHERE id=?)').bind(stamp,p.id,id),
  ]);
  if(claimed[0].meta.changes!==1)throw fail('方案状态已变化，请刷新后再检查。',409,'photo_v2_conflict');
  try{
    const hooks=createQualityHooks(env,p.job_id),options={apiKey:env.OPENAI_API_KEY,baseUrl:env.OPENAI_BASE_URL||undefined,imageProvider:env.CHUJIAN_IMAGE_PROVIDER,dashscopeApiKey:env.DASHSCOPE_API_KEY,dashscopeBaseUrl:env.DASHSCOPE_BASE_URL,qualityModel:env.CHUJIAN_QUALITY_MODEL,fetchImpl};
    const source=original.kind==='repair'&&candidate.parent_asset_id?await asset(env,p,candidate.parent_asset_id):null;
    const environment=original.kind==='environment'||source?.role==='environment';
    const base=await image(env,await asset(env,p,p.base_asset_id)),stored=await storedAsset(env,candidate),saved=stored.image,context=savedReviewContext(stored,p.goal);
    const report=environment?await review('environment',{image:saved,base:p.confirmed_asset_id?await image(env,await asset(env,p,p.confirmed_asset_id)):base,...context},env,options,hooks)
      :await review('photo',{reference:await image(env,await asset(env,p,p.reference_asset_id)),image:saved,base,previousImages:source?[await image(env,source)]:[],...context},env,options,hooks);
    if(report.decision!=='pass'){
      await env.DB.prepare("UPDATE photo_v2_assets SET state=? WHERE id=? AND state='candidate'").bind(report.decision==='reject'?'rejected':'uncertain',candidate.id).run();
      throw fail(report.decision==='reject'?'已保存图片的本次检查未通过，暂未放入交付。':'已保存图片的本次检查仍无法可靠确认，暂未放入交付。',422,report.decision==='reject'?'photo_quality_rejected':'photo_review_uncertain');
    }
    await acceptCandidate(env,wallet,p,candidate,{id,kind:original.kind,table:'photo_v2_review_retries',originalActionId:original.id});
    return result(env,wallet,p.id,200,{action:{id,kind,state:'completed'}});
  }catch(error){
    const settled=await env.DB.prepare('SELECT state,error,error_code FROM photo_v2_review_retries WHERE id=?').bind(id).first();
    if(settled?.state==='completed')return result(env,wallet,p.id,200,{action:{id,kind,state:'completed'}});
    if(settled?.state==='unknown')return result(env,wallet,p.id,409,{error:settled.error||'这次检查的结果待核实，未自动重试。',code:settled.error_code||'action_interrupted',action:{id,kind,state:'unknown'}});
    const code=safeCode(error.code),message=code==='invalid_review'?'图片已生成并保存，但这次检查结果仍无效，待核实；暂未放入交付。':errorText(error);
    const unknown=['upstream_timeout','upstream_unavailable','quality_review_unavailable','action_interrupted'].includes(code)||!error.status;
    const committed=await env.DB.batch([
      env.DB.prepare("UPDATE photo_v2_projects SET status='blocked',error_code=?,error=?,version=version+1,updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM photo_v2_review_retries WHERE id=? AND state='running')").bind(code,message,now(),p.id,id),
      env.DB.prepare("UPDATE photo_v2_review_retries SET state=?,error_code=?,error=?,finished_at=? WHERE id=? AND state='running'").bind(unknown?'unknown':'failed',code,message,now(),id),
    ]);
    if(committed.at(-1).meta.changes!==1)return result(env,wallet,p.id,409,{error:'这次检查的执行结果待确认，未继续交付。',code:'action_interrupted',action:{id,kind,state:'unknown'}});
    return result(env,wallet,p.id,error.status||502,{error:message,code,action:{id,kind,state:unknown?'unknown':'failed'}});
  }
}

async function action(request,env,wallet,p,operation,input,fetchImpl){
  if(typeof input.requestId!=='string'||!/^[A-Za-z0-9-]{16,128}$/.test(input.requestId))throw fail('操作编号无效，请刷新后重试。');
  const reroll=operation==='reroll',kind=reroll?'main':operation;
  if(!['main','environment','repair','caption'].includes(kind))throw fail('这项处理已停用。',410,'photo_v2_operation_retired');
  const previous=await env.DB.prepare('SELECT * FROM photo_v2_actions WHERE project_id=? AND request_id=?').bind(p.id,input.requestId).first();
  // 旧处理只允许原请求的幂等重放，不能再新开环境补图、修复或配文调用。
  if(kind!=='main'&&!previous)throw fail('当前每次创作生成一张主图，可在同次创作内重新抽卡一次。',410,'photo_v2_operation_retired');
  const instructions=kind==='repair'?text(input.instructions,'修改要求',600,false):'';
  const region=kind==='repair'?editRegion(input.region):null,repairTarget=kind==='repair'?(input.repairTarget??'integration'):null;
  if(kind==='repair'&&!Object.hasOwn(REPAIR_TARGETS,repairTarget))throw fail('修改类型无效。');
  const source=kind==='repair'?await asset(env,p,input.assetId):null;
  const selectedAssets=kind==='caption'?await validateSelection(env,p,input.assetIds):[];
  let baseFaceRegion=kind==='main'?editRegion(input.baseFaceRegion):null,firstMain=null;
  if(reroll){
    // 幂等重放在第二次已完成后仍按原来源计算；新动作必须满足一次抽卡资格。
    firstMain=previous?await env.DB.prepare("SELECT * FROM photo_v2_assets WHERE project_id=? AND role='main' AND state IN ('accepted','rejected') ORDER BY rowid LIMIT 1").bind(p.id).first():await rerollSource(env,p);
    if(!firstMain)throw fail(p.status==='blocked'?'这份方案有执行结果待确认，已停止新的付费处理。':'本次创作目前不能重新抽卡，请查看已保存结果。',409,p.status==='blocked'?'photo_v2_blocked':p.generated_count>=2?'photo_v2_budget_exhausted':'photo_v2_reroll_unavailable');
    const context=(await storedAsset(env,firstMain)).generationContext;
    if(context){
      if(context.referenceAssetId!==p.reference_asset_id||context.baseAssetId!==p.base_asset_id||context.goal!==p.goal)throw fail('原图来源与当前方案不一致，已停止重新抽卡。',409,'photo_v2_source_locked');
      const originalRegion=editRegion(context.baseFaceRegion);
      if(input.baseFaceRegion!==undefined&&JSON.stringify(baseFaceRegion)!==JSON.stringify(originalRegion))throw fail('重新抽卡会沿用第一张的底图处理区域。',409,'photo_v2_source_locked');
      baseFaceRegion=originalRegion;
    }
    for(const [key,value] of [['referenceAssetId',p.reference_asset_id],['baseAssetId',p.base_asset_id],['goal',p.goal]])if(input[key]!==undefined&&input[key]!==value)throw fail('重新抽卡会沿用原来的本人照、底图和方向。',409,'photo_v2_source_locked');
  }
  const content={kind,reference:p.reference_asset_id,base:p.base_asset_id,source:source?.id||null,ids:selectedAssets.map(a=>a.id),instructions,goal:p.goal,...(kind==='repair'?{region,repairTarget}:{}),...(baseFaceRegion?{baseFaceRegion}:{})};
  const fingerprint=await digest(JSON.stringify({...content,intent:reroll?'reroll':kind}));
  if(previous){
    const legacyFingerprint=!reroll?await digest(JSON.stringify(content)):null;
    if(previous.kind!==kind||previous.fingerprint!==fingerprint&&previous.fingerprint!==legacyFingerprint)throw fail('该操作编号已用于不同内容。',409,'request_conflict');
    return result(env,wallet,p.id,previous.state==='running'?202:previous.state==='completed'?200:409,{action:{id:previous.id,kind:operation,state:previous.state},...(previous.error?{error:previous.error,code:previous.error_code}:{})});
  }
  if(kind!=='main')throw fail('这项处理已停用。',410,'photo_v2_operation_retired');
  if(!resolveImageProviderState(env).live)throw fail(NOT_CONFIGURED_MESSAGE,503,'service_not_configured');
  p=await expire(env,p);await unlocked(env,p);
  if(p.status==='blocked')throw fail('这份方案有执行结果待确认，已停止新的付费处理。',409,'photo_v2_blocked');
  if(!p.reference_asset_id||!p.base_asset_id)throw fail('请先上传本人参考照和参考底图。');
  if(!reroll&&((input.referenceAssetId!==undefined&&input.referenceAssetId!==p.reference_asset_id)
    ||(input.baseAssetId!==undefined&&input.baseAssetId!==p.base_asset_id)))throw fail('照片已变更，请刷新方案后再试。',409,'photo_v2_conflict');
  if(!reroll&&(p.main_asset_id||p.generated_count>0))throw fail('本次创作已经发起过主图生成，请查看已保存结果。',409,'photo_v2_main_exists');
  if(reroll&&p.generated_count!==1)throw fail('同次创作只能重新抽卡一次，已有照片仍可查看和下载。',409,'photo_v2_budget_exhausted');
  if(p.job_id){
    const paid=await env.DB.prepare('SELECT j.id FROM jobs j WHERE j.id=? AND j.token_hash=? AND NOT EXISTS(SELECT 1 FROM job_credit_refunds WHERE job_id=j.id)').bind(p.job_id,wallet.tokenHash).first();
    if(!paid)throw fail('这份方案的创作次数已补回，请重新建立创作。',409,'photo_v2_job_refunded');
  }else if(reroll)throw fail('找不到本次创作的扣次记录，已停止重新抽卡。',409,'photo_v2_main_required');
  // 本地处理在预算预留与任何生图调用之前完成；重新抽卡沿用首张区域。
  const preparedBase=baseFaceRegion?await weakenBaseFace(await image(env,await asset(env,p,p.base_asset_id)),baseFaceRegion):null;
  const id=crypto.randomUUID(),stamp=now();
  const eligibility=reroll
    ? "generated_count=1 AND job_id IS NOT NULL AND EXISTS(SELECT 1 FROM photo_v2_assets s WHERE s.id=? AND s.project_id=photo_v2_projects.id AND s.role='main' AND (s.state='accepted' OR (s.state='rejected' AND EXISTS(SELECT 1 FROM photo_v2_actions a WHERE a.asset_id=s.id AND a.state='failed' AND a.error_code='photo_quality_rejected') AND EXISTS(SELECT 1 FROM generation_calls c WHERE c.job_id=photo_v2_projects.job_id AND c.stage IN ('image_generation','photo_v2_main') AND c.state='succeeded')))) AND NOT EXISTS(SELECT 1 FROM generation_calls c WHERE c.job_id=photo_v2_projects.job_id AND c.stage IN ('image_generation','photo_v2_main') AND c.state IN ('started','unknown')) AND NOT EXISTS(SELECT 1 FROM photo_v2_actions WHERE project_id=photo_v2_projects.id AND state='unknown') AND NOT EXISTS(SELECT 1 FROM job_credit_refunds WHERE job_id=photo_v2_projects.job_id)"
    : 'generated_count=0 AND main_asset_id IS NULL';
  const claimed=await env.DB.batch([
    env.DB.prepare("INSERT INTO photo_v2_actions(id,project_id,request_id,fingerprint,kind,state,created_at) SELECT ?,id,?,?,'main','running',? FROM photo_v2_projects WHERE id=? AND token_hash=? AND version=? AND status!='blocked' AND "+eligibility+" AND NOT EXISTS(SELECT 1 FROM photo_v2_checks WHERE project_id=? AND state='running') AND NOT EXISTS(SELECT 1 FROM photo_v2_actions WHERE project_id=? AND state='running') AND NOT EXISTS(SELECT 1 FROM photo_v2_review_retries WHERE project_id=? AND state='running') ON CONFLICT(project_id,request_id) DO NOTHING").bind(id,input.requestId,fingerprint,stamp,p.id,wallet.tokenHash,p.version,...(reroll?[firstMain.id]:[]),p.id,p.id,p.id),
    env.DB.prepare("UPDATE photo_v2_projects SET generated_count=generated_count+1,error=NULL,error_code=NULL,version=version+1,updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM photo_v2_actions WHERE id=?)").bind(stamp,p.id,id),
  ]);
  if(claimed[0].meta.changes!==1)throw fail('方案状态已变化，请刷新后再操作。',409,'photo_v2_conflict');
  let job=p.job_id,candidate=null,imageStarted=false,imageUnknown=false,hooks;
  try{
    if(!job){
      // 每次已确认未生图退款后的新动作重新 reserve，绝不复用已退款 request_id。
      const reserved=await reserveJob(env.DB,{tokenHash:wallet.tokenHash,requestId:'photo-v2-'+id,fingerprint:await digest(JSON.stringify({project:p.id,reference:p.reference_asset_id,base:p.base_asset_id}))});
      job=reserved.job.id;
      await env.DB.prepare('UPDATE photo_v2_projects SET job_id=? WHERE id=?').bind(job,p.id).run();
      await finishJob(env.DB,job,{status:'running'});
    }
    hooks=createQualityHooks(env,job);
    const options={apiKey:env.OPENAI_API_KEY,baseUrl:env.OPENAI_BASE_URL||undefined,imageProvider:env.CHUJIAN_IMAGE_PROVIDER,arkApiKey:env.ARK_API_KEY,arkBaseUrl:env.ARK_BASE_URL,seedreamModel:env.CHUJIAN_SEEDREAM_MODEL,dashscopeApiKey:env.DASHSCOPE_API_KEY,dashscopeBaseUrl:env.DASHSCOPE_BASE_URL,dashscopeImageModel:env.CHUJIAN_DASHSCOPE_IMAGE_MODEL,imageModel:env.CHUJIAN_IMAGE_MODEL,textModel:env.CHUJIAN_TEXT_MODEL,qualityModel:env.CHUJIAN_QUALITY_MODEL,fetchImpl,onCall:async event=>{if(['image_generation','photo_v2_main'].includes(event.stage)){if(event.state==='started')imageStarted=true;if(event.state==='unknown')imageUnknown=true}await hooks.onCall(event)}};
    const skipReview=env.CHUJIAN_SKIP_QUALITY_REVIEW==='true'&&!env.PHOTO_V2_REVIEWERS;
    const reference=await image(env,await asset(env,p,p.reference_asset_id));
    // 已通过的同一份参考照不为抽卡重新触发参考检查。
    if(!reroll&&!skipReview){
      const report=await checkReference(reference,env,options,hooks,id),problem=referenceQualityFailure(report);
      if(problem)throw fail(problem,422,'reference_quality_rejected');
    }
    const base=await image(env,await asset(env,p,p.base_asset_id));
    await stillRunning(env,id);
    // 在调用注入生成器前也持久占用预算；调用已发生但无回执的路径保持未知边界。
    imageStarted=true;
    const generated=await (env.PHOTO_V2_GENERATORS?.image||generatePhotoV2)({kind:'main',reference,base:preparedBase||base,image:null,instructions:'',goal:p.goal},options);
    candidate=await putAsset(env,p,'main',generated.image,{state:'candidate',parentAssetId:reroll?firstMain.id:null,reviewContext:{goal:p.goal,instructions:''},generationContext:{referenceAssetId:p.reference_asset_id,baseAssetId:p.base_asset_id,goal:p.goal,baseFaceRegion}});
    await env.DB.prepare("UPDATE photo_v2_actions SET asset_id=? WHERE id=? AND state='running'").bind(candidate.id,id).run();
    if(!skipReview){
      const report=await review('photo',{reference,image:generated.image,base,previousImages:[],goal:p.goal,instructions:'',contextComplete:true},env,options,hooks);
      if(report.decision!=='pass'){
        await env.DB.prepare('UPDATE photo_v2_assets SET state=? WHERE id=?').bind(report.decision==='reject'?'rejected':'uncertain',candidate.id).run();
        throw fail(report.decision==='reject'?'本张照片未通过画面初筛，未放入交付；已通过的照片会保留。':'本张照片的效果暂无法可靠确认，未放入交付。',422,report.decision==='reject'?'photo_quality_rejected':'photo_review_uncertain');
      }
    }
    if(imageUnknown)throw fail('这次生图调用结果待核实，未继续交付。',409,'action_interrupted');
    await stillRunning(env,id);
    await acceptCandidate(env,wallet,p,candidate,{id,kind:'main'});
    return result(env,wallet,p.id,200,{action:{id,kind:operation,state:'completed'}});
  }catch(error){
    const settled=await env.DB.prepare('SELECT state,error,error_code FROM photo_v2_actions WHERE id=?').bind(id).first();
    if(settled?.state==='completed')return result(env,wallet,p.id,200,{action:{id,kind:operation,state:'completed'}});
    if(settled?.state==='unknown')return result(env,wallet,p.id,409,{error:settled.error||'这一步的执行结果待确认，已停止新的处理。',code:settled.error_code||'action_interrupted',action:{id,kind:operation,state:'unknown'}});
    const code=safeCode(error.code);
    let message=candidate&&code==='invalid_review'?'图片已生成并保存，但检查结果无效，待核实；暂未放入交付。':candidate&&code==='quality_review_unavailable'?'图片已生成并保存，但画面检查暂未完成，待核实；暂未放入交付。':errorText(error);
    const unknown=imageStarted&&(imageUnknown||['upstream_timeout','upstream_unavailable','upstream_invalid_response','upstream_invalid_image','invalid_generated_image','action_interrupted'].includes(code)||!error.status);
    const noImage=!imageStarted&&!candidate,blocked=unknown||code==='photo_review_uncertain'||code==='quality_review_unavailable'||code==='invalid_review'||(!candidate&&imageStarted)||Boolean(noImage&&job&&!reroll);
    const current=await project(env,wallet.tokenHash,p.id);
    const settlement=await env.DB.batch([
      env.DB.prepare("UPDATE photo_v2_projects SET status=?,error_code=?,error=?,version=version+1,updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM photo_v2_actions WHERE id=? AND state='running')").bind(blocked?'blocked':current.confirmed_asset_id?'confirmed':current.main_asset_id?'main_ready':'needs_revision',code,message,now(),p.id,id),
      env.DB.prepare("UPDATE photo_v2_projects SET generated_count=generated_count-1 WHERE id=? AND generated_count>0 AND job_id IS NULL AND ?='insufficient_credits' AND EXISTS(SELECT 1 FROM photo_v2_actions WHERE id=? AND state='running')").bind(p.id,code,id),
      env.DB.prepare("UPDATE photo_v2_projects SET generated_count=generated_count-1 WHERE id=? AND generated_count=2 AND ?=1 AND EXISTS(SELECT 1 FROM photo_v2_actions WHERE id=? AND state='running')").bind(p.id,reroll&&noImage&&!unknown?1:0,id),
      env.DB.prepare("UPDATE photo_v2_actions SET state=?,error_code=?,error=?,finished_at=? WHERE id=? AND state='running'").bind(unknown?'unknown':'failed',code,message,now(),id),
    ]);
    if(settlement.at(-1).meta.changes!==1)return result(env,wallet,p.id,409,{error:'这一步的执行结果待确认，已停止新的处理。',code:'action_interrupted',action:{id,kind:operation,state:'unknown'}});
    if(job&&!current.main_asset_id)await finishJob(env.DB,job,{status:'failed',error:message});
    if(job&&!current.main_asset_id&&noImage&&!unknown){
      // 本地免扣费版无需退次；未开始生图时直接恢复首张预算并解除旧 job 关联。
      const refundedMessage=['quality_review_unavailable','invalid_review'].includes(code)?refundedCheckMessage(error.diagnosticCode):message;
      const [restored]=await env.DB.batch([
        env.DB.prepare("UPDATE photo_v2_projects SET job_id=NULL,generated_count=0,status='needs_revision',error=?,version=version+1,updated_at=? WHERE id=? AND job_id=? AND main_asset_id IS NULL AND NOT EXISTS(SELECT 1 FROM photo_v2_assets WHERE project_id=? AND role IN ('main','environment','repair')) AND NOT EXISTS(SELECT 1 FROM photo_v2_actions WHERE project_id=? AND state IN ('running','unknown')) AND NOT EXISTS(SELECT 1 FROM generation_calls WHERE job_id=? AND stage IN ('image_generation','photo_v2_main') AND state IN ('started','unknown','succeeded'))").bind(refundedMessage,now(),p.id,job,p.id,p.id,job),
        env.DB.prepare("UPDATE photo_v2_actions SET error=? WHERE id=? AND state='failed'").bind(refundedMessage,id),
      ]);
      if(restored.meta.changes===1)message=refundedMessage;
    }
    return result(env,wallet,p.id,error.status||502,{error:message,code,action:{id,kind:operation,state:unknown?'unknown':'failed'}});
  }
}
async function stillRunning(env,id){const a=await env.DB.prepare('SELECT state FROM photo_v2_actions WHERE id=?').bind(id).first();if(a?.state!=='running')throw fail('这一步的执行结果待确认，未继续交付。',409,'action_interrupted')}

async function removeProject(env,owner,id,input){
  if(!uuid(id)||input.confirmed!==true)throw fail('请确认要删除的方案。',400,'confirmation_required');
  const p=await env.DB.prepare('SELECT * FROM photo_v2_projects WHERE id=? AND token_hash=?').bind(id,owner).first();
  if(!p)throw fail('找不到这份照片方案。',404,'photo_v2_not_found');
  if(p.media_removal==='done')return json({removed:true});
  if(!env.BUCKET?.delete)throw fail('当前存储暂不支持清理。',503);
  if(!p.media_removal){
    const lock=await env.DB.prepare(`UPDATE photo_v2_projects SET media_removal='pending',version=version+1
      WHERE id=? AND token_hash=? AND version=? AND media_removal IS NULL
      AND NOT EXISTS(SELECT 1 FROM photo_v2_actions WHERE project_id=? AND state IN ('running','unknown'))
      AND NOT EXISTS(SELECT 1 FROM photo_v2_review_retries WHERE project_id=? AND state IN ('running','unknown'))
      AND NOT EXISTS(SELECT 1 FROM photo_v2_checks WHERE project_id=? AND state='running')`)
      .bind(id,owner,input.version??-1,id,id,id).run();
    if(!lock.meta.changes)throw fail('方案已变更或存在待核实任务，请刷新后再删除。',409,'photo_v2_busy');
  }
  // 导入的素材可以由多个方案共享，最后一份有效引用移除后才清理实际文件。
  const assets=await rows(env.DB,`SELECT DISTINCT a.storage_key FROM photo_v2_assets a
    WHERE a.project_id=? AND NOT EXISTS(SELECT 1 FROM photo_v2_assets b JOIN photo_v2_projects p ON p.id=b.project_id
      WHERE b.storage_key=a.storage_key AND p.media_removal IS NULL)`,id);
  try {
    for(const {storage_key:key} of assets){
      if(!/^photo-v2\/[a-f0-9-]{36}\.json$/.test(key))throw Error('unexpected_key');
      await env.BUCKET.delete(key);
    }
  }catch{throw fail('照片已停止展示，仍有文件未清理，请重试删除。',503,'removal_pending')}
  await env.DB.prepare("UPDATE photo_v2_projects SET media_removal='done',name='',goal='',caption='' WHERE id=? AND token_hash=?").bind(id,owner).run();
  return json({removed:true});
}

export async function handlePhotoV2(request,env,{wallet,fetchImpl=fetch}={}){
  try{
    if(!wallet?.tokenHash)return json({error:'请先登录或注册。',code:'login_required'},401);
    const url=new URL(request.url),path=url.pathname.replace(/^\/api\/photo-v2/,'');
    if(!['GET','POST','PATCH'].includes(request.method))return json({error:'请求方式无效。'},405);
    if(request.method!=='GET'&&request.headers.get('origin')!==url.origin)return json({error:'请从本站提交请求。'},403);
    if(path==='/assets'&&request.method==='GET')return json({assets:await library(env,wallet.tokenHash),credits:await getCredits(env.DB,wallet.tokenHash)},200,wallet.cookieHeader);
    const removal=path.match(/^\/projects\/([a-f0-9-]{36})\/remove$/);
    if(removal&&request.method==='POST')return await removeProject(env,wallet.tokenHash,removal[1],await body(request));
    if(path==='/projects'){
      if(request.method==='GET'){const ps=await rows(env.DB,"SELECT * FROM photo_v2_projects WHERE token_hash=? AND media_removal IS NOT 'done' ORDER BY updated_at DESC LIMIT 100",wallet.tokenHash);return json({projects:await Promise.all(ps.map(p=>view(env,p))),credits:await getCredits(env.DB,wallet.tokenHash)},200,wallet.cookieHeader)}
      if(request.method==='POST'){
        const input=await body(request),id=crypto.randomUUID(),stamp=now();
        await env.DB.prepare('INSERT INTO photo_v2_projects(id,token_hash,name,goal,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind(id,wallet.tokenHash,text(input.name??'我的照片方案','方案名称',80,false),text(input.goal??'','展示方向',500),stamp,stamp).run();
        return result(env,wallet,id,201);
      }
    }
    const file=path.match(/^\/assets\/([a-f0-9-]+)$/);
    if(file&&request.method==='GET'){
      const a=await env.DB.prepare("SELECT a.* FROM photo_v2_assets a JOIN photo_v2_projects p ON p.id=a.project_id WHERE a.id=? AND p.token_hash=? AND p.media_removal IS NULL AND a.state='accepted'").bind(file[1],wallet.tokenHash).first();
      if(!a)throw fail('找不到这张照片。',404,'photo_v2_asset_not_found');const value=await image(env,a),match=/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(value);
      return new Response(Buffer.from(match[2],'base64'),{headers:{'Content-Type':match[1],'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
    }
    const match=path.match(/^\/projects\/([a-f0-9-]+)(?:\/(assets\/import|assets|main|reroll|confirm|environment|repair|caption|retry-review|pose-check|check-sources|check-selection))?$/);
    if(!match)return json({error:'未找到该接口。'},404);
    let p=await expire(env,await project(env,wallet.tokenHash,match[1]));const operation=match[2];
    if(!operation&&request.method==='GET')return result(env,wallet,p.id);
    const input=await body(request);
    if(operation==='pose-check'&&request.method==='POST'){
      if(input.referenceAssetId!==p.reference_asset_id||input.baseAssetId!==p.base_asset_id)
        throw fail('照片已变更，请刷新方案后再试。',409,'photo_v2_conflict');
      const base=await image(env,await asset(env,p,p.base_asset_id));
      const ref=await image(env,await asset(env,p,p.reference_asset_id));
      return json(await checkPoses(async()=>{
        const [target,source]=await measurePoses([base,ref]);
        return {advice:poseFit(target,[source])?.advice||''};
      }),200,wallet.cookieHeader);
    }
    if(!operation&&request.method==='PATCH'){
      await unlocked(env,p);
      if(input.version!==p.version)throw fail('方案已在其他页面更新，请刷新后再保存。',409,'photo_v2_conflict');
      if(p.generated_count>0&&input.goal!==undefined&&text(input.goal,'展示方向',500)!==p.goal)throw fail('开始生图后展示方向已锁定，请新建方案更换。',409,'photo_v2_source_locked');
      const selectedId=input.selectedMainAssetId;
      if(selectedId!==undefined){const chosen=await asset(env,p,selectedId),versions=mainVersionsOf(await rows(env.DB,"SELECT * FROM photo_v2_assets WHERE project_id=? AND state='accepted'",p.id));if(!versions.some(a=>a.id===chosen.id))throw fail('请选择本次创作已完成的人物主图。')}
      const ids=selectedId!==undefined?[selectedId]:input.selectedAssetIds===undefined?selected(p):input.selectedAssetIds;await validateSelection(env,p,ids);
      const changed=JSON.stringify(ids)!==p.selected_ids_json;
      if(changed&&ids.length>1)throw fail('请选用一张人物主图。',400,'photo_v2_single_selection_required');
      const caption=input.caption===undefined?(changed?'':p.caption):text(input.caption,'配文',1000);
      if(input.caption!==undefined&&caption&&caption!==p.caption)throw fail('当前创作不再提供配文。',410,'photo_v2_operation_retired');
      const updated=await env.DB.prepare('UPDATE photo_v2_projects SET name=?,goal=?,selected_ids_json=?,confirmed_asset_id=?,caption=?,caption_selection_json=?,version=version+1,updated_at=? WHERE id=? AND version=? AND NOT EXISTS(SELECT 1 FROM photo_v2_actions WHERE project_id=? AND state=\'running\') AND NOT EXISTS(SELECT 1 FROM photo_v2_review_retries WHERE project_id=? AND state=\'running\') AND NOT EXISTS(SELECT 1 FROM photo_v2_checks WHERE project_id=? AND state=\'running\')').bind(input.name===undefined?p.name:text(input.name,'方案名称',80,false),input.goal===undefined?p.goal:text(input.goal,'展示方向',500),JSON.stringify(ids),selectedId??p.confirmed_asset_id,caption,caption?JSON.stringify(ids):'[]',now(),p.id,p.version,p.id,p.id,p.id).run();
      if(updated.meta.changes!==1)throw fail('方案状态已变化，请刷新后再保存。',409,'photo_v2_conflict');return result(env,wallet,p.id);
    }
    if(request.method!=='POST')return json({error:'请求方式无效。'},405);
    if(operation==='check-selection')throw fail('当前创作不再提供组图检查。',410,'photo_v2_operation_retired');
    if(operation==='check-sources'){
      await runPhotoCheck(env,p,operation.slice(6),input,fetchImpl);return result(env,wallet,p.id);
    }
    if(operation==='assets/import')return await importAsset(env,wallet,p,input);
    if(operation==='retry-review')return await retryReview(env,wallet,p,input,fetchImpl);
    if(operation==='assets'){
      if(input.role==='daily')throw fail('当前创作只使用本人照和参考底图。',410,'photo_v2_operation_retired');
      await unlocked(env,p);if(!['reference','base','daily'].includes(input.role))throw fail('素材类型无效。');
      if(input.role!=='daily'&&p.generated_count>0)throw fail('开始生图后本人照和底图已锁定，请新建方案更换。',409,'photo_v2_source_locked');
      const count=await env.DB.prepare('SELECT COUNT(*) AS n FROM photo_v2_assets WHERE project_id=?').bind(p.id).first();if(count.n>=20)throw fail('本方案素材数量已达到上限。');
      const a=await putAsset(env,p,input.role,input.image),column=input.role==='reference'?'reference_asset_id':input.role==='base'?'base_asset_id':null;
      const ids=input.role==='daily'?[...selected(p),a.id].slice(0,6):selected(p);
      const updated=await env.DB.prepare(`UPDATE photo_v2_projects SET ${column?column+'=?,':''} selected_ids_json=?,caption='',caption_selection_json='[]',version=version+1,updated_at=? WHERE id=? AND version=? AND NOT EXISTS(SELECT 1 FROM photo_v2_actions WHERE project_id=? AND state='running')`).bind(...(column?[a.id]:[]),JSON.stringify(ids),now(),p.id,p.version,p.id).run();
      if(updated.meta.changes!==1){await env.DB.prepare("UPDATE photo_v2_assets SET state='candidate' WHERE id=?").bind(a.id).run();throw fail('方案状态已变化，素材未应用，请刷新后再试。',409,'photo_v2_conflict')}
      return result(env,wallet,p.id,201);
    }
    if(operation==='confirm'){
      throw fail('主图生成后即可查看和下载；选用照片请直接保存选择。',410,'photo_v2_operation_retired');
    }
    return await action(request,env,wallet,p,operation,input,fetchImpl);
  }catch(error){return json({error:errorText(error),code:safeCode(error.code)},error.status||503,wallet?.cookieHeader)}
}
