import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SET_TEMPLATE_ASSETS } from './sets-catalog.mjs';
import { checkPoses, matchPose } from './photo-pose.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = 18769;
const ORIGIN = `http://127.0.0.1:${PORT}`;

async function waitForServer(url, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('Server failed to start in time');
}

test('初见本地开源免费版全链路隔离验收', async t => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'chujian-local-test-'));
  const dataDir = path.join(tmpRoot, 'data');
  const envFile = path.join(tmpRoot, '.env');
  let stderr = '';
  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      CHUJIAN_DATA_DIR: dataDir,
      CHUJIAN_ENV_FILE: envFile,
      CHUJIAN_ENABLE_LIVE: '',
      CHUJIAN_IMAGE_PROVIDER: '',
      DASHSCOPE_API_KEY: '',
      ARK_API_KEY: '',
      OPENAI_API_KEY: '',
      CHUJIAN_PYTHON: 'nonexistent_python_binary_for_test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', chunk => { stderr += chunk.toString(); });

  t.after(async () => {
    child.kill();
    await new Promise(r => setTimeout(r, 300));
    await rm(tmpRoot, { recursive: true, force: true });
  });

  await waitForServer(`${ORIGIN}/api/status`);

  await t.test('1. 首页免登录直入工作台且零商业化入口残留', async () => {
    const res = await fetch(`${ORIGIN}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /初见 · 本地开源版/);
    assert.match(html, /data-action="open-config"/);
    assert.match(html, /id="localKeyBanner"/);
    assert.doesNotMatch(html, /shop\.js|customer-account\.js|support-contact\.js|video-studio\.js|购买次数|兑换码|\/account\/orders/);

    // 确认已彻底移除商业化与后台页面/接口
    for (const removed of ['/login', '/admin', '/orders', '/account/orders', '/api/redeem', '/api/products', '/api/orders', '/api/support']) {
      const r = await fetch(`${ORIGIN}${removed}`);
      assert.equal(r.status, 404, `期望 ${removed} 返回 404，实际 ${r.status}`);
    }
  });

  await t.test('2. 首发 6 套男女实拍模板与 15 张底图完整加载', async () => {
    const res = await fetch(`${ORIGIN}/api/sets/templates`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.templates.length, 6);
    const ids = new Set(data.templates.map(x => x.id));
    for (const expected of ['male-corner-coffee', 'male-window-study', 'male-tennis-practice', 'female-shopfront', 'female-ferris-dinner', 'female-badminton']) {
      assert.ok(ids.has(expected), `缺少模板 ${expected}`);
    }
    const assets = Object.values(SET_TEMPLATE_ASSETS);
    assert.equal(assets.length, 15);
    for (const asset of assets) {
      const imgRes = await fetch(`${ORIGIN}${asset.publicUrl}`);
      assert.equal(imgRes.status, 200, `底图加载失败: ${asset.publicUrl}`);
      const buf = await imgRes.arrayBuffer();
      assert.ok(buf.byteLength > 1000, `底图过小: ${asset.publicUrl}`);
    }
  });

  await t.test('3. 未配置 Key 时有清晰中文引导，且免登录零余额限制', async () => {
    const statusRes = await fetch(`${ORIGIN}/api/status`);
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json();
    assert.equal(status.localMode, true);
    assert.equal(status.authenticated, true);
    assert.equal(status.credits, 999999);
    assert.equal(status.live, false);
    assert.equal(status.provider, 'dashscope');
    assert.match(status.message, /设置 API Key|1_填写API密钥\.bat/);

    // 免登录创建单图方案
    const projRes = await fetch(`${ORIGIN}/api/photo-v2/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({ name: '本地测试方案', goal: '自然光线' }),
    });
    assert.equal(projRes.status, 201);
    const projData = await projRes.json();
    assert.equal(projData.credits, 999999);
    assert.ok(projData.project?.id);
  });

  await t.test('4. 三家引擎配置热切换与密钥脱敏', async () => {
    for (const [provider, fakeKey, expectedModel] of [
      ['dashscope', 'sk-dashscope-test-1234567890', 'qwen-image-2.1-pro'],
      ['seedream', 'ark-seedream-test-abcdef1234', 'doubao-seedream-5-5'],
      ['openai', 'sk-openai-test-9876543210', 'gpt-image-2.6-sunburst'],
    ]) {
      const saveRes = await fetch(`${ORIGIN}/api/local-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({ provider, apiKey: fakeKey }),
      });
      assert.equal(saveRes.status, 200);
      const saved = await saveRes.json();
      assert.equal(saved.provider, provider);
      assert.equal(saved.live, true);
      assert.equal(saved.providers[provider].configured, true);
      assert.ok(!JSON.stringify(saved).includes(fakeKey), '响应中不得泄漏明文 API Key');

      const st = await (await fetch(`${ORIGIN}/api/status`)).json();
      assert.equal(st.live, true);
      assert.equal(st.provider, provider);
      assert.equal(st.imageModel, expectedModel);
    }
  });

  await t.test('5. 无 Python/OpenCV 时姿态预检优雅回退不报错', async () => {
    const poseRes = await checkPoses(async () => {
      throw new Error('python not found');
    });
    assert.deepEqual(poseRes, { unavailable: true });

    const dummyRefs = ['data:image/png;base64,iVBORw0KGgo='];
    const matched = await matchPose(
      { CHUJIAN_PYTHON: 'nonexistent_python_binary_for_test' },
      dummyRefs,
      'data:image/png;base64,iVBORw0KGgo='
    );
    assert.deepEqual(matched.references, dummyRefs);
  });

  await t.test('6. 目录隐私与脱敏核查（零 .env / 零旧库 / 零商业化文件）', async () => {
    const entries = await readdir(ROOT);
    for (const forbidden of ['.env', '.runtime', 'admin.html', 'admin.js', 'alipay-adapter.mjs', 'commerce.mjs', 'customer-auth.mjs', 'shop.js', 'login.html', 'orders.html', 'video-api.mjs']) {
      assert.ok(!entries.includes(forbidden), `目录内不应存在 ${forbidden}`);
    }
    assert.equal(stderr.trim(), '', `服务 stderr 应为空，实际: ${stderr}`);
  });
});
