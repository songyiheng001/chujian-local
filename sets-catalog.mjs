import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FEATURED_SETS } from './sets-model.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// 首发 6 套 15 张本地内置模板素材（全部为 .webp）
const featuredAssets = FEATURED_SETS.flatMap(t =>
  t.labels.map((_, i) => {
    const id = t.id + '-' + (i + 1);
    const relativePath = 'assets/sets-showcase/' + id + '.webp';
    return [
      id,
      Object.freeze({
        id,
        relativePath,
        publicUrl: '/' + relativePath,
        mime: 'image/webp',
        source: 'xhs-photo-20261213',
      }),
    ];
  })
);

export const SET_TEMPLATE_ASSETS = Object.freeze(Object.fromEntries(featuredAssets));

export const SET_FACE_CHECKS = Object.freeze(
  Object.fromEntries(featuredAssets.map(([id]) => [id, 'edit']))
);

function slot(id, assetId, label) {
  const check = SET_FACE_CHECKS[assetId];
  if (!['edit', 'no-face'].includes(check)) {
    throw new Error('模板素材尚未完成人脸检测与复核。');
  }
  return { id, assetId, label, role: check === 'edit' ? 'edit' : 'keep' };
}

export const DEFAULT_SET_TEMPLATES = Object.freeze(
  FEATURED_SETS.map(({ id, name, description, labels }) =>
    Object.freeze({
      id,
      name,
      description,
      published: true,
      version: 1,
      shots: labels.map((label, i) => {
        const key = id + '-' + (i + 1);
        return slot(key, key, label);
      }),
    })
  )
);

export const MAX_SET_SHOTS = 9;

export function quoteSetTemplate(template) {
  const total = template.shots.length;
  const editCount = template.shots.filter(item => item.role === 'edit').length;
  return { total, edit: editCount, keep: total - editCount, cost: editCount };
}

export function validateSetTemplate(input) {
  if (!input || typeof input !== 'object') throw new Error('模板内容无效。');
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 36) {
    throw new Error('模板名称需要填写，最多 36 个字。');
  }
  if (!Array.isArray(input.shots) || !input.shots.length) {
    throw new Error('请先选择模板照片。');
  }
  if (input.shots.length > MAX_SET_SHOTS) {
    throw new Error(`每套最多 ${MAX_SET_SHOTS} 张，包含主照和配图，请移除多余照片。`);
  }
  const slotIds = new Set();
  const assetIds = new Set();
  const shots = [];
  for (const shot of input.shots) {
    if (!shot || typeof shot.id !== 'string' || !/^[a-z][a-z0-9-]{0,35}$/.test(shot.id) || slotIds.has(shot.id)) {
      throw new Error('照片槽位编号无效或重复。');
    }
    if (typeof shot.assetId !== 'string' || !Object.hasOwn(SET_TEMPLATE_ASSETS, shot.assetId) || assetIds.has(shot.assetId)) {
      throw new Error('请选择不同的已登记模板素材，不能重复图片凑数。');
    }
    if (typeof shot.label !== 'string' || !shot.label.trim() || shot.label.trim().length > 24) {
      throw new Error('请为每张照片设置有效名称与用途。');
    }
    slotIds.add(shot.id);
    assetIds.add(shot.assetId);
    const checked = slot(shot.id, shot.assetId, shot.label.trim());
    if (shot.role !== undefined && shot.role !== checked.role) {
      throw new Error('照片用途与底图人脸检测结果不符，请重新选择。');
    }
    shots.push(checked);
  }
  if (!shots.some(shot => shot.role === 'edit')) {
    throw new Error('套图模板至少需要一张人物编辑照。');
  }
  return {
    name: input.name.trim(),
    description: String(input.description ?? '').trim().slice(0, 120),
    published: input.published === true,
    shots,
  };
}

export function resolveTemplateAssetPath(assetId, rootDir = ROOT) {
  if (typeof assetId !== 'string' || !Object.hasOwn(SET_TEMPLATE_ASSETS, assetId)) {
    throw Object.assign(new Error('模板素材不存在。'), { status: 404, code: 'template_asset_not_found' });
  }
  return path.join(rootDir, SET_TEMPLATE_ASSETS[assetId].relativePath);
}

export async function readTemplateAssetDataUrl(assetId, rootDir = ROOT) {
  const asset = SET_TEMPLATE_ASSETS[assetId];
  const filePath = resolveTemplateAssetPath(assetId, rootDir);
  const bytes = await readFile(filePath);
  return `data:${asset.mime};base64,${bytes.toString('base64')}`;
}

export function openTemplateAssetStream(assetId, rootDir = ROOT) {
  const filePath = resolveTemplateAssetPath(assetId, rootDir);
  return createReadStream(filePath, { highWaterMark: 64 * 1024 });
}
