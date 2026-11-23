import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { application } from '../functions/routes.mjs';
import { resetPlan } from '../functions/admin.mjs';
import { createMemoryRuntime } from '../dev/memory-db.mjs';
import { pngWithGpsExif, toBase64 } from './fixtures.mjs';

const ADMIN = 'dev-fixture-token-not-real';
const BASE = 'http://localhost/functions/v1/app';
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

function setup({ adminToken = ADMIN } = {}) {
  const runtime = createMemoryRuntime({ adminToken });
  const handle = application(runtime);
  const call = async (method, path, { body, headers = {}, ip = '1.2.3.4' } = {}) => {
    try {
      return await handle({
        request: new Request(BASE + path, {
          method,
          headers: { 'x-forwarded-for': ip, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      });
    } catch (error) {
      if (error?.code && error?.status) return Response.json({ error: error.code }, { status: error.status });
      throw error;
    }
  };
  return { runtime, call };
}

const auth = { 'x-admin-token': ADMIN };
const poi = (id, count = 0) => ({
  id, kind: 'poi', name: id, lng: '113.3', lat: '23.18',
  status: 'active', created_at: new Date(Date.now() - 86400_000).toISOString(), card_count: count,
});
const free = (id, count = 0) => ({
  id, kind: 'free', name: id, lng: '113.29', lat: '23.17',
  status: 'active', created_at: new Date().toISOString(), card_count: count,
});
const sample = (id, anchorId) => ({
  id, anchor_id: anchorId, kind: 'text', body: '示例', image_path: null, is_sample: true,
  created_at: new Date().toISOString(), ip_hash: 'seed', status: 'active',
});

test('resetPlan：带种子的自由钉保留，无种子的丢弃，计数按锚点归并', () => {
  const plan = resetPlan({
    freeAnchors: [free('a_cat'), free('a_visitor'), free('a_tingzi')],
    sampleCards: [sample('c1', 'a_cat'), sample('c2', 'a_cat'), sample('c3', 'a_tingzi'), sample('c4', 'a_moxingling')],
  });
  assert.deepEqual(plan.kept.sort(), ['a_cat', 'a_tingzi']);
  assert.deepEqual(plan.dropped, ['a_visitor']);
  assert.deepEqual(plan.counts, { a_cat: 2, a_tingzi: 1, a_moxingling: 1 });
});

test('resetPlan：空输入与缺字段的卡不炸、不误留', () => {
  assert.deepEqual(resetPlan(), { dropped: [], kept: [], counts: {} });
  const plan = resetPlan({ freeAnchors: [free('a_x')], sampleCards: [{ id: 'c' }, sample('c9', 'a_y')] });
  assert.deepEqual(plan.dropped, ['a_x']);
  assert.deepEqual(plan.counts, { a_y: 1 });
});

test('admin/check：正确口令 200，错/缺口令 403，方法错 405', async () => {
  const { call } = setup();
  const ok = await call('POST', '/admin/check', { headers: auth });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true });
  assert.equal((await call('POST', '/admin/check')).status, 403);
  assert.equal((await call('POST', '/admin/check', { headers: { 'x-admin-token': 'wrong' } })).status, 403);
  assert.equal((await call('GET', '/admin/check', { headers: auth })).status, 405);
});

test('未配置 ADMIN_TOKEN：四个管理端点一律 503 且不泄露细节', async () => {
  const { call } = setup({ adminToken: null });
  for (const [path, body] of [
    ['/admin/check', undefined],
    ['/admin/delete', { cardId: 'c_any' }],
    ['/admin/reset', undefined],
    ['/admin/seed', { anchors: [], cards: [] }],
  ]) {
    const res = await call('POST', path, { body, headers: auth });
    assert.equal(res.status, 503, path);
    const raw = await res.text();
    assert.equal(raw, '{"error":"service_not_configured"}', path);
  }
});

test('错口令删除：403 且无副作用（卡仍公开可见、计数不变）', async () => {
  const { runtime, call } = setup();
  runtime.tables.anchors.push(poi('a_moxingling'));
  const created = await (await call('POST', '/card', { body: { anchorId: 'a_moxingling', text: '别删我' } })).json();
  const res = await call('POST', '/admin/delete', { body: { cardId: created.card.id }, headers: { 'x-admin-token': 'wrong' } });
  assert.equal(res.status, 403);
  assert.equal(await res.text(), '{"error":"forbidden"}');
  const cards = await (await call('GET', '/cards?anchorId=a_moxingling')).json();
  assert.equal(cards.length, 1);
  const anchors = await (await call('GET', '/anchors')).json();
  assert.equal(anchors[0].cardCount, 1);
});

test('软删除语义：行保留 deleted、公开查询与图片路由都不再返回', async () => {
  const { runtime, call } = setup();
  runtime.tables.anchors.push(poi('a_moxingling'));
  const image = toBase64(pngWithGpsExif());
  const created = await (await call('POST', '/card', { body: { anchorId: 'a_moxingling', text: '带图', image: { data: image } } })).json();
  const imagePath = runtime.tables.cards[0].image_path;
  assert.ok(runtime.storage.objects.has(imagePath));
  assert.equal((await call('GET', `/image/${created.card.id}`)).status, 200);

  const del = await call('POST', '/admin/delete', { body: { cardId: created.card.id }, headers: auth });
  assert.equal(del.status, 200);
  const row = runtime.tables.cards.find(c => c.id === created.card.id);
  assert.equal(row.status, 'deleted');
  assert.equal(runtime.storage.objects.has(imagePath), false);
  assert.equal((await call('GET', `/image/${created.card.id}`)).status, 404);
  assert.deepEqual(await (await call('GET', '/cards?anchorId=a_moxingling')).json(), []);
  assert.equal((await call('POST', '/admin/delete', { body: { cardId: created.card.id }, headers: auth })).status, 200);
  const anchors = await (await call('GET', '/anchors')).json();
  assert.equal(anchors[0].cardCount, 0);
});

test('重置：保留带种子的自由钉与 POI 种子，清游客卡与新钉，计数回到种子数', async () => {
  const { runtime, call } = setup();
  runtime.tables.anchors.push({ ...poi('a_moxingling', 3) }, { ...free('a_cat', 2) }, { ...free('a_visitor', 1) });
  runtime.tables.cards.push(sample('c_s1', 'a_moxingling'), sample('c_s2', 'a_moxingling'), sample('c_s3', 'a_cat'));
  await call('POST', '/card', { body: { anchorId: 'a_moxingling', text: '游客 A' } });
  await call('POST', '/card', { body: { anchorId: 'a_cat', text: '游客 B' } });
  await call('POST', '/card', { body: { lng: 113.2865, lat: 23.1775, zoom: 16, name: '新钉', text: '游客 C' } });

  const reset = await call('POST', '/admin/reset', { headers: auth });
  assert.equal(reset.status, 200);
  assert.deepEqual(await reset.json(), { ok: true, deletedCards: 3, deletedFreeAnchors: 2 });

  const anchors = await (await call('GET', '/anchors')).json();
  assert.deepEqual(anchors.map(a => [a.id, a.cardCount]).sort(), [['a_cat', 1], ['a_moxingling', 2]]);
  const feed = await (await call('GET', '/cards?feed=latest&limit=100')).json();
  assert.equal(feed.length, 3);
  assert.ok(feed.every(c => c.isSample));
  assert.ok(feed.every(c => anchors.some(a => a.id === c.anchorId)));
});

test('重置计数只算活着的游客卡，重复重置归零（幂等）', async () => {
  const { runtime, call } = setup();
  runtime.tables.anchors.push(poi('a_moxingling'));
  const first = await (await call('POST', '/card', { body: { anchorId: 'a_moxingling', text: 'A' } })).json();
  await call('POST', '/card', { body: { anchorId: 'a_moxingling', text: 'B' } });
  await call('POST', '/admin/delete', { body: { cardId: first.card.id }, headers: auth });
  runtime.storage.objects.clear();

  const reset = await (await call('POST', '/admin/reset', { headers: auth })).json();
  assert.equal(reset.deletedCards, 1);
  assert.equal(reset.deletedFreeAnchors, 0);
  const again = await (await call('POST', '/admin/reset', { headers: auth })).json();
  assert.deepEqual(again, { ok: true, deletedCards: 0, deletedFreeAnchors: 0 });
  const anchors = await (await call('GET', '/anchors')).json();
  assert.equal(anchors[0].cardCount, 0);
});

test('种子注入幂等：真实种子两次调用结果一致，计数不翻倍', async () => {
  const { call } = setup();
  const pois = JSON.parse(await readFile(resolve(root, 'data/pois.json'), 'utf8'));
  const seed = JSON.parse(await readFile(resolve(root, 'data/seed-cards.json'), 'utf8'));
  const anchors = pois.pois.filter(p => p.stub).map(p => ({ id: p.id, kind: 'poi', name: p.name, lng: p.stub.lng, lat: p.stub.lat }));
  for (const f of seed.freeAnchors ?? []) anchors.push({ id: f.id, kind: 'free', name: f.name, lng: f.stub.lng, lat: f.stub.lat });
  const ids = new Set(anchors.map(a => a.id));
  const cards = seed.cards.filter(c => ids.has(c.anchorId)).map(c => ({ id: c.id, anchorId: c.anchorId, text: c.text, createdAt: c.createdAt }));
  const payload = { anchors, cards };

  const first = await (await call('POST', '/admin/seed', { body: payload, headers: auth })).json();
  assert.deepEqual(first, { ok: true, anchorsInserted: anchors.length, cardsInserted: cards.length });
  const second = await (await call('POST', '/admin/seed', { body: payload, headers: auth })).json();
  assert.deepEqual(second, { ok: true, anchorsInserted: 0, cardsInserted: 0 });

  const listed = await (await call('GET', '/anchors')).json();
  assert.equal(listed.length, anchors.length);
  const total = listed.reduce((sum, a) => sum + a.cardCount, 0);
  assert.equal(total, cards.length);
  const feed = await (await call('GET', '/cards?feed=latest&limit=100')).json();
  assert.equal(feed.length, cards.length);
});
