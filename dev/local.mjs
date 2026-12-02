// 本地开发服务器：静态 web/ + 真实业务路由（内存 DB/Storage 夹具），不连接云端
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { application } from '../functions/routes.mjs';
import { createMemoryRuntime, LocalError } from './memory-db.mjs';
import { poiCoordinate, freeCoordinate } from './fixture-source.mjs';
import { applyAuthorPick } from './pois-writeback.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const webRoot = join(root, 'web');
let stubAnchorIds = [];

async function loadFixtureSeed() {
  try {
    const pois = JSON.parse(await readFile(join(root, 'data/pois.json'), 'utf8'));
    const seedCards = JSON.parse(await readFile(join(root, 'data/seed-cards.json'), 'utf8'));
    let spots = [];
    try { spots = JSON.parse(await readFile(join(root, 'data/spots.json'), 'utf8')).spots ?? []; } catch { /* 沙箱没有 spots.json */ }
    const anchors = [];
    for (const poi of pois.pois) {
      const coord = poiCoordinate(poi);
      if (!coord) continue;
      if (coord.coordSource === 'stub') stubAnchorIds.push(poi.id);
      anchors.push({
        id: poi.id, kind: 'poi', name: poi.name, lng: String(coord.lng), lat: String(coord.lat),
        status: 'active', created_at: new Date(Date.now() - 30 * 86400_000).toISOString(), card_count: 0,
      });
    }
    for (const spot of spots) {
      anchors.push({
        id: spot.id, kind: 'spot', name: spot.name, lng: String(spot.lng), lat: String(spot.lat),
        status: 'active', created_at: new Date(Date.now() - 25 * 86400_000).toISOString(), card_count: 0,
      });
    }
    for (const free of seedCards.freeAnchors ?? []) {
      const coord = freeCoordinate(free);
      if (!coord) continue;
      stubAnchorIds.push(free.id);
      anchors.push({
        id: free.id, kind: 'free', name: free.name, lng: String(coord.lng), lat: String(coord.lat),
        status: 'active', created_at: new Date(Date.now() - 20 * 86400_000).toISOString(), card_count: 0,
      });
    }
    const cards = (seedCards.cards ?? []).filter(c => c.text).map((c, i) => ({
      id: c.id ?? `c_seed_${String(i + 1).padStart(3, '0')}`, anchor_id: c.anchorId,
      kind: 'text', body: c.text, image_path: null, is_sample: true,
      created_at: c.createdAt ?? new Date(Date.now() - (i + 1) * 3600_000).toISOString(),
      ip_hash: 'seed', status: 'active',
    }));
    for (const card of cards) {
      const anchor = anchors.find(a => a.id === card.anchor_id);
      if (anchor) anchor.card_count++;
    }
    return { anchors, cards: cards.filter(c => anchors.some(a => a.id === c.anchor_id)) };
  } catch {
    return { anchors: [], cards: [] };
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
};

// ADMIN_TOKEN 由作者终端注入；未设时回落夹具默认值，管理面拒绝现状不变
const runtime = createMemoryRuntime({ seed: await loadFixtureSeed(), adminToken: process.env.ADMIN_TOKEN });
const handle = application(runtime);
const port = Number(process.argv[2] ?? 8787);

const server = createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url, `http://${incoming.headers.host}`);
    if (url.pathname === '/__dev/coords') {
      outgoing.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      outgoing.end(JSON.stringify({ stubAnchorIds }));
      return;
    }
    if (url.pathname.startsWith('/functions/v1/app')) {
      const chunks = [];
      let size = 0;
      for await (const chunk of incoming) {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) throw new LocalError('payload_too_large', 413);
        chunks.push(chunk);
      }
      const request = new Request(url, {
        method: incoming.method, headers: incoming.headers,
        ...(['GET', 'HEAD'].includes(incoming.method) ? {} : { body: Buffer.concat(chunks) }),
      });
      const response = await handle({ request });
      if (url.pathname.endsWith('/admin/poi-coordinate') && response.status === 200) {
        try {
          const { anchorId, lng, lat } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const updated = await applyAuthorPick(join(root, 'data/pois.json'), { anchorId, lng, lat });
          if (updated) stubAnchorIds = stubAnchorIds.filter(id => id !== anchorId);
        } catch (error) {
          console.error('pois.json 写回失败:', error.message);
        }
      }
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    let filePath = normalize(join(webRoot, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!filePath.startsWith(webRoot)) throw new LocalError('forbidden', 403);
    let bytes;
    try { bytes = await readFile(filePath); }
    catch {
      if (!extname(filePath)) {
        filePath = join(webRoot, 'index.html');
        bytes = await readFile(filePath);
      } else throw new LocalError('not_found', 404);
    }
    outgoing.writeHead(200, { 'content-type': MIME[extname(filePath)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    outgoing.end(bytes);
  } catch (error) {
    const status = error instanceof LocalError ? error.status : 500;
    const code = error instanceof LocalError ? error.code : 'local_failure';
    outgoing.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    outgoing.end(JSON.stringify({ error: code }));
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`路过·白云山 本地模式（内存夹具，重启即重置）: http://127.0.0.1:${port}/`);
});