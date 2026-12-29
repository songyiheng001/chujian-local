// 只记录允许字段；候选图单独私有保存，不进入已交付作品的结果清单。
import {PHOTO_QUALITY_ISSUES} from './photo-quality.mjs';
const stamp=()=>new Date().toISOString();
const usageKeys=['input_tokens','output_tokens','total_tokens','text_input_tokens','image_input_tokens','cached_input_tokens','reasoning_tokens'];
const safeCode=value=>typeof value==='string'&&/^[A-Za-z0-9._:-]{1,200}$/.test(value)?value:null;
const issueCodes=new Set([...PHOTO_QUALITY_ISSUES,'review_unavailable','environment_people_present','environment_scene_mismatch','environment_lighting_mismatch','environment_artificial_texture','environment_contact_error']);
const checkNames=new Set(['single_person','face_visible','lighting','sharpness','natural_appearance','facial_features','scene_integration','anatomy','contact','photographic_texture','scene_match','set_consistency','no_people','scene_layout','physical_contact']);
const publicIssues=value=>Array.isArray(value)?value.filter(code=>issueCodes.has(code)):[];

export function createQualityHooks(env,jobId){
  return {
    async onCall(event){
      const usage={};for(const key of usageKeys)if(Number.isSafeInteger(event[key])&&event[key]>=0)usage[key]=event[key];
      await env.DB.prepare(`INSERT INTO generation_calls(id,job_id,stage,scene_index,attempt,model,state,request_id,usage_json,error_code,created_at,finished_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,request_id=excluded.request_id,usage_json=excluded.usage_json,error_code=excluded.error_code,finished_at=excluded.finished_at`)
        .bind(event.id,jobId,event.stage,event.sceneIndex??null,event.attempt??0,event.model,event.state,safeCode(event.requestId),JSON.stringify(usage),safeCode(event.errorCode),stamp(),event.state==='started'?null:stamp()).run();
    },
    async onQuality(event){
      const checks=Object.fromEntries(Object.entries(event.checks||{}).filter(([name,state])=>checkNames.has(name)&&['pass','fail','uncertain'].includes(state)));
      await env.DB.prepare('INSERT INTO job_quality_events VALUES(?,?,?,?,?,?,?,?,?,?)')
        .bind(crypto.randomUUID(),jobId,event.stage,event.sceneIndex??null,event.attempt??0,event.decision,JSON.stringify(publicIssues(event.issues)),JSON.stringify(checks),event.version,stamp()).run();
    },
    async onCandidate(item,index,attempt){
      await env.BUCKET.put(`results/${jobId}-candidate-${index}-${attempt}.json`,JSON.stringify({name:item.name,image:item.image,sceneIndex:index,attempt,createdAt:stamp()}));
    },
  };
}

export async function jobQualitySummary(db,jobId){
  const events=(await db.prepare('SELECT stage,scene_index,attempt,decision,issues FROM job_quality_events WHERE job_id=? ORDER BY created_at,id').bind(jobId).run()).results;
  const calls=(await db.prepare('SELECT stage,state,attempt,usage_json FROM generation_calls WHERE job_id=?').bind(jobId).run()).results;
  return {hasRecords:events.length>0||calls.length>0,reviewed:events.some(event=>event.stage==='reference_review'),
    referenceDecision:events.filter(event=>event.stage==='reference_review').at(-1)?.decision||null,
    acceptedImages:events.filter(event=>event.stage==='generated_review'&&event.decision==='pass').length,
    rejectedChecks:events.filter(event=>event.decision==='reject').length,
    uncertainChecks:events.filter(event=>event.decision==='uncertain').length,
    errorChecks:events.filter(event=>event.decision==='error').length,
    extraImages:calls.filter(call=>call.stage==='image_generation'&&call.attempt>0||call.stage==='photo_v2_repair').length,
    imageCalls:calls.filter(call=>['image_generation','photo_v2_main','photo_v2_environment','photo_v2_repair'].includes(call.stage)).length,
    unknownCalls:calls.filter(call=>call.state==='unknown'||call.state==='started').length,
    inputTokens:calls.reduce((sum,call)=>sum+(JSON.parse(call.usage_json).input_tokens||0),0),
    outputTokens:calls.reduce((sum,call)=>sum+(JSON.parse(call.usage_json).output_tokens||0),0),
    missingUsage:calls.filter(call=>!Object.hasOwn(JSON.parse(call.usage_json),'input_tokens')).length,
    issues:[...new Set(events.flatMap(event=>publicIssues(JSON.parse(event.issues))))],
    requiresUserConfirmation:true};
}
