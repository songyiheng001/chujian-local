import { reviewPhotoV2Collection, PHOTO_CHECK_LABELS } from './photo-v2-generation.mjs';
import { NOT_CONFIGURED_MESSAGE, resolveImageProviderState } from './local-config.mjs';

const fail = (message, status = 400, code = 'photo_check_failed') => Object.assign(new Error(message), { status, code });
const fingerprint = (p, kind) =>
  JSON.stringify(kind === 'sources' ? { reference: p.reference_asset_id, base: p.base_asset_id, goal: p.goal } : { selected: JSON.parse(p.selected_ids_json), goal: p.goal });
const view = row =>
  row ? { id: row.id, kind: row.kind, state: row.state, report: row.report_json ? JSON.parse(row.report_json) : null, createdAt: row.created_at } : null;

export async function photoChecksView(env, p) {
  await env.DB.prepare("UPDATE photo_v2_checks SET state='unknown' WHERE project_id=? AND state='running' AND created_at<?")
    .bind(p.id, new Date(Date.now() - 180000).toISOString())
    .run();
  const out = {};
  for (const kind of ['sources', 'selection']) {
    const row = await env.DB.prepare(
      'SELECT * FROM photo_v2_checks WHERE project_id=? AND kind=? AND fingerprint=? ORDER BY created_at DESC,id DESC LIMIT 1'
    )
      .bind(p.id, kind, fingerprint(p, kind))
      .first();
    out[kind] = view(row);
  }
  return out;
}

export async function runPhotoCheck(env, p, kind, input, fetchImpl) {
  if (!['sources', 'selection'].includes(kind) || typeof input.requestId !== 'string' || !/^[A-Za-z0-9-]{16,128}$/.test(input.requestId)) {
    throw fail('检查操作编号无效。');
  }
  const fp = fingerprint(p, kind);
  const old = await env.DB.prepare('SELECT * FROM photo_v2_checks WHERE project_id=? AND request_id=?').bind(p.id, input.requestId).first();
  if (old) {
    if (old.kind !== kind || old.fingerprint !== fp) throw fail('检查编号已用于其他照片。', 409);
    return view(old);
  }
  const providerState = resolveImageProviderState(env);
  if (!providerState.live) {
    throw fail(NOT_CONFIGURED_MESSAGE, 503, 'service_not_configured');
  }
  const ids = kind === 'sources' ? [p.reference_asset_id, p.base_asset_id] : JSON.parse(p.selected_ids_json);
  if (!ids.length || ids.some(x => !x)) {
    throw fail(kind === 'sources' ? '请先上传本人照和构图底图。' : '请先选择照片。');
  }
  const items = [];
  for (const id of ids) {
    const a = await env.DB.prepare("SELECT * FROM photo_v2_assets WHERE id=? AND project_id=? AND state='accepted'").bind(id, p.id).first();
    if (!a || (kind === 'selection' && ['reference', 'base'].includes(a.role))) throw fail('检查照片不可用。');
    const stored = await env.BUCKET.get(a.storage_key);
    if (!stored) throw fail('照片暂时无法读取。', 503);
    items.push({ role: a.role, image: JSON.parse(await stored.text()).image });
  }
  const id = crypto.randomUUID();
  const stamp = new Date().toISOString();
  const claimed = await env.DB.prepare(`INSERT INTO photo_v2_checks(id,project_id,request_id,kind,fingerprint,state,created_at)
    SELECT ?,id,?,?,?,'running',? FROM photo_v2_projects WHERE id=? AND version=? AND status!='blocked'
    AND NOT EXISTS(SELECT 1 FROM photo_v2_checks WHERE project_id=? AND state='running')
    AND NOT EXISTS(SELECT 1 FROM photo_v2_actions WHERE project_id=? AND state='running')
    AND NOT EXISTS(SELECT 1 FROM photo_v2_review_retries WHERE project_id=? AND state='running')
    AND (SELECT COUNT(*) FROM photo_v2_checks WHERE project_id=? AND kind=?)<3
    ON CONFLICT(project_id,request_id) DO NOTHING`)
    .bind(id, input.requestId, kind, fp, stamp, p.id, p.version, p.id, p.id, p.id, p.id, kind)
    .run();
  if (claimed.meta.changes !== 1) throw fail('方案状态已变化、正在处理或本类检查已达三次，请取回方案。', 409, 'photo_check_conflict');
  try {
    const reviewer = env.PHOTO_COLLECTION_REVIEWER || reviewPhotoV2Collection;
    const report = await reviewer(
      { kind, items, goal: p.goal },
      {
        apiKey: env.OPENAI_API_KEY,
        baseUrl: env.OPENAI_BASE_URL || undefined,
        imageProvider: env.CHUJIAN_IMAGE_PROVIDER,
        dashscopeApiKey: env.DASHSCOPE_API_KEY,
        dashscopeBaseUrl: env.DASHSCOPE_BASE_URL,
        qualityModel: env.CHUJIAN_QUALITY_MODEL,
        fetchImpl,
      }
    );
    const names =
      kind === 'sources'
        ? ['source_face', 'base_subject', 'pose_compatibility', 'source_lighting']
        : ['visual_continuity', 'scene_continuity', 'texture_coherence', 'image_variety'];
    if (
      !report ||
      !report.checks ||
      Object.keys(report.checks).length !== names.length ||
      names.some(k => !['pass', 'fail', 'uncertain'].includes(report.checks[k])) ||
      Object.keys(report.checks).some(k => !Object.hasOwn(PHOTO_CHECK_LABELS, k))
    ) {
      throw fail('检查结果无效。', 502, 'invalid_review');
    }
    const decision = names.some(k => report.checks[k] === 'fail')
      ? 'reject'
      : names.some(k => report.checks[k] === 'uncertain')
        ? 'uncertain'
        : 'pass';
    const safe = { decision, checks: report.checks };
    const saved = await env.DB.prepare("UPDATE photo_v2_checks SET state='completed',report_json=? WHERE id=? AND state='running'")
      .bind(JSON.stringify(safe), id)
      .run();
    if (saved.meta.changes !== 1) throw fail('原检查结果待确认，请取回方案。', 409);
    return { id, kind, state: 'completed', report: safe, createdAt: stamp };
  } catch (error) {
    await env.DB.prepare("UPDATE photo_v2_checks SET state='unknown' WHERE id=? AND state='running'").bind(id).run();
    throw error;
  }
}
