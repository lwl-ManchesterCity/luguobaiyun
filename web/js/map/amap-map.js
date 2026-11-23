// 高德 JS API v2 适配器骨架：Key 到位后把 config.mapProvider 改为 'amap' 并填入公开 JS Key（需域名白名单）
import { BAIYUN_BOUNDS } from '../geo.js';
import { heatTier } from './stub-map.js';

function loadAmap(key) {
  return new Promise((resolve, reject) => {
    if (window.AMap) { resolve(window.AMap); return; }
    const script = document.createElement('script');
    script.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(key)}`;
    script.onload = () => window.AMap ? resolve(window.AMap) : reject(new Error('map_load_failed'));
    script.onerror = () => reject(new Error('map_load_failed'));
    document.head.appendChild(script);
  });
}

export function createAmapMap(config) {
  let map, AMap, container;
  let anchors = [];
  const markers = new Map();
  let pickCb = null, anchorCb = null, picking = false;

  function markerContent(anchor) {
    const el = document.createElement('div');
    el.className = `marker ${anchor.kind === 'free' ? 'free' : 'poi'} ${heatTier(anchor.cardCount)}`;
    el.style.position = 'relative';
    el.style.transform = 'translate(-50%, -100%)';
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

  function buildMarker(anchor) {
    const marker = new AMap.Marker({
      position: new AMap.LngLat(anchor.lng, anchor.lat),
      content: markerContent(anchor),
      offset: new AMap.Pixel(0, 0),
      anchor: 'bottom-center',
    });
    marker.on('click', () => anchorCb?.(anchor.id));
    return marker;
  }

  return {
    async init(el) {
      if (!config.amapJsKey) throw new Error('amap_key_required');
      container = el;
      AMap = await loadAmap(config.amapJsKey);
      map = new AMap.Map(container, {
        zoom: 13,
        center: [(BAIYUN_BOUNDS.minLng + BAIYUN_BOUNDS.maxLng) / 2, (BAIYUN_BOUNDS.minLat + BAIYUN_BOUNDS.maxLat) / 2],
        mapStyle: 'amap://styles/dark',
        viewMode: '2D',
      });
      map.on('click', event => {
        if (!picking) return;
        pickCb?.({ lng: event.lnglat.getLng(), lat: event.lnglat.getLat() });
      });
    },
    setAnchors(list) {
      anchors = list;
      for (const marker of markers.values()) map.remove(marker);
      markers.clear();
      for (const anchor of anchors) {
        const marker = buildMarker(anchor);
        markers.set(anchor.id, marker);
        map.add(marker);
      }
    },
    updateAnchor(anchor) {
      const index = anchors.findIndex(a => a.id === anchor.id);
      if (index >= 0) anchors[index] = anchor; else anchors.push(anchor);
      const old = markers.get(anchor.id);
      if (old) map.remove(old);
      const marker = buildMarker(anchor);
      markers.set(anchor.id, marker);
      map.add(marker);
    },
    fitBounds() {
      map.setBounds(new AMap.Bounds(
        [BAIYUN_BOUNDS.minLng, BAIYUN_BOUNDS.minLat],
        [BAIYUN_BOUNDS.maxLng, BAIYUN_BOUNDS.maxLat],
      ));
    },
    getZoom: () => map.getZoom(),
    zoomBy(delta) { map.setZoom(map.getZoom() + delta); },
    setPicking(on) {
      picking = on;
      container.classList.toggle('picking', on);
    },
    onPick(cb) { pickCb = cb; },
    onAnchorClick(cb) { anchorCb = cb; },
    focusAnchor(id) {
      const anchor = anchors.find(a => a.id === id);
      if (!anchor) return;
      map.setZoomAndCenter(Math.max(map.getZoom(), 15), [anchor.lng, anchor.lat]);
    },
    destroy() { map?.destroy(); },
  };
}