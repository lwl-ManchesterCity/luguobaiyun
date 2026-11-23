// 高德 JS API v2 适配器：与 stub 同契约。Key 由作者填在 config.js（前端公开值，靠域名白名单防盗用）。
import { BAIYUN_BOUNDS, clampZoom, ZOOM_MIN, ZOOM_MAX } from '../geo.js';
import { heatTier } from './stub-map.js';
import { HIT_RADIUS_PX, labelPriority, planLabels, resolvePointer } from './hit-test.js';

export const AMAP_VERSION = '2.0';
const DEFAULT_ZOOM = 13;
const LOAD_TIMEOUT_MS = 12000;
const RENDER_TIMEOUT_MS = 15000;
const TILE_ERROR_LIMIT = 4;
const CLICK_DEDUPE_MS = 120;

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
      list.push({ id: anchor.id, kind: anchor.kind, x: point.x, y: point.y, label: labelRect(anchor, point) });
    }
    return list;
  }

  // 标签在圆点下方：dot 高度 + 2px 间距（与 styles.css 的 flex 间距一致）。
  function labelRect(anchor, point) {
    const el = contents.get(anchor.id);
    const label = el?.querySelector('.label');
    if (!label || label.classList.contains('is-hidden')) return null;
    const dotHeight = el.querySelector('.dot')?.offsetHeight || 14;
    const width = label.offsetWidth, height = label.offsetHeight;
    if (!width) return null;
    const top = point.y + dotHeight / 2 + 2;
    return { left: point.x - width / 2, right: point.x + width / 2, top, bottom: top + height };
  }

  // 圆点中心对齐坐标点：AMap 的 anchor:'top-center' 把内容盒顶部中点放在坐标上，
  // 再上移半个圆点（--dot 与 stub 同源，见 styles.css）。
  function markerContent(anchor) {
    const el = document.createElement('div');
    el.className = `marker ${anchor.kind === 'free' ? 'free' : 'poi'} ${heatTier(anchor.cardCount)}`;
    el.dataset.anchorId = anchor.id;
    el.style.position = 'relative';
    el.style.transform = 'translateY(calc(var(--dot) / -2))';
    const dot = document.createElement('span');
    dot.className = 'dot';
    const glow = document.createElement('span');
    glow.className = 'glow';
    dot.appendChild(glow);
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = anchor.name;
    el.append(dot, label);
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

  // AMap 没有碰撞 API：用屏幕坐标投影 + 与 stub 同一套占位逻辑（含他人圆点热区）。
  function layoutLabels() {
    if (!map || destroyed) return;
    for (const anchor of anchors) contents.get(anchor.id)?.querySelector('.label')?.classList.remove('is-hidden');
    const entries = [];
    for (const anchor of [...anchors].sort(labelPriority)) {
      const point = project(anchor);
      if (!point) continue;
      const rect = labelRect(anchor, point);
      if (!rect) continue;
      entries.push({ id: anchor.id, label: rect, dot: point });
    }
    const hidden = new Set(planLabels(entries));
    for (const anchor of anchors) {
      contents.get(anchor.id)?.querySelector('.label')?.classList.toggle('is-hidden', hidden.has(anchor.id));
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
    layoutLabels();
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
      if (!(event.target instanceof HTMLImageElement)) return;
      tileErrors += 1;
      if (tileErrors >= TILE_ERROR_LIMIT) fail('tile_load_failed');
    }, { capture: true, signal: abort.signal });
    renderTimer = setTimeout(() => fail('map_render_timeout'), RENDER_TIMEOUT_MS);
  }

  async function mount() {
    tileErrors = 0;
    reported = false;
    firstPaint = { promise: null, settle: null };
    firstPaint.promise = new Promise((resolve, reject) => { firstPaint.settle = { resolve, reject }; });
    map = new AMap.Map(container, {
      zoom: DEFAULT_ZOOM,
      center: [(BAIYUN_BOUNDS.minLng + BAIYUN_BOUNDS.maxLng) / 2, (BAIYUN_BOUNDS.minLat + BAIYUN_BOUNDS.maxLat) / 2],
      mapStyle: 'amap://styles/dark',
      viewMode: '2D',
      zooms: [ZOOM_MIN, ZOOM_MAX],
    });
    map.on('complete', () => { stopWatch(); layoutLabels(); firstPaint.settle?.resolve(); });
    map.on('zoomend', layoutLabels);
    map.on('moveend', layoutLabels);
    map.on('click', handleClick);
    watchTiles();
    renderMarkers();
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
        resizeObserver = new ResizeObserver(() => layoutLabels());
        resizeObserver.observe(container);
      }
    },
    setAnchors(list) {
      anchors = Array.isArray(list) ? list : [];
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
    zoomBy(delta) {
      if (!map) return;
      map.setZoom(clampZoom(map.getZoom() + delta));
    },
    setPicking(on) {
      picking = on;
      container?.classList.toggle('picking', on);
    },
    onPick(cb) { pickCb = cb; },
    onAnchorClick(cb) { anchorCb = cb; },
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
    },
  };
}
