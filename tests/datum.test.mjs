import test from 'node:test';
import assert from 'node:assert/strict';
import { gcj02ToWgs84, wgs84ToGcj02, outOfChina } from '../web/js/datum.js';

const near = (a, b, eps = 1e-5) => Math.abs(a - b) <= eps;

test('datum：摩星岭 GCJ-02 → WGS-84 偏移约 620m，方向正确', () => {
  const wgs = gcj02ToWgs84(113.300986, 23.182549);
  assert.ok(near(wgs.lng, 113.295606, 2e-5));
  assert.ok(near(wgs.lat, 23.185163, 2e-5));
  const meters = Math.hypot((113.300986 - wgs.lng) * 102000, (23.182549 - wgs.lat) * 111000);
  assert.ok(meters > 550 && meters < 700, `offset=${meters.toFixed(0)}m`);
});

test('datum：WGS-84 → GCJ-02 → WGS-84 往返误差 < 1cm', () => {
  for (const [lng, lat] of [[113.295606, 23.185163], [113.27, 23.14], [113.35, 23.21], [113.30, 23.175]]) {
    const gcj = wgs84ToGcj02(lng, lat);
    const back = gcj02ToWgs84(gcj.lng, gcj.lat);
    assert.ok(near(back.lng, lng, 1e-7), `${lng} lng back=${back.lng}`);
    assert.ok(near(back.lat, lat, 1e-7), `${lat} lat back=${back.lat}`);
  }
});

test('datum：境外坐标原样返回', () => {
  assert.equal(outOfChina(-0.13, 51.5), true);
  assert.deepEqual(gcj02ToWgs84(-0.13, 51.5), { lng: -0.13, lat: 51.5 });
  assert.deepEqual(wgs84ToGcj02(-0.13, 51.5), { lng: -0.13, lat: 51.5 });
});

test('datum：非法输入不产生 NaN 扩散', () => {
  assert.deepEqual(gcj02ToWgs84(NaN, 23.18), { lng: NaN, lat: 23.18 });
  assert.deepEqual(wgs84ToGcj02(undefined, 23.18), { lng: undefined, lat: 23.18 });
});
