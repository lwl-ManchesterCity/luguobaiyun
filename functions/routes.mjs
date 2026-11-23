import { resolveTarget, inBounds } from './geo.mjs';
import { detectImage, stripMetadata, extensionFor, MAX_IMAGE_BYTES, ALLOWED_IMAGE_TYPES } from './image.mjs';
import { resetPlan } from './admin.mjs';
import {
  validateText, validateName, rateLimitVerdict, clientIp, hashIp, constantTimeEqual,
  MAX_BODY_BYTES, DAILY_LIMIT,
} from './guardrails.mjs';

export function application({ db, storage, secrets, BackendError }) {
  const fail = (code, status) => { throw new BackendError(code, status); };
  const rows = result => { if (result.error) fail(result.error.code, result.error.status); return result.data; };
  const uuid = () => crypto.randomUUID();

  async function readJson(request) {
    if (!request.headers.get('content-type')?.startsWith('application/json')) fail('invalid_input', 400);
    const reader = request.body?.getReader();
    if (!reader) fail('invalid_input', 400);
    let size = 0;
    const chunks = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BODY_BYTES) { await reader.cancel(); fail('payload_too_large', 413); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { fail('invalid_input', 400); }
  }

  const publicAnchor = row => ({
    id: row.id, kind: row.kind, name: row.name,
    lng: Number(row.lng), lat: Number(row.lat), cardCount: row.card_count,
  });
  const publicCard = row => ({
    id: row.id, anchorId: row.anchor_id, kind: row.kind,
    text: row.body ?? null,
    imageUrl: row.image_path ? `/functions/v1/app/image/${row.id}` : null,
    isSample: row.is_sample, createdAt: row.created_at,
  });

  async function activeAnchors() {
    return rows(await db.from('anchors').select('id,kind,name,lng,lat,card_count,status')
      .eq('status', 'active').order('created_at', { ascending: true }).limit(1000));
  }

  async function findAnchor(id) {
    const found = rows(await db.from('anchors').select('id,kind,name,lng,lat,card_count,status')
      .eq('id', id).eq('status', 'active').limit(1));
    return found?.[0] ?? null;
  }

  async function bumpCount(anchorId, delta) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const found = rows(await db.from('anchors').select('id,card_count').eq('id', anchorId).limit(1));
      if (!found?.length) return;
      const current = found[0].card_count;
      const next = Math.max(0, current + delta);
      const updated = rows(await db.from('anchors').update({ card_count: next })
        .eq('id', anchorId).eq('card_count', current).select('id'));
      if (updated?.length) return;
    }
  }

  async function processImage(image) {
    if (typeof image?.data !== 'string' || !image.data) fail('invalid_image', 422);
    let bytes;
    try { bytes = Uint8Array.from(atob(image.data), c => c.charCodeAt(0)); }
    catch { fail('invalid_image', 422); }
    if (bytes.length === 0) fail('invalid_image', 422);
    if (bytes.length > MAX_IMAGE_BYTES) fail('image_too_large', 422);
    const detected = detectImage(bytes);
    if (!detected) fail('invalid_image', 422);
    return { bytes: stripMetadata(bytes, detected), contentType: detected.contentType };
  }

  async function storeImage(cardId, processed) {
    const objectPath = `cards/${cardId}.${extensionFor(processed.contentType)}`;
    try {
      await storage.upload(objectPath, processed.bytes, { contentType: processed.contentType, upsert: false });
    } catch { fail('storage_unavailable', 503); }
    return objectPath;
  }

  function requireAdmin(request) {
    const expected = secrets.get('ADMIN_TOKEN');
    if (!expected) fail('service_not_configured', 503);
    if (!constantTimeEqual(request.headers.get('x-admin-token') ?? '', expected)) fail('forbidden', 403);
  }

  async function createCard({ anchor, text, processed, isSample, ipHash, createdAt, cardId }) {
    const id = cardId ?? `c_${uuid()}`;
    const kind = processed && text ? 'mixed' : processed ? 'image' : 'text';
    let imagePath = null;
    if (processed) imagePath = await storeImage(id, processed);
    const inserted = rows(await db.from('cards').insertIfAbsent({
      id, anchor_id: anchor.id, kind, body: text, image_path: imagePath,
      is_sample: isSample, created_at: createdAt ?? new Date().toISOString(),
      ip_hash: ipHash, status: 'active',
    }, { onConflict: 'id' }).select('id,anchor_id,kind,body,image_path,is_sample,created_at'));
    if (!inserted?.length) {
      const existing = rows(await db.from('cards').select('id,anchor_id,kind,body,image_path,is_sample,created_at')
        .eq('id', id).limit(1));
      if (!existing?.length) fail('write_conflict', 409);
      return { card: existing[0], created: false };
    }
    return { card: inserted[0], created: true };
  }

  return async ctx => {
    const request = ctx.request;
    const pathname = new URL(request.url).pathname;
    const match = pathname.match(/^\/(?:functions\/v1\/)?(?:app|app-d[0-9a-f]{32})(\/.*)?$/);
    if (!match) fail('not_found', 404);
    const path = match[1] || '/';
    const method = request.method;

    if (path === '/api/health') {
      if (method !== 'GET') fail('method_not_allowed', 405);
      return Response.json({ ok: true });
    }

    if (path === '/anchors') {
      if (method !== 'GET') fail('method_not_allowed', 405);
      return Response.json((await activeAnchors()).map(publicAnchor));
    }

    if (path === '/cards') {
      if (method !== 'GET') fail('method_not_allowed', 405);
      const params = new URL(request.url).searchParams;
      const anchorId = params.get('anchorId');
      const feed = params.get('feed');
      if (!anchorId && feed !== 'latest') fail('invalid_input', 400);
      const limitRaw = Number(params.get('limit') ?? 50);
      if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 100) fail('invalid_input', 400);
      let query = db.from('cards').select('id,anchor_id,kind,body,image_path,is_sample,created_at')
        .eq('status', 'active');
      if (anchorId) {
        if (anchorId.length > 64) fail('invalid_input', 400);
        query = query.eq('anchor_id', anchorId);
      }
      const found = rows(await query.order('created_at', { ascending: false }).limit(limitRaw));
      return Response.json(found.map(publicCard));
    }

    const imageRoute = path.match(/^\/image\/([A-Za-z0-9_-]{1,64})$/);
    if (imageRoute) {
      if (method !== 'GET') fail('method_not_allowed', 405);
      const found = rows(await db.from('cards').select('id,image_path')
        .eq('id', imageRoute[1]).eq('status', 'active').limit(1));
      if (!found?.length || !found[0].image_path) fail('not_found', 404);
      let file;
      try { file = await storage.download(found[0].image_path); }
      catch (error) {
        if (error?.code === 'storage_object_not_found') fail('not_found', 404);
        fail('storage_unavailable', 503);
      }
      const type = file.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (!file.ok || !ALLOWED_IMAGE_TYPES.includes(type)) {
        await file.body?.cancel();
        fail('storage_unavailable', 503);
      }
      return new Response(file.body, {
        headers: {
          'content-type': type,
          'cache-control': 'public, max-age=86400',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    if (path === '/card') {
      if (method !== 'POST') fail('method_not_allowed', 405);
      const body = await readJson(request);
      if (!body || typeof body !== 'object') fail('invalid_input', 400);
      const textResult = validateText(body.text);
      if (!textResult.ok) fail(textResult.code, 400);
      let processed = null;
      if (body.image !== undefined && body.image !== null) processed = await processImage(body.image);
      if (!textResult.text && !processed) fail('empty_content', 400);

      const ipHash = await hashIp(clientIp(request));
      const recent = rows(await db.from('cards').select('id,created_at')
        .eq('ip_hash', ipHash).order('created_at', { ascending: false }).limit(DAILY_LIMIT));
      const verdict = rateLimitVerdict(recent, Date.now());
      if (!verdict.ok) fail(verdict.code, 429);

      let anchor;
      if (body.anchorId !== undefined && body.anchorId !== null) {
        if (typeof body.anchorId !== 'string' || body.anchorId.length > 64) fail('invalid_input', 400);
        anchor = await findAnchor(body.anchorId);
        if (!anchor) fail('anchor_not_found', 404);
      } else {
        const lng = Number(body.lng), lat = Number(body.lat);
        const zoom = body.zoom === undefined ? 15 : Number(body.zoom);
        if (!inBounds(lng, lat)) fail('out_of_bounds', 400);
        // 高德 getZoom() 是小数（如 12.75），zoom 只用于吸附半径分档，不做整数硬校验
        if (!Number.isFinite(zoom) || zoom < 3 || zoom > 20) fail('invalid_input', 400);
        const target = resolveTarget({ lng, lat, zoom, anchors: (await activeAnchors()).map(publicAnchor) });
        if (target.type === 'poi') {
          anchor = await findAnchor(target.anchorId);
          if (!anchor) fail('anchor_not_found', 404);
        } else {
          const nameResult = validateName(body.name);
          if (!nameResult.ok) fail(nameResult.code, 400);
          const freeCount = rows(await db.from('anchors').select('id').eq('kind', 'free').limit(1000)).length;
          const id = `a_${uuid()}`;
          const inserted = rows(await db.from('anchors').insert({
            id, kind: 'free', name: nameResult.name ?? `无名角落 #${freeCount + 1}`,
            lng: String(lng), lat: String(lat), status: 'active',
            created_at: new Date().toISOString(), card_count: 0,
          }).select('id,kind,name,lng,lat,card_count,status'));
          if (!inserted?.length) fail('write_conflict', 409);
          anchor = inserted[0];
        }
      }

      const { card } = await createCard({ anchor, text: textResult.text, processed, isSample: false, ipHash });
      await bumpCount(anchor.id, 1);
      const refreshed = await findAnchor(anchor.id);
      return Response.json({ card: publicCard(card), anchor: publicAnchor(refreshed ?? anchor) }, { status: 201 });
    }

    if (path === '/admin/check') {
      if (method !== 'POST') fail('method_not_allowed', 405);
      requireAdmin(request);
      return Response.json({ ok: true });
    }

    if (path === '/admin/poi-coordinate') {
      if (method !== 'POST') fail('method_not_allowed', 405);
      requireAdmin(request);
      const body = await readJson(request);
      if (typeof body?.anchorId !== 'string' || body.anchorId.length > 64) fail('invalid_input', 400);
      const lng = Number(body.lng), lat = Number(body.lat);
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) fail('invalid_input', 400);
      if (!inBounds(lng, lat)) fail('out_of_bounds', 400);
      const anchor = await findAnchor(body.anchorId);
      if (!anchor) fail('anchor_not_found', 404);
      if (anchor.kind !== 'poi') fail('invalid_input', 400);
      rows(await db.from('anchors').update({ lng: String(lng), lat: String(lat) })
        .eq('id', anchor.id).select('id'));
      return Response.json({ ok: true, anchorId: anchor.id, lng, lat, coordinateSource: 'author-pick' });
    }

    if (path === '/admin/delete') {
      if (method !== 'POST') fail('method_not_allowed', 405);
      requireAdmin(request);
      const body = await readJson(request);
      if (typeof body?.cardId !== 'string' || body.cardId.length > 64) fail('invalid_input', 400);
      const found = rows(await db.from('cards').select('id,anchor_id,image_path,status')
        .eq('id', body.cardId).limit(1));
      if (!found?.length) fail('not_found', 404);
      const card = found[0];
      if (card.status === 'active') {
        rows(await db.from('cards').update({ status: 'deleted' }).eq('id', card.id).eq('status', 'active').select('id'));
        await bumpCount(card.anchor_id, -1);
      }
      if (card.image_path) { try { await storage.remove([card.image_path]); } catch { /* 对象清理失败不阻塞删除 */ } }
      return Response.json({ ok: true, cardId: card.id });
    }

    if (path === '/admin/reset') {
      if (method !== 'POST') fail('method_not_allowed', 405);
      requireAdmin(request);
      const victims = rows(await db.from('cards').select('id,image_path')
        .eq('is_sample', false).eq('status', 'active').limit(1000));
      rows(await db.from('cards').update({ status: 'deleted' })
        .eq('is_sample', false).eq('status', 'active').select('id'));
      const sampleCards = rows(await db.from('cards').select('anchor_id')
        .eq('is_sample', true).eq('status', 'active').limit(1000));
      const freeAnchors = rows(await db.from('anchors').select('id,kind')
        .eq('kind', 'free').eq('status', 'active').limit(1000));
      const plan = resetPlan({ freeAnchors, sampleCards });
      for (const id of plan.dropped) {
        rows(await db.from('anchors').update({ status: 'deleted' }).eq('id', id).select('id'));
      }
      const survivors = rows(await db.from('anchors').select('id').eq('status', 'active').limit(1000));
      for (const anchor of survivors) {
        rows(await db.from('anchors').update({ card_count: plan.counts[anchor.id] ?? 0 })
          .eq('id', anchor.id).select('id'));
      }
      const paths = victims.map(v => v.image_path).filter(Boolean);
      for (let i = 0; i < paths.length; i += 1000) {
        try { await storage.remove(paths.slice(i, i + 1000)); } catch { /* 清理尽力而为 */ }
      }
      return Response.json({ ok: true, deletedCards: victims.length, deletedFreeAnchors: plan.dropped.length });
    }

    if (path === '/admin/seed') {
      if (method !== 'POST') fail('method_not_allowed', 405);
      requireAdmin(request);
      const body = await readJson(request);
      const anchors = Array.isArray(body?.anchors) ? body.anchors : [];
      const cards = Array.isArray(body?.cards) ? body.cards : [];
      if (anchors.length > 50 || cards.length > 100) fail('invalid_input', 400);
      let anchorsInserted = 0;
      for (const a of anchors) {
        if (typeof a?.id !== 'string' || a.id.length > 64 || !['poi', 'free'].includes(a.kind)) fail('invalid_input', 400);
        const nameResult = validateName(a.name);
        if (!nameResult.ok || !nameResult.name) fail('invalid_input', 400);
        const lng = Number(a.lng), lat = Number(a.lat);
        if (!inBounds(lng, lat)) fail('out_of_bounds', 400);
        const inserted = rows(await db.from('anchors').insertIfAbsent({
          id: a.id, kind: a.kind, name: nameResult.name, lng: String(lng), lat: String(lat),
          status: 'active', created_at: new Date().toISOString(), card_count: 0,
        }, { onConflict: 'id' }).select('id'));
        if (inserted?.length) anchorsInserted++;
      }
      let cardsInserted = 0;
      for (const c of cards) {
        if (typeof c?.anchorId !== 'string') fail('invalid_input', 400);
        const anchor = await findAnchor(c.anchorId);
        if (!anchor) fail('anchor_not_found', 404);
        const textResult = validateText(c.text);
        if (!textResult.ok) fail(textResult.code, 400);
        let processed = null;
        if (c.image !== undefined && c.image !== null) processed = await processImage(c.image);
        if (!textResult.text && !processed) fail('empty_content', 400);
        const createdAt = typeof c.createdAt === 'string' && Number.isFinite(Date.parse(c.createdAt))
          ? c.createdAt : new Date().toISOString();
        const { created } = await createCard({
          anchor, text: textResult.text, processed, isSample: true,
          ipHash: 'seed', createdAt, cardId: typeof c.id === 'string' && c.id.length <= 64 ? c.id : undefined,
        });
        if (created) { cardsInserted++; await bumpCount(anchor.id, 1); }
      }
      return Response.json({ ok: true, anchorsInserted, cardsInserted });
    }

    fail('not_found', 404);
  };
}