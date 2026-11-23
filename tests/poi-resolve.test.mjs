import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AMAP_POI_ENDPOINT,
  keywordCandidates,
  pickBestMatch,
  searchPoiMatches,
  resolvePoiCoordinate,
  summarizeResult,
} from '../scripts/poi-search.mjs';

const noPause = { delayMs: 0, pause: async () => {} };

test('候选关键词：searchName 优先、去「白云山」前缀、去重', () => {
  assert.deepEqual(keywordCandidates({ searchName: '白云山野人谷', name: '野人谷' }), ['白云山野人谷', '野人谷']);
  assert.deepEqual(keywordCandidates({ searchName: '摩星岭', name: '摩星岭' }), ['摩星岭']);
  assert.deepEqual(keywordCandidates({ name: '白云山风景名胜区' }), ['白云山风景名胜区', '风景名胜区']);
});

test('包围盒择优：盒外命中不用，盒内取离中心最近', () => {
  const far = { name: '野人谷', lng: 113.28, lat: 23.15 };
  const near = { name: '野人谷', lng: 113.30, lat: 23.18 };
  const outside = { name: '野人谷(从化)', lng: 113.62, lat: 23.18 };
  assert.equal(pickBestMatch([outside, far, near], '野人谷').lng, 113.30);
  assert.equal(pickBestMatch([outside], '野人谷'), null);
});

test('名称护栏：含核心词但带「店」后缀的分支门店排除，精确命中不受影响', () => {
  const store = { name: '7-ELEVEn(云萝植物园店)', lng: 113.30, lat: 23.18 };
  const park = { name: '云萝植物园', lng: 113.28, lat: 23.15 };
  assert.equal(pickBestMatch([store, park], '云萝植物园').name, '云萝植物园');
  assert.equal(pickBestMatch([store], '云萝植物园'), null);
  assert.equal(pickBestMatch([{ name: '摩星岭', lng: 113.30, lat: 23.18 }], '摩星岭').name, '摩星岭');
});

test('名称护栏：公交站/地铁站类后缀同样排除', () => {
  assert.equal(pickBestMatch([{ name: '景泰坑(公交站)', lng: 113.28, lat: 23.16 }], '景泰坑'), null);
  assert.equal(pickBestMatch([{ name: '云萝植物园地铁站', lng: 113.30, lat: 23.18 }], '云萝植物园'), null);
});

test('名称护栏：山顶公园≠南门；空核心不退化为纯距离择优', () => {
  const summit = { name: '广州市白云山风景名胜区山顶公园', lng: 113.30, lat: 23.18 };
  assert.equal(pickBestMatch([summit], '南门'), null);
  assert.equal(pickBestMatch([summit], ''), null);
});

test('名称护栏：text/around 命中均无名称相关 → out_of_area，不猜坐标', async () => {
  const fetchImpl = async () => Response.json({
    status: '1', pois: [{ name: '7-ELEVEn(云萝植物园店)', location: '113.30,23.18' }],
  });
  const result = await resolvePoiCoordinate({ poi: { searchName: '云萝植物园', name: '云萝植物园' }, key: 'k', fetchImpl, ...noPause });
  assert.equal(result.status, 'out_of_area');
  assert.equal(result.via, 'around:云萝植物园');
  assert.equal(result.lng, undefined);
});

test('名称护栏：关键词去前缀后为空时回落 poi 核心别名', async () => {
  const fetchImpl = async () => Response.json({ status: '1', pois: [{ name: '野人谷', location: '113.312,23.175' }] });
  const result = await resolvePoiCoordinate({ poi: { searchName: '白云山', name: '野人谷' }, key: 'k', fetchImpl, ...noPause });
  assert.equal(result.status, 'ok');
  assert.equal(result.via, 'text:白云山');
});

test('searchPoiMatches：同 place/text 契约，保留全部合法命中', async () => {
  let captured;
  const fetchImpl = async url => {
    captured = url;
    return Response.json({
      status: '1',
      pois: [
        { name: 'A', location: '113.30,23.18', address: 'addr' },
        { name: 'B', location: 'bad' },
      ],
    });
  };
  const result = await searchPoiMatches({ name: '野人谷', key: 'k', fetchImpl });
  assert.equal(captured.origin + captured.pathname, AMAP_POI_ENDPOINT);
  assert.equal(captured.searchParams.get('keywords'), '野人谷');
  assert.equal(captured.searchParams.get('city'), '广州');
  assert.equal(captured.searchParams.get('citylimit'), 'true');
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.matches.map(match => match.name), ['A']);
});

