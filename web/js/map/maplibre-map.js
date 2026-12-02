// MapLibre GL JS 适配器：OpenFreeMap 矢量底图 + AWS Terrarium 真地形。
// 与 stub/amap 同一契约；GCJ-02 ↔ WGS-84 只在这一层转换，数据和接口仍保持 GCJ-02。
import { BAIYUN_BOUNDS, distanceMeters, clampZoom, ZOOM_MIN, ZOOM_MAX } from '../geo.js';
import { heatTier } from './stub-map.js';
import { HIT_RADIUS_PX, labelPriority, placeLabels, resolvePointer } from './hit-test.js';
import { gcj02ToWgs84, wgs84ToGcj02 } from '../datum.js';

export const MAPLIBRE_VERSION = '4.7.1';
export const MAPLIBRE_JS = '/vendor/maplibre-gl.js';
export const MAPLIBRE_CSS = '/vendor/maplibre-gl.css';
export const STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';
export const TERRAIN_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

const DEFAULT_ZOOM = 13;
// 默认视野对的是 POI 密集区（不是整个行政边界），否则地图中心会偏到东侧城区。
const DEFAULT_CENTER_GCJ = { lng: 113.2937, lat: 23.1776 };
// 作者要求：地图只做白云山，最多外扩约 100m。取 12 个 POI 的外接框 + 0.001°。
export const BAIYUN_VIEW_BOUNDS_GCJ = { minLng: 113.279962, minLat: 23.158307, maxLng: 113.307416, maxLat: 23.19688 };
const BIRDSEYE_PITCH = 60;
const TERRAIN_EXAGGERATION = 1.25;
const LOAD_TIMEOUT_MS = 15000;
const CLICK_DEDUPE_MS = 120;
const TERRAIN_SOURCE = 'dem';
const HILLSHADE_LAYER = 'terrain-hillshade';

// 沿途景点的原始 features（WGS），供「同名景点已有点位」时隐藏重复标签。
let landmarkFeatures = [];

const centerWgs = () => gcj02ToWgs84(DEFAULT_CENTER_GCJ.lng, DEFAULT_CENTER_GCJ.lat);
const viewBoundsWgs = () => ({
  sw: gcj02ToWgs84(BAIYUN_VIEW_BOUNDS_GCJ.minLng, BAIYUN_VIEW_BOUNDS_GCJ.minLat),
  ne: gcj02ToWgs84(BAIYUN_VIEW_BOUNDS_GCJ.maxLng, BAIYUN_VIEW_BOUNDS_GCJ.maxLat),
});
// 点击/落点按整个白云山判定：北线景点（茶趣园、明珠湖等）在初始视域 +100m 之外，
// 但仍属于白云山；用视域判定会让这些标签点了没反应。
export const inMountain = (lng, lat) => lng >= BAIYUN_BOUNDS.minLng && lng <= BAIYUN_BOUNDS.maxLng
  && lat >= BAIYUN_BOUNDS.minLat && lat <= BAIYUN_BOUNDS.maxLat;

function loadMaplibre() {
  if (window.maplibregl) return Promise.resolve(window.maplibregl);
  return new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-maplibre]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = MAPLIBRE_CSS;
      link.dataset.maplibre = '1';
      document.head.appendChild(link);
    }
    const existing = document.querySelector('script[data-maplibre]');
    if (existing) {
      existing.addEventListener('load', () => (window.maplibregl ? resolve(window.maplibregl) : reject(new Error('map_load_failed'))), { once: true });
      existing.addEventListener('error', () => reject(new Error('map_load_failed')), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = MAPLIBRE_JS;
    script.async = true;
    script.dataset.maplibre = '1';
    const timer = setTimeout(() => reject(new Error('map_load_timeout')), LOAD_TIMEOUT_MS);
    script.onload = () => {
      clearTimeout(timer);
      if (window.maplibregl) resolve(window.maplibregl);
      else reject(new Error('map_load_failed'));
    };
    script.onerror = () => { clearTimeout(timer); reject(new Error('map_load_failed')); };
    document.head.appendChild(script);
  });
}

