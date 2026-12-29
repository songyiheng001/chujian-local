import { Readable } from 'node:stream';
import { inspectImageDataUrl } from './image-validation.mjs';
import { checkPoses, measurePoses, poseFit } from './photo-pose.mjs';
import { readTemplateAssetDataUrl } from './sets-catalog.mjs';
import { visibleSetTemplates } from './sets-model.mjs';
import { getCredits } from './access.mjs';
import { createStreamingZipWebStream } from './stream-zip.mjs';
import { resolveImageProviderState } from './local-config.mjs';
import {
  listSetTemplates,
  listUserSetJobs,
  removeSetMedia,
  getSetJobView,
  createSetJob,
  updateSetSelection,
  openSetSlotContent,
} from './sets-service.mjs';

const MAX_JSON_BODY = 24 * 1024 * 1024;
const fail = (message, status = 400, code = 'invalid_set_request') =>
  Object.assign(new Error(message), { status, code });

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });

// 只缓存内置底图角度。本人照和检查结果只存在于本次请求内。
const templatePoses = new Map();
async function readAngles(shots) {
  const missing = [...new Set(shots.map(s => s.assetId))].filter(id => !templatePoses.has(id));
  for (let i = 0; i < missing.length; i += 6) {
    const ids = missing.slice(i, i + 6);
    const images = await Promise.all(ids.map(id => readTemplateAssetDataUrl(id)));
    const poses = await measurePoses(images);
    ids.forEach((id, j) => templatePoses.set(id, poses[j]));
  }
  return shots.map(s => templatePoses.get(s.assetId));
}

const portraits = template => template.shots.filter(s => s.role === 'edit');

export function rankPoseTemplates(candidates, sources, currentScore) {
  return candidates
    .flatMap(({ template, poses }) => {
      const fits = poses.map(p => poseFit(p, sources));
      if (!fits.length || fits.some(f => !f || f.advice)) return [];
      const score = (fits[0].score + Math.max(...fits.map(f => f.score))) / 2;
      return score + 0.35 < currentScore ? [{ id: template.id, version: template.version, score }] : [];
    })
    .sort((a, b) => a.score - b.score)
    .slice(0, 2)
    .map(({ id, version }) => ({ id, version }));
}

async function checkSetAngles(env, input) {
  const refs = input.references;
  if (!Array.isArray(refs) || !refs.length || refs.length > 3) throw fail('请提供 1–3 张本人照。');
  try {
    for (const image of refs) inspectImageDataUrl(image, { reference: true });
  } catch {
    throw fail('请使用清晰的本人照片。');
  }
  const templates = await listSetTemplates(env.DB);
  const template = templates.find(t => t.id === input.templateId);
  if (!template || template.version !== input.templateVersion) {
    throw fail('模板已更新，请刷新重选。', 409, 'quote_changed');
  }
  return checkPoses(async () => {
    const sources = await measurePoses(refs);
    const shots = portraits(template);
    const fits = (await readAngles(shots)).map(p => poseFit(p, sources));
    const index = fits.findIndex(f => f?.advice);
    if (index < 0) return {};
    const fit = fits[index];
    const warning = { advice: fit.advice, referenceIndex: fit.index, shotId: shots[index].id, recommendations: [] };
    const candidates = templates
      .filter(
        t =>
          t.id !== template.id &&
          t.quote.cost <= template.quote.cost &&
          /^male-/.test(t.id) === /^male-/.test(template.id) &&
          Array.isArray(input.alternatives) &&
          input.alternatives.includes(t.id)
      )
      .slice(0, 12);
    try {
      const first = await readAngles(candidates.map(t => portraits(t)[0]));
      const plausible = candidates.filter((_, i) => poseFit(first[i], sources)?.advice === '');
      await readAngles(plausible.flatMap(portraits));
      warning.recommendations = rankPoseTemplates(
        plausible.map(t => ({
          template: t,
          poses: portraits(t).map(s => templatePoses.get(s.assetId)),
        })),
        sources,
        fit.score
      );
    } catch {
      /* 推荐读取失败不丢失当前镜头的补拍提示。 */
    }
    return warning;
  });
}

async function readJsonBody(request, limit = MAX_JSON_BODY) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) {
    throw fail('请求格式无效。', 415, 'unsupported_media_type');
  }
  const reader = request.body?.getReader();
  if (!reader) throw fail('请求内容为空。', 400, 'empty_body');
  let size = 0;
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw fail('上传内容过大，请缩小图片后再试。', 413, 'payload_too_large');
    }
    chunks.push(value);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    throw fail('请求内容无效。', 400, 'invalid_json');
  }
}

function sanitizeZipFilename(label, index, ext) {
  const safe =
    String(label || 'photo')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .trim()
      .slice(0, 40) || 'photo';
  return `${String(index + 1).padStart(2, '0')}_${safe}.${ext}`;
}

