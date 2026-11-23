import { test } from 'node:test';
import assert from 'node:assert/strict';
import { application } from '../functions/routes.mjs';
import { createMemoryRuntime } from '../dev/memory-db.mjs';
import { jpegWithGpsExif, pngWithGpsExif, toBase64, GPS_TIFF } from './fixtures.mjs';
import { hasExif } from '../functions/image.mjs';

const ADMIN = 'dev-fixture-token-not-real';
const BASE = 'http://localhost/functions/v1/app';

function setup() {
  const runtime = createMemoryRuntime();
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

const poiRow = {
  id: 'a_moxingling', kind: 'poi', name: '摩星岭', lng: '113.2987', lat: '23.1823',
  status: 'active', created_at: new Date(Date.now() - 86400_000).toISOString(), card_count: 0,
};

test('health 与空锚点列表', async () => {
  const { call } = setup();
  assert.deepEqual(await (await call('GET', '/api/health')).json(), { ok: true });
  assert.deepEqual(await (await call('GET', '/anchors')).json(), []);
});

test('发布文字卡：创建自由钉 + 卡，响应不含 ipHash', async () => {
  const { call } = setup();
  const res = await call('POST', '/card', { body: { lng: 113.2945, lat: 23.1685, zoom: 16, text: '路上遇到一只橘猫' } });
  assert.equal(res.status, 201);
  const raw = await res.text();
  assert.ok(!raw.includes('ipHash'));
  assert.ok(!raw.includes('ip_hash'));
  const data = JSON.parse(raw);
  assert.equal(data.anchor.kind, 'free');
  assert.match(data.anchor.name, /^无名角落 #1$/);
  assert.equal(data.card.kind, 'text');
  assert.equal(data.card.text, '路上遇到一只橘猫');
  assert.equal(data.card.isSample, false);
  assert.equal(data.anchor.cardCount, 1);

  const anchors = await (await call('GET', '/anchors')).json();
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].cardCount, 1);
  assert.equal(typeof anchors[0].lng, 'number');

  const cards = await (await call('GET', `/cards?anchorId=${data.anchor.id}`)).json();
  assert.equal(cards.length, 1);
  assert.ok(!JSON.stringify(cards).includes('ipHash'));
  const feed = await (await call('GET', '/cards?feed=latest&limit=10')).json();
  assert.equal(feed[0].id, data.card.id);
});

test('小数缩放（高德 getZoom）：照常发布，不做整数硬校验', async () => {
  const { call } = setup();
  const res = await call('POST', '/card', { body: { lng: 113.2945, lat: 23.1685, zoom: 12.75, text: '真机缩放是小数' } });
  assert.equal(res.status, 201);
  const outOfRange = await call('POST', '/card', { body: { lng: 113.2945, lat: 23.1685, zoom: 25, text: 'x' } });
  assert.equal(outOfRange.status, 400);
});

test('发布到已有锚点：anchorId 复用，不新建', async () => {
  const { runtime, call } = setup();
  runtime.tables.anchors.push({ ...poiRow });
  const res = await call('POST', '/card', { body: { anchorId: 'a_moxingling', text: '登顶了' } });
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.anchor.id, 'a_moxingling');
  assert.equal((await (await call('GET', '/anchors')).json()).length, 1);
});

test('服务端吸附：近 POI 吸附，远则自由钉', async () => {
  const { runtime, call } = setup();
  runtime.tables.anchors.push({ ...poiRow });
  const near = await (await call('POST', '/card', { body: { lng: 113.2988, lat: 23.1824, zoom: 16, text: '云海' } })).json();
  assert.equal(near.anchor.id, 'a_moxingling');
  const far = await (await call('POST', '/card', { body: { lng: 113.3010, lat: 23.1823, zoom: 16, text: '风很大' } })).json();
  assert.equal(far.anchor.kind, 'free');
});

test('护栏：越界/关键词/超长/空内容/非法命名拒收', async () => {
  const { call } = setup();
  assert.equal((await call('POST', '/card', { body: { lng: 113.1, lat: 23.18, text: '越界' } })).status, 400);
  assert.equal((await call('POST', '/card', { body: { lng: 113.3, lat: 23.18, text: '代开发票' } })).status, 400);
  assert.equal((await call('POST', '/card', { body: { lng: 113.3, lat: 23.18, text: '山'.repeat(501) } })).status, 400);
  assert.equal((await call('POST', '/card', { body: { lng: 113.3, lat: 23.18 } })).status, 400);
  assert.equal((await call('POST', '/card', { body: { lng: 113.3, lat: 23.18, text: '好', name: '一二三四五六七八九十十一十二十三' } })).status, 400);
  const ok = await call('POST', '/card', { body: { lng: 113.3, lat: 23.18, text: '好', name: '山径橘猫' } });
  assert.equal((await ok.json()).anchor.name, '山径橘猫');
});

