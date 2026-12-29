import { createHash, randomUUID } from 'node:crypto';
import { inspectImageDataUrl } from './image-validation.mjs';
import { generatePhotoV2 } from './photo-v2-generation.mjs';
import { extForMime, mimeForKey, assertValidBinaryKey } from './binary-storage.mjs';
import { ensureLocalWallet, LOCAL_CREDITS } from './access.mjs';
import { NOT_CONFIGURED_MESSAGE, resolveImageProviderState } from './local-config.mjs';
import {
  DEFAULT_SET_TEMPLATES,
  MAX_SET_SHOTS,
  SET_TEMPLATE_ASSETS,
  quoteSetTemplate,
  validateSetTemplate,
  readTemplateAssetDataUrl,
  openTemplateAssetStream,
} from './sets-catalog.mjs';

const now = () => new Date().toISOString();
const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
const fail = (message, status = 400, code = 'invalid_set_request', extra = {}) =>
  Object.assign(new Error(message), { status, code, ...extra });
const rows = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).run()).results;

const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const SLOT_ID_RE = /^[a-z][a-z0-9-]{0,35}$/;
const TEMPLATE_ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;

// 明确可安全退次的错误码：已确认未成功生成图片且未进入不确定计费边界。
const DEFINITE_FAILURE_CODES = new Set([
  'upstream_moderation',
  'upstream_auth',
  'upstream_quota',
  'upstream_rate_limit',
  'invalid_photo_v2_input',
  'invalid_photo_v2_image',
  'service_not_configured',
  'interrupted_before_start',
]);

function safeErrorCode(code, fallback = 'set_slot_failed') {
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(code) ? code : fallback;
}

export function parseDataUrlBytes(dataUrl) {
  const info = inspectImageDataUrl(dataUrl, { reference: true });
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw fail('图片格式无效，请上传 PNG、JPEG 或 WebP 图片。', 400, 'invalid_image_data');
  return {
    mime: match[1],
    bytes: Buffer.from(match[2], 'base64'),
    width: info.width,
    height: info.height,
  };
}

export function deriveJobState(slots) {
  const edits = slots.filter(slot => slot.role === 'edit');
  if (edits.some(slot => slot.state === 'running')) return 'running';
  if (edits.some(slot => slot.state === 'pending')) {
    return edits.every(slot => slot.state === 'pending') ? 'queued' : 'running';
  }
  if (edits.some(slot => slot.state === 'unknown')) return 'unknown';
  if (edits.every(slot => slot.state === 'ready')) return 'completed';
  if (edits.some(slot => slot.state === 'ready')) return 'partial';
  return 'failed';
}

// 补充照必须属于同一任务；记录损坏时在调用模型前停止，避免悄悄降为单参考照。
export async function readSetExtraReferences(env, id) {
  try {
    const bytes = await env.BINARY_STORAGE.getBytes(`sets/${id}/references.json`);
    if (!bytes) return [];
    const { extraKeys } = JSON.parse(bytes.toString('utf8'));
    if (!Array.isArray(extraKeys) || extraKeys.length > 2) throw Error('manifest');
    const result = [];
    for (const key of extraKeys) {
      const prefix = `sets/${id}/`;
      if (typeof key !== 'string' || !key.startsWith(prefix) || !/^reference-extra-[12]\.(png|jpg|webp)$/.test(key.slice(prefix.length))) throw Error('key');
      const value = await env.BINARY_STORAGE.getBytes(key);
      if (!value) throw Error('missing');
      const dataUrl = `data:${mimeForKey(key)};base64,${value.toString('base64')}`;
      parseDataUrlBytes(dataUrl);
      result.push({ bytes: value, mime: mimeForKey(key), dataUrl });
    }
    return result;
  } catch {
    throw fail('补充本人参考照暂无法读取，已停止生成，请稍后重试或联系客服。', 503, 'reference_read_failed', { definiteFailure: true });
  }
}

async function snapshotKeepShots(env, jobId, shots, savedKeys) {
  // 空镜也是已交付结果的一部分，不能在今后替换模板时跟着变化。
  for (const shot of shots.filter(item => item.role === 'keep')) {
    const asset = SET_TEMPLATE_ASSETS[shot.assetId];
    const key = `sets/${jobId}/slots/${shot.id}.${extForMime(asset.mime)}`;
    savedKeys.push(key);
    const image = parseDataUrlBytes(await readTemplateAssetDataUrl(shot.assetId));
    await env.BINARY_STORAGE.putBytes(key, image.bytes, { contentType: image.mime });
  }
}

function deriveQueueState(jobState) {
  if (jobState === 'queued') return 'queued';
  if (jobState === 'running') return 'running';
  if (jobState === 'unknown') return 'unknown';
  if (jobState === 'failed') return 'failed';
  return 'done';
}

export function isDefiniteFailure(error) {
  if (!error) return false;
  if (error.definiteFailure === true) return true;
  if (error.definiteFailure === false) return false;
  return DEFINITE_FAILURE_CODES.has(error.code);
}