/**
 * 本地开源版套图 API 路由：/api/sets/...
 */
export async function handleSetsApi(request, env, { wallet, rootDir } = {}) {
  try {
    const url = new URL(request.url);
    const subPath = url.pathname.replace(/^\/api\/sets/, '');
    if (!['GET', 'POST', 'PATCH'].includes(request.method)) {
      return json({ error: '请求方式无效。' }, 405);
    }
    if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
      return json({ error: '请从本站提交请求。' }, 403);
    }

    if (subPath === '/journey' && request.method === 'POST') {
      return json({ recorded: true });
    }

    if (subPath === '/templates' && request.method === 'GET') {
      const templates = visibleSetTemplates(await listSetTemplates(env.DB));
      const state = resolveImageProviderState(env);
      return json({
        templates,
        live: state.live,
        provider: state.provider,
        providerLabel: state.providerLabel,
        configured: state.configured,
      });
    }

    if (subPath === '/pose-check' && request.method === 'POST') {
      return json(await checkSetAngles(env, await readJsonBody(request)));
    }

    const removal = subPath.match(/^\/jobs\/([a-f0-9-]{36})\/remove$/);
    if (removal && request.method === 'POST') {
      const { confirmed } = await readJsonBody(request, 1024);
      return json(await removeSetMedia(env, wallet.tokenHash, 'jobs', removal[1], confirmed));
    }

    if (subPath === '/jobs') {
      if (request.method === 'GET') {
        const jobs = await listUserSetJobs(env.DB, wallet.tokenHash);
        const credits = await getCredits(env.DB, wallet.tokenHash);
        return json({ jobs, credits });
      }
      if (request.method === 'POST') {
        const input = await readJsonBody(request);
        const created = await createSetJob(env, wallet.tokenHash, input);
        if (!created.reused && env.SET_QUEUE?.kick) {
          env.SET_QUEUE.kick();
        }
        return json(created, created.reused ? 200 : 201);
      }
    }

    const match = subPath.match(
      /^\/jobs\/([a-f0-9-]{36})(?:\/(selection|download)|\/slots\/([a-z][a-z0-9-]{0,35})\/image)?$/
    );
    if (match) {
      const [, jobId, action, slotId] = match;

      if (!action && !slotId && request.method === 'GET') {
        const job = await getSetJobView(env.DB, wallet.tokenHash, jobId);
        const credits = await getCredits(env.DB, wallet.tokenHash);
        return json({ job, credits });
      }

      if (action === 'selection' && request.method === 'PATCH') {
        const input = await readJsonBody(request, 64 * 1024);
        const job = await updateSetSelection(env.DB, wallet.tokenHash, jobId, input);
        const credits = await getCredits(env.DB, wallet.tokenHash);
        return json({ job, credits });
      }

      if (slotId && request.method === 'GET') {
        const content = await openSetSlotContent(env, wallet.tokenHash, jobId, slotId, { rootDir });
        const nodeStream = await content.openStream();
        if (!nodeStream) return json({ error: '照片文件暂无法读取。' }, 503);
        return new Response(Readable.toWeb(nodeStream), {
          status: 200,
          headers: {
            'Content-Type': content.mime,
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      if (action === 'download' && request.method === 'GET') {
        const job = await getSetJobView(env.DB, wallet.tokenHash, jobId);
        const selectedSlots = job.slots.filter(slot => slot.selected && slot.state === 'ready');
        if (selectedSlots.length === 0) {
          return json({ error: '请先选择至少一张已完成的照片再下载。', code: 'no_selected_slots' }, 400);
        }

        const preparedEntries = [];
        for (let index = 0; index < selectedSlots.length; index++) {
          const slot = selectedSlots[index];
          const content = await openSetSlotContent(env, wallet.tokenHash, jobId, slot.id, { rootDir });
          preparedEntries.push({
            name: sanitizeZipFilename(content.label, index, content.ext),
            openStream: content.openStream,
          });
        }

        const zipStream = createStreamingZipWebStream(preparedEntries);
        const zipTitle = `${job.template?.name || 'chujian-set'}.zip`;
        return new Response(zipStream, {
          status: 200,
          headers: {
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="chujian-set.zip"; filename*=UTF-8''${encodeURIComponent(zipTitle)}`,
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
    }

    return json({ error: '未找到套图接口。' }, 404);
  } catch (error) {
    return json(
      {
        error: error.status ? error.message : '套图服务暂时不可用，请稍后重试。',
        ...(error.status && /^[a-z_]{1,80}$/.test(error.code || '') ? { code: error.code } : {}),
        ...(error.jobId ? { jobId: error.jobId } : {}),
      },
      error.status || 503
    );
  }
}
