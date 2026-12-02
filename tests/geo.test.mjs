import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distanceMeters, snapRadiusMeters, resolveTarget, inBounds, BAIYUN_BOUNDS, nearestPlace, LANDMARK_SNAP_METERS } from '../functions/geo.mjs';

test('haversine：已知距离近似正确', () => {
  const d = distanceMeters(113.2987, 23.1823, 113.2987, 23.1833);
  assert.ok(Math.abs(d - 111) < 3);
});

test('吸附半径随缩放分档', () => {
  assert.equal(snapRadiusMeters(16), 30);
  assert.equal(snapRadiusMeters(18), 30);
  assert.equal(snapRadiusMeters(15), 60);
  assert.equal(snapRadiusMeters(14), 60);
  assert.equal(snapRadiusMeters(13), 120);
});

const poi = { id: 'a_moxingling', kind: 'poi', lng: 113.2987, lat: 23.1823 };
const free = { id: 'a_free_cat', kind: 'free', lng: 113.2945, lat: 23.1685 };

test('点选吸附：zoom16 时 30m 内吸附到 POI', () => {
  const near = resolveTarget({ lng: 113.2988, lat: 23.1824, zoom: 16, anchors: [poi, free] });
  assert.equal(near.type, 'poi');
  assert.equal(near.anchorId, 'a_moxingling');
});

test('点选吸附：同一位置 zoom13 半径 120m 仍吸附，超出则自由钉', () => {
  const mid = resolveTarget({ lng: 113.2995, lat: 23.1823, zoom: 13, anchors: [poi] });
  assert.equal(mid.type, 'poi');
  const far = resolveTarget({ lng: 113.3010, lat: 23.1823, zoom: 16, anchors: [poi] });
  assert.equal(far.type, 'free_new');
});

test('自由钉 10m 内提示复用，之外新建', () => {
  const near = resolveTarget({ lng: 113.29452, lat: 23.16852, zoom: 16, anchors: [poi, free] });
  assert.equal(near.type, 'free_nearby');
  assert.equal(near.anchorId, 'a_free_cat');
  const far = resolveTarget({ lng: 113.2950, lat: 23.1690, zoom: 16, anchors: [poi, free] });
  assert.equal(far.type, 'free_new');
});

test('多 POI 取最近', () => {
  const other = { id: 'a_other', kind: 'poi', lng: 113.2989, lat: 23.1825 };
  const result = resolveTarget({ lng: 113.29885, lat: 23.18245, zoom: 16, anchors: [poi, other] });
  assert.equal(result.anchorId, 'a_other');
});

test('边界：只接受白云山范围', () => {
  assert.ok(inBounds(113.30, 23.18));
  assert.ok(!inBounds(113.10, 23.18));
  assert.ok(!inBounds(113.30, 23.50));
  assert.ok(!inBounds(NaN, 23.18));
  assert.equal(resolveTarget({ lng: 113.10, lat: 23.18, zoom: 15, anchors: [] }).type, 'out_of_bounds');
  assert.ok(BAIYUN_BOUNDS.maxLng > BAIYUN_BOUNDS.minLng);
});
test('景点吸附：取半径内最近的一个，超出半径返回 null', () => {
  const places = [
    { name: 'A', lng: 113.29, lat: 23.18 },
    { name: 'B', lng: 113.30, lat: 23.18 },
  ];
  const hit = nearestPlace(places, 113.2995, 23.18, 300);
  assert.equal(hit.name, 'B');
  assert.ok(hit.distance < 100);
  assert.equal(nearestPlace(places, 113.25, 23.18, 300), null);
  assert.equal(nearestPlace([{ name: 'X', lng: NaN, lat: 23 }], 113.29, 23.18, LANDMARK_SNAP_METERS), null);
});

test('官方沿途景点（spot）与 POI 一样会吸附', () => {
  const spot = { id: 'a_spot01', kind: 'spot', lng: 113.3, lat: 23.18 };
  const result = resolveTarget({ lng: 113.3001, lat: 23.1801, zoom: 16, anchors: [spot] });
  assert.equal(result.type, 'poi');
  assert.equal(result.anchorId, 'a_spot01');
});