function addAttribution(container) {
  const attr = document.createElement('div');
  attr.className = 'map-attr';
  const osm = document.createElement('a');
  osm.href = 'https://www.openstreetmap.org/copyright';
  osm.target = '_blank';
  osm.rel = 'noreferrer';
  osm.textContent = '© OpenStreetMap';
  const ofm = document.createElement('a');
  ofm.href = 'https://openfreemap.org';
  ofm.target = '_blank';
  ofm.rel = 'noreferrer';
  ofm.textContent = 'OpenFreeMap';
  attr.append(osm, document.createTextNode(' · '), ofm, document.createTextNode(' · 地形 SRTM'));
  container.appendChild(attr);
}

// 只改“看起来像图二”的那几类 paint；样式结构变化时 setPaintProperty 失败就跳过。
function applyTerrainStyle(map) {
  const style = map.getStyle();
  const set = (id, prop, value) => { try { map.setPaintProperty(id, prop, value); } catch { /* 样式里没有该属性 */ } };
  for (const layer of style.layers) {
    const id = layer.id;
    if (layer.type === 'background') {
      set(id, 'background-color', '#13261c');
      continue;
    }
    if (layer.type === 'fill') {
      if (/water/i.test(id)) set(id, 'fill-color', '#123a46');
      else if (/landcover|landuse|park|grass|wood|forest|residential|pitch|golf/i.test(id)) set(id, 'fill-color', '#1f4a34');
      continue;
    }
    if (layer.type === 'line') {
      if (/path|track|foot|trail|steps/i.test(id)) {
        set(id, 'line-color', 'rgba(190, 150, 70, 0.55)');
        set(id, 'line-opacity', 0.55);
        set(id, 'line-width', ['interpolate', ['linear'], ['zoom'], 13, 1, 18, 3]);
      } else if (/motorway/i.test(id)) {
        if (/inner/i.test(id)) set(id, 'line-color', '#5c6a60');
        if (/casing/i.test(id)) set(id, 'line-color', 'rgba(8,16,12,0.9)');
        if (/subtle/i.test(id)) set(id, 'line-color', '#1d2a22');
      } else if (/highway_major/i.test(id)) {
        if (/inner/i.test(id)) set(id, 'line-color', '#46544a');
        if (/casing/i.test(id)) set(id, 'line-color', 'rgba(8,16,12,0.9)');
        if (/subtle/i.test(id)) set(id, 'line-color', '#1d2a22');
      } else if (/highway_minor|road_pier/i.test(id)) {
        set(id, 'line-color', '#2e3a32');
      } else if (/waterway/i.test(id)) {
        set(id, 'line-color', '#16323a');
      }
      continue;
    }
    if (layer.type === 'symbol') {
      set(id, 'text-color', '#c7d4ca');
      set(id, 'text-halo-color', '#08120d');
      set(id, 'text-halo-width', 1.1);
    }
  }
}

// 地形：DEM 供 3D 鸟瞰（setTerrain），2D 浮雕用本地烘焙瓦片（z13–16）。
// 烘焙层带高程染色 + 315° 光影，颜色在脚本里定死，运行时不再叠加 hillshade。
const RELIEF_URL = '/data/relief/{z}/{x}/{y}.png';
const RELIEF_MIN_ZOOM = 13;
const RELIEF_MAX_ZOOM = 16;

function reliefBounds() {
  const view = viewBoundsWgs();
  const pad = 0.008;
  return [
    Math.min(view.sw.lng, view.ne.lng) - pad,
    Math.min(view.sw.lat, view.ne.lat) - pad,
    Math.max(view.sw.lng, view.ne.lng) + pad,
    Math.max(view.sw.lat, view.ne.lat) + pad,
  ];
}

function addTerrain(map, tiles = TERRAIN_TILES) {
  if (!map.getSource(TERRAIN_SOURCE)) {
    map.addSource(TERRAIN_SOURCE, {
      type: 'raster-dem',
      tiles: [tiles],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: 14,
    });
  }
  if (map.getSource('relief')) return;
  map.addSource('relief', {
    type: 'raster',
    tiles: [RELIEF_URL],
    tileSize: 256,
    minzoom: RELIEF_MIN_ZOOM,
    maxzoom: RELIEF_MAX_ZOOM,
    bounds: reliefBounds(),
  });
  // 插在第一条线之前：浮雕压在 land/water 之上、道路与地名之下。
  const firstLine = map.getStyle().layers.find(layer => layer.type === 'line')?.id;
  map.addLayer({
    id: HILLSHADE_LAYER,
    type: 'raster',
    source: 'relief',
    paint: {
      'raster-opacity': 1,
      'raster-fade-duration': 0,
      'raster-resampling': 'linear',
    },
  }, firstLine);
}

