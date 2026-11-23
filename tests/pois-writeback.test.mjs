import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyAuthorPick } from '../dev/pois-writeback.mjs';

const fixture = () => ({
  note: '附录 A 草稿清单',
  pois: [
    { id: 'a_pending', name: '野人谷', searchName: '白云山野人谷', lng: null, lat: null, coordinateSource: 'pending', stub: { lng: 113.29, lat: 23.17 } },
    { id: 'a_ok', name: '摩星岭', lng: 113.300986, lat: 23.182549, coordinateSource: 'amap-poi', amapPoiName: '摩星岭' },
  ],
});

async function withTempPois(run) {
  const dir = await mkdtemp(join(tmpdir(), 'luguo-pois-'));
  try {
    const path = join(dir, 'pois.json');
    await writeFile(path, JSON.stringify(fixture(), null, 2) + '\n');
    await run(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('applyAuthorPick：只改目标 POI 的 lng/lat/coordinateSource，其余字段原样', async () => {
  await withTempPois(async path => {
    const updated = await applyAuthorPick(path, { anchorId: 'a_pending', lng: 113.312, lat: 23.175 });
    assert.equal(updated.coordinateSource, 'author-pick');
    const written = JSON.parse(await readFile(path, 'utf8'));
    assert.deepEqual(written.pois[0], {
      id: 'a_pending', name: '野人谷', searchName: '白云山野人谷',
      lng: 113.312, lat: 23.175, coordinateSource: 'author-pick', stub: { lng: 113.29, lat: 23.17 },
    });
    assert.deepEqual(written.pois[1], fixture().pois[1]);
    assert.equal(written.note, '附录 A 草稿清单');
  });
});

test('applyAuthorPick：未知 id 返回 null 且不落盘', async () => {
  await withTempPois(async path => {
    const before = await readFile(path, 'utf8');
    assert.equal(await applyAuthorPick(path, { anchorId: 'a_missing', lng: 113.3, lat: 23.18 }), null);
    assert.equal(await readFile(path, 'utf8'), before);
  });
});