test('限频：同 IP 第 6 卡/小时被拒，换 IP 放行', async () => {
  const { call } = setup();
  for (let i = 0; i < 5; i++) {
    const res = await call('POST', '/card', { body: { lng: 113.3, lat: 23.18, text: `第${i}条` } });
    assert.equal(res.status, 201);
  }
  const blocked = await call('POST', '/card', { body: { lng: 113.3, lat: 23.18, text: '第六条' } });
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).error, 'rate_limited_hour');
  const other = await call('POST', '/card', { body: { lng: 113.3, lat: 23.18, text: '别的访客' }, ip: '5.6.7.8' });
  assert.equal(other.status, 201);
});

test('限频：日窗口 20 卡拒收', async () => {
  const { runtime, call } = setup();
  const ipHash = await import('../functions/guardrails.mjs').then(m => m.hashIp('1.2.3.4'));
  for (let i = 0; i < 20; i++) {
    runtime.tables.cards.push({
      id: `c_old_${i}`, anchor_id: 'a_x', kind: 'text', body: '旧卡', image_path: null,
      is_sample: false, created_at: new Date(Date.now() - (3 + i) * 3600_000).toISOString(),
      ip_hash: ipHash, status: 'active',
    });
  }
  const res = await call('POST', '/card', { body: { lng: 113.3, lat: 23.18, text: '第二十一条' } });
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error, 'rate_limited_day');
});

test('图片卡：带 GPS EXIF 上传 → 存储对象无 EXIF，公开图片接口同样无 EXIF', async () => {
  const { runtime, call } = setup();
  const jpeg = jpegWithGpsExif();
  assert.ok(hasExif(jpeg));
  const res = await call('POST', '/card', {
    body: { lng: 113.3, lat: 23.18, text: '山顶的云海', image: { data: toBase64(jpeg) } },
  });
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.card.kind, 'mixed');
  assert.ok(data.card.imageUrl);

  const stored = [...runtime.storage.objects.values()];
  assert.equal(stored.length, 1);
  assert.ok(!hasExif(stored[0].bytes), '存储对象必须不含 EXIF');
  assert.equal(stored[0].type, 'image/jpeg');

  const imageRes = await call('GET', `/image/${data.card.id}`);
  assert.equal(imageRes.status, 200);
  assert.equal(imageRes.headers.get('content-type'), 'image/jpeg');
  const served = new Uint8Array(await imageRes.arrayBuffer());
  assert.ok(!hasExif(served));
  const gpsBytes = Buffer.from(GPS_TIFF).toString('latin1');
  assert.ok(!Buffer.from(served).toString('latin1').includes(gpsBytes));
});

test('图片卡：PNG 带 eXIf 同样剥除；纯图卡 kind=image', async () => {
  const { runtime, call } = setup();
  const res = await call('POST', '/card', {
    body: { lng: 113.3, lat: 23.18, image: { data: toBase64(pngWithGpsExif()) } },
  });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).card.kind, 'image');
  const stored = [...runtime.storage.objects.values()][0];
  assert.equal(stored.type, 'image/png');
  assert.ok(!hasExif(stored.bytes));
});

test('图片护栏：非法类型/坏 base64 拒收', async () => {
  const { call } = setup();
  const gif = toBase64(new TextEncoder().encode('GIF89a-fake-content'));
  const res = await call('POST', '/card', { body: { lng: 113.3, lat: 23.18, image: { data: gif } } });
  assert.equal(res.status, 422);
  const bad = await call('POST', '/card', { body: { lng: 113.3, lat: 23.18, image: { data: '!!!not-base64!!!' } } });
  assert.equal(bad.status, 422);
});

test('管理删除：无 Token/错 Token 拒，正确 Token 软删并减计数', async () => {
  const { call } = setup();
  const created = await (await call('POST', '/card', { body: { lng: 113.3, lat: 23.18, text: '待删' } })).json();
  assert.equal((await call('POST', '/admin/delete', { body: { cardId: created.card.id } })).status, 403);
  assert.equal((await call('POST', '/admin/delete', { body: { cardId: created.card.id }, headers: { 'x-admin-token': 'wrong' } })).status, 403);
  const del = await call('POST', '/admin/delete', { body: { cardId: created.card.id }, headers: { 'x-admin-token': ADMIN } });
  assert.equal(del.status, 200);
  const cards = await (await call('GET', `/cards?anchorId=${created.anchor.id}`)).json();
  assert.equal(cards.length, 0);
  const anchors = await (await call('GET', '/anchors')).json();
  assert.equal(anchors[0].cardCount, 0);
});

test('管理重置：清 cards 与自由钉，保留 POI 与种子', async () => {
  const { runtime, call } = setup();
  runtime.tables.anchors.push({ ...poiRow, card_count: 1 });
  runtime.tables.cards.push({
    id: 'c_seed_1', anchor_id: 'a_moxingling', kind: 'text', body: '示例种子', image_path: null,
    is_sample: true, created_at: new Date().toISOString(), ip_hash: 'seed', status: 'active',
  });
  const userCard = await (await call('POST', '/card', { body: { lng: 113.2945, lat: 23.1685, text: '游客卡' } })).json();
  const reset = await call('POST', '/admin/reset', { headers: { 'x-admin-token': ADMIN } });
  assert.equal(reset.status, 200);
  const summary = await reset.json();
  assert.equal(summary.deletedCards, 1);
  assert.equal(summary.deletedFreeAnchors, 1);

  const anchors = await (await call('GET', '/anchors')).json();
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].id, 'a_moxingling');
  assert.equal(anchors[0].cardCount, 1);
  const feed = await (await call('GET', '/cards?feed=latest')).json();
  assert.equal(feed.length, 1);
  assert.equal(feed[0].id, 'c_seed_1');
  assert.equal(feed[0].isSample, true);
  assert.ok(!JSON.stringify(feed).includes(userCard.card.id));
});