function serializeTemplate(row) {
  const shots = JSON.parse(row.shots_json);
  const template = {
    id: row.id,
    name: row.name,
    description: row.description,
    published: Boolean(row.published),
    version: Number(row.version),
    shots: shots.map(shot => ({
      ...shot,
      previewUrl: SET_TEMPLATE_ASSETS[shot.assetId]?.publicUrl || null,
    })),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  return { ...template, quote: quoteSetTemplate(template) };
}

function serializeJob(jobRow, slotRows) {
  if (jobRow.media_removal) slotRows = [];
  const template = JSON.parse(jobRow.template_snapshot_json);
  const slots = slotRows
    .slice()
    .sort((a, b) => a.position - b.position)
    .map(slot => ({
      id: slot.slot_id,
      position: slot.position,
      assetId: slot.asset_id,
      label: slot.label,
      role: slot.role,
      state: slot.state,
      selected: Boolean(slot.selected),
      sourceUrl: SET_TEMPLATE_ASSETS[slot.asset_id]?.publicUrl || null,
      imageUrl: slot.state === 'ready' ? `/api/sets/jobs/${jobRow.id}/slots/${slot.slot_id}/image` : null,
      width: slot.width ?? null,
      height: slot.height ?? null,
      errorCode: slot.error_code ?? null,
      error: slot.error ?? null,
      resolvedAction: slot.resolved_action ?? null,
      resolvedAt: slot.resolved_at ?? null,
      updatedAt: slot.updated_at,
      finishedAt: slot.finished_at ?? null,
    }));

  const editSlots = slots.filter(slot => slot.role === 'edit');
  return {
    id: jobRow.id,
    ...(jobRow.media_removal ? {removalPending:true} : {}),
    requestId: jobRow.request_id,
    templateId: jobRow.template_id,
    templateVersion: jobRow.template_version,
    template,
    quote: quoteSetTemplate(template),
    goal: jobRow.goal,
    state: jobRow.state,
    cost: Number(jobRow.quoted_cost),
    refunded: Number(jobRow.refunded_count),
    revision: Number(jobRow.revision),
    errorCode: jobRow.error_code ?? null,
    error: jobRow.error ?? null,
    progress: {
      completed: editSlots.filter(slot => slot.state === 'ready').length,
      failed: editSlots.filter(slot => slot.state === 'failed').length,
      unknown: editSlots.filter(slot => slot.state === 'unknown').length,
      running: editSlots.filter(slot => slot.state === 'running').length,
      pending: editSlots.filter(slot => slot.state === 'pending').length,
      total: editSlots.length,
    },
    slots,
    createdAt: jobRow.created_at,
    updatedAt: jobRow.updated_at,
    finishedAt: jobRow.finished_at ?? null,
  };
}

export async function ensureSeedSetTemplates(db) {
  const stamp = now();
  const statements = DEFAULT_SET_TEMPLATES.map(template =>
    db.prepare(
      'INSERT OR IGNORE INTO set_templates(id, name, description, published, version, shots_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(
      template.id,
      template.name,
      template.description,
      template.published ? 1 : 0,
      template.version,
      JSON.stringify(template.shots),
      stamp,
      stamp
    )
  );
  for (const template of DEFAULT_SET_TEMPLATES) {
    if (!template.published) {
      statements.push(
        db.prepare('UPDATE set_templates SET published = 0, updated_at = ? WHERE id = ? AND version = 1').bind(stamp, template.id)
      );
    }
  }
  if (statements.length) await db.batch(statements);
}

export async function listSetTemplates(db, { includeUnpublished = false } = {}) {
  await ensureSeedSetTemplates(db);
  const sql = includeUnpublished
    ? 'SELECT * FROM set_templates ORDER BY rowid ASC'
    : 'SELECT * FROM set_templates WHERE published = 1 ORDER BY rowid ASC';
  const list = await rows(db, sql);
  return list.map(serializeTemplate).filter(template => includeUnpublished || template.shots.length <= MAX_SET_SHOTS);
}

export async function getSetTemplate(db, templateId, { includeUnpublished = false } = {}) {
  await ensureSeedSetTemplates(db);
  if (typeof templateId !== 'string' || !TEMPLATE_ID_RE.test(templateId)) {
    throw fail('模板不存在或已下架。', 404, 'set_template_not_found');
  }
  const row = await db.prepare('SELECT * FROM set_templates WHERE id = ?').bind(templateId).first();
  if (!row || (!includeUnpublished && !row.published)) {
    throw fail('模板不存在或已下架。', 404, 'set_template_not_found');
  }
  const template = serializeTemplate(row);
  if (!includeUnpublished && template.shots.length > MAX_SET_SHOTS) {
    throw fail('这套照片正在调整，请重新选择模板。', 409, 'quote_changed');
  }
  return template;
}

export async function saveSetTemplate(db, templateId, input, actor = 'admin') {
  if (typeof templateId !== 'string' || !TEMPLATE_ID_RE.test(templateId)) {
    throw fail('模板编号无效。', 400, 'invalid_template_id');
  }
  await ensureSeedSetTemplates(db);
  const existing = await db.prepare('SELECT * FROM set_templates WHERE id = ?').bind(templateId).first();
  if (!existing) throw fail('模板不存在。', 404, 'set_template_not_found');
  if (!Number.isInteger(input?.version) || input.version !== Number(existing.version)) {
    throw fail('模板已被其他操作更新，请刷新后再保存。', 409, 'template_version_conflict');
  }
  let validated;
  try {
    validated = validateSetTemplate(input);
  } catch (error) {
    throw fail(error.message, 400, 'invalid_set_template');
  }
  const stamp = now();
  const updated = await db.prepare(
    'UPDATE set_templates SET name = ?, description = ?, published = ?, version = version + 1, shots_json = ?, updated_at = ? WHERE id = ? AND version = ?'
  ).bind(
    validated.name,
    validated.description,
    validated.published ? 1 : 0,
    JSON.stringify(validated.shots),
    stamp,
    templateId,
    existing.version
  ).run();
  if (updated.meta.changes !== 1) {
    throw fail('模板已被其他操作更新，请刷新后再保存。', 409, 'template_version_conflict');
  }
  await db.prepare('INSERT INTO operations_audit VALUES (?, ?, ?, ?, ?)').bind(
    randomUUID(),
    actor,
    'save_set_template',
    JSON.stringify({ templateId, version: existing.version + 1, published: validated.published }),
    stamp
  ).run();
  return getSetTemplate(db, templateId, { includeUnpublished: true });
}

export async function getSetJobView(db, owner, jobId) {
  if (typeof jobId !== 'string' || !UUID_RE.test(jobId)) {
    throw fail('找不到这套作品。', 404, 'set_job_not_found');
  }
  const job = owner
    ? await db.prepare('SELECT * FROM set_jobs WHERE id = ? AND token_hash = ?').bind(jobId, owner).first()
    : await db.prepare('SELECT * FROM set_jobs WHERE id = ?').bind(jobId).first();
  if (!job || job.media_removal==='done') throw fail('找不到这套作品。', 404, 'set_job_not_found');
  const slots = await rows(db, 'SELECT * FROM set_job_slots WHERE job_id = ? ORDER BY position ASC', job.id);
  return serializeJob(job, slots);
}

export async function listUserSetJobs(db, owner, { limit = 50 } = {}) {
  const jobRows = await rows(
    db,
    "SELECT * FROM set_jobs WHERE token_hash = ? AND media_removal IS NOT 'done' ORDER BY created_at DESC, rowid DESC LIMIT ?",
    owner,
    Math.min(Math.max(Number(limit) || 50, 1), 100)
  );
  const results = [];
  for (const jobRow of jobRows) {
    const slotRows = await rows(db, 'SELECT * FROM set_job_slots WHERE job_id = ? ORDER BY position ASC', jobRow.id);
    results.push(serializeJob(jobRow, slotRows));
  }
  return results;
}

/**
 * 创建套图任务：按人物编辑张数 N 原子预扣 N 次；保留配图（keep）不扣次。
 * 支持幂等 requestId + fingerprint、乐观报价校验与单用户并发防重。
 */
export async function createSetJob(env, owner, input) {
  if (!env.BINARY_STORAGE) {
    throw fail('图片存储尚未就绪，请稍后再试。', 503, 'binary_storage_unavailable');
  }
  if (!input || typeof input !== 'object') {
    throw fail('请求内容无效。', 400, 'invalid_set_request');
  }
  if (typeof input.requestId !== 'string' || !REQUEST_ID_RE.test(input.requestId)) {
    throw fail('请求编号无效，请刷新后重试。', 400, 'invalid_request_id');
  }
  if (input.confirmed === false) {
    throw fail('请先确认本次套图范围。', 400, 'confirmation_required');
  }
  const goal = typeof input.goal === 'string' ? input.goal.trim() : '';
  if (goal.length > 500) {
    throw fail('想呈现的感觉最多填写 500 个字。', 400, 'goal_too_long');
  }

  let referenceImage;
  try {
    referenceImage = parseDataUrlBytes(input.referenceImage);
  } catch (error) {
    throw fail(error.message || '请上传清晰有效的本人参考照（PNG/JPEG/WebP，短边至少 256 像素）。', 400, 'invalid_reference_image');
  }

  let extraReferenceImages = [];
  if (input.extraReferenceImages !== undefined && input.extraReferenceImages !== null) {
    if (!Array.isArray(input.extraReferenceImages) || input.extraReferenceImages.length > 2) {
      throw fail('补充本人参考照最多上传 2 张（含主照合计最多 3 张）。', 400, 'invalid_extra_reference_images');
    }
    try {
      extraReferenceImages = input.extraReferenceImages.map(item => parseDataUrlBytes(item));
    } catch (error) {
      throw fail(error.message || '补充本人参考照无效，请上传清晰的 PNG/JPEG/WebP 图片。', 400, 'invalid_reference_image');
    }
  }

  const template = await getSetTemplate(env.DB, input.templateId);
  const quote = template.quote;
  const referenceDigest = sha256(referenceImage.bytes);
  const fingerprintPayload = {
    templateId: template.id,
    templateVersion: input.templateVersion,
    quotedCost: input.quotedCost,
    goal,
    referenceDigest,
    ...(extraReferenceImages.length ? { extraReferenceDigests: extraReferenceImages.map(item => sha256(item.bytes)) } : {}),
  };
  const fingerprint = sha256(JSON.stringify(fingerprintPayload));

  // 幂等快路径：若同 requestId 已存在，直接核对指纹并复用，不重复落盘或扣款。
  const existingEarly = await env.DB.prepare('SELECT * FROM set_jobs WHERE token_hash = ? AND request_id = ?')
    .bind(owner, input.requestId)
    .first();
  if (existingEarly) {
    if (existingEarly.fingerprint !== fingerprint) {
      throw fail('该请求编号已用于其他套图任务，请刷新后重新提交。', 409, 'request_conflict');
    }
    const walletRow = await env.DB.prepare('SELECT credits FROM wallets WHERE token_hash = ?').bind(owner).first();
    return {
      job: await getSetJobView(env.DB, owner, existingEarly.id),
      reused: true,
      credits: Number(walletRow?.credits ?? 0),
    };
  }

  if (input.templateVersion !== template.version) {
    throw fail('模板内容已更新，请刷新后重新确认。', 409, 'quote_changed');
  }

  await ensureLocalWallet(env.DB);
  const jobId = randomUUID();
  const stamp = now();
  const referenceKey = `sets/${jobId}/reference.${extForMime(referenceImage.mime)}`;
  const templateSnapshot = {
    id: template.id,
    name: template.name,
    description: template.description,
    version: template.version,
    shots: template.shots.map(({ id, assetId, label, role }) => ({ id, assetId, label, role })),
  };

  // 先原子落盘用户参考照（含可选补充角度照）；若下方数据库事务未实际建单，立即清理该批文件。
  const savedReferenceKeys = [referenceKey];
  let created = false;
  try {
    await env.BINARY_STORAGE.putBytes(referenceKey, referenceImage.bytes, { contentType: referenceImage.mime });
    await snapshotKeepShots(env, jobId, templateSnapshot.shots, savedReferenceKeys);
    if (extraReferenceImages.length > 0) {
      const extraKeys = [];
      for (let i = 0; i < extraReferenceImages.length; i++) {
        const extra = extraReferenceImages[i];
        const extraKey = `sets/${jobId}/reference-extra-${i + 1}.${extForMime(extra.mime)}`;
        savedReferenceKeys.push(extraKey);
        await env.BINARY_STORAGE.putBytes(extraKey, extra.bytes, { contentType: extra.mime });
        extraKeys.push(extraKey);
      }
      const manifestKey = `sets/${jobId}/references.json`;
      savedReferenceKeys.push(manifestKey);
      await env.BINARY_STORAGE.putBytes(manifestKey, Buffer.from(JSON.stringify({ extraKeys }), 'utf8'), { contentType: 'application/json' });
    }

    const statements = [
      env.DB.prepare(
        `INSERT INTO set_jobs(
           id, token_hash, request_id, fingerprint, template_id, template_version,
           template_snapshot_json, reference_key, goal, state, quoted_cost,
           refunded_count, revision, created_at, updated_at
         )
         SELECT ?, w.token_hash, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, 0, 1, ?, ?
         FROM wallets w
         WHERE w.token_hash = ?
           AND NOT EXISTS (SELECT 1 FROM set_jobs WHERE token_hash = w.token_hash AND state IN ('queued', 'running'))
         ON CONFLICT(token_hash, request_id) DO NOTHING`
      ).bind(
        jobId,
        input.requestId,
        fingerprint,
        template.id,
        template.version,
        JSON.stringify(templateSnapshot),
        referenceKey,
        goal,
        quote.cost,
        stamp,
        stamp,
        owner
      ),
    ];

    templateSnapshot.shots.forEach((shot, index) => {
      const isKeep = shot.role === 'keep';
      statements.push(
        env.DB.prepare(
          `INSERT INTO set_job_slots(
             job_id, slot_id, position, asset_id, label, role, state, selected,
             result_key, result_mime, created_at, updated_at, finished_at
           )
           SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           FROM set_jobs
           WHERE id = ?`
        ).bind(
          shot.id,
          index,
          shot.assetId,
          shot.label,
          shot.role,
          isKeep ? 'ready' : 'pending',
          isKeep ? 1 : 0,
          isKeep ? shot.assetId : null,
          isKeep ? SET_TEMPLATE_ASSETS[shot.assetId].mime : null,
          stamp,
          stamp,
          isKeep ? stamp : null,
          jobId
        )
      );
    });

    statements.push(
      env.DB.prepare(
        `INSERT INTO set_queue_tasks(job_id, state, attempts, created_at, updated_at)
         SELECT id, 'queued', 0, ?, ?
         FROM set_jobs
         WHERE id = ?`
      ).bind(stamp, stamp, jobId)
    );

    const results = await env.DB.batch(statements);
    created = Number(results[0]?.meta?.changes) === 1;
  } finally {
    if (!created) {
      for (const key of savedReferenceKeys) {
        await env.BINARY_STORAGE.delete(key).catch(() => {});
      }
    }
  }

  if (created) {
    return {
      job: await getSetJobView(env.DB, owner, jobId),
      reused: false,
      credits: LOCAL_CREDITS,
    };
  }

  // 并发竞争回查：先查幂等，再查活跃任务。
  const existingAfter = await env.DB.prepare('SELECT * FROM set_jobs WHERE token_hash = ? AND request_id = ?')
    .bind(owner, input.requestId)
    .first();
  if (existingAfter) {
    if (existingAfter.fingerprint !== fingerprint) {
      throw fail('该请求编号已用于其他套图任务，请刷新后重新提交。', 409, 'request_conflict');
    }
    return {
      job: await getSetJobView(env.DB, owner, existingAfter.id),
      reused: true,
      credits: LOCAL_CREDITS,
    };
  }

  const activeJob = await env.DB.prepare("SELECT id FROM set_jobs WHERE token_hash = ? AND state IN ('queued', 'running') LIMIT 1")
    .bind(owner)
    .first();
  if (activeJob) {
    throw fail('你还有一套作品正在制作中，请先等待当前任务完成。', 409, 'active_job', { jobId: activeJob.id });
  }

  throw fail('创建套图任务失败，请稍后重试。', 503, 'set_job_create_failed');
}

/**
 * 仅供服务端试看解锁调用：原子预扣整套次数、复用首张试看高清原图（不重复生图），并排队生成剩余主照。
 */
export async function createSetJobFromTrial(env, owner, trial, { requestId, orderId = null } = {}) {
  if (!env.BINARY_STORAGE) {
    throw fail('图片存储尚未就绪，请稍后再试。', 503, 'binary_storage_unavailable');
  }
  if (!trial || trial.token_hash !== owner) {
    throw fail('找不到可解锁的试看记录。', 404, 'set_trial_not_found');
  }
  if (trial.state === 'unlocked' && trial.converted_job_id) {
    const walletRow = await env.DB.prepare('SELECT credits FROM wallets WHERE token_hash = ?').bind(owner).first();
    return {
      job: await getSetJobView(env.DB, owner, trial.converted_job_id),
      reused: true,
      credits: Number(walletRow?.credits ?? 0),
    };
  }
  if (trial.state !== 'ready' || !trial.original_key || !trial.reference_key) {
    throw fail('试看结果尚未就绪，暂不能解锁整套。', 409, 'trial_not_ready');
  }
  if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) {
    throw fail('请求编号无效，请刷新后重试。', 400, 'invalid_request_id');
  }

  let templateSnapshot;
  try {
    templateSnapshot = JSON.parse(trial.template_snapshot_json);
  } catch {
    throw fail('试看模板快照已损坏，请联系客服处理。', 500, 'invalid_trial_snapshot');
  }
  const shots = Array.isArray(templateSnapshot?.shots) ? templateSnapshot.shots : [];
  const firstShot = shots.find(shot => shot.id === trial.first_slot_id && shot.role === 'edit');
  if (!firstShot) {
    throw fail('试看首张槽位信息异常。', 500, 'invalid_trial_snapshot');
  }

  const refBytes = await env.BINARY_STORAGE.getBytes(trial.reference_key);
  const originalBytes = await env.BINARY_STORAGE.getBytes(trial.original_key);
  if (!refBytes || !originalBytes) {
    throw fail('试看高清素材暂无法读取，请稍后重试或联系客服。', 503, 'trial_media_missing');
  }

  const jobId = randomUUID();
  const stamp = now();
  const quotedCost = Number(trial.quoted_cost);
  const refMime = mimeForKey(trial.reference_key);
  const origMime = trial.result_mime || mimeForKey(trial.original_key);
  const referenceKey = `sets/${jobId}/reference.${extForMime(refMime)}`;
  const firstResultKey = `sets/${jobId}/slots/${trial.first_slot_id}/${randomUUID()}.${extForMime(origMime)}`;
  const chargeClaim = randomUUID();
  const chargeLedgerId = `charge:${jobId}`;
  const fingerprint = sha256(JSON.stringify({ trialId: trial.id, templateId: trial.template_id, quotedCost }));
  const hasRemainingEdits = shots.some(shot => shot.role === 'edit' && shot.id !== trial.first_slot_id);
  const initialJobState = hasRemainingEdits ? 'queued' : 'completed';

  const copiedReferenceKeys = [referenceKey];
  try {
    await env.BINARY_STORAGE.putBytes(referenceKey, refBytes, { contentType: refMime });
    await snapshotKeepShots(env, jobId, shots, copiedReferenceKeys);
    const extras = await readSetExtraReferences(env, trial.id);
    if (extras.length) {
      const copiedExtras = [];
      for (const [index, extra] of extras.entries()) {
        const copiedKey = `sets/${jobId}/reference-extra-${index + 1}.${extForMime(extra.mime)}`;
        copiedReferenceKeys.push(copiedKey);
        await env.BINARY_STORAGE.putBytes(copiedKey, extra.bytes, { contentType: extra.mime });
        copiedExtras.push(copiedKey);
      }
      const copiedManifest = `sets/${jobId}/references.json`;
      copiedReferenceKeys.push(copiedManifest);
      await env.BINARY_STORAGE.putBytes(copiedManifest, Buffer.from(JSON.stringify({ extraKeys: copiedExtras })), { contentType: 'application/json' });
    }
    await env.BINARY_STORAGE.putBytes(firstResultKey, originalBytes, { contentType: origMime });
  } catch (error) {
    for (const key of copiedReferenceKeys) await env.BINARY_STORAGE.delete(key).catch(() => {});
    throw error;
  }

  let created = false;
  try {
    const statements = [
      env.DB.prepare(
        `INSERT INTO set_jobs(
           id, token_hash, request_id, fingerprint, template_id, template_version,
           template_snapshot_json, reference_key, goal, state, quoted_cost,
           refunded_count, revision, created_at, updated_at, finished_at
         )
         SELECT ?, w.token_hash, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?
         FROM wallets w
         JOIN set_trials t ON t.id = ?
         WHERE w.token_hash = ?
           AND t.token_hash = w.token_hash
           AND t.state = 'ready' AND t.media_removal IS NULL
           AND t.converted_job_id IS NULL
           AND w.credits >= ?
           AND NOT EXISTS (SELECT 1 FROM set_jobs WHERE token_hash = w.token_hash AND state IN ('queued', 'running'))
         ON CONFLICT(token_hash, request_id) DO NOTHING`
      ).bind(
        jobId,
        requestId,
        fingerprint,
        trial.template_id,
        Number(trial.template_version),
        trial.template_snapshot_json,
        referenceKey,
        trial.goal || '',
        initialJobState,
        quotedCost,
        stamp,
        stamp,
        hasRemainingEdits ? null : stamp,
        trial.id,
        owner,
        quotedCost
      ),
      env.DB.prepare(
        `INSERT INTO set_credit_ledger(
           id, token_hash, job_id, slot_id, delta, kind, actor, reason, claim, created_at
         )
         SELECT ?, token_hash, id, NULL, -quoted_cost, 'charge', 'system', '试看解锁整套按人物编辑张数原子预扣', ?, ?
         FROM set_jobs
         WHERE id = ?`
      ).bind(chargeLedgerId, chargeClaim, stamp, jobId),
      env.DB.prepare(
        `UPDATE wallets
         SET credits = credits - ?
         WHERE token_hash = ?
           AND EXISTS (SELECT 1 FROM set_credit_ledger WHERE id = ? AND claim = ?)`
      ).bind(quotedCost, owner, chargeLedgerId, chargeClaim),
    ];

    shots.forEach((shot, index) => {
      const isKeep = shot.role === 'keep';
      const isFirstTrialShot = shot.id === trial.first_slot_id;
      const slotState = isKeep || isFirstTrialShot ? 'ready' : 'pending';
      const selected = isKeep || isFirstTrialShot ? 1 : 0;
      const slotResultKey = isKeep ? shot.assetId : isFirstTrialShot ? firstResultKey : null;
      const slotResultMime = isKeep ? SET_TEMPLATE_ASSETS[shot.assetId]?.mime || 'image/jpeg' : isFirstTrialShot ? origMime : null;
      const slotWidth = isFirstTrialShot ? (Number(trial.width) || null) : null;
      const slotHeight = isFirstTrialShot ? (Number(trial.height) || null) : null;
      statements.push(
        env.DB.prepare(
          `INSERT INTO set_job_slots(
             job_id, slot_id, position, asset_id, label, role, state, selected,
             result_key, result_mime, width, height, upstream_request_id, created_at, updated_at, finished_at
           )
           SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           FROM set_jobs
           WHERE id = ?`
        ).bind(
          shot.id,
          index,
          shot.assetId,
          shot.label,
          shot.role,
          slotState,
          selected,
          slotResultKey,
          slotResultMime,
          slotWidth,
          slotHeight,
          isFirstTrialShot ? (trial.upstream_request_id || null) : null,
          stamp,
          stamp,
          isKeep || isFirstTrialShot ? stamp : null,
          jobId
        )
      );
    });

    statements.push(
      env.DB.prepare(
        `INSERT INTO set_queue_tasks(job_id, state, attempts, created_at, updated_at)
         SELECT id, ?, 0, ?, ?
         FROM set_jobs
         WHERE id = ?`
      ).bind(hasRemainingEdits ? 'queued' : 'done', stamp, stamp, jobId),
      env.DB.prepare(
        `UPDATE set_trials
         SET state = 'unlocked',
             converted_job_id = ?,
             unlock_order_id = COALESCE(?, unlock_order_id),
             updated_at = ?
         WHERE id = ?
           AND token_hash = ?
           AND state = 'ready'
           AND converted_job_id IS NULL
           AND EXISTS (SELECT 1 FROM set_jobs WHERE id = ?)`
      ).bind(jobId, orderId, stamp, trial.id, owner, jobId)
    );

    const results = await env.DB.batch(statements);
    created = Number(results[0]?.meta?.changes) === 1;
  } finally {
    if (!created) {
      for (const key of copiedReferenceKeys) await env.BINARY_STORAGE.delete(key).catch(() => {});
      await env.BINARY_STORAGE.delete(firstResultKey).catch(() => {});
    }
  }

  if (created) {
    const walletRow = await env.DB.prepare('SELECT credits FROM wallets WHERE token_hash = ?').bind(owner).first();
    return {
      job: await getSetJobView(env.DB, owner, jobId),
      reused: false,
      credits: Number(walletRow?.credits ?? 0),
    };
  }

  // 并发/重复解锁回查
  const latestTrial = await env.DB.prepare('SELECT * FROM set_trials WHERE id = ? AND token_hash = ?')
    .bind(trial.id, owner)
    .first();
  if (latestTrial?.converted_job_id) {
    const walletRow = await env.DB.prepare('SELECT credits FROM wallets WHERE token_hash = ?').bind(owner).first();
    return {
      job: await getSetJobView(env.DB, owner, latestTrial.converted_job_id),
      reused: true,
      credits: Number(walletRow?.credits ?? 0),
    };
  }

  const activeJob = await env.DB.prepare("SELECT id FROM set_jobs WHERE token_hash = ? AND state IN ('queued', 'running') LIMIT 1")
    .bind(owner)
    .first();
  if (activeJob) {
    throw fail('你还有一套作品正在制作中，请先等待当前任务完成。', 409, 'active_job', { jobId: activeJob.id });
  }

  const walletRow = await env.DB.prepare('SELECT credits FROM wallets WHERE token_hash = ?').bind(owner).first();
  if (!walletRow) throw fail('会话已失效，请重新登录。', 401, 'invalid_session');
  throw fail(`创作次数不足：解锁整套需要 ${quotedCost} 次，当前剩余 ${walletRow.credits} 次。`, 402, 'insufficient_credits');
}