test('候选兜底：首词命中盒外、次词未命中时走 around', async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(`${url.pathname}|${url.searchParams.get('keywords')}`);
    if (url.pathname.endsWith('/text')) {
      if (url.searchParams.get('keywords') === '白云山野人谷') {
        return Response.json({ status: '1', pois: [{ name: '野人谷(从化)', location: '113.62,23.55' }] });
      }
      return Response.json({ status: '1', pois: [] });
    }
    return Response.json({ status: '1', pois: [{ name: '野人谷', location: '113.312,23.175' }] });
  };
  const result = await resolvePoiCoordinate({ poi: { searchName: '白云山野人谷', name: '野人谷' }, key: 'k', fetchImpl, ...noPause });
  assert.equal(result.status, 'ok');
  assert.equal(result.via, 'around:野人谷');
  assert.equal(result.lng, 113.312);
  assert.ok(calls.some(call => call === '/v3/place/around|野人谷'));
});

test('限频重试：api_error 后重试一次成功', async () => {
  let attempts = 0;
  const fetchImpl = async url => {
    if (url.pathname.endsWith('/text')) {
      attempts += 1;
      if (attempts === 1) return Response.json({ status: '0', infocode: '10021' });
      return Response.json({ status: '1', pois: [{ name: '摩星岭', location: '113.300986,23.182549' }] });
    }
    throw new Error('around_should_not_run');
  };
  const result = await resolvePoiCoordinate({ poi: { searchName: '摩星岭', name: '摩星岭' }, key: 'k', fetchImpl, ...noPause });
  assert.equal(result.status, 'ok');
  assert.equal(result.via, 'text:摩星岭');
  assert.equal(attempts, 2);
});

test('全部落空：返回 not_found，不猜坐标', async () => {
  const fetchImpl = async () => Response.json({ status: '1', pois: [] });
  const result = await resolvePoiCoordinate({ poi: { searchName: '龙虎岗', name: '龙虎岗' }, key: 'k', fetchImpl, ...noPause });
  assert.equal(result.status, 'not_found');
  assert.equal(result.lng, undefined);
});

test('无 Key：resolve 返回 key_required 且不触网', async () => {
  let called = false;
  const result = await resolvePoiCoordinate({ poi: { name: 'x' }, key: '', fetchImpl: () => { called = true; } });
  assert.equal(result.status, 'key_required');
  assert.equal(called, false);
});

test('失败透出：api_error 携带 infocode/info/via/attempts（text 与 around 两路）', async () => {
  const fetchImpl = async () => Response.json({ status: '0', infocode: '10001', info: 'INVALID_USER_KEY' });
  const result = await resolvePoiCoordinate({ poi: { searchName: '野人谷', name: '野人谷' }, key: 'k', fetchImpl, ...noPause });
  assert.equal(result.status, 'api_error');
  assert.equal(result.infocode, '10001');
  assert.equal(result.info, 'INVALID_USER_KEY');
  assert.equal(result.via, 'around:野人谷');
  assert.ok(result.attempts >= 2);
  assert.equal(result.lng, undefined);
});

test('CLI 行形状：失败带 infocode/info/via/attempts，ok 带 amapName，缺省补 null/0', () => {
  const failed = summarizeResult('a_yerengu', { status: 'api_error', infocode: '10021', info: 'CUQPS_HAS_EXCEEDED_THE_LIMIT', via: 'text:野人谷', attempts: 4 });
  assert.deepEqual(failed, {
    id: 'a_yerengu', status: 'api_error', via: 'text:野人谷', amapName: null,
    attempts: 4, infocode: '10021', info: 'CUQPS_HAS_EXCEEDED_THE_LIMIT',
  });
  const ok = summarizeResult('a_moxingling', { status: 'ok', name: '摩星岭', lng: 113.3, lat: 23.18, via: 'text:摩星岭', attempts: 1 });
  assert.equal(ok.amapName, '摩星岭');
  assert.equal(ok.infocode, null);
  const bare = summarizeResult('a_x', { status: 'not_found' });
  assert.deepEqual(bare, { id: 'a_x', status: 'not_found', via: null, amapName: null, attempts: 0, infocode: null, info: null });
});