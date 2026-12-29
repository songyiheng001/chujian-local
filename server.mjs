import http from 'node:http';
import { readFile, mkdir, readdir } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import path from 'node:path';
import { handleApi } from './application.mjs';
import { createSqliteStore } from './sqlite-store.mjs';
import { fileBucket } from './local-bucket.mjs';
import { createNativeFetch } from './native-fetch.mjs';
import { applyMigrations } from './native-migrations.mjs';
import { createDiskBinaryStorage } from './binary-storage.mjs';
import { SET_TEMPLATE_ASSETS } from './sets-catalog.mjs';
import { createSetQueueWorker } from './sets-service.mjs';
import { loadEnvFile, resolveImageProviderState } from './local-config.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const envFilePath = process.env.CHUJIAN_ENV_FILE
  ? path.resolve(process.env.CHUJIAN_ENV_FILE)
  : path.join(root, '.env');
loadEnvFile(envFilePath, process.env);

const port = Number(process.env.PORT || 8766);
const host = process.env.HOST || '127.0.0.1';
const publicOrigin = new URL(process.env.PUBLIC_ORIGIN || `http://127.0.0.1:${port}`).origin;
const dataRoot = process.env.CHUJIAN_DATA_DIR
  ? path.resolve(process.env.CHUJIAN_DATA_DIR)
  : path.join(root, 'data');

await mkdir(dataRoot, { recursive: true });
const DB = createSqliteStore(path.join(dataRoot, 'chujian.sqlite'));
const migrationFiles = (await readdir(path.join(root, 'migrations')))
  .filter(name => /^\d+_[A-Za-z0-9_]+\.sql$/.test(name))
  .sort();
applyMigrations(
  DB,
  await Promise.all(
    migrationFiles.map(async name => ({
      name,
      sql: await readFile(path.join(root, 'migrations', name), 'utf8'),
    }))
  )
);

const env = {
  ...process.env,
  ENV_FILE: envFilePath,
  DATA_DIR: dataRoot,
  DB,
  BUCKET: fileBucket(path.join(dataRoot, 'storage')),
  BINARY_STORAGE: createDiskBinaryStorage(path.join(dataRoot, 'binary-storage')),
};

function safeOrigin(urlString, fallback) {
  try {
    return new URL(urlString || fallback).origin;
  } catch {
    return new URL(fallback).origin;
  }
}

const upstreamFetch = process.platform === 'linux'
  ? createNativeFetch({
      allowTarget: target => {
        if (!['https:', 'http:'].includes(target.protocol)) return false;
        const openaiOrigin = safeOrigin(env.OPENAI_BASE_URL, 'https://api.openai.com/v1');
        const arkOrigin = safeOrigin(env.ARK_BASE_URL, 'https://ark.cn-beijing.volces.com/api/v3');
        const dashscopeOrigin = safeOrigin(env.DASHSCOPE_BASE_URL, 'https://dashscope.aliyuncs.com');
        return (
          target.origin === openaiOrigin ||
          target.origin === arkOrigin ||
          target.origin === dashscopeOrigin ||
          /(^|\.)aliyuncs\.com$/.test(target.hostname)
        );
      },
    })
  : fetch;

env.SET_QUEUE = createSetQueueWorker(env, { fetchImpl: upstreamFetch, rootDir: root });
await env.SET_QUEUE.start();

const staticFiles = new Set([
  '/photo-v2.html',
  '/photo-v2.js',
  '/photo-v2.css',
  '/photo-v2-i18n.js',
  '/photo-viewer.js',
  '/photo-viewer.css',
  '/photo-region.js',
  '/sets-embed.css',
  '/sets-studio.js',
  '/sets-model.mjs',
  '/sets-ui.mjs',
  '/sets-materials.mjs',
  '/zip.mjs',
  '/assets/studio-heading.ttf',
  '/assets/studio-heading-OFL.txt',
]);
for (const asset of Object.values(SET_TEMPLATE_ASSETS)) {
  staticFiles.add(asset.publicUrl);
}

const studioRoutes = new Set([
  '/',
  '/studio',
  '/studio/',
  '/studio/v2',
  '/studio/v2/',
  '/studio.html',
  '/photo-v2.html',
  '/sets',
  '/sets/',
  '/sets.html',
  '/works',
  '/works/',
  '/works.html',
]);

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

const server = http.createServer(async (req, res) => {
  try {
    const incoming = new URL(req.url, 'http://localhost');
    const url = new URL(publicOrigin);
    url.pathname = incoming.pathname;
    url.search = incoming.search;

    if (url.pathname.startsWith('/api/')) {
      const request = new Request(url, {
        method: req.method,
        headers: req.headers,
        ...(!['GET', 'HEAD'].includes(req.method) ? { body: Readable.toWeb(req), duplex: 'half' } : {}),
      });
      const forwarded = (req.headers['x-forwarded-for'] || '').split(',').map(v => v.trim()).at(-1);
      const clientId =
        ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && net.isIP(forwarded || '')
          ? forwarded
          : req.socket.remoteAddress || 'local';
      const response = await handleApi(request, env, { fetchImpl: upstreamFetch, clientId });
      const headers = Object.fromEntries(response.headers);
      const cookies = response.headers.getSetCookie();
      if (cookies.length) headers['set-cookie'] = cookies;
      res.writeHead(response.status, headers);
      if (response.body && req.method !== 'HEAD') {
        await pipeline(Readable.fromWeb(response.body), res).catch(() => {
          if (!res.destroyed) res.destroy();
        });
      } else {
        res.end();
      }
      return;
    }

    const name = studioRoutes.has(url.pathname) ? '/photo-v2.html' : decodeURIComponent(url.pathname);
    if (!['GET', 'HEAD'].includes(req.method) || !staticFiles.has(name)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const content = await readFile(path.join(root, name));
    res.writeHead(200, {
      'Content-Type': types[path.extname(name)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : content);
  } catch {
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '服务暂时不可用。' }));
  }
});

server.requestTimeout = 900000;
const providerState = resolveImageProviderState(env);
server.listen(port, host, () => {
  console.log(`初见 AI 本地开源版已启动：${publicOrigin}/`);
  console.log(
    `当前生图引擎：${providerState.providerLabel}（${providerState.provider} / ${providerState.imageModel}）· ${
      providerState.live ? '已就绪' : '待配置 API Key（可在页面右上角或 1_填写API密钥.bat 中设置）'
    }`
  );
  console.log(`数据目录：${dataRoot}`);
});