async function addRoutes(map) {
  try {
    const response = await fetch('/data/routes.json');
    if (!response.ok) return;
    const data = await response.json();
    const routes = Array.isArray(data.routes) ? data.routes : [];
    if (!routes.length) return;
    const lineFeatures = routes.map(route => ({
      type: 'Feature',
      properties: { id: route.id, name: route.name, color: route.color, label: route.label },
      geometry: route.geometry,
    }));
    map.addSource('hiking-routes', { type: 'geojson', data: { type: 'FeatureCollection', features: lineFeatures } });
    map.addLayer({
      id: 'hiking-route-casing',
      type: 'line',
      source: 'hiking-routes',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#08120d', 'line-width': 6.5, 'line-opacity': 0.9 },
    });
    map.addLayer({
      id: 'hiking-route-line',
      type: 'line',
      source: 'hiking-routes',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': 3.2, 'line-opacity': 0.95 },
    });
    // 沿途景点：小字号、无底板，交给 MapLibre 做碰撞避让
    try {
      const landmarkResponse = await fetch('/data/landmarks.json');
      if (landmarkResponse.ok) {
        const landmarkData = await landmarkResponse.json();
        const features = (landmarkData.landmarks ?? []).map(item => ({
          type: 'Feature',
          properties: { name: item.name, route: item.route },
          geometry: { type: 'Point', coordinates: [item.lng, item.lat] },
        }));
        if (features.length) {
          landmarkFeatures = features;
          map.addSource('landmarks', { type: 'geojson', data: { type: 'FeatureCollection', features } });
          map.addLayer({
            id: 'landmark-labels',
            type: 'symbol',
            source: 'landmarks',
            filter: ['!=', ['get', 'covered'], true],
            layout: {
              'text-field': ['get', 'name'],
              'text-font': ['Noto Sans Regular'],
              'text-size': 11,
              'text-anchor': 'center',
              'text-allow-overlap': false,
              'text-ignore-placement': false,
              'text-padding': 2,
            },
            paint: {
              'text-color': '#ded8c9',
              'text-halo-color': '#0b1210',
              'text-halo-width': 1.3,
            },
          });
        }
      }
    } catch { /* 景点标注失败不影响线路 */ }

    const labelFeatures = [];
    for (const route of routes) {
      if (route.labelPoint) {
        labelFeatures.push({
          type: 'Feature',
          properties: { label: route.label, kind: 'route' },
          geometry: { type: 'Point', coordinates: route.labelPoint },
        });
      }
      const start = route.geometry?.coordinates?.[0];
      if (start) {
        labelFeatures.push({
          type: 'Feature',
          properties: { label: route.from, kind: 'gate' },
          geometry: { type: 'Point', coordinates: start },
        });
      }
    }
    map.addSource('hiking-route-labels', { type: 'geojson', data: { type: 'FeatureCollection', features: labelFeatures } });
    map.addLayer({
      id: 'hiking-route-labels',
      type: 'symbol',
      source: 'hiking-route-labels',
      layout: {
        'text-field': ['get', 'label'],
        'text-font': ['Noto Sans Regular'],
        'text-size': ['case', ['==', ['get', 'kind'], 'gate'], 12, 11],
        'text-offset': [0, -1.1],
        'text-anchor': 'bottom',
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: {
        'text-color': '#fff4e2',
        'text-halo-color': '#08120d',
        'text-halo-width': 2,
      },
    });
  } catch { /* 线路是增强层，失败不阻塞地图 */ }
}


export function createMaplibreMap(config = {}) {
  let maplibregl, map, container, layer, atmos, resizeObserver;
  let anchors = [];
  let hitRects = new Map();
  let markers = new Map();
  const wgsCache = new Map();
  let pickCb = null, anchorCb = null, errorCb = null, placeCb = null;
  let picking = false, birdseye = false, destroyed = false;
  let lastDispatch = 0;
  let layoutQueued = false;

  const zoomNow = () => (typeof map?.getZoom === 'function' ? map.getZoom() : DEFAULT_ZOOM);

  const anchorWgs = anchor => {
    const key = `${anchor.lng},${anchor.lat}`;
    let cached = wgsCache.get(key);
    if (!cached) {
      cached = gcj02ToWgs84(Number(anchor.lng), Number(anchor.lat));
      wgsCache.set(key, cached);
    }
    return cached;
  };

  function project(anchor) {
    if (!map) return null;
    const wgs = anchorWgs(anchor);
    const pixel = map.project([wgs.lng, wgs.lat]);
    return pixel && Number.isFinite(pixel.x) && Number.isFinite(pixel.y) ? { x: pixel.x, y: pixel.y } : null;
  }

  function centers() {
    const list = [];
    if (!container) return list;
    const width = container.clientWidth, height = container.clientHeight;
    for (const anchor of anchors) {
      // spot 的视觉是 MapLibre 景点标签，不生成 DOM 圆点/标签。
      if (anchor.kind === 'spot') continue;
      const point = project(anchor);
      if (!point || point.x < -40 || point.x > width + 40 || point.y < -40 || point.y > height + 40) continue;
      list.push({ id: anchor.id, kind: anchor.kind, x: point.x, y: point.y, label: hitRects.get(anchor.id) ?? null });
    }
    return list;
  }

  function buildMarker(anchor) {
    const el = document.createElement('div');
    el.className = `marker ${anchor.kind === 'free' ? 'free' : 'poi'} ${heatTier(anchor.cardCount)}`;
    el.dataset.anchorId = anchor.id;
    el.title = anchor.name;
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', `${anchor.name}${anchor.cardCount ? `，${anchor.cardCount} 条留言` : '，暂无留言'}`);
    el.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (!picking) anchorCb?.(anchor.id);
    });
    const dot = document.createElement('span');
    dot.className = 'dot';
    const glow = document.createElement('span');
    glow.className = 'glow';
    dot.appendChild(glow);
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = anchor.coordNote ? `${anchor.name} · ${anchor.coordNote}` : anchor.name;
    el.append(dot, label);
    return el;
  }

  function positionAll() {
    if (!container) return;
    const width = container.clientWidth, height = container.clientHeight;
    for (const anchor of anchors) {
      const el = markers.get(anchor.id);
      if (!el) continue;
      const point = project(anchor);
      const off = !point || point.x < -300 || point.x > width + 300 || point.y < -300 || point.y > height + 300;
      el.style.visibility = off ? 'hidden' : '';
      if (off) continue;
      el.style.left = `${point.x}px`;
      el.style.top = `${point.y}px`;
    }
  }

  // 四个候选位：下 / 上 / 右 / 左。超出视口的候选位直接为 null，交给下一个位置。
  function labelBoxes(point, width, height, dotHeight, onScreen) {
    if (!width || !height) return null;
    const half = dotHeight / 2;
    const gap = 3;
    const cx = point.x - width / 2;
    const cy = point.y - height / 2;
    const boxes = {
      below: { left: cx, right: cx + width, top: point.y + half + gap, bottom: point.y + half + gap + height },
      above: { left: cx, right: cx + width, top: point.y - half - gap - height, bottom: point.y - half - gap },
      right: { left: point.x + half + 5, right: point.x + half + 5 + width, top: cy, bottom: cy + height },
      left: { left: point.x - half - 5 - width, right: point.x - half - 5, top: cy, bottom: cy + height },
    };
    for (const key of Object.keys(boxes)) if (!onScreen(boxes[key])) boxes[key] = null;
    return boxes;
  }

  function layoutOverlays() {
    if (!map || destroyed || !container) return;
    positionAll();
    const width = container.clientWidth, height = container.clientHeight;
    const onScreen = rect => rect && rect.left >= 4 && rect.right <= width - 4 && rect.top >= 4 && rect.bottom <= height - 4;
    const used = new Map();
    for (const anchor of anchors) {
      const el = markers.get(anchor.id);
      if (!el) continue;
      const label = el.querySelector('.label');
      label?.classList.remove('is-hidden');
      el.classList.remove('label-below', 'label-above', 'label-right', 'label-left');
      used.set(anchor.id, { label, dotHeight: el.querySelector('.dot')?.offsetHeight || 14 });
    }
    const sorted = [...anchors].sort(labelPriority);
    const entries = [];
    for (const anchor of sorted) {
      const point = project(anchor);
      if (!point) continue;
      const parts = used.get(anchor.id);
      if (!parts) continue;
      const boxes = labelBoxes(point, parts.label?.offsetWidth, parts.label?.offsetHeight, parts.dotHeight, onScreen);
      entries.push({ id: anchor.id, dot: point, boxes });
    }
    const { placements, hidden } = placeLabels(entries);
    const hiddenSet = new Set(hidden);
    hitRects = new Map();
    const boxesById = new Map(entries.map(entry => [entry.id, entry.boxes]));
    for (const anchor of anchors) {
      const el = markers.get(anchor.id);
      const parts = used.get(anchor.id);
      const placement = placements.get(anchor.id) ?? null;
      const labelOn = !hiddenSet.has(anchor.id);
      parts?.label?.classList.toggle('is-hidden', !labelOn);
      if (placement) el?.classList.add(`label-${placement}`);
      // 标签放不下的点退回一颗 5px 小圆点：仍然可见、可点，不再是一个透明热区。
      el?.classList.toggle('is-unlabeled', !labelOn);
      hitRects.set(anchor.id, labelOn ? (boxesById.get(anchor.id)?.[placement] ?? null) : null);
    }
  }

  let posQueued = false;
  function queuePosition() {
    if (posQueued) return;
    posQueued = true;
    requestAnimationFrame(() => { posQueued = false; positionAll(); });
  }

  function queueLayout() {
    if (layoutQueued) return;
    layoutQueued = true;
    requestAnimationFrame(() => { layoutQueued = false; layoutOverlays(); });
  }

  function renderMarkers() {
    if (!layer) return;
    const wanted = new Set();
    for (const anchor of anchors) {
      if (anchor.kind === 'spot') continue;
      wanted.add(anchor.id);
      let el = markers.get(anchor.id);
      if (!el) {
        el = buildMarker(anchor);
        markers.set(anchor.id, el);
        layer.appendChild(el);
      } else {
        el.className = `marker ${anchor.kind === 'free' ? 'free' : 'poi'} ${heatTier(anchor.cardCount)}`;
        el.title = anchor.name;
        el.setAttribute('aria-label', `${anchor.name}${anchor.cardCount ? `，${anchor.cardCount} 条留言` : '，暂无留言'}`);
        const label = el.querySelector('.label');
        if (label) label.textContent = anchor.coordNote ? `${anchor.name} · ${anchor.coordNote}` : anchor.name;
      }
    }
    for (const [id, el] of markers) {
      if (wanted.has(id)) continue;
      el.remove();
      markers.delete(id);
    }
    layoutOverlays();
  }

  // 点到底图/沿途景点标签：取标签自身的坐标而非点击像素，交给上层决定开线程还是新落一钉。
  const PLACE_LAYER_DENY = /road|street|highway|water|waterway|rail|airport|hiking-route/i;
  function hitPlace(point) {
    if (!map || !placeCb) return;
    let features = [];
    try { features = map.queryRenderedFeatures([point.x, point.y]); } catch { return; }
    const feature = features.find(item => item.geometry?.type === 'Point'
      && !PLACE_LAYER_DENY.test(item.layer?.id ?? '')
      && (item.properties?.name || item.properties?.['name:zh']));
    if (!feature) return;
    const [lng, lat] = feature.geometry.coordinates;
    const gcj = wgs84ToGcj02(Number(lng), Number(lat));
    if (!inMountain(gcj.lng, gcj.lat)) return;
    placeCb({ name: feature.properties.name || feature.properties['name:zh'], lng: gcj.lng, lat: gcj.lat });
  }

  function dispatch(point, lngLat) {
    if (destroyed) return;
    const stamp = Date.now();
    if (stamp - lastDispatch < CLICK_DEDUPE_MS) return;
    lastDispatch = stamp;
    const action = resolvePointer({ candidates: centers(), point, radius: HIT_RADIUS_PX, picking });
    if (action.type === 'anchor') { anchorCb?.(action.anchorId); return; }
    if (!lngLat) return;
    if (picking) {
      const gcj = wgs84ToGcj02(Number(lngLat.lng), Number(lngLat.lat));
      if (!inMountain(gcj.lng, gcj.lat)) return;
      pickCb?.(gcj);
      return;
    }
    hitPlace(point);
  }

  function onMapClick(event) {
    if (!event?.point || !event?.lngLat) return;
    dispatch({ x: event.point.x, y: event.point.y }, { lng: event.lngLat.lng, lat: event.lngLat.lat });
  }

  function onLayerClick(event) {
    if (!map || !container) return;
    const rect = container.getBoundingClientRect();
    const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const lngLat = map.unproject([point.x, point.y]);
    dispatch(point, lngLat ? { lng: lngLat.lng, lat: lngLat.lat } : null);
  }

  // 同一个景点已经有点位（例如在「松涛别院」发过言，生成了同名锚点）时，
  // 隐藏底下的沿途景点标签，避免同一个名字出现两次。
  function syncLandmarkCoverage() {
    if (!map || !landmarkFeatures.length) return;
    const source = map.getSource('landmarks');
    if (!source || typeof source.setData !== 'function') return;
    const features = landmarkFeatures.map(feature => {
      const [lng, lat] = feature.geometry.coordinates;
      const gcj = wgs84ToGcj02(lng, lat);
      const covered = anchors.some(anchor => anchor.kind !== 'spot' && anchor.name === feature.properties.name
        && distanceMeters(gcj.lng, gcj.lat, anchor.lng, anchor.lat) < 200);
      return covered ? { ...feature, properties: { ...feature.properties, covered: true } } : feature;
    });
    source.setData({ type: 'FeatureCollection', features });
  }

  async function init(el) {
    if (!config.maplibreStyleUrl && !STYLE_URL) throw new Error('map_load_failed');
    container = el;
    container.innerHTML = '';
    container.classList.add('is-maplibre');
    destroyed = false;
    maplibregl = await loadMaplibre();
    const center = centerWgs();
    const view = viewBoundsWgs();
    const viewBounds = [[view.sw.lng, view.sw.lat], [view.ne.lng, view.ne.lat]];
    map = new maplibregl.Map({
      container,
      style: config.maplibreStyleUrl || STYLE_URL,
      center: [center.lng, center.lat],
      zoom: DEFAULT_ZOOM,
      minZoom: 13,
      maxZoom: ZOOM_MAX,
      pitch: 0,
      attributionControl: false,
      antialias: true,
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('map_load_timeout')), LOAD_TIMEOUT_MS);
      map.once('load', async () => {
        clearTimeout(timer);
        try {
          applyTerrainStyle(map);
          addTerrain(map, config.terrainTiles || TERRAIN_TILES);
          await addRoutes(map);
          addAttribution(container);
          map.resize();
          map.fitBounds(viewBounds, { padding: 16, duration: 0 });
          resolve();
        } catch {
          reject(new Error('map_load_failed'));
        }
      });
    });
    layer = document.createElement('div');
    layer.className = 'marker-layer';
    container.appendChild(layer);
    layer.addEventListener('click', onLayerClick);
    atmos = document.createElement('div');
    atmos.className = 'map-atmos';
    container.appendChild(atmos);
    map.on('click', onMapClick);
    map.on('move', queuePosition);
    map.on('zoom', queuePosition);
    map.on('rotate', queuePosition);
    map.on('pitch', queuePosition);
    map.on('moveend', layoutOverlays);
    map.on('zoomend', layoutOverlays);
    map.on('idle', layoutOverlays);
    map.on('resize', layoutOverlays);
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => { map.resize(); layoutOverlays(); });
      resizeObserver.observe(container);
    }
    if (['127.0.0.1', 'localhost'].includes(location.hostname)) {
      window.__mapProbe = {
        provider: 'maplibre',
        zoom: zoomNow,
        handle: () => map,
        picking: on => { picking = Boolean(on); container?.classList.toggle('picking', picking); },
        projectById: id => { const anchor = anchors.find(a => a.id === id); return anchor ? project(anchor) : null; },
        centers: () => centers(),
        pitch: () => map?.getPitch?.() ?? 0,
        birdseye: () => birdseye,
        terrain: () => ({
          url: config.maplibreStyleUrl || STYLE_URL,
          opacity: 1,
          zooms: [ZOOM_MIN, ZOOM_MAX],
          visible: Boolean(map?.getLayer?.(HILLSHADE_LAYER)),
          hillshade: Boolean(map?.getLayer?.(HILLSHADE_LAYER)),
          terrain: Boolean(map?.getTerrain?.()),
        }),
        hikes: () => ({
          routes: Boolean(map?.getLayer?.('hiking-route-line')),
          routeLabels: Boolean(map?.getLayer?.('hiking-route-labels')),
          landmarks: Boolean(map?.getLayer?.('landmark-labels')),
        }),
      };
    }
    renderMarkers();
  }

  return {
    init,
    setAnchors(list) {
      anchors = Array.isArray(list) ? list : [];
      renderMarkers();
      syncLandmarkCoverage();
    },
    setPreviews() {
      // 作者要求：地图上只留地名，不显示最新评论卡片
    },
    updateAnchor(anchor) {
      const index = anchors.findIndex(a => a.id === anchor.id);
      if (index >= 0) anchors[index] = anchor; else anchors.push(anchor);
      renderMarkers();
      syncLandmarkCoverage();
    },
    fitBounds() {
      if (!map) return;
      const pois = anchors.filter(a => a.kind === 'poi' && Number.isFinite(a.lng) && Number.isFinite(a.lat));
      if (!pois.length) {
        const sw = gcj02ToWgs84(BAIYUN_BOUNDS.minLng, BAIYUN_BOUNDS.minLat);
        const ne = gcj02ToWgs84(BAIYUN_BOUNDS.maxLng, BAIYUN_BOUNDS.maxLat);
        map.fitBounds([[sw.lng, sw.lat], [ne.lng, ne.lat]], { padding: 32, duration: 0 });
        return;
      }
      const minLng = Math.min(...pois.map(a => a.lng));
      const minLat = Math.min(...pois.map(a => a.lat));
      const maxLng = Math.max(...pois.map(a => a.lng));
      const maxLat = Math.max(...pois.map(a => a.lat));
      const sw = gcj02ToWgs84(minLng, minLat);
      const ne = gcj02ToWgs84(maxLng, maxLat);
      map.fitBounds([[sw.lng, sw.lat], [ne.lng, ne.lat]], { padding: 32, duration: 0 });
    },
    getZoom: zoomNow,
    getCenter() {
      const center = map?.getCenter?.();
      if (!center) return null;
      return wgs84ToGcj02(center.lng, center.lat);
    },
    zoomBy(delta) {
      if (!map) return;
      map.setZoom(clampZoom(map.getZoom() + delta));
    },
    setBirdseye(on = !birdseye) {
      if (!map) return;
      birdseye = Boolean(on);
      try {
        if (birdseye) map.setTerrain({ source: TERRAIN_SOURCE, exaggeration: TERRAIN_EXAGGERATION });
        else map.setTerrain(null);
      } catch {
        // 地形瓦片不可用时保持 2D，不遮整张地图
        birdseye = false;
        console.warn('terrain_unavailable');
      }
      map.easeTo({ pitch: birdseye ? BIRDSEYE_PITCH : 0, duration: 700 });
      container?.classList.toggle('is-birdseye', birdseye);
    },
    setPicking(on) {
      picking = Boolean(on);
      container?.classList.toggle('picking', picking);
    },
    onPick(cb) { pickCb = cb; },
    onAnchorClick(cb) { anchorCb = cb; },
    onPlace(cb) { placeCb = cb; },
    onError(cb) { errorCb = cb; },
    focusAnchor(id) {
      const anchor = anchors.find(a => a.id === id);
      if (!anchor || !map) return;
      const wgs = anchorWgs(anchor);
      map.easeTo({ center: [wgs.lng, wgs.lat], zoom: Math.max(map.getZoom(), 15), duration: 500 });
    },
    destroy() {
      destroyed = true;
      resizeObserver?.disconnect();
      resizeObserver = null;
      map?.off?.('click', onMapClick);
      map?.remove?.();
      map = null;
      layer = null;
      atmos = null;
      markers.clear();
      hitRects = new Map();
      wgsCache.clear();
      container?.classList.remove('is-birdseye', 'picking', 'is-maplibre');
      if (container) container.innerHTML = '';
      if (window.__mapProbe) delete window.__mapProbe;
    },
  };
}
