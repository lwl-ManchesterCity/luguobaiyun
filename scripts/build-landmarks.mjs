// 沿途景点标注：按官方途经点排序，沿 routes.json 的线路取点，输出 WGS-84 点位。
// 用法：node scripts/build-landmarks.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ROUTES = [
  {
    id: 'south', from: '南门', at: [
      ['蒲谷', 0.16], ['能仁寺', 0.3], ['郑仙岩', 0.48], ['黄河石广场', 0.72], ['九龙泉', 0.8], ['锦绣南天', 0.9],
    ],
  },
  {
    id: 'west', from: '西门', at: [
      ['蜜蜂世界', 0.08], ['回归林', 0.15], ['茶趣园', 0.22], ['明珠湖', 0.44], ['桃花涧', 0.54],
      ['梅花谷', 0.6], ['松涛别院', 0.7], ['白云松涛', 0.77], ['荡胸亭', 0.82], ['山庄旅舍', 0.87],
      ['双溪别墅', 0.91], ['九龙泉', 0.95], ['云潺', 0.97],
    ],
  },
];

const dist = (a, b) => {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};

function pointAt(coords, fraction) {
  const lengths = [];
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    const d = dist(coords[i - 1], coords[i]);
    lengths.push(d);
    total += d;
  }
  let target = total * Math.min(1, Math.max(0, fraction));
  for (let i = 0; i < lengths.length; i++) {
    if (target <= lengths[i]) {
      const t = lengths[i] ? target / lengths[i] : 0;
      return [
        Number((coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t).toFixed(6)),
        Number((coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t).toFixed(6)),
      ];
    }
    target -= lengths[i];
  }
  return coords.at(-1);
}

const data = JSON.parse(await readFile(resolve(root, 'web/data/routes.json'), 'utf8'));
const routes = new Map((data.routes ?? []).map(route => [route.id, route]));
const landmarks = [];
for (const spec of ROUTES) {
  const route = routes.get(spec.id);
  if (!route) continue;
  for (const [name, at] of spec.at) {
    const [lng, lat] = pointAt(route.geometry.coordinates, at);
    landmarks.push({ name, route: spec.id, from: spec.from, lng, lat });
  }
}
const out = resolve(root, 'web/data/landmarks.json');
await mkdir(resolve(root, 'web/data'), { recursive: true });
await writeFile(out, JSON.stringify({
  note: '白云山沿途景点标注；按官方途经点顺序沿 OSRM 线路取点，WGS-84；由 scripts/build-landmarks.mjs 生成。',
  landmarks,
}, null, 2) + '\n');
console.log(`wrote ${out}: ${landmarks.length} landmarks`);
