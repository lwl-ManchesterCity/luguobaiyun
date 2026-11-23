export const BAIYUN_BOUNDS = { minLng: 113.27, minLat: 23.14, maxLng: 113.35, maxLat: 23.21 };
export const FREE_PIN_REUSE_METERS = 10;
export const ZOOM_MIN = 12;
export const ZOOM_MAX = 19;

export const clampZoom = zoom => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));

export function inBounds(lng, lat) {
  return Number.isFinite(lng) && Number.isFinite(lat)
    && lng >= BAIYUN_BOUNDS.minLng && lng <= BAIYUN_BOUNDS.maxLng
    && lat >= BAIYUN_BOUNDS.minLat && lat <= BAIYUN_BOUNDS.maxLat;
}

export function distanceMeters(lng1, lat1, lng2, lat2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function snapRadiusMeters(zoom) {
  if (zoom >= 16) return 30;
  if (zoom >= 14) return 60;
  return 120;
}

export function resolveTarget({ lng, lat, zoom, anchors }) {
  if (!inBounds(lng, lat)) return { type: 'out_of_bounds' };
  const radius = snapRadiusMeters(zoom);
  let best = null;
  for (const anchor of anchors) {
    if (anchor.kind !== 'poi') continue;
    const d = distanceMeters(lng, lat, anchor.lng, anchor.lat);
    if (d <= radius && (!best || d < best.distance)) best = { type: 'poi', anchorId: anchor.id, distance: d };
  }
  if (best) return best;
  for (const anchor of anchors) {
    if (anchor.kind !== 'free') continue;
    const d = distanceMeters(lng, lat, anchor.lng, anchor.lat);
    if (d <= FREE_PIN_REUSE_METERS) return { type: 'free_nearby', anchorId: anchor.id, distance: d };
  }
  return { type: 'free_new' };
}