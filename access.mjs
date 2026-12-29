// 本地开源免费版：单机免登录、零余额限制。
export const LOCAL_OWNER_TOKEN_HASH = '0'.repeat(63) + '1';
export const LOCAL_CREDITS = 999999;

function fail(message, status, code) {
  return Object.assign(new Error(message), { status, code });
}

function validHash(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

/**
 * 确保本地单用户钱包存在且余额充足，免登录直接放行。
 */
export async function ensureLocalWallet(db) {
  await db.prepare('INSERT OR IGNORE INTO wallets (token_hash, credits) VALUES (?, ?)')
    .bind(LOCAL_OWNER_TOKEN_HASH, LOCAL_CREDITS)
    .run();
  await db.prepare('UPDATE wallets SET credits = ? WHERE token_hash = ? AND credits < ?')
    .bind(LOCAL_CREDITS, LOCAL_OWNER_TOKEN_HASH, LOCAL_CREDITS)
    .run();
  return { tokenHash: LOCAL_OWNER_TOKEN_HASH, localMode: true };
}

export async function ensureWallet(_request, db) {
  return ensureLocalWallet(db);
}

export async function getWalletSession(_request, db) {
  return ensureLocalWallet(db);
}

export async function getCredits(db, tokenHash = LOCAL_OWNER_TOKEN_HASH) {
  if (db) await ensureLocalWallet(db);
  return LOCAL_CREDITS;
}

export async function reserveJob(db, { tokenHash, requestId, fingerprint }) {
  const owner = validHash(tokenHash) ? tokenHash : LOCAL_OWNER_TOKEN_HASH;
  await ensureLocalWallet(db);
  if (
    typeof requestId !== 'string' ||
    !requestId ||
    requestId.length > 128 ||
    typeof fingerprint !== 'string' ||
    !fingerprint ||
    fingerprint.length > 256
  ) {
    throw fail('生成请求标识无效，请刷新后重试。', 400, 'invalid_request');
  }
  const id = crypto.randomUUID();
  // 本地开源版不校验余额、不扣减余额，仅按 request_id 做幂等任务登记。
  await db.prepare(
    "INSERT INTO jobs (id, token_hash, request_id, fingerprint, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?) ON CONFLICT(request_id) DO NOTHING"
  ).bind(id, owner, requestId, fingerprint, new Date().toISOString()).run();

  const job = await db.prepare('SELECT * FROM jobs WHERE request_id = ?').bind(requestId).first();
  if (!job) {
    throw fail('创建生成任务失败，请稍后重试。', 503, 'job_create_failed');
  }
  if (job.token_hash !== owner || job.fingerprint !== fingerprint) {
    throw fail('该请求编号已用于其他生成，请刷新后重试。', 409, 'request_conflict');
  }
  return { job, existing: job.id !== id };
}

export async function getJob(db, tokenHash, id) {
  const owner = validHash(tokenHash) ? tokenHash : LOCAL_OWNER_TOKEN_HASH;
  await ensureLocalWallet(db);
  const job = await db.prepare('SELECT * FROM jobs WHERE id = ? AND token_hash = ?').bind(id, owner).first();
  if (!job) throw fail('找不到这个生成任务。', 404, 'job_not_found');
  return job;
}

export async function finishJob(db, id, { status, r2Key, error } = {}) {
  if (!['running', 'completed', 'failed'].includes(status)) {
    throw fail('任务状态无效。', 400, 'invalid_job_status');
  }
  const job = await db.prepare('SELECT * FROM jobs WHERE id = ?').bind(id).first();
  if (!job) throw fail('找不到这个生成任务。', 404, 'job_not_found');
  const savedError = error === undefined ? job.error : error === null ? null : String(error).slice(0, 2000);
  const savedKey = r2Key === undefined ? job.r2_key : r2Key;
  await db.prepare('UPDATE jobs SET status = ?, r2_key = ?, error = ? WHERE id = ?')
    .bind(status, savedKey ?? null, savedError ?? null, id)
    .run();
  return db.prepare('SELECT * FROM jobs WHERE id = ?').bind(id).first();
}
