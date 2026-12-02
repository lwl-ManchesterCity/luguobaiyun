// 烘焙浮雕瓦片自检：范围覆盖、幂等结构、PNG 尺寸。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const dir = resolve(root, 'web/data/relief');
const meta = JSON.parse(readFileSync(resolve(dir, 'bounds.json'), 'utf8'));
const [minLng, minLat, maxLng, maxLat] = meta.bounds;

const mercY = lat => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

function tileRange(z) {
  const n = 2 ** z;
  return {
    x0: Math.floor(((minLng + 180) / 360) * n),
    x1: Math.floor(((maxLng + 180) / 360) * n),
    y0: Math.floor(((1 - mercY(maxLat) / Math.PI) / 2) * n),
    y1: Math.floor(((1 - mercY(minLat) / Math.PI) / 2) * n),
  };
}

test('浮雕瓦片元数据在白云山范围内', () => {
  assert.deepEqual(meta.zooms, [13, 16]);
  assert.ok(minLng > 113 && maxLng < 114, '经度应落在 N23E113 图幅');
  assert.ok(minLat > 23 && maxLat < 24, '纬度应落在 N23E113 图幅');
  assert.ok(meta.elevation[0] < 50 && meta.elevation[1] > 300, '高程跨度应覆盖白云山');
});

test('每个缩放级别的瓦片数量可控', () => {
  for (const z of [13, 14, 15, 16]) {
    const { x0, x1, y0, y1 } = tileRange(z);
    const count = (x1 - x0 + 1) * (y1 - y0 + 1);
    assert.ok(count >= 1 && count <= 200, `z${z} 瓦片数 ${count} 应在 1–200`);
  }
});

test('瓦片覆盖数据源边界且为 256×256 PNG', () => {
  let checked = 0;
  for (const z of [13, 14, 15, 16]) {
    const { x0, x1, y0, y1 } = tileRange(z);
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const file = resolve(dir, String(z), String(tx), `${ty}.png`);
        assert.ok(existsSync(file), `缺少瓦片 ${z}/${tx}/${ty}.png`);
        const head = readFileSync(file).subarray(0, 24);
        assert.equal(head.subarray(1, 4).toString('ascii'), 'PNG', `${file} 不是 PNG`);
        assert.equal(head.readUInt32BE(16), 256, `${file} 宽度应为 256`);
        assert.equal(head.readUInt32BE(20), 256, `${file} 高度应为 256`);
        checked += 1;
      }
    }
  }
  assert.ok(checked > 0, '至少检查到一张瓦片');
});
