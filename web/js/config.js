// mapProvider: 'stub' 用内置 SVG 底图（无需 Key）；'amap' 用高德 JS API v2，需填 key 与 securityJsCode。
// 这两个 Key 都是前端公开值（高德靠域名白名单防盗用），由作者本人填写；
// Web 服务 Key 只给 scripts/poi-search.mjs 用，绝不进仓库。
export const config = {
  mapProvider: 'stub',
  amapJsKey: '',
  amapSecurityJsCode: '',
  apiBase: '/functions/v1/app',
};
