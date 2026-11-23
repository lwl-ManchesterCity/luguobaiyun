// MapAdapter 接口（高德与 stub 共同遵守）：
// init(container) / setAnchors(anchors) / updateAnchor(anchor) / fitBounds()
// getZoom() / zoomBy(delta) / setPicking(bool) / onPick(cb) / onAnchorClick(cb)
// onError(cb) / focusAnchor(id) / destroy()
import { config } from '../config.js';
import { createStubMap } from './stub-map.js';
import { createAmapMap } from './amap-map.js';

export function createMapAdapter() {
  return config.mapProvider === 'amap' ? createAmapMap(config) : createStubMap();
}