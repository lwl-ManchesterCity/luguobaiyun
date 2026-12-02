// mapProvider: 'maplibre' 用 OpenFreeMap 矢量底图 + AWS 真地形（无 Key）；
// 'amap' 用高德 JS API v2（需填 key 与 securityJsCode）；'stub' 用内置 SVG 底图。
// 高德两个 Key 都是前端公开值（靠域名白名单防盗用），由作者本人填写；
// Web 服务 Key 只给 scripts/poi-search.mjs 用，绝不进仓库。
export const config = {
  mapProvider: 'maplibre',
  maplibreStyleUrl: 'https://tiles.openfreemap.org/styles/dark',
  terrainTiles: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
  amapJsKey: '',
  amapSecurityJsCode: '',
  apiBase: '/functions/v1/app',
};
