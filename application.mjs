import { ensureLocalWallet, getCredits, getJob, finishJob } from './access.mjs';
import { handlePhotoV2 } from './photo-v2-api.mjs';
import { handleSetsApi } from './sets-api.mjs';
import {
  NOT_CONFIGURED_MESSAGE,
  resolveImageProviderState,
  getPublicLocalConfig,
  saveLocalConfig,
} from './local-config.mjs';

export const IMAGE_MODEL = 'qwen-image-2.1-pro';
const LIMIT = 15 * 1024 * 1024;

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });

async function readBody(request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) {
    throw Object.assign(new Error('请求格式无效。'), { status: 415 });
  }
  const reader = request.body?.getReader();
  let size = 0;
  const chunks = [];
  if (!reader) throw Object.assign(new Error('请求内容为空。'), { status: 400 });
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > LIMIT) {
      await reader.cancel();
      throw Object.assign(new Error('上传内容过大。'), { status: 413 });
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw Object.assign(new Error('请求内容无效。'), { status: 400 });
  }
}

async function savedResult(env, job) {
  if (!job.r2_key) return null;
  const object = await env.BUCKET.get(job.r2_key);
  if (!object) return null;
  const value = JSON.parse(await object.text());
  return value?.items?.length ? value : null;
}

async function expireInterruptedJob(env, job) {
  if (job && ['pending', 'running'].includes(job.status) && Date.now() - Date.parse(job.created_at) > 20 * 60 * 1000) {
    return finishJob(env.DB, job.id, {
      status: 'failed',
      error: '生成等待超时，任务可能已中断。已完成的图片仍可取回，本任务不会自动重新生成。',
    });
  }
  return job;
}

export async function handleApi(request, env, { fetchImpl = fetch } = {}) {
  const url = new URL(request.url);
  const route = url.pathname;
  try {
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method)) {
      const origin = request.headers.get('origin');
      if (origin !== url.origin) return json({ error: '请从本站提交请求。' }, 403);
    }

    if (route === '/api/local-config') {
      if (request.method === 'GET') {
        return json(getPublicLocalConfig(env, { dataDir: env.DATA_DIR }));
      }
      if (request.method === 'POST') {
        const body = await readBody(request);
        const updated = await saveLocalConfig(env, env.ENV_FILE, body);
        return json(updated);
      }
      return json({ error: '请求方式无效。' }, 405);
    }

    if (route === '/api/status' && request.method === 'GET') {
      if (!env.DB) {
        return json({
          live: false,
          localMode: true,
          authenticated: true,
          credits: 999999,
          configured: false,
          message: '本地数据库暂未就绪。',
        });
      }
      const wallet = await ensureLocalWallet(env.DB);
      const state = resolveImageProviderState(env);
      const storageReady = Boolean(env.DB && env.BUCKET);
      const live = Boolean(state.live && storageReady);
      return json({
        live,
        localMode: true,
        authenticated: true,
        credits: await getCredits(env.DB, wallet.tokenHash),
        provider: state.provider,
        providerLabel: state.providerLabel,
        imageModel: state.imageModel,
        configured: state.configured,
        message: live ? `${state.providerLabel} 已连接` : NOT_CONFIGURED_MESSAGE,
      });
    }

    if (!env.DB || !env.BUCKET) {
      return json({ error: '本地存储暂未就绪。' }, 503);
    }

    const wallet = await ensureLocalWallet(env.DB);

    if (route.startsWith('/api/sets/')) {
      return await handleSetsApi(request, env, { wallet });
    }
    if (route.startsWith('/api/photo-v2/')) {
      return await handlePhotoV2(request, env, { wallet, fetchImpl });
    }

    const coverPath = route.match(/^\/api\/jobs\/([A-Za-z0-9-]{1,100})\/cover$/);
    if (coverPath && request.method === 'GET') {
      const job = await getJob(env.DB, wallet.tokenHash, coverPath[1]);
      const result = await savedResult(env, job);
      const index = url.searchParams.get('index') ?? '0';
      if (!/^[0-2]$/.test(index)) return json({ error: '照片序号无效。' }, 400);
      const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(
        result?.items?.[Number(index)]?.image || ''
      );
      if (!match || match[2].length > 14 * 1024 * 1024) {
        return json({ error: '这条记录暂无可展示的照片。' }, 404);
      }
      return new Response(Buffer.from(match[2], 'base64'), {
        headers: {
          'Content-Type': match[1],
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    if ((route.startsWith('/api/jobs/') || route.startsWith('/api/requests/')) && request.method === 'GET') {
      const rawJob = route.startsWith('/api/requests/')
        ? await env.DB.prepare('SELECT * FROM jobs WHERE token_hash = ? AND request_id = ?')
            .bind(wallet.tokenHash, route.slice('/api/requests/'.length))
            .first()
        : await getJob(env.DB, wallet.tokenHash, route.slice('/api/jobs/'.length));
      const job = await expireInterruptedJob(env, rawJob);
      if (!job) return json({ error: '未找到该任务。' }, 404);
      const progress = await env.DB.prepare(
        'SELECT phase, completed, total, updated_at AS updatedAt FROM job_progress WHERE job_id = ?'
      )
        .bind(job.id)
        .first();
      const progressOnly = url.searchParams.get('progress') === '1';
      return json({
        jobId: job.id,
        status: job.status,
        createdAt: job.created_at,
        progress,
        result: progressOnly ? null : await savedResult(env, job),
        error: job.error,
        refunded: false,
        credits: await getCredits(env.DB, wallet.tokenHash),
      });
    }

    return json({ error: '未找到该接口。' }, 404);
  } catch (error) {
    return json(
      {
        error: error.status ? error.message : '服务暂时不可用，请稍后重试。',
        ...(error.status && /^[a-z_]{1,80}$/.test(error.code || '') ? { code: error.code } : {}),
      },
      error.status || 503
    );
  }
}
