import { test } from 'node:test';
import assert from 'node:assert/strict';
import { poiCoordinate, freeCoordinate } from '../dev/fixture-source.mjs';

const poi = overrides => ({ id: 'a_x', name: '某景点', coordinateSource: 'pending', ...overrides });

test('amap-poi 优先真实坐标，忽略示意坐标', () => {
  const coord = poiCoordinate(poi({ coordinateSource: 'amap-poi', lng: 113.3, lat: 23.18, stub: { lng: 113.31, lat: 23.19 } }));
  assert.deepEqual(coord, { lng: 113.3, lat: 23.18, coordSource: 'amap-poi' });
});

test('手动补录来源视为合法真实坐标', () => {
  for (const source of ['manual', 'author-pick']) {
    const coord = poiCoordinate(poi({ coordinateSource: source, lng: 113.29, lat: 23.17 }));
    assert.equal(coord.coordSource, source);
    assert.equal(coord.lng, 113.29);
  }
});

test('pending 回退到 stub 示意坐标', () => {
  const coord = poiCoordinate(poi({ lng: null, lat: null, stub: { lng: 113.312, lat: 23.175 } }));
  assert.deepEqual(coord, { lng: 113.312, lat: 23.175, coordSource: 'stub' });
});

test('amap-poi 但坐标缺失时仍回退 stub', () => {
  const coord = poiCoordinate(poi({ coordinateSource: 'amap-poi', lng: null, lat: null, stub: { lng: 113.28, lat: 23.16 } }));
  assert.equal(coord.coordSource, 'stub');
});

test('未知来源即使带坐标也不当作真实坐标', () => {
  const coord = poiCoordinate(poi({ coordinateSource: 'guess', lng: 113.3, lat: 23.18, stub: { lng: 113.31, lat: 23.19 } }));
  assert.deepEqual(coord, { lng: 113.31, lat: 23.19, coordSource: 'stub' });
});

test('真实坐标与示意坐标都缺失时返回 null', () => {
  assert.equal(poiCoordinate(poi({ lng: null, lat: null })), null);
  assert.equal(poiCoordinate(undefined), null);
});

test('自由钉种子固定使用示意坐标', () => {
  assert.deepEqual(freeCoordinate({ id: 'a_free', stub: { lng: 113.3, lat: 23.18 } }), { lng: 113.3, lat: 23.18, coordSource: 'stub' });
  assert.equal(freeCoordinate({ id: 'a_free' }), null);
});