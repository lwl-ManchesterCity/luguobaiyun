// 沿途景点必须落在可点击的白云山范围内：北线（茶趣园/明珠湖等）曾因用初始视域判定而点不动。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wgs84ToGcj02 } from '../web/js/datum.js';
import { inMountain } from '../web/js/map/maplibre-map.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const data = JSON.parse(readFileSync(resolve(root, 'web/data/landmarks.json'), 'utf8'));
const spots = JSON.parse(readFileSync(resolve(root, 'data/spots.json'), 'utf8')).spots;

test('每个沿途景点都落在可点击的白云山范围内', () => {
  assert.ok(data.landmarks.length >= 15);
  for (const item of data.landmarks) {
    const gcj = wgs84ToGcj02(item.lng, item.lat);
    assert.equal(inMountain(gcj.lng, gcj.lat), true, `${item.name} 不在可点击范围`);
  }
});

test('白云山外的点仍然不可点', () => {
  assert.equal(inMountain(113.40, 23.20), false);
  assert.equal(inMountain(113.30, 23.30), false);
  assert.equal(inMountain(113.10, 23.18), false);
});

test('官方点位（spots）全部落在可点击范围内且 id 唯一', () => {
  const ids = new Set();
  assert.equal(spots.length, data.landmarks.length);
  for (const spot of spots) {
    assert.equal(spot.kind, 'spot');
    assert.equal(inMountain(spot.lng, spot.lat), true, `${spot.name} 不在可点击范围`);
    assert.equal(ids.has(spot.id), false, `重复 id ${spot.id}`);
    ids.add(spot.id);
  }
});
