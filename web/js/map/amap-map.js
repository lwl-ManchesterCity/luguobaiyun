// 高德 JS API v2 适配器：与 stub 同契约。Key 由作者填在 config.js（前端公开值，靠域名白名单防盗用）。
import { BAIYUN_BOUNDS, clampZoom, inBounds, ZOOM_MIN, ZOOM_MAX } from '../geo.js';
import { heatTier } from './stub-map.js';
import { HIT_RADIUS_PX, labelPriority, planCards, resolvePointer } from './hit-test.js';

export const AMAP_VERSION = '2.0';
const DEFAULT_ZOOM = 14;
const CARD_MIN_ZOOM = 14;
const LOAD_TIMEOUT_MS = 12000;
const RENDER_TIMEOUT_MS = 15000;
const TILE_ERROR_LIMIT = 4;
const CLICK_DEDUPE_MS = 120;
// 单张 1600px 图覆盖 0.08°≈8.2km，约 5m/px；放到 16 级以上就是硬拉伸，
// 30m DEM 只会更糊。所以 15.5 级后开始淡出，17 级交给 dark 底图。
const TERRAIN_FADE_START = 15.5;
const TERRAIN_FADE_END = 17;

export function terrainOpacityForZoom(zoom) {
  if (!Number.isFinite(zoom) || zoom <= TERRAIN_FADE_START) return 1;
  if (zoom >= TERRAIN_FADE_END) return 0;
  return (TERRAIN_FADE_END - zoom) / (TERRAIN_FADE_END - TERRAIN_FADE_START);
}
// NASA SRTM 30m 烘焙地形（深绿），脚本 scripts/build-terrain.mjs；与 BAIYUN_BOUNDS 同 bounds。
const TERRAIN_URL = '/assets/terrain-baiyun.png';
const MAP_STYLE = 'amap://styles/dark';
const BIRDSEYE_PITCH = 60;
// 鸟瞰时地面在透视里会被压扁；保持至少 15 级，避免整座山缩成中间一小块。
const BIRDSEYE_MIN_ZOOM = 15;
// 坐标一律 GCJ-02 原样透传：高德底图、POI 搜索、落钉落库同一坐标系，不做任何转换。
export function buildAmapScriptUrl(key, version = AMAP_VERSION) {
  return `https://webapi.amap.com/maps?v=${version}&key=${encodeURIComponent(key)}`;
}

export function applySecurityConfig(scope, securityJsCode) {
  if (!securityJsCode) return false;
  scope._AMapSecurityConfig = Object.assign({}, scope._AMapSecurityConfig, { securityJsCode });
  return true;
}

// 「回到全山」：按命名景点集合取包围盒，没有 POI 时退回白云山整体范围。
export function poiBounds(anchors = [], fallback = BAIYUN_BOUNDS) {
  const pois = anchors.filter(a => a.kind === 'poi' && Number.isFinite(a.lng) && Number.isFinite(a.lat));
  if (!pois.length) {
    return { minLng: fallback.minLng, minLat: fallback.minLat, maxLng: fallback.maxLng, maxLat: fallback.maxLat };
  }
  return {
    minLng: Math.min(...pois.map(a => a.lng)),
    minLat: Math.min(...pois.map(a => a.lat)),
    maxLng: Math.max(...pois.map(a => a.lng)),
    maxLat: Math.max(...pois.map(a => a.lat)),
  };
}

const num = (value, getter) => (typeof value?.[getter] === 'function' ? value[getter]() : value);

function loadAmap({ key, securityJsCode, timeoutMs = LOAD_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    if (window.AMap) { resolve(window.AMap); return; }
    applySecurityConfig(window, securityJsCode);
    const script = document.createElement('script');
    script.async = true;
    script.src = buildAmapScriptUrl(key);
    let settled = false;
    const settle = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      if (error) reject(error); else resolve(window.AMap);
    };
    const timer = setTimeout(() => settle(new Error('map_load_timeout')), timeoutMs);
    script.onload = () => (window.AMap ? settle(null) : settle(new Error('map_load_failed')));
    script.onerror = () => settle(new Error('map_load_failed'));
    document.head.appendChild(script);
  });
}

