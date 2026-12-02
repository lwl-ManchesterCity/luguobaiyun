// 把沿途景点提升为「官方点位」：只生成一次 data/spots.json（GCJ-02），
// 用来替代发帖时新建的自由钉。景点名与坐标来自 web/data/landmarks.json。
// 用法：node scripts/build-spots.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wgs84ToGcj02 } from '../web/js/datum.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const landmarks = JSON.parse(await readFile(resolve(root, 'web/data/landmarks.json'), 'utf8')).landmarks;

const used = new Map();
const spots = landmarks.map((item, index) => {
  const seen = (used.get(item.name) ?? 0) + 1;
  used.set(item.name, seen);
  const gcj = wgs84ToGcj02(item.lng, item.lat);
  const slug = `spot${String(index + 1).padStart(2, '0')}`;
  return {
    id: `a_${slug}`,
    kind: 'spot',
    name: item.name,
    lng: Number(gcj.lng.toFixed(6)),
    lat: Number(gcj.lat.toFixed(6)),
    route: item.route,
    note: '沿途景点，坐标由官方线路途经点生成',
  };
});

const out = resolve(root, 'data/spots.json');
await writeFile(out, JSON.stringify({
  note: '官方沿途景点（kind=spot）：发帖直接挂在这些点位上，不再新建自由钉。坐标 GCJ-02。',
  spots,
}, null, 2) + '\n');
console.log(`wrote ${out}: ${spots.length} spots`);
