import { readFileSync } from 'node:fs';
import { rename, writeFile, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export const NOT_CONFIGURED_MESSAGE =
  '尚未配置生图 API Key，请点击页面右上角「设置 API Key」，或双击文件夹里的 1_填写API密钥.bat 完成配置。';

export const IMAGE_PROVIDERS = Object.freeze({
  dashscope: Object.freeze({
    id: 'dashscope',
    aliases: Object.freeze(['dashscope', 'bailian', 'qwen']),
    label: '阿里云百炼千问（推荐 · 国内直连）',
    keyEnv: 'DASHSCOPE_API_KEY',
    modelEnv: 'CHUJIAN_DASHSCOPE_IMAGE_MODEL',
    baseUrlEnv: 'DASHSCOPE_BASE_URL',
    defaultModel: 'qwen-image-2.1-pro',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com',
  }),
  seedream: Object.freeze({
    id: 'seedream',
    aliases: Object.freeze(['seedream', 'ark']),
    label: '火山方舟 Seedream 5.5（国内直连）',
    keyEnv: 'ARK_API_KEY',
    modelEnv: 'CHUJIAN_SEEDREAM_MODEL',
    baseUrlEnv: 'ARK_BASE_URL',
    defaultModel: 'doubao-seedream-5-5',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
  }),
  openai: Object.freeze({
    id: 'openai',
    aliases: Object.freeze(['openai']),
    label: 'OpenAI 图片编辑（海外通道）',
    keyEnv: 'OPENAI_API_KEY',
    modelEnv: 'CHUJIAN_IMAGE_MODEL',
    baseUrlEnv: 'OPENAI_BASE_URL',
    defaultModel: 'gpt-image-2.6-sunburst',
    defaultBaseUrl: 'https://api.openai.com/v1',
  }),
});

const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,120}$/;

function fail(message, status = 400, code = 'invalid_local_config') {
  return Object.assign(new Error(message), { status, code });
}

export function normalizeImageProvider(raw, { strict = false } = {}) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return 'dashscope';
  if (value === 'dashscope' || value === 'bailian' || value === 'qwen') return 'dashscope';
  if (value === 'seedream' || value === 'ark') return 'seedream';
  if (value === 'openai') return 'openai';
  if (strict) {
    throw fail('不支持的生图引擎，请选择阿里云百炼千问、火山方舟 Seedream 或 OpenAI。', 400, 'invalid_provider');
  }
  return 'dashscope';
}

export function maskApiKey(rawKey) {
  const key = String(rawKey ?? '').trim();
  if (!key) return '';
  if (key.length <= 8) return '****';
  const prefix = key.startsWith('sk-') ? key.slice(0, 3) : key.slice(0, 4);
  const suffix = key.slice(-4);
  return `${prefix}****${suffix}`;
}

function parseEnvContent(content) {
  const parsed = {};
  const lines = String(content || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const line = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') {
        value = value
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\');
      }
    } else {
      const commentIdx = value.indexOf(' #');
      if (commentIdx >= 0) value = value.slice(0, commentIdx).trim();
    }
    parsed[key] = value;
  }
  return parsed;
}

/**
 * 读取同目录 .env 文件并将未在 target 中显式设置的键值载入 target（默认 process.env）。
 */
