import { config } from './config.js';

const MESSAGES = {
  rate_limited_hour: '这一小时留得太多啦，歇歇再来（每小时最多 5 条）',
  rate_limited_day: '今天留得够多啦，明天再来（每天最多 20 条）',
  text_blocked: '内容里有受限关键词，换一种说法吧',
  text_too_long: '文字超过 500 字了，精简一下',
  name_too_long: '名字超过 12 字了',
  empty_content: '写点什么，或加张图，至少留一样',
  invalid_image: '图片格式不支持（jpg/png/webp）或文件已损坏',
  image_too_large: '图片超过 5MB 了',
  out_of_bounds: '只能在白云山范围内落钉',
  anchor_not_found: '这个地点不在了，刷新看看',
  payload_too_large: '内容太大了',
  forbidden: '管理口令不对',
  service_not_configured: '管理服务尚未配置',
  storage_unavailable: '山上信号不好，稍后再试',
  network: '网络不太好，稍后再试',
};

export function friendlyError(code) {
  return MESSAGES[code] ?? '出了点问题，稍后再试';
}

async function requestJson(path, options = {}) {
  let response;
  try {
    response = await fetch(config.apiBase + path, { credentials: 'same-origin', ...options });
  } catch {
    throw Object.assign(new Error('network'), { code: 'network' });
  }
  let data = null;
  try { data = await response.json(); } catch { /* 非 JSON 响应按状态码处理 */ }
  if (!response.ok) {
    throw Object.assign(new Error(data?.error ?? 'http_' + response.status), { code: data?.error ?? 'http_' + response.status });
  }
  return data;
}

export const api = {
  anchors: () => requestJson('/anchors'),
  cardsByAnchor: (anchorId, limit = 50) => requestJson(`/cards?anchorId=${encodeURIComponent(anchorId)}&limit=${limit}`),
  latest: (limit = 30) => requestJson(`/cards?feed=latest&limit=${limit}`),
  publish: payload => requestJson('/card', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  adminDelete: (cardId, token) => requestJson('/admin/delete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-token': token },
    body: JSON.stringify({ cardId }),
  }),
  adminCheck: token => requestJson('/admin/check', {
    method: 'POST',
    headers: { 'x-admin-token': token },
  }),
  adminReset: token => requestJson('/admin/reset', {
    method: 'POST',
    headers: { 'x-admin-token': token },
  }),
  adminPoiCoordinate: (anchorId, lng, lat, token) => requestJson('/admin/poi-coordinate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-token': token },
    body: JSON.stringify({ anchorId, lng, lat }),
  }),
};