test('种子注入：admin/seed 走同一护栏管线，isSample 强制 true，幂等', async () => {
  const { call } = setup();
  const anchor = { id: 'a_free_cat', kind: 'free', name: '山径橘猫', lng: 113.2945, lat: 23.1685 };
  const blocked = await call('POST', '/admin/seed', {
    body: { anchors: [anchor], cards: [{ id: 'c_seed_bad', anchorId: 'a_free_cat', text: '代开发票' }] },
    headers: { 'x-admin-token': ADMIN },
  });
  assert.equal(blocked.status, 400);
  const payload = {
    anchors: [anchor],
    cards: [{ id: 'c_seed_cat', anchorId: 'a_free_cat', text: '它才是这条山径的主人。' }],
  };
  const res = await call('POST', '/admin/seed', { body: payload, headers: { 'x-admin-token': ADMIN } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, anchorsInserted: 0, cardsInserted: 1 });
  const feed = await (await call('GET', '/cards?feed=latest')).json();
  assert.equal(feed.length, 1);
  assert.equal(feed[0].isSample, true);
  const again = await (await call('POST', '/admin/seed', { body: payload, headers: { 'x-admin-token': ADMIN } })).json();
  assert.equal(again.cardsInserted, 0);
  assert.equal(again.anchorsInserted, 0);
});

test('author-pick 补坐标：无 Token/错 Token 拒，正确 Token 更新 POI 坐标', async () => {
  const { runtime, call } = setup();
  runtime.tables.anchors.push({ ...poiRow });
  const body = { anchorId: 'a_moxingling', lng: 113.31, lat: 23.175 };
  assert.equal((await call('POST', '/admin/poi-coordinate', { body })).status, 403);
  assert.equal((await call('POST', '/admin/poi-coordinate', { body, headers: { 'x-admin-token': 'wrong' } })).status, 403);
  const res = await call('POST', '/admin/poi-coordinate', { body, headers: { 'x-admin-token': ADMIN } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, anchorId: 'a_moxingling', lng: 113.31, lat: 23.175, coordinateSource: 'author-pick' });
  const row = runtime.tables.anchors.find(a => a.id === 'a_moxingling');
  assert.equal(row.lng, '113.31');
  assert.equal(row.lat, '23.175');
  const anchors = await (await call('GET', '/anchors')).json();
  assert.equal(anchors[0].lng, 113.31);
  assert.equal(anchors[0].lat, 23.175);
});

test('author-pick 护栏：盒外/非有限数/自由钉/未知 id 拒收，坐标不被改动', async () => {
  const { runtime, call } = setup();
  runtime.tables.anchors.push({ ...poiRow });
  runtime.tables.anchors.push({
    id: 'a_free_x', kind: 'free', name: '自由钉', lng: '113.3', lat: '23.18',
    status: 'active', created_at: new Date().toISOString(), card_count: 0,
  });
  const auth = { 'x-admin-token': ADMIN };
  const outside = await call('POST', '/admin/poi-coordinate', { body: { anchorId: 'a_moxingling', lng: 113.62, lat: 23.18 }, headers: auth });
  assert.equal(outside.status, 400);
  assert.equal((await outside.json()).error, 'out_of_bounds');
  assert.equal((await call('POST', '/admin/poi-coordinate', { body: { anchorId: 'a_moxingling', lng: 'abc', lat: 23.18 }, headers: auth })).status, 400);
  assert.equal((await call('POST', '/admin/poi-coordinate', { body: { anchorId: 'a_moxingling' }, headers: auth })).status, 400);
  assert.equal((await call('POST', '/admin/poi-coordinate', { body: { anchorId: 'a_free_x', lng: 113.3, lat: 23.18 }, headers: auth })).status, 400);
  assert.equal((await call('POST', '/admin/poi-coordinate', { body: { anchorId: 'a_missing', lng: 113.3, lat: 23.18 }, headers: auth })).status, 404);
  assert.equal((await call('GET', '/admin/poi-coordinate', { headers: auth })).status, 405);
  const row = runtime.tables.anchors.find(a => a.id === 'a_moxingling');
  assert.equal(row.lng, poiRow.lng);
  assert.equal(row.lat, poiRow.lat);
});

test('路由边界：缺参数 400、未知路径 404、错误方法 405', async () => {
  const { call } = setup();
  assert.equal((await call('GET', '/cards')).status, 400);
  assert.equal((await call('GET', '/nope')).status, 404);
  assert.equal((await call('GET', '/card')).status, 405);
  assert.equal((await call('POST', '/anchors')).status, 405);
  assert.equal((await call('GET', '/image/c_missing')).status, 404);
});