export function loadEnvFile(envFilePath, target = process.env) {
  if (!envFilePath) return {};
  let content;
  try {
    content = readFileSync(envFilePath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return {};
    throw error;
  }
  const parsed = parseEnvContent(content);
  if (target && typeof target === 'object') {
    for (const [key, value] of Object.entries(parsed)) {
      if (target[key] === undefined || target[key] === '') {
        target[key] = value;
      }
    }
  }
  return parsed;
}

export function resolveImageProviderState(env = {}) {
  const provider = normalizeImageProvider(env?.CHUJIAN_IMAGE_PROVIDER);
  const spec = IMAGE_PROVIDERS[provider];
  const rawKey = String(env?.[spec.keyEnv] ?? '').trim();
  const configured = Boolean(rawKey);
  const enableLive = String(env?.CHUJIAN_ENABLE_LIVE ?? '').trim().toLowerCase() !== 'false';
  const live = Boolean(configured && enableLive);
  const imageModel = String(env?.[spec.modelEnv] ?? '').trim() || spec.defaultModel;
  const baseUrl = String(env?.[spec.baseUrlEnv] ?? '').trim() || spec.defaultBaseUrl;
  return {
    provider,
    providerLabel: spec.label,
    imageModel,
    baseUrl,
    configured,
    enableLive,
    live,
  };
}

export function getPublicLocalConfig(env = {}, { dataDir } = {}) {
  const state = resolveImageProviderState(env);
  const providers = {};
  for (const [id, spec] of Object.entries(IMAGE_PROVIDERS)) {
    const rawKey = String(env?.[spec.keyEnv] ?? '').trim();
    const model = String(env?.[spec.modelEnv] ?? '').trim() || spec.defaultModel;
    const baseUrl = String(env?.[spec.baseUrlEnv] ?? '').trim() || spec.defaultBaseUrl;
    providers[id] = {
      id: spec.id,
      label: spec.label,
      keyEnv: spec.keyEnv,
      modelEnv: spec.modelEnv,
      baseUrlEnv: spec.baseUrlEnv,
      model,
      defaultModel: spec.defaultModel,
      baseUrl,
      defaultBaseUrl: spec.defaultBaseUrl,
      configured: Boolean(rawKey),
      maskedKey: maskApiKey(rawKey),
    };
  }
  return {
    provider: state.provider,
    enableLive: state.enableLive,
    live: state.live,
    configured: state.configured,
    providerLabel: state.providerLabel,
    imageModel: state.imageModel,
    providers,
    dataDir: dataDir || env?.DATA_DIR || '',
  };
}

function formatEnvValue(value) {
  const str = String(value ?? '');
  if (!str) return '';
  if (/[\s#"']/.test(str)) {
    return `"${str.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return str;
}

function validateBaseUrl(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw fail('接口地址（Base URL）格式无效，请输入完整的 https:// 或 http:// 地址。', 400, 'invalid_base_url');
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) {
    throw fail('接口地址仅支持 http 或 https 协议。', 400, 'invalid_base_url');
  }
  return value.replace(/\/+$/, '');
}

function validateApiKey(raw) {
  const value = String(raw ?? '').trim();
  if (value.length > 512 || /[\r\n\0]/.test(value)) {
    throw fail('API Key 格式无效，请检查是否包含多余换行。', 400, 'invalid_api_key');
  }
  return value;
}

function validateModel(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  if (!MODEL_ID_RE.test(value)) {
    throw fail('模型名称格式无效，请检查后重试。', 400, 'invalid_model');
  }
  return value;
}

export async function saveLocalConfig(env, envFilePath, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw fail('配置内容无效。', 400, 'invalid_local_config');
  }
  const targetProvider = payload.provider !== undefined
    ? normalizeImageProvider(payload.provider, { strict: true })
    : normalizeImageProvider(env?.CHUJIAN_IMAGE_PROVIDER);
  const spec = IMAGE_PROVIDERS[targetProvider];

  const updates = {};

  if (payload.clearKey === true) {
    updates[spec.keyEnv] = '';
  } else if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
    updates[spec.keyEnv] = validateApiKey(payload.apiKey);
  }

  if (payload.model !== undefined) {
    if (typeof payload.model !== 'string') {
      throw fail('模型名称无效。', 400, 'invalid_model');
    }
    const cleanModel = validateModel(payload.model);
    updates[spec.modelEnv] = cleanModel || spec.defaultModel;
  }

  if (payload.baseUrl !== undefined) {
    if (typeof payload.baseUrl !== 'string') {
      throw fail('接口地址无效。', 400, 'invalid_base_url');
    }
    const cleanUrl = validateBaseUrl(payload.baseUrl);
    updates[spec.baseUrlEnv] = cleanUrl || spec.defaultBaseUrl;
  }

  updates.CHUJIAN_IMAGE_PROVIDER = targetProvider;
  const effectiveKey = Object.hasOwn(updates, spec.keyEnv)
    ? updates[spec.keyEnv]
    : String(env?.[spec.keyEnv] ?? '').trim();

  if (payload.enableLive === false) {
    updates.CHUJIAN_ENABLE_LIVE = 'false';
  } else if (payload.enableLive === true || effectiveKey) {
    updates.CHUJIAN_ENABLE_LIVE = 'true';
  } else {
    updates.CHUJIAN_ENABLE_LIVE = 'false';
  }

  // 读取已有 .env，保留未修改项
  let existing = {};
  if (envFilePath) {
    try {
      existing = parseEnvContent(await readFile(envFilePath, 'utf8'));
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
  }

  const merged = { ...existing };
  for (const [key, value] of Object.entries(updates)) {
    if (value === '') {
      delete merged[key];
    } else {
      merged[key] = value;
    }
  }

  if (envFilePath) {
    const orderedKeys = [
      'CHUJIAN_IMAGE_PROVIDER',
      'CHUJIAN_ENABLE_LIVE',
      'DASHSCOPE_API_KEY',
      'CHUJIAN_DASHSCOPE_IMAGE_MODEL',
      'DASHSCOPE_BASE_URL',
      'ARK_API_KEY',
      'CHUJIAN_SEEDREAM_MODEL',
      'ARK_BASE_URL',
      'OPENAI_API_KEY',
      'CHUJIAN_IMAGE_MODEL',
      'OPENAI_BASE_URL',
    ];
    const seen = new Set();
    const lines = [
      '# 初见本地开源版配置文件（由页面设置或 1_填写API密钥.bat 自动维护）',
    ];
    for (const key of orderedKeys) {
      seen.add(key);
      if (Object.hasOwn(merged, key) && merged[key] !== '') {
        lines.push(`${key}=${formatEnvValue(merged[key])}`);
      }
    }
    for (const [key, value] of Object.entries(merged)) {
      if (!seen.has(key) && value !== '') {
        lines.push(`${key}=${formatEnvValue(value)}`);
      }
    }
    lines.push('');
    const dir = path.dirname(envFilePath);
    const tmpPath = path.join(dir, `.env.tmp.${randomUUID()}`);
    await writeFile(tmpPath, lines.join('\n'), { encoding: 'utf8', mode: 0o600 });
    await rename(tmpPath, envFilePath);
  }

  // 热更新运行中的 env 对象
  for (const [key, value] of Object.entries(updates)) {
    if (value === '') {
      delete env[key];
    } else {
      env[key] = value;
    }
  }

  return getPublicLocalConfig(env, { dataDir: env?.DATA_DIR });
}