// 只处理本人明确指定的套图或未解锁试看，所有文件都按所属任务限定路径。
export async function removeSetMedia(env, owner, kind, id, confirmed) {
  if (confirmed !== true || !owner || !UUID_RE.test(id) || !['trial','jobs'].includes(kind)) {
    throw fail('请确认要删除的照片。',400,'confirmation_required');
  }
  const db=env.DB, job=kind==='jobs', table=job?'set_jobs':'set_trials';
  const row=await db.prepare('SELECT * FROM '+table+' WHERE id=? AND token_hash=?').bind(id,owner).first();
  if (!row) throw fail('未找到照片。',404,'media_not_found');
  if (row.media_removal==='done') return {removed:true};
  if (!env.BINARY_STORAGE?.delete) throw fail('存储暂时不可用。',503);
  const condition=job
    ? `state IN ('completed','partial','failed')
       AND NOT EXISTS(SELECT 1 FROM set_job_slots WHERE job_id=set_jobs.id AND state IN ('pending','running','unknown'))`
    : `state IN ('ready','failed') AND converted_job_id IS NULL`;
  const claimed=await db.prepare("UPDATE "+table+" SET media_removal='pending' WHERE id=? AND token_hash=? AND media_removal IS NULL AND "+condition)
    .bind(id,owner).run();
  if (!claimed.meta.changes && !row.media_removal) {
    throw fail('作品尚在处理，请完成后再删除。',409,'media_busy');
  }
  const trial=job ? await db.prepare('SELECT * FROM set_trials WHERE converted_job_id=? AND token_hash=?').bind(id,owner).first() : row;
  if (job && trial) await db.prepare("UPDATE set_trials SET media_removal='pending' WHERE id=? AND media_removal IS NULL").bind(trial.id).run();
  const keys=new Set();
  function add(task,key){
    if (!key) return;
    if (!UUID_RE.test(task) || !key.startsWith('sets/'+task+'/')) throw fail('文件归属异常，请联系客服。',409,'invalid_media_owner');
    assertValidBinaryKey(key);
    keys.add(key);
  }
  function refs(task) {
    add(task.id,task.reference_key);
    add(task.id,'sets/'+task.id+'/references.json');
    for (const n of [1,2]) for (const ext of ['png','jpg','webp']) add(task.id,'sets/'+task.id+'/reference-extra-'+n+'.'+ext);
  }
  if (trial) {
    refs(trial);
    add(trial.id,trial.original_key);
    add(trial.id,trial.preview_key);
  }
  if (job) {
    refs(row);
    for (const slot of await rows(db,'SELECT * FROM set_job_slots WHERE job_id=?',id)) {
      if (slot.role==='edit') add(id,slot.result_key);
      else for (const ext of ['png','jpg','webp']) add(id,'sets/'+id+'/slots/'+slot.slot_id+'.'+ext);
    }
  }
  try {
    for (const key of keys) await env.BINARY_STORAGE.delete(key);
  } catch {
    throw fail('部分文件尚未清理，照片已停止展示，请重试删除。',503,'removal_pending');
  }
  if (trial) await db.prepare("UPDATE set_trials SET media_removal='done',goal='',preview_key=NULL,original_key=NULL WHERE id=? AND token_hash=?").bind(trial.id,owner).run();
  if (job) await db.prepare("UPDATE set_jobs SET media_removal='done',goal='' WHERE id=? AND token_hash=?").bind(id,owner).run();
  return {removed:true};
}

