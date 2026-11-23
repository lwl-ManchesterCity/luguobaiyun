import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchPoi, AMAP_POI_ENDPOINT } from '../scripts/poi-search.mjs';

test('无 Key：stub 模式返回 key_required，不触网', async () => {
  let called = false;
  const result = await searchPoi({ name: '摩星岭', key: '', fetchImpl: () => { called = true; } });
  assert.equal(result.status, 'key_required');
  assert.equal(result.lng, null);
  assert.equal(called, false);
});

test('契约：请求打到高德 place/text，参数齐全，坐标 GCJ-02 原样透传', async () => {
  let captured;
  const fetchImpl = async url => {
    captured = url;
    return Response.json({
      status: '1', info: 'OK', infocode: '10000',
      pois: [{ name: '摩星岭', location: '113.307012,23.183045', address: '白云山风景名胜区内' }],
    });
  };
  const result = await searchPoi({ name: '摩星岭', key: 'test-key', fetchImpl });
  assert.equal(captured.origin + captured.pathname, AMAP_POI_ENDPOINT);
  assert.equal(captured.searchParams.get('keywords'), '摩星岭');
  assert.equal(captured.searchParams.get('city'), '广州');
  assert.equal(captured.searchParams.get('citylimit'), 'true');
  assert.equal(captured.searchParams.get('key'), 'test-key');
  assert.equal(result.status, 'ok');
  assert.equal(result.lng, 113.307012);
  assert.equal(result.lat, 23.183045);
  assert.equal(result.source, 'amap-poi');
});

test('契约：API 报错/无结果/坏坐标分别归类', async () => {
  const apiError = await searchPoi({ name: 'x', key: 'k', fetchImpl: async () => Response.json({ status: '0', infocode: '10001' }) });
  assert.equal(apiError.status, 'api_error');
  assert.equal(apiError.infocode, '10001');
  const notFound = await searchPoi({ name: 'x', key: 'k', fetchImpl: async () => Response.json({ status: '1', pois: [] }) });
  assert.equal(notFound.status, 'not_found');
  const bad = await searchPoi({ name: 'x', key: 'k', fetchImpl: async () => Response.json({ status: '1', pois: [{ location: 'abc' }] }) });
  assert.equal(bad.status, 'bad_location');
  const http = await searchPoi({ name: 'x', key: 'k', fetchImpl: async () => new Response('', { status: 500 }) });
  assert.equal(http.status, 'http_error');
});