// GCJ-02（高德/国测局）与 WGS-84 的互转。只在 MapLibre 适配层使用：
// 索引、发布、管理写回仍然全部是 GCJ-02，地图上的显示/点选临时转成 WGS-84。
const PI = Math.PI;
const A = 6378245.0;
const EE = 0.00669342162296594323;

export function outOfChina(lng, lat) {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x, y) {
  let ret = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
  ret += (20 * Math.sin(y * PI) + 40 * Math.sin(y / 3 * PI)) * 2 / 3;
  ret += (160 * Math.sin(y / 12 * PI) + 320 * Math.sin(y * PI / 30)) * 2 / 3;
  return ret;
}

function transformLng(x, y) {
  let ret = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
  ret += (20 * Math.sin(x * PI) + 40 * Math.sin(x / 3 * PI)) * 2 / 3;
  ret += (150 * Math.sin(x / 12 * PI) + 300 * Math.sin(x / 30 * PI)) * 2 / 3;
  return ret;
}

export function wgs84ToGcj02(lng, lat) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || outOfChina(lng, lat)) return { lng, lat };
  const dLat = transformLat(lng - 105, lat - 35);
  const dLng = transformLng(lng - 105, lat - 35);
  const radLat = lat / 180 * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  const mLat = (dLat * 180) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI);
  const mLng = (dLng * 180) / (A / sqrtMagic * Math.cos(radLat) * PI);
  return { lng: lng + mLng, lat: lat + mLat };
}

// 正向公式没有解析逆；迭代 3 次即可把往返误差压到厘米级。
export function gcj02ToWgs84(lng, lat) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || outOfChina(lng, lat)) return { lng, lat };
  let wlng = lng;
  let wlat = lat;
  for (let i = 0; i < 3; i++) {
    const g = wgs84ToGcj02(wlng, wlat);
    wlng += lng - g.lng;
    wlat += lat - g.lat;
  }
  return { lng: wlng, lat: wlat };
}