// 选片与排序使用 revision 校验，只能选择已完成的槽位。
export async function updateSetSelection(db, owner, jobId, input) {
  if (typeof jobId !== 'string' || !UUID_RE.test(jobId)) {
    throw fail('找不到这套作品。', 404, 'set_job_not_found');
  }
  const job = await db.prepare('SELECT * FROM set_jobs WHERE id = ? AND token_hash = ?').bind(jobId, owner).first();
  if (!job) throw fail('找不到这套作品。', 404, 'set_job_not_found');
  if (['queued', 'running'].includes(job.state)) {
    throw fail('请等套图制作完成后再选片和调整顺序。', 409, 'set_job_in_progress');
  }
  if (!Number.isInteger(input?.revision) || input.revision !== Number(job.revision)) {
    throw fail('作品状态已更新，请刷新后再操作。', 409, 'revision_changed');
  }
  const slotRows = await rows(db, 'SELECT * FROM set_job_slots WHERE job_id = ? ORDER BY position ASC', job.id);
  const slotMap = new Map(slotRows.map(row => [row.slot_id, row]));

  if (
    !Array.isArray(input.order) ||
    !Array.isArray(input.selected) ||
    input.order.length !== slotRows.length ||
    new Set(input.order).size !== slotRows.length ||
    new Set(input.selected).size !== input.selected.length
  ) {
    throw fail('照片顺序或选择参数无效。', 400, 'invalid_selection');
  }
  for (const slotId of input.order) {
    if (!slotMap.has(slotId)) throw fail('照片顺序包含不存在的槽位。', 400, 'invalid_selection');
  }
  for (const slotId of input.selected) {
    const slot = slotMap.get(slotId);
    if (!slot || slot.state !== 'ready') {
      throw fail('只能选择已完成的照片。', 400, 'invalid_selection');
    }
  }

  const selectedSet = new Set(input.selected);
  const stamp = now();
  const selectionToken = randomUUID();
  const statements = [
    db.prepare(
      "UPDATE set_jobs SET revision = revision + 1, selection_token = ?, updated_at = ? WHERE id = ? AND token_hash = ? AND revision = ? AND media_removal IS NULL AND state NOT IN ('queued', 'running')"
    ).bind(selectionToken, stamp, job.id, owner, input.revision),
    ...input.order.map((slotId, index) =>
      db.prepare(
        `UPDATE set_job_slots
         SET position = ?, selected = ?, updated_at = ?
         WHERE job_id = ? AND slot_id = ?
           AND EXISTS (SELECT 1 FROM set_jobs WHERE id = ? AND revision = ? AND selection_token = ?)`
      ).bind(index, selectedSet.has(slotId) ? 1 : 0, stamp, job.id, slotId, job.id, input.revision + 1, selectionToken)
    ),
  ];

  const committed = await db.batch(statements);
  if (Number(committed[0]?.meta?.changes) !== 1) {
    throw fail('作品状态已更新，请刷新后再操作。', 409, 'revision_changed');
  }
  return getSetJobView(db, owner, job.id);
}

