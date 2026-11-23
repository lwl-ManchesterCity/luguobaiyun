// 本地夹具坐标来源：真实坐标（amap-poi/作者手动补）优先，pending 才回退示意坐标。
export const REAL_SOURCES = new Set(['amap-poi', 'manual', 'author-pick']);

const finite = (lng, lat) => Number.isFinite(lng) && Number.isFinite(lat);

export function poiCoordinate(poi) {
  if (finite(poi?.lng, poi?.lat) && REAL_SOURCES.has(poi?.coordinateSource)) {
    return { lng: poi.lng, lat: poi.lat, coordSource: poi.coordinateSource };
  }
  if (finite(poi?.stub?.lng, poi?.stub?.lat)) {
    return { lng: poi.stub.lng, lat: poi.stub.lat, coordSource: 'stub' };
  }
  return null;
}

export function freeCoordinate(free) {
  if (finite(free?.stub?.lng, free?.stub?.lat)) {
    return { lng: free.stub.lng, lat: free.stub.lat, coordSource: 'stub' };
  }
  return null;
}