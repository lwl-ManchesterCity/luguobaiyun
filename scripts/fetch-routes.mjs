// 取白云山主要登山线路（南门 / 西门 → 摩星岭）的步行几何。
// 数据来源：OSRM 公共步行路由（OpenStreetMap 数据，ODbL）；只取一次，写入 web/data/routes.json。
// 用法：node scripts/fetch-routes.mjs
import { writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OSRM = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot';
// WGS-84：白云山南门、白云山风景区西门、摩星岭
const SUMMIT = [113.295606, 23.185163];
const GATES = [
  { id: 'south', name: '南门线', from: '南门', lng: 113.291293, lat: 23.163105, color: '#e8a23c', via: [[113.295813, 23.17438]] },
  { id: 'west', name: '西门线', from: '西门', lng: 113.281524, lat: 23.199164, color: '#7fc4e8', via: [[113.300228, 23.198482], [113.301025, 23.195949]] },
];

const dist = (a, b) => {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};

async function routeFor(gate) {
  const points = [[gate.lng, gate.lat], ...(gate.via ?? []), SUMMIT];
  const url = `${OSRM}/${points.map(([lng, lat]) => `${lng},${lat}`).join(';')}?geometries=geojson&overview=full&steps=false`;
  const response = await fetch(url, { headers: { 'user-agent': 'luguo-baiyun/1.0' }, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`${gate.id}: HTTP ${response.status}`);
  const data = await response.json();
  const route = data?.routes?.[0];
  if (data.code !== 'Ok' || !route) throw new Error(`${gate.id}: ${data.code}`);
  const coords = route.geometry.coordinates.map(([lng, lat]) => [Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
  // 中点按累计距离取，给线路标签一个大致位置
  const total = route.distance;
  let walked = 0, mid = coords[0];
  for (let i = 1; i < coords.length; i++) {
    walked += dist(coords[i - 1], coords[i]);
    if (walked >= total * 0.52) { mid = coords[i]; break; }
  }
  const km = (route.distance / 1000).toFixed(1);
  return {
    id: gate.id,
    name: gate.name,
    from: gate.from,
    color: gate.color,
    distance: Math.round(route.distance),
    duration: Math.round(route.duration),
    label: `${gate.from} → 摩星岭 · ${km}km`,
    labelPoint: mid,
    geometry: { type: 'LineString', coordinates: coords },
  };
}

const routes = [];
for (const gate of GATES) {
  routes.push(await routeFor(gate));
  console.log(`ok ${gate.id}: ${(routes.at(-1).distance / 1000).toFixed(1)}km, ${routes.at(-1).geometry.coordinates.length} pts`);
}
const out = resolve(root, 'web/data/routes.json');
await mkdir(resolve(root, 'web/data'), { recursive: true });
await writeFile(out, JSON.stringify({
  note: '白云山主要登山线路；OSRM foot / OpenStreetMap（ODbL），WGS-84。由 scripts/fetch-routes.mjs 生成。',
  generatedAt: new Date().toISOString(),
  routes,
}, null, 2) + '\n');
console.log('wrote', out);