/**
 * 内部：重算并持久化 set_jobs.state 与 set_queue_tasks.state。
 */
async function syncJobAndQueueState(db, jobId, { lastError = null } = {}) {
  const slotRows = await rows(db, 'SELECT * FROM set_job_slots WHERE job_id = ?', jobId);
  const nextJobState = deriveJobState(slotRows);
  const nextQueueState = deriveQueueState(nextJobState);
  const stamp = now();
  const finished = ['completed', 'partial', 'failed', 'unknown'].includes(nextJobState) ? stamp : null;

  await db.batch([
    db.prepare(
      'UPDATE set_jobs SET state = ?, revision = revision + 1, updated_at = ?, finished_at = COALESCE(?, finished_at) WHERE id = ?'
    ).bind(nextJobState, stamp, finished, jobId),
    db.prepare(
      'UPDATE set_queue_tasks SET state = ?, worker_id = CASE WHEN ? IN (\'done\', \'failed\', \'unknown\') THEN NULL ELSE worker_id END, lease_expires_at = CASE WHEN ? IN (\'done\', \'failed\', \'unknown\') THEN NULL ELSE lease_expires_at END, last_error = COALESCE(?, last_error), updated_at = ? WHERE job_id = ?'
    ).bind(nextQueueState, nextQueueState, nextQueueState, lastError, stamp, jobId),
  ]);
  return nextJobState;
}

/**
 * 逐槽结算：明确成功。
 */
async function settleSlotReady(db, jobId, slotId, { resultKey, resultMime, width, height, upstreamRequestId = null }) {
  const stamp = now();
  const res = await db.prepare(
    `UPDATE set_job_slots
     SET state = 'ready', selected = 1, result_key = ?, result_mime = ?, width = ?, height = ?,
         error_code = NULL, error = NULL, upstream_request_id = COALESCE(?, upstream_request_id),
         updated_at = ?, finished_at = ?
     WHERE job_id = ? AND slot_id = ? AND role = 'edit' AND state = 'running'`
  ).bind(resultKey, resultMime, width, height, upstreamRequestId, stamp, stamp, jobId, slotId).run();
  if (Number(res.meta.changes) !== 1) return false;
  await syncJobAndQueueState(db, jobId);
  return true;
}

/**
 * 逐槽结算：明确失败并原子退回 1 次（绝不补重复图、绝不重复退次）。
 */
async function settleSlotFailedWithRefund(db, job, slotId, { fromStates = ['running'], errorCode, errorMessage, upstreamRequestId = null }) {
  const stamp = now();
  const claim = randomUUID();
  const stateList = fromStates.map(() => '?').join(', ');

  const res = await db.prepare(
    `UPDATE set_job_slots
     SET state = 'failed', selected = 0, result_key = NULL, result_mime = NULL,
         error_code = ?, error = ?, upstream_request_id = COALESCE(?, upstream_request_id),
         settlement_claim = ?, updated_at = ?, finished_at = ?
     WHERE job_id = ? AND slot_id = ? AND role = 'edit' AND state IN (${stateList}) AND resolved_action IS NULL`
  ).bind(
    safeErrorCode(errorCode, 'set_slot_failed'),
    String(errorMessage || '本张人物照生成失败。').slice(0, 400),
    upstreamRequestId,
    claim,
    stamp,
    stamp,
    job.id,
    slotId,
    ...fromStates
  ).run();

  const changed = Number(res.meta.changes) === 1;
  if (changed) {
    await syncJobAndQueueState(db, job.id, { lastError: errorMessage });
  }
  return { changed, refunded: false };
}

/**
 * 逐槽结算：超时/中断/不确定结果，转 unknown（不自动重做、不自动退次，等管理员核实）。
 */
async function settleSlotUnknown(db, jobId, slotId, { errorCode = 'upstream_unknown', errorMessage = '生成结果暂无法确认，已停止自动重试，待管理员核实处理。', upstreamRequestId = null }) {
  const stamp = now();
  const res = await db.prepare(
    `UPDATE set_job_slots
     SET state = 'unknown', selected = 0, result_key = NULL, result_mime = NULL,
         error_code = ?, error = ?, upstream_request_id = COALESCE(?, upstream_request_id),
         updated_at = ?, finished_at = ?
     WHERE job_id = ? AND slot_id = ? AND role = 'edit' AND state = 'running'`
  ).bind(
    safeErrorCode(errorCode, 'upstream_unknown'),
    String(errorMessage).slice(0, 400),
    upstreamRequestId,
    stamp,
    stamp,
    jobId,
    slotId
  ).run();
  if (Number(res.meta.changes) !== 1) return false;
  await syncJobAndQueueState(db, jobId, { lastError: errorMessage });
  return true;
}

/**
 * 默认槽位生图执行器：调用正式 generatePhotoV2，严格受 CHUJIAN_ENABLE_LIVE + OPENAI_API_KEY 门禁保护。
 * 测试中可通过 env.SET_SLOT_GENERATOR 注入 mock/stub，绝不触碰真实付费模型。
 */
export async function defaultSlotGenerator({
  env,
  fetchImpl,
  referenceDataUrl,
  extraReferenceDataUrls = [],
  continuityImageDataUrl = null,
  baseDataUrl,
  goal,
  slot,
  signal,
}) {
  const providerState = resolveImageProviderState(env);
  if (!providerState.live) {
    throw Object.assign(new Error(NOT_CONFIGURED_MESSAGE), {
      code: 'service_not_configured',
      status: 503,
      definiteFailure: true,
    });
  }
  const instructions = `请保持参考底图的场景、光线、构图与服装氛围，把画面人物替换为本人参考照中的人物形象；镜头主题：${slot.label}。`;
  let capturedRequestId = null;
  try {
    const generated = await generatePhotoV2(
      {
        kind: 'main',
        reference: referenceDataUrl,
        ...(extraReferenceDataUrls.length ? { extraReferences: extraReferenceDataUrls } : {}),
        ...(continuityImageDataUrl ? { continuityImage: continuityImageDataUrl } : {}),
        base: baseDataUrl,
        image: null,
        instructions,
        goal,
      },
      {
        apiKey: env.OPENAI_API_KEY,
        baseUrl: env.OPENAI_BASE_URL || undefined,
        imageProvider: env.CHUJIAN_IMAGE_PROVIDER,
        arkApiKey: env.ARK_API_KEY,
        arkBaseUrl: env.ARK_BASE_URL,
        seedreamModel: env.CHUJIAN_SEEDREAM_MODEL,
        dashscopeApiKey: env.DASHSCOPE_API_KEY,
        dashscopeBaseUrl: env.DASHSCOPE_BASE_URL,
        dashscopeImageModel: env.CHUJIAN_DASHSCOPE_IMAGE_MODEL,
        imageModel: env.CHUJIAN_IMAGE_MODEL,
        fetchImpl,
        timeoutMs: Number(env.CHUJIAN_SET_SLOT_TIMEOUT_MS) || 300000,
        signal,
        onCall: async event => {
          if (typeof event?.requestId === 'string' && event.requestId) {
            capturedRequestId = event.requestId;
          }
        },
      }
    );
    return { image: generated.image, requestId: generated.requestId || capturedRequestId || null };
  } catch (error) {
    if (error && typeof error === 'object' && !error.requestId && capturedRequestId) {
      error.requestId = capturedRequestId;
    }
    throw error;
  }
}

/**
 * 异常兜底安全收口：把尚未开始的 pending 槽明确退次，把进行中的 running 槽转 unknown，并同步父任务与队列状态。
 */
async function failSafeFinalizeJob(db, jobId, { errorCode = 'worker_error', errorMessage = '任务执行遇到异常，已安全收口。' } = {}) {
  const job = await db.prepare('SELECT * FROM set_jobs WHERE id = ?').bind(jobId).first();
  if (!job) return;
  const editSlots = await rows(db, "SELECT * FROM set_job_slots WHERE job_id = ? AND role = 'edit' ORDER BY position ASC", jobId);

  for (const slot of editSlots) {
    if (slot.state === 'running') {
      await settleSlotUnknown(db, jobId, slot.slot_id, {
        errorCode,
        errorMessage,
      });
    }
  }

  for (const slot of editSlots) {
    if (slot.state === 'pending') {
      await settleSlotFailedWithRefund(db, job, slot.slot_id, {
        fromStates: ['pending'],
        errorCode,
        errorMessage,
        reason: '前置读取或队列异常，尚未开始的人物槽位自动退回 1 次',
      });
    }
  }

  await syncJobAndQueueState(db, jobId, { lastError: errorMessage });
}

/**
 * 执行单个套图任务中的所有 edit 槽位。
 */
