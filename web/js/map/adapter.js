// MapAdapter 接口（MapLibre / 高德 / stub 共同遵守）：
// init(container) / setAnchors(anchors) / updateAnchor(anchor) / fitBounds()
// getZoom() / zoomBy(delta) / setPicking(bool) / onPick(cb) / onAnchorClick(cb)
// onError(cb) / onPlace(cb) 可选：点亮非锚点地名 / focusAnchor(id) / destroy()
import { config } from '../config.js';
import { createStubMap } from './stub-map.js';
import { createAmapMap } from './amap-map.js';
import { createMaplibreMap } from './maplibre-map.js';

export function createMapAdapter() {
  if (config.mapProvider === 'maplibre') return createMaplibreMap(config);
  return config.mapProvider === 'amap' ? createAmapMap(config) : createStubMap();
}