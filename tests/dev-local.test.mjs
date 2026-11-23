import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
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

async function withDevServer(env, run) {
  const port = await freePort();
  const childEnv = { ...process.env, ...env };
  for (const [name, value] of Object.entries(env)) if (value === undefined) delete childEnv[name];
  const child = spawn(process.execPath, [resolve(root, 'dev/local.mjs'), String(port)], {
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