export async function executeSetJob(env, jobId, { fetchImpl = fetch, rootDir, slotTimeoutMs = 300000, workerId = null } = {}) {
  const job = await env.DB.prepare('SELECT * FROM set_jobs WHERE id = ?').bind(jobId).first();
  if (!job) return null;

  let refBytes = null;
  try {
    refBytes = await env.BINARY_STORAGE.getBytes(job.reference_key);
  } catch {
    await failSafeFinalizeJob(env.DB, jobId, {
      errorCode: 'reference_read_failed',
      errorMessage: '本人参考照存储读取失败，未生图，已退回未开始槽位次数。',
    });
    return getSetJobView(env.DB, null, jobId);
  }

  if (!refBytes) {
    await failSafeFinalizeJob(env.DB, jobId, {
      errorCode: 'reference_missing',
      errorMessage: '本人参考照暂无法读取，未生图，已退回 1 次。',
    });
    return getSetJobView(env.DB, null, jobId);
  }

  const referenceDataUrl = `data:${mimeForKey(job.reference_key)};base64,${refBytes.toString('base64')}`;
  let extraReferenceDataUrls;
  try {
    extraReferenceDataUrls = (await readSetExtraReferences(env, jobId)).map(item => item.dataUrl);
  } catch (error) {
    await failSafeFinalizeJob(env.DB, jobId, { errorCode: error.code, errorMessage: error.message });
    return getSetJobView(env.DB, null, jobId);
  }

  const generator = env.SET_SLOT_GENERATOR || defaultSlotGenerator;

  const editSlots = await rows(
    env.DB,
    "SELECT * FROM set_job_slots WHERE job_id = ? AND role = 'edit' ORDER BY position ASC",
    jobId
  );

  // 若已有第 1 张已完成的 edit 成片（如免费试看解锁后的首张），读取它作为后续主照连戏参考。
  let firstReadyImageDataUrl = null;
  for (const existingSlot of editSlots) {
    if (existingSlot.state === 'ready' && existingSlot.result_key) {
      try {
        const existingBytes = await env.BINARY_STORAGE.getBytes(existingSlot.result_key);
        if (!existingBytes) throw new Error('continuity_missing');
        if (existingBytes) {
          firstReadyImageDataUrl = `data:${existingSlot.result_mime || mimeForKey(existingSlot.result_key)};base64,${existingBytes.toString('base64')}`;
          break;
        }
      } catch {
        await failSafeFinalizeJob(env.DB, jobId, { errorCode: 'continuity_read_failed', errorMessage: '已完成的首张主照暂无法读取，已停止后续生成并退回未开始镜头次数。' });
        return getSetJobView(env.DB, null, jobId);
      }
    }
  }

  for (const slot of editSlots) {
    const currentJob = await env.DB.prepare('SELECT * FROM set_jobs WHERE id = ?').bind(jobId).first();
    if (!currentJob || !['queued', 'running'].includes(currentJob.state)) break;

    const stamp = now();
    const nextLease = new Date(Date.now() + Math.max(slotTimeoutMs + 60000, 120000)).toISOString();
    const claimed = await env.DB.batch([
      env.DB.prepare(
        "UPDATE set_job_slots SET state = 'running', updated_at = ? WHERE job_id = ? AND slot_id = ? AND role = 'edit' AND state = 'pending'"
      ).bind(stamp, jobId, slot.slot_id),
      env.DB.prepare(
        "UPDATE set_jobs SET state = 'running', updated_at = ? WHERE id = ? AND state = 'queued' AND EXISTS (SELECT 1 FROM set_job_slots WHERE job_id = ? AND slot_id = ? AND state = 'running')"
      ).bind(stamp, jobId, jobId, slot.slot_id),
      env.DB.prepare(
        "UPDATE set_queue_tasks SET lease_expires_at = ?, updated_at = ? WHERE job_id = ? AND state = 'running' AND (? IS NULL OR worker_id = ?)"
      ).bind(nextLease, stamp, jobId, workerId, workerId),
    ]);
    if (Number(claimed[0]?.meta?.changes) !== 1) continue;

    let timer;
    try {
      const baseDataUrl = await readTemplateAssetDataUrl(slot.asset_id, rootDir);
      const outcome = await Promise.race([
        Promise.resolve().then(() =>
          generator({
            env,
            fetchImpl,
            job: currentJob,
            slot: { id: slot.slot_id, assetId: slot.asset_id, label: slot.label, role: slot.role },
            referenceDataUrl,
            extraReferenceDataUrls,
            continuityImageDataUrl: firstReadyImageDataUrl,
            baseDataUrl,
            goal: currentJob.goal,
          })
        ),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(Object.assign(new Error('本张人物照生成等待超时，结果待管理员核实，未自动重试。'), {
              code: 'upstream_timeout',
              status: 504,
              definiteFailure: false,
            }));
          }, slotTimeoutMs);
        }),
      ]);

      if (!outcome || typeof outcome.image !== 'string') {
        throw Object.assign(new Error('上游返回的图片内容无效，结果待核实。'), {
          code: 'upstream_invalid_image',
          status: 502,
          definiteFailure: false,
          requestId: outcome?.requestId || null,
        });
      }

      const parsed = parseDataUrlBytes(outcome.image);
      const resultKey = `sets/${jobId}/slots/${slot.slot_id}/${randomUUID()}.${extForMime(parsed.mime)}`;
      await env.BINARY_STORAGE.putBytes(resultKey, parsed.bytes, { contentType: parsed.mime });

      const accepted = await settleSlotReady(env.DB, jobId, slot.slot_id, {
        resultKey,
        resultMime: parsed.mime,
        width: parsed.width,
        height: parsed.height,
        upstreamRequestId: outcome.requestId || null,
      });
      if (!accepted) {
        await env.BINARY_STORAGE.delete(resultKey).catch(() => {});
      } else if (!firstReadyImageDataUrl) {
        firstReadyImageDataUrl = outcome.image;
      }
    } catch (error) {
      if (isDefiniteFailure(error)) {
        await settleSlotFailedWithRefund(env.DB, currentJob, slot.slot_id, {
          fromStates: ['running'],
          errorCode: error.code || 'set_slot_failed',
          errorMessage: error.message || '本张人物照生成失败，已退回 1 次。',
          upstreamRequestId: error.requestId || null,
        });
      } else {
        await settleSlotUnknown(env.DB, jobId, slot.slot_id, {
          errorCode: error?.code || 'upstream_unknown',
          errorMessage: error?.message || '生成连接中断或结果不确定，已停止自动重试，待管理员核实。',
          upstreamRequestId: error?.requestId || null,
        });
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  await syncJobAndQueueState(env.DB, jobId);
  return getSetJobView(env.DB, null, jobId);
}

/**
 * 服务重启恢复收口：
 * 1. 默认仅接管租约已过期（lease_expires_at <= now 或为空）的 running 任务，绝不抢占其他存活 Worker 正在执行的任务；
 *    也同时修复队列状态与任务状态不一致（如 queue=unknown 但 job=queued）的孤儿任务。
 * 2. running 槽位（可能已发出付费请求）原子转 unknown，绝不自动重做、绝不自动退次。
 * 3. 受中断任务中尚未开始的 pending edit 槽位明确失败并按槽退回 1 次。
 * 4. 尚未开始执行的 queued 整单任务保持 queued，重启后自动继续调度执行。
 */
export async function recoverInterruptedSetJobs(db, { force = false } = {}) {
  const stamp = now();
  const recoveryOwner = `recovery-${randomUUID().slice(0, 8)}`;
  const recoveryLease = new Date(Date.now() + 60000).toISOString();

  const candidates = force
    ? await rows(
        db,
        `SELECT DISTINCT j.*
         FROM set_jobs j
         LEFT JOIN set_queue_tasks q ON q.job_id = j.id
         WHERE j.state = 'running'
            OR q.state = 'running'
            OR (j.state IN ('queued', 'running') AND q.state IN ('unknown', 'failed', 'done'))`
      )
    : await rows(
        db,
        `SELECT DISTINCT j.*
         FROM set_jobs j
         LEFT JOIN set_queue_tasks q ON q.job_id = j.id
         WHERE ((j.state = 'running' OR q.state = 'running') AND (q.lease_expires_at IS NULL OR q.lease_expires_at <= ?))
            OR (j.state IN ('queued', 'running') AND q.state IN ('unknown', 'failed', 'done'))`,
        stamp
      );

  const summary = { recoveredJobs: 0, unknownSlots: 0, refundedPendingSlots: 0 };

  for (const job of candidates) {
    // 原子租约接管：筛选后若活 Worker 已续租，此处 CAS 不会命中，绝不抢占活任务。
    const takeOver = force
      ? await db.prepare(
          `UPDATE set_queue_tasks
           SET worker_id = ?, lease_expires_at = ?, updated_at = ?
           WHERE job_id = ? AND state IN ('running', 'unknown', 'failed', 'done')`
        ).bind(recoveryOwner, recoveryLease, stamp, job.id).run()
      : await db.prepare(
          `UPDATE set_queue_tasks
           SET worker_id = ?, lease_expires_at = ?, updated_at = ?
           WHERE job_id = ?
             AND ((state = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= ?))
                  OR state IN ('unknown', 'failed', 'done'))`
        ).bind(recoveryOwner, recoveryLease, stamp, job.id, now()).run();

    if (Number(takeOver.meta.changes) !== 1) continue;

    summary.recoveredJobs += 1;
    const slotRows = await rows(db, "SELECT * FROM set_job_slots WHERE job_id = ? AND role = 'edit' ORDER BY position ASC", job.id);

    for (const slot of slotRows) {
      if (slot.state === 'running') {
        const moved = await settleSlotUnknown(db, job.id, slot.slot_id, {
          errorCode: 'service_interrupted',
          errorMessage: '服务重启中断了本张生成，结果待管理员核实；未自动重做也未重复扣次。',
        });
        if (moved) summary.unknownSlots += 1;
      }
    }

    for (const slot of slotRows) {
      if (slot.state === 'pending') {
        const { refunded } = await settleSlotFailedWithRefund(db, job, slot.slot_id, {
          fromStates: ['pending'],
          errorCode: 'interrupted_before_start',
          errorMessage: '服务重启时本张尚未开始生成，已自动退回 1 次。',
          reason: '服务重启中断，未开始的人物槽位自动退回 1 次',
        });
        if (refunded) summary.refundedPendingSlots += 1;
      }
    }

    await syncJobAndQueueState(db, job.id, { lastError: '服务重启后已安全收口' });
  }

  return summary;
}

/**
 * SQLite 持久化任务队列 Worker：
 * 支持并发度控制、租约续期、启动恢复、按需唤醒与测试可控 drain()。
 */
export function createSetQueueWorker(env, { concurrency = 1, pollIntervalMs = 1500, fetchImpl = fetch, rootDir, slotTimeoutMs = 300000 } = {}) {
  const workerId = `set-worker-${randomUUID().slice(0, 8)}`;
  const active = new Set();
  let timer = null;
  let stopped = false;

  async function claimNextTask() {
    const candidate = await env.DB.prepare(
      "SELECT job_id FROM set_queue_tasks WHERE state = 'queued' ORDER BY created_at ASC, rowid ASC LIMIT 1"
    ).first();
    if (!candidate) return null;
    const stamp = now();
    const leaseUntil = new Date(Date.now() + Math.max(slotTimeoutMs + 60000, 120000)).toISOString();
    const claimed = await env.DB.prepare(
      `UPDATE set_queue_tasks
       SET state = 'running', worker_id = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ?
       WHERE job_id = ? AND state = 'queued'`
    ).bind(workerId, leaseUntil, stamp, candidate.job_id).run();
    return Number(claimed.meta.changes) === 1 ? candidate.job_id : null;
  }

  async function pump() {
    if (stopped) return;
    while (!stopped && active.size < concurrency) {
      const jobId = await claimNextTask();
      if (!jobId) break;
      const promise = executeSetJob(env, jobId, { fetchImpl, rootDir, slotTimeoutMs, workerId })
        .catch(async error => {
          await failSafeFinalizeJob(env.DB, jobId, {
            errorCode: 'worker_error',
            errorMessage: String(error?.message || '任务执行异常，已安全收口。').slice(0, 300),
          }).catch(() => {});
        })
        .finally(() => {
          active.delete(promise);
          if (!stopped) void pump();
        });
      active.add(promise);
    }
  }

  return {
    workerId,
    async start({ forceRecover = false } = {}) {
      stopped = false;
      const recovery = await recoverInterruptedSetJobs(env.DB, { force: forceRecover });
      await pump();
      if (pollIntervalMs > 0 && !timer) {
        timer = setInterval(() => {
          void recoverInterruptedSetJobs(env.DB)
            .catch(() => {})
            .finally(() => { void pump(); });
        }, pollIntervalMs);
        timer.unref?.();
      }
      return recovery;
    },
    kick() {
      if (!stopped) void pump();
    },
    async drain() {
      while (true) {
        await pump();
        if (active.size === 0) {
          const remaining = await env.DB.prepare("SELECT job_id FROM set_queue_tasks WHERE state = 'queued' LIMIT 1").first();
          if (!remaining) break;
          continue;
        }
        await Promise.allSettled([...active]);
      }
    },
    async stop() {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (active.size > 0) await Promise.allSettled([...active]);
    },
  };
}

/**
 * 管理员接口：列出全部待核实 unknown 槽位。
 */
export async function listUnknownSetSlots(db, { limit = 100 } = {}) {
  const list = await rows(
    db,
    `SELECT s.*, j.token_hash, j.template_id, j.quoted_cost, j.refunded_count, j.state AS job_state, j.created_at AS job_created_at,
            a.username
     FROM set_job_slots s
     JOIN set_jobs j ON j.id = s.job_id
     LEFT JOIN customer_accounts a ON a.wallet_token_hash = j.token_hash
     WHERE s.state = 'unknown'
     ORDER BY s.updated_at ASC
     LIMIT ?`,
    Math.min(Math.max(Number(limit) || 100, 1), 200)
  );
  return list.map(row => ({
    jobId: row.job_id,
    slotId: row.slot_id,
    label: row.label,
    assetId: row.asset_id,
    jobState: row.job_state,
    walletId: row.token_hash.slice(0, 12),
    username: row.username || null,
    quotedCost: Number(row.quoted_cost),
    refundedCount: Number(row.refunded_count),
    errorCode: row.error_code,
    error: row.error,
    upstreamRequestId: row.upstream_request_id,
    updatedAt: row.updated_at,
    jobCreatedAt: row.job_created_at,
  }));
}

/**
 * 管理员接口：列出套图任务概览。
 */
export async function listAdminSetJobs(db, { limit = 100 } = {}) {
  const list = await rows(
    db,
    `SELECT j.*, a.username
     FROM set_jobs j
     LEFT JOIN customer_accounts a ON a.wallet_token_hash = j.token_hash
     ORDER BY j.created_at DESC, j.rowid DESC
     LIMIT ?`,
    Math.min(Math.max(Number(limit) || 100, 1), 200)
  );
  const results = [];
  for (const jobRow of list) {
    const slotRows = await rows(db, 'SELECT * FROM set_job_slots WHERE job_id = ? ORDER BY position ASC', jobRow.id);
    const view = serializeJob(jobRow, slotRows);
    results.push({
      ...view,
      walletId: jobRow.token_hash.slice(0, 12),
      username: jobRow.username || null,
    });
  }
  return results;
}

/**
 * 管理员人工核实闭环：对 unknown 槽位进行幂等裁决（refund / keep_charged / mark_ready）。
 */
export async function resolveUnknownSetSlot(env, jobId, slotId, { action, reason, imageDataUrl = null, resultKey = null }, actor = 'admin') {
  if (typeof jobId !== 'string' || !UUID_RE.test(jobId) || typeof slotId !== 'string' || !SLOT_ID_RE.test(slotId)) {
    throw fail('套图任务或槽位编号无效。', 400, 'invalid_slot_ref');
  }
  if (!['refund', 'keep_charged', 'mark_ready'].includes(action)) {
    throw fail('裁决动作无效，仅支持 refund、keep_charged 或 mark_ready。', 400, 'invalid_resolve_action');
  }
  if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 200) {
    throw fail('请填写核实说明（最多 200 字）。', 400, 'invalid_resolve_reason');
  }
  const cleanReason = reason.trim();

  const job = await env.DB.prepare('SELECT * FROM set_jobs WHERE id = ?').bind(jobId).first();
  if (!job) throw fail('找不到这套作品。', 404, 'set_job_not_found');
  const slot = await env.DB.prepare('SELECT * FROM set_job_slots WHERE job_id = ? AND slot_id = ?').bind(jobId, slotId).first();
  if (!slot || slot.role !== 'edit') throw fail('找不到对应的人物槽位。', 404, 'set_slot_not_found');

  // 严格幂等：已被人工裁决为同一动作直接返回 alreadyResolved，绝不二次退次。
  if (slot.resolved_action) {
    if (slot.resolved_action === action) {
      return {
        resolved: true,
        alreadyResolved: true,
        refunded: action === 'refund',
        job: await getSetJobView(env.DB, null, jobId),
      };
    }
    throw fail(`该槽位已由管理员裁决为 ${slot.resolved_action}，不能重复修改。`, 409, 'slot_already_resolved');
  }

  if (slot.state !== 'unknown') {
    throw fail('只有待核实（unknown）状态的人物槽位才需要人工裁决。', 409, 'slot_not_unknown');
  }

  const stamp = now();
  const resolveClaim = randomUUID();

  // 辅助：当 CAS 更新未命中时，重查真实槽位状态；若被并发裁决为不同动作，抛 409。
  async function handleMissedResolve() {
    const latest = await env.DB.prepare('SELECT state, resolved_action FROM set_job_slots WHERE job_id = ? AND slot_id = ?')
      .bind(jobId, slotId)
      .first();
    if (latest?.resolved_action && latest.resolved_action !== action) {
      throw fail(`该槽位已由管理员裁决为 ${latest.resolved_action}，不能重复修改。`, 409, 'slot_already_resolved');
    }
    if (!latest?.resolved_action) {
      throw fail('该槽位状态已变化，请刷新后再核实。', 409, 'slot_not_unknown');
    }
    return {
      resolved: true,
      alreadyResolved: true,
      refunded: action === 'refund',
      job: await getSetJobView(env.DB, null, jobId),
    };
  }

  if (action === 'refund') {
    const ledgerId = `refund:${jobId}:${slotId}`;
    const results = await env.DB.batch([
      env.DB.prepare(
        `UPDATE set_job_slots
         SET state = 'failed', selected = 0, settlement_claim = ?, resolved_by = ?, resolved_action = 'refund',
             resolved_reason = ?, resolved_at = ?, updated_at = ?, finished_at = COALESCE(finished_at, ?)
         WHERE job_id = ? AND slot_id = ? AND role = 'edit' AND state = 'unknown' AND resolved_action IS NULL`
      ).bind(resolveClaim, actor, cleanReason, stamp, stamp, stamp, jobId, slotId),
      env.DB.prepare(
        `INSERT INTO set_credit_ledger(
           id, token_hash, job_id, slot_id, delta, kind, actor, reason, claim, created_at
         )
         SELECT ?, ?, ?, ?, 1, 'admin_slot_refund', ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM set_job_slots
           WHERE job_id = ? AND slot_id = ? AND resolved_action = 'refund' AND settlement_claim = ?
         )
           AND NOT EXISTS (SELECT 1 FROM set_credit_ledger WHERE id = ?)`
      ).bind(ledgerId, job.token_hash, jobId, slotId, actor, cleanReason, resolveClaim, stamp, jobId, slotId, resolveClaim, ledgerId),
      env.DB.prepare(
        `UPDATE wallets
         SET credits = credits + 1
         WHERE token_hash = ?
           AND EXISTS (SELECT 1 FROM set_credit_ledger WHERE id = ? AND claim = ?)`
      ).bind(job.token_hash, ledgerId, resolveClaim),
      env.DB.prepare(
        `UPDATE set_jobs
         SET refunded_count = refunded_count + 1, updated_at = ?
         WHERE id = ?
           AND EXISTS (SELECT 1 FROM set_credit_ledger WHERE id = ? AND claim = ?)`
      ).bind(stamp, jobId, ledgerId, resolveClaim),
      env.DB.prepare(
        `INSERT INTO operations_audit
         SELECT ?, ?, 'resolve_set_slot_refund', ?, ?
         WHERE EXISTS (SELECT 1 FROM set_job_slots WHERE job_id = ? AND slot_id = ? AND settlement_claim = ?)`
      ).bind(randomUUID(), actor, JSON.stringify({ jobId, slotId, reason: cleanReason }), stamp, jobId, slotId, resolveClaim),
    ]);

    const changed = Number(results[0]?.meta?.changes) === 1;
    if (!changed) return handleMissedResolve();
    const refundedNow = Number(results[1]?.meta?.changes) === 1;
    await syncJobAndQueueState(env.DB, jobId);
    return {
      resolved: true,
      alreadyResolved: false,
      refunded: true,
      refundedNow,
      job: await getSetJobView(env.DB, null, jobId),
    };
  }

  if (action === 'keep_charged') {
    const results = await env.DB.batch([
      env.DB.prepare(
        `UPDATE set_job_slots
         SET state = 'failed', selected = 0, settlement_claim = ?, resolved_by = ?, resolved_action = 'keep_charged',
             resolved_reason = ?, resolved_at = ?, updated_at = ?, finished_at = COALESCE(finished_at, ?)
         WHERE job_id = ? AND slot_id = ? AND role = 'edit' AND state = 'unknown' AND resolved_action IS NULL`
      ).bind(resolveClaim, actor, cleanReason, stamp, stamp, stamp, jobId, slotId),
      env.DB.prepare(
        `INSERT INTO operations_audit
         SELECT ?, ?, 'resolve_set_slot_keep_charged', ?, ?
         WHERE EXISTS (SELECT 1 FROM set_job_slots WHERE job_id = ? AND slot_id = ? AND settlement_claim = ?)`
      ).bind(randomUUID(), actor, JSON.stringify({ jobId, slotId, reason: cleanReason }), stamp, jobId, slotId, resolveClaim),
    ]);
    if (Number(results[0]?.meta?.changes) !== 1) return handleMissedResolve();
    await syncJobAndQueueState(env.DB, jobId);
    return {
      resolved: true,
      alreadyResolved: false,
      refunded: false,
      job: await getSetJobView(env.DB, null, jobId),
    };
  }

  // action === 'mark_ready'（使用不可变 blobId 路径，防止并发补图互相覆盖）
  let finalKey = typeof resultKey === 'string' && resultKey.trim() ? resultKey.trim() : null;
  const hasDataUrl = typeof imageDataUrl === 'string' && imageDataUrl.trim().length > 0;
  let uploadedNewKey = null;
  let finalMime = null;
  let width = null;
  let height = null;

  if (hasDataUrl && finalKey) {
    throw fail('补录成图时请只上传图片或只填写存储键，不能同时提供两项。', 400, 'ambiguous_resolved_image');
  }
  if (!hasDataUrl && !finalKey) {
    throw fail('标记完成时必须提供补录图片或已落盘的存储键。', 400, 'missing_resolved_image');
  }
  if (!env.BINARY_STORAGE) {
    throw fail('图片存储尚未就绪。', 503, 'binary_storage_unavailable');
  }

  if (hasDataUrl) {
    const parsed = parseDataUrlBytes(imageDataUrl);
    finalKey = `sets/${jobId}/slots/${slotId}/${randomUUID()}.${extForMime(parsed.mime)}`;
    finalMime = parsed.mime;
    width = parsed.width;
    height = parsed.height;
    await env.BINARY_STORAGE.putBytes(finalKey, parsed.bytes, { contentType: parsed.mime });
    uploadedNewKey = finalKey;
  } else {
    assertValidBinaryKey(finalKey);
    const slotOutputPattern = new RegExp(`^sets/${jobId}/slots/${slotId}(?:/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\\.(?:png|jpg|webp)$`);
    if (!slotOutputPattern.test(finalKey)) {
      throw fail('存储键不属于当前任务和槽位的成图目录，拒绝跨任务或引用参考照补录。', 400, 'invalid_result_key_ownership');
    }
    const info = await env.BINARY_STORAGE.stat(finalKey);
    if (!info) throw fail('指定的补录图片文件不存在。', 404, 'binary_object_not_found');
    const stream = await env.BINARY_STORAGE.openReadStream(finalKey);
    if (!stream) throw fail('指定的补录图片文件暂无法读取。', 503, 'binary_object_unavailable');
    const chunks = [];
    let totalBytes = 0;
    for await (const chunk of stream) {
      totalBytes += chunk.length;
      if (totalBytes > 12 * 1024 * 1024) {
        throw fail('指定的补录图片文件过大，无法补录。', 400, 'invalid_resolved_image');
      }
      chunks.push(chunk);
    }
    const rawBytes = Buffer.concat(chunks);
    const mimeGuess = info.contentType || mimeForKey(finalKey);
    const verified = parseDataUrlBytes(`data:${mimeGuess};base64,${rawBytes.toString('base64')}`);
    finalMime = verified.mime;
    width = verified.width;
    height = verified.height;
  }

  let changed = false;
  try {
    const results = await env.DB.batch([
      env.DB.prepare(
        `UPDATE set_job_slots
         SET state = 'ready', selected = 1, result_key = ?, result_mime = ?,
             width = COALESCE(?, width), height = COALESCE(?, height),
             error_code = NULL, error = NULL, settlement_claim = ?,
             resolved_by = ?, resolved_action = 'mark_ready', resolved_reason = ?, resolved_at = ?,
             updated_at = ?, finished_at = COALESCE(finished_at, ?)
         WHERE job_id = ? AND slot_id = ? AND role = 'edit' AND state = 'unknown' AND resolved_action IS NULL`
      ).bind(finalKey, finalMime, width, height, resolveClaim, actor, cleanReason, stamp, stamp, stamp, jobId, slotId),
      env.DB.prepare(
        `INSERT INTO operations_audit
         SELECT ?, ?, 'resolve_set_slot_mark_ready', ?, ?
         WHERE EXISTS (SELECT 1 FROM set_job_slots WHERE job_id = ? AND slot_id = ? AND settlement_claim = ?)`
      ).bind(randomUUID(), actor, JSON.stringify({ jobId, slotId, reason: cleanReason, resultKey: finalKey }), stamp, jobId, slotId, resolveClaim),
    ]);
    changed = Number(results[0]?.meta?.changes) === 1;
  } finally {
    if (!changed && uploadedNewKey) {
      await env.BINARY_STORAGE.delete(uploadedNewKey).catch(() => {});
    }
  }

  if (!changed) return handleMissedResolve();
  await syncJobAndQueueState(env.DB, jobId);
  return {
    resolved: true,
    alreadyResolved: false,
    refunded: false,
    job: await getSetJobView(env.DB, null, jobId),
  };
}

