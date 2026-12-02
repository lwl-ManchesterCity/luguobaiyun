// 种子注入骨架：走 /admin/seed（同一护栏管线，isSample 强制 true）。
// 用法：API_BASE=https://<站点域名> ADMIN_TOKEN=<设置页所填值> node scripts/seed.mjs [--allow-stub]
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

async function main() {
  const apiBase = process.env.API_BASE;
  const token = process.env.ADMIN_TOKEN;
  if (!apiBase || !token) {
    console.error('需要环境变量 API_BASE（站点 origin）与 ADMIN_TOKEN（Sites 设置页所填值，勿写入仓库）');
    process.exit(1);
  }
  const allowStub = process.argv.includes('--allow-stub');
  const pois = JSON.parse(await readFile(resolve(root, 'data/pois.json'), 'utf8'));
  const seed = JSON.parse(await readFile(resolve(root, 'data/seed-cards.json'), 'utf8'));
  const spots = JSON.parse(await readFile(resolve(root, 'data/spots.json'), 'utf8')).spots ?? [];

  const anchors = [];
  const skipped = [];
  for (const poi of pois.pois) {
    const real = poi.coordinateSource === 'amap-poi' && poi.lng !== null && poi.lat !== null;
    if (!real && !allowStub) { skipped.push(poi.id); continue; }
    const lng = real ? poi.lng : poi.stub?.lng;
    const lat = real ? poi.lat : poi.stub?.lat;
    if (lng == null || lat == null) { skipped.push(poi.id); continue; }
    anchors.push({ id: poi.id, kind: 'poi', name: poi.name, lng, lat });
  }
  for (const spot of spots) {
    anchors.push({ id: spot.id, kind: 'spot', name: spot.name, lng: spot.lng, lat: spot.lat });
  }
  for (const free of seed.freeAnchors ?? []) {
    anchors.push({ id: free.id, kind: 'free', name: free.name, lng: free.stub.lng, lat: free.stub.lat });
  }
  const anchorIds = new Set(anchors.map(a => a.id));
  const cards = [];
  for (const card of seed.cards ?? []) {
    if (!anchorIds.has(card.anchorId)) { skipped.push(card.id); continue; }
    const entry = { id: card.id, anchorId: card.anchorId, text: card.text ?? null, createdAt: card.createdAt };
    if (card.imageFile) {
      const bytes = await readFile(resolve(root, 'data', card.imageFile));
      entry.image = { data: bytes.toString('base64') };
    }
    cards.push(entry);
  }
  if (skipped.length) console.log('跳过（缺真实坐标或锚点未注入）:', skipped.join(', '));
  if (!allowStub && anchors.every(a => a.kind !== 'poi')) {
    console.error('没有可注入的 POI（坐标未取到）。先跑 scripts/poi-search.mjs，或 --allow-stub 仅用于预览演示。');
    process.exit(1);
  }
  const response = await fetch(`${apiBase}/functions/v1/app/admin/seed`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-token': token },
    body: JSON.stringify({ anchors, cards }),
    signal: AbortSignal.timeout(60_000),
  });
  const result = await response.json();
  console.log(response.status, JSON.stringify(result));
  if (!response.ok) process.exit(1);
}

main().catch(error => { console.error(error.message); process.exit(1); });