import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, cp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

function freePort() {
  return new Promise((done, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

async function withDevServer(env, run, scriptRoot = root) {
  const port = await freePort();
  const childEnv = { ...process.env, ...env };
  for (const [name, value] of Object.entries(env)) if (value === undefined) delete childEnv[name];
  const child = spawn(process.execPath, [resolve(scriptRoot, 'dev/local.mjs'), String(port)], {
    env: childEnv,
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      try {
        const health = await fetch(`${base}/functions/v1/app/api/health`);
        if (health.ok) break;
      } catch { /* 尚未监听 */ }
      await new Promise(done => setTimeout(done, 100));
    }
    await run(base);
  } finally {
    child.kill();
    await new Promise(done => child.once('exit', done));
  }
}

const adminCheck = (base, token) => fetch(`${base}/functions/v1/app/admin/check`, {
  method: 'POST',
  headers: token ? { 'x-admin-token': token } : {},
});

test('dev 服务器：注入 ADMIN_TOKEN 后管理面认注入值，夹具默认值失效', async () => {
  await withDevServer({ ADMIN_TOKEN: 'local-test-token-not-real' }, async base => {
    assert.equal((await adminCheck(base, 'local-test-token-not-real')).status, 200);
    assert.equal((await adminCheck(base, 'dev-fixture-token-not-real')).status, 403);
    assert.equal((await adminCheck(base, null)).status, 403);
  });
});

test('dev 服务器：未设 ADMIN_TOKEN 时维持夹具现状（无口令 403）', async () => {
  await withDevServer({ ADMIN_TOKEN: undefined }, async base => {
    assert.equal((await adminCheck(base, null)).status, 403);
    assert.equal((await adminCheck(base, 'dev-fixture-token-not-real')).status, 200);
  });
});

test('dev 服务器：author-pick 保存后同步写回沙箱 pois.json，示意标记摘除', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'luguo-dev-'));
  try {
    for (const sub of ['dev', 'functions', 'data', 'web/shared']) {
      await cp(join(root, sub), join(dir, sub), { recursive: true });
    }
    // 作者可能已写回真实坐标：沙箱内把目标 POI 重置回 pending，测试与仓库现状解耦
    const sandboxPoisPath = join(dir, 'data/pois.json');
    const sandboxPois = JSON.parse(await readFile(sandboxPoisPath, 'utf8'));
    const target = sandboxPois.pois.find(entry => entry.id === 'a_yerengu');
    target.lng = null;
    target.lat = null;
    target.coordinateSource = 'pending';
    await writeFile(sandboxPoisPath, JSON.stringify(sandboxPois, null, 2) + '\n');
    const realPoisBefore = await readFile(join(root, 'data/pois.json'), 'utf8');
    await withDevServer({ ADMIN_TOKEN: 'local-test-token-not-real' }, async base => {
      const before = await (await fetch(`${base}/__dev/coords`)).json();
      assert.ok(before.stubAnchorIds.includes('a_yerengu'));
      const res = await fetch(`${base}/functions/v1/app/admin/poi-coordinate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-admin-token': 'local-test-token-not-real' },
        body: JSON.stringify({ anchorId: 'a_yerengu', lng: 113.312, lat: 23.175 }),
      });
      assert.equal(res.status, 200);
      const written = JSON.parse(await readFile(join(dir, 'data/pois.json'), 'utf8'));
      const poi = written.pois.find(entry => entry.id === 'a_yerengu');
      assert.equal(poi.coordinateSource, 'author-pick');
      assert.equal(poi.lng, 113.312);
      assert.equal(poi.lat, 23.175);
      const after = await (await fetch(`${base}/__dev/coords`)).json();
      assert.ok(!after.stubAnchorIds.includes('a_yerengu'));
      const anchors = await (await fetch(`${base}/functions/v1/app/anchors`)).json();
      assert.equal(anchors.find(a => a.id === 'a_yerengu').lng, 113.312);
      assert.equal(await readFile(join(root, 'data/pois.json'), 'utf8'), realPoisBefore);
    }, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});