/**
 * 打开某槽位的可读流与元信息（供单图下载与流式 ZIP 复用）。
 */
export async function openSetSlotContent(env, owner, jobId, slotId, { rootDir } = {}) {
  if (typeof jobId !== 'string' || !UUID_RE.test(jobId) || typeof slotId !== 'string' || !SLOT_ID_RE.test(slotId)) {
    throw fail('照片不存在。', 404, 'set_slot_not_found');
  }
  const job = await env.DB.prepare('SELECT * FROM set_jobs WHERE id = ? AND token_hash = ?').bind(jobId, owner).first();
  if (!job || job.media_removal) throw fail('找不到这套作品。', 404, 'set_job_not_found');
  const slot = await env.DB.prepare('SELECT * FROM set_job_slots WHERE job_id = ? AND slot_id = ?').bind(jobId, slotId).first();
  if (!slot || slot.state !== 'ready' || !slot.result_key) {
    throw fail('这张照片尚未完成或不可读取。', 404, 'set_slot_not_ready');
  }

  if (slot.role === 'keep') {
    const asset = SET_TEMPLATE_ASSETS[slot.result_key];
    if (!asset) throw fail('模板配图不存在。', 404, 'template_asset_not_found');
    const snapshotKey = `sets/${jobId}/slots/${slotId}.${extForMime(asset.mime)}`;
    const snapshot = await env.BINARY_STORAGE?.stat(snapshotKey);
    if (snapshot) {
      return { mime: asset.mime, ext: extForMime(asset.mime), label: slot.label,
        openStream: () => env.BINARY_STORAGE.openReadStream(snapshotKey) };
    }
    return {
      mime: asset.mime,
      ext: 'jpg',
      label: slot.label,
      openStream: () => openTemplateAssetStream(slot.result_key, rootDir),
    };
  }

  const info = await env.BINARY_STORAGE?.stat(slot.result_key);
  if (!info) throw fail('照片文件暂无法读取，请稍后再试。', 503, 'set_slot_file_unavailable');
  return {
    mime: slot.result_mime || info.contentType,
    ext: extForMime(slot.result_mime || info.contentType),
    label: slot.label,
    openStream: () => env.BINARY_STORAGE.openReadStream(slot.result_key),
  };
}