export function createAmapMap(config = {}) {
  let AMap, map, container, abort;
  let anchors = [];
  let previews = new Map();
  let hitRects = new Map();
  let terrainLayer = null;
  let birdseye = false;
  let flatView = null;
  let view = null;
  const markers = new Map();
  const contents = new Map();
  let pickCb = null, anchorCb = null, errorCb = null;
  let picking = false, destroyed = false, reported = false;
  let tileErrors = 0, renderTimer = null, resizeObserver = null, lastDispatch = 0;

  const zoomNow = () => (typeof map?.getZoom === 'function' ? map.getZoom() : DEFAULT_ZOOM);

  function project(anchor) {
    if (!map || !AMap) return null;
    const pixel = map.lngLatToContainer(new AMap.LngLat(anchor.lng, anchor.lat));
    if (!pixel) return null;
    const x = num(pixel, 'getX'), y = num(pixel, 'getY');
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }

  function centers() {
    const list = [];
    for (const anchor of anchors) {
      const point = project(anchor);
      if (!point) continue;
      list.push({ id: anchor.id, kind: anchor.kind, x: point.x, y: point.y, label: hitRects.get(anchor.id) ?? null });
    }
    return list;
  }

  // 标签在圆点下方：dot 高度 + 2px 间距（与 styles.css 的 flex 间距一致）。
  function labelRect(point, used) {
    const width = used.label?.offsetWidth, height = used.label?.offsetHeight;
    if (!width) return null;
    const top = point.y + used.dotHeight / 2 + 2;
    return { left: point.x - width / 2, right: point.x + width / 2, top, bottom: top + height };
  }

  // 卡片浮在圆点上方 6px，底部中点对准圆心；高度从 DOM 实测。
  function cardRect(point, used) {
    const width = used.card?.offsetWidth, height = used.card?.offsetHeight;
    if (!width || !height) return null;
    const bottom = point.y - used.dotHeight / 2 - 6;
    return { left: point.x - width / 2, right: point.x + width / 2, top: bottom - height, bottom };
  }

  // 圆点中心对齐坐标点：AMap 的 anchor:'top-center' 把内容盒顶部中点放在坐标上，
  // 再上移半个圆点（--dot 与 stub 同源，见 styles.css）。
  // 0×0 外层交给 AMap 以 top-center 落在坐标上；.marker 自身 absolute + translate(-50%,-dot/2)
  // （styles.css），标签显隐改变宽度时圆心仍钉在坐标，外层的锚点不受内容宽度影响。
  function mapCard(anchor, preview) {
    const card = document.createElement('div');
    card.className = 'map-card';
    if (preview.imageUrl) {
      const thumb = document.createElement('img');
      thumb.className = 'mc-thumb';
      thumb.src = preview.imageUrl;
      thumb.alt = '';
      thumb.loading = 'lazy';
      card.appendChild(thumb);
    }
    const body = document.createElement('div');
    body.className = 'mc-body';
    const text = document.createElement('p');
    text.className = 'mc-text';
    text.textContent = preview.text || '一张照片';
    const foot = document.createElement('p');
    foot.className = 'mc-foot';
    const place = document.createElement('span');
    place.className = 'mc-place';
    place.textContent = anchor.name;
    foot.appendChild(place);
    if (anchor.cardCount > 1) {
      const count = document.createElement('span');
      count.className = 'mc-count';
      count.textContent = `${anchor.cardCount} 条`;
      foot.appendChild(count);
    }
    const go = document.createElement('span');
    go.className = 'mc-go';
    go.textContent = '我在这里 ›';
    foot.appendChild(go);
    body.append(text, foot);
    card.appendChild(body);
    return card;
  }

  function markerContent(anchor) {
    const el = document.createElement('div');
    el.style.position = 'relative';
    el.style.width = '0';
    el.style.height = '0';
    const marker = document.createElement('div');
    marker.className = `marker ${anchor.kind === 'free' ? 'free' : 'poi'} ${heatTier(anchor.cardCount)}`;
    marker.dataset.anchorId = anchor.id;
    marker.style.left = '0';
    marker.style.top = '0';
    const preview = previews.get(anchor.id);
    if (preview) marker.appendChild(mapCard(anchor, preview));
    const dot = document.createElement('span');
    dot.className = 'dot';
    const glow = document.createElement('span');
    glow.className = 'glow';
    dot.appendChild(glow);
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = anchor.coordNote ? `${anchor.name} · ${anchor.coordNote}` : anchor.name;
    marker.append(dot, label);
    el.appendChild(marker);
    return el;
  }

  function pixelOf(event) {
    const pixel = event?.pixel;
    if (pixel) {
      const x = num(pixel, 'getX'), y = num(pixel, 'getY');
      if (Number.isFinite(x) && Number.isFinite(y)) return { x, y };
    }
    const lnglat = event?.lnglat;
    if (!lnglat) return null;
    return project({ lng: num(lnglat, 'getLng'), lat: num(lnglat, 'getLat') });
  }

  // 与 stub 同一判定：最近圆心优先，落钉模式一律按坐标落点。
  function handleClick(event) {
    if (destroyed) return;
    const point = pixelOf(event);
    if (!point) return;
    const stamp = Date.now();
    if (stamp - lastDispatch < CLICK_DEDUPE_MS) return;
    lastDispatch = stamp;
    const action = resolvePointer({ candidates: centers(), point, radius: HIT_RADIUS_PX, picking });
    if (action.type === 'anchor') { anchorCb?.(action.anchorId); return; }
    if (!picking) return;
    const lnglat = event?.lnglat ?? map.containerToLngLat(new AMap.Pixel(point.x, point.y));
    pickCb?.({ lng: num(lnglat, 'getLng'), lat: num(lnglat, 'getLat') });
  }

  // AMap 没有碰撞 API：投影到屏幕 + 贪心避让。卡片放不下退地点胶囊，再放不下只留圆点。
  // 出视口的内容直接不参与，避免被裁成半张卡。
  function layoutOverlays() {
    if (!map || destroyed) return;
    const used = new Map();
    for (const anchor of anchors) {
      const el = contents.get(anchor.id);
      const label = el?.querySelector('.label');
      const card = el?.querySelector('.map-card');
      label?.classList.remove('is-hidden');
      card?.classList.remove('is-hidden');
      used.set(anchor.id, { label, card, dotHeight: el?.querySelector('.dot')?.offsetHeight || 14 });
    }
    const showCards = zoomNow() >= CARD_MIN_ZOOM;
    const width = container.clientWidth, height = container.clientHeight;
    const onScreen = rect => rect
      && rect.left >= 4 && rect.right <= width - 4 && rect.top >= 4 && rect.bottom <= height - 4;
    const entries = [];
    for (const anchor of [...anchors].sort(labelPriority)) {
      const point = project(anchor);
      if (!point) continue;
      const parts = used.get(anchor.id);
      const labelBox = onScreen(labelRect(point, parts)) ? labelRect(point, parts) : null;
      const cardBox = showCards && onScreen(cardRect(point, parts)) ? cardRect(point, parts) : null;
      entries.push({ id: anchor.id, dot: point, card: cardBox, label: labelBox });
    }
    const plan = planCards(entries);
    hitRects = new Map();
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    for (const anchor of anchors) {
      const parts = used.get(anchor.id);
      const entry = byId.get(anchor.id);
      const cardOn = plan.cards.has(anchor.id);
      const labelOn = plan.labels.has(anchor.id);
      parts.card?.classList.toggle('is-hidden', !cardOn);
      parts.label?.classList.toggle('is-hidden', !labelOn);
      hitRects.set(anchor.id, cardOn ? entry.card : labelOn ? entry.label : null);
    }
  }

  // 鸟瞰倾斜是相机动画（mapmove 逐帧触发），布局最多每帧一次。
  let layoutQueued = false;
  function queueLayout() {
    if (layoutQueued) return;
    layoutQueued = true;
    requestAnimationFrame(() => { layoutQueued = false; layoutOverlays(); });
  }

  let terrainOpacity = -1;
  function syncTerrain() {
    if (!terrainLayer) return;
    const next = terrainOpacityForZoom(zoomNow());
    if (next === terrainOpacity) return;
    terrainOpacity = next;
    terrainLayer.setOpacity?.(next);
  }

  function ensureTerrainLayer() {
    if (terrainLayer) return terrainLayer;
    const layer = new AMap.ImageLayer({
      url: TERRAIN_URL,
      bounds: new AMap.Bounds(
        [BAIYUN_BOUNDS.minLng, BAIYUN_BOUNDS.minLat],
        [BAIYUN_BOUNDS.maxLng, BAIYUN_BOUNDS.maxLat],
      ),
      zooms: [ZOOM_MIN, ZOOM_MAX],
      visible: true,
      opacity: terrainOpacityForZoom(zoomNow()),
      zIndex: 10,
    });
    // 图片异步解码完成后主动补一次 show/sync：慢网络下偶发首帧没有地形纹理。
    // 回调可能晚于 destroy/切换，先确认这一层仍是当前层。
    layer.on?.('complete', () => {
      if (terrainLayer !== layer) return;
      layer.show?.();
      syncTerrain();
    });
    terrainLayer = layer;
    terrainOpacity = terrainOpacityForZoom(zoomNow());
    return layer;
  }

  // 雾与暗角只压在底图上：插入 .amap-layers（z-index 60），低于高德 marker 容器（120），卡片与标签不受影响。
  function ensureAtmosphere() {
    if (!container) return;
    const host = container.querySelector('.amap-layers') || container;
    if (host.querySelector('.map-atmos')) return;
    const el = document.createElement('div');
    el.className = 'map-atmos';
    host.appendChild(el);
  }

  function applyBirdseye(on) {
    if (birdseye === !!on || !map) { birdseye = !!on; return; }
    birdseye = !!on;
    const center = map.getCenter();
    const lng = num(center, 'getLng'), lat = num(center, 'getLat');
    // 视野已离开白云山时，鸟瞰直接回到全山（作者常在地图被拖走后找山）
    const refit = birdseye && !inBounds(lng, lat);
    if (birdseye) {
      flatView = { lng, lat, zoom: map.getZoom() };
      view = { lng, lat, zoom: Math.max(map.getZoom(), BIRDSEYE_MIN_ZOOM) };
    } else {
      // 回 2D 保持当前中心（可能在鸟瞰里拖过），缩放回到进入鸟瞰前的档位
      view = { lng, lat, zoom: flatView?.zoom ?? map.getZoom() };
      flatView = null;
    }
    clearMarkers();
    map.destroy();
    map = null;
    terrainLayer = null;
    terrainOpacity = -1;
    buildMap(birdseye ? '3D' : '2D');
    if (refit) {
      const bounds = poiBounds(anchors);
      map.setBounds(new AMap.Bounds([bounds.minLng, bounds.minLat], [bounds.maxLng, bounds.maxLat]));
    }
  }

  function clearMarkers() {
    if (map) for (const marker of markers.values()) map.remove(marker);
    markers.clear();
    contents.clear();
  }

  function renderMarkers() {
    clearMarkers();
    if (!map) return;
    for (const anchor of anchors) {
      const content = markerContent(anchor);
      const marker = new AMap.Marker({
        position: new AMap.LngLat(anchor.lng, anchor.lat),
        content,
        anchor: 'top-center',
        offset: new AMap.Pixel(0, 0),
        extData: { anchorId: anchor.id },
      });
      marker.on('click', handleClick);
      markers.set(anchor.id, marker);
      contents.set(anchor.id, content);
      map.add(marker);
    }
    layoutOverlays();
  }

  function stopWatch() {
    if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
  }

  // 首屏就绪（'complete'）才认为加载成功；失败/超时让 init 直接 reject，
  // 否则调用方会在 init 一返回就撤掉遮罩，用户先看 15 秒白屏。
  let firstPaint = { promise: Promise.resolve(), settle: null };

  function fail(code) {
    if (destroyed || reported) return;
    reported = true;
    stopWatch();
    firstPaint.settle?.reject(new Error(code));
    errorCb?.(code);
  }

  // 瓦片级失败：容器内 <img> 报错计数（AMap v2 无瓦片错误事件），外加首屏渲染超时看门狗。
  function watchTiles() {
    container.addEventListener('error', event => {
      // 卡片缩略图也在容器里，只有高德瓦片失败才计入看门狗
      if (!(event.target instanceof HTMLImageElement) || !/amap\.com/i.test(event.target.src)) return;
      tileErrors += 1;
      if (tileErrors >= TILE_ERROR_LIMIT) fail('tile_load_failed');
    }, { capture: true, signal: abort.signal });
    renderTimer = setTimeout(() => fail('map_render_timeout'), RENDER_TIMEOUT_MS);
  }

  // 鸟瞰需要 viewMode:'3D'（2D 下 setPitch 无效），但 3D 模式下高德对视口外
  // 坐标的容器投影不准，B1 对齐门禁过不了；所以常驻 2D，切换时整图重建。
  function buildMap(viewMode) {
    map = new AMap.Map(container, {
      zoom: view?.zoom ?? DEFAULT_ZOOM,
      center: view
        ? [view.lng, view.lat]
        : [(BAIYUN_BOUNDS.minLng + BAIYUN_BOUNDS.maxLng) / 2, (BAIYUN_BOUNDS.minLat + BAIYUN_BOUNDS.maxLat) / 2],
      // 深色底图配合 SRTM 深绿地形（图二方向，2026-11-23 作者确认转向）
      mapStyle: MAP_STYLE,
      viewMode,
      pitch: viewMode === '3D' ? BIRDSEYE_PITCH : 0,
      // 注：2.0 的 skyColor / SkyLayer 在当前构建里不改变画布天空（实测无效果），
      // 天际线由 styles.css 的 .map-atmos 深色渐变压住。
      zooms: [ZOOM_MIN, ZOOM_MAX],
    });
    map.on('complete', () => {
      stopWatch();
      // 首屏完成后强制再确认一次地形层可见/透明度：慢显卡下 ImageLayer 偶发不参与首帧
      terrainLayer?.show?.();
      terrainOpacity = -1;
      syncTerrain();
      layoutOverlays();
      firstPaint.settle?.resolve();
    });
    map.on('zoomend', () => { syncTerrain(); layoutOverlays(); });
    map.on('moveend', layoutOverlays);
    map.on('mapmove', queueLayout);
    map.on('click', handleClick);
    renderMarkers();
    map.add(ensureTerrainLayer());
    ensureAtmosphere();
    container.classList.toggle('is-birdseye', birdseye);
  }

  async function mount() {
    tileErrors = 0;
    reported = false;
    firstPaint = { promise: null, settle: null };
    firstPaint.promise = new Promise((resolve, reject) => { firstPaint.settle = { resolve, reject }; });
    buildMap('2D');
    watchTiles();
    if (['127.0.0.1', 'localhost'].includes(location.hostname)) {
      window.__mapProbe = {
        zoom: zoomNow,
        projectById: id => { const anchor = anchors.find(a => a.id === id); return anchor ? project(anchor) : null; },
        centers: () => centers(),
        pitch: () => map?.getPitch?.() ?? 0,
        birdseye: () => birdseye,
        terrain: () => (terrainLayer ? {
          url: TERRAIN_URL,
          opacity: terrainLayer.getOpacity?.() ?? null,
          zooms: terrainLayer.getZooms?.() ?? null,
          visible: terrainLayer.getVisible?.() ?? null,
        } : null),
      };
    }
    await firstPaint.promise;
  }

  return {
    async init(el) {
      if (!config.amapJsKey) throw new Error('amap_key_required');
      container = el;
      abort = new AbortController();
      destroyed = false;
      AMap = await loadAmap({ key: config.amapJsKey, securityJsCode: config.amapSecurityJsCode });
      await mount();
      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => layoutOverlays());
        resizeObserver.observe(container);
      }
    },
    setAnchors(list) {
      anchors = Array.isArray(list) ? list : [];
      renderMarkers();
    },
    setPreviews(list) {
      previews = list instanceof Map ? list : new Map();
      renderMarkers();
    },
    updateAnchor(anchor) {
      const index = anchors.findIndex(a => a.id === anchor.id);
      if (index >= 0) anchors[index] = anchor; else anchors.push(anchor);
      renderMarkers();
    },
    fitBounds() {
      if (!map) return;
      const bounds = poiBounds(anchors);
      map.setBounds(new AMap.Bounds([bounds.minLng, bounds.minLat], [bounds.maxLng, bounds.maxLat]));
    },
    getZoom: zoomNow,
    getCenter() {
      const center = map?.getCenter?.();
      if (!center) return null;
      return { lng: num(center, 'getLng'), lat: num(center, 'getLat') };
    },
    zoomBy(delta) {
      if (!map) return;
      map.setZoom(clampZoom(map.getZoom() + delta));
    },
    setBirdseye(on = !birdseye) {
      applyBirdseye(on);
    },
    setPicking(on) {
      picking = on;
      container?.classList.toggle('picking', on);
    },
    onPick(cb) { pickCb = cb; },
    onAnchorClick(cb) { anchorCb = cb; },
    // 非 MapLibre 底图没有可点的景点图层：保留空实现以维持适配器契约。
    onPlace() {},
    onError(cb) { errorCb = cb; },
    focusAnchor(id) {
      const anchor = anchors.find(a => a.id === id);
      if (!anchor || !map) return;
      map.setZoomAndCenter(Math.max(map.getZoom(), 15), new AMap.LngLat(anchor.lng, anchor.lat));
    },
    destroy() {
      destroyed = true;
      stopWatch();
      reported = true;
      resizeObserver?.disconnect();
      resizeObserver = null;
      abort?.abort();
      clearMarkers();
      map?.destroy();
      map = null;
      terrainLayer = null;
      terrainOpacity = -1;
      birdseye = false;
      flatView = null;
      container?.classList.remove('is-birdseye');
      if (window.__mapProbe) delete window.__mapProbe;
    },
  };
}
