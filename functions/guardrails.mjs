export const MAX_TEXT_CHARS = 500;
export const MAX_NAME_CHARS = 12;
export const HOURLY_LIMIT = 5;
export const DAILY_LIMIT = 20;
export const MAX_BODY_BYTES = 8 * 1024 * 1024;

export const KEYWORDS = [
  '代开发票', '代办证件', '办证刻章', '枪支', '弹药', '炸药', '雷管',
  '毒品', '冰毒', '海洛因', '摇头丸', '大麻出售', '迷药', '迷魂',
  '赌博', '博彩', '六合彩', '赌场', '色情', '援交', '裸聊', '招嫖',
  '刷单', '套现', '洗钱', '传销', '高利贷', '裸贷', '代孕',
  '法轮功', '全能神', '窃听器', '偷拍设备', '针孔摄像',
];

export function validateText(raw) {
  if (raw === undefined || raw === null) return { ok: true, text: null };
  if (typeof raw !== 'string') return { ok: false, code: 'invalid_input' };
  const text = raw.trim();
  if (!text) return { ok: true, text: null };
  if ([...text].length > MAX_TEXT_CHARS) return { ok: false, code: 'text_too_long' };
  const hit = KEYWORDS.find(k => text.includes(k));
  if (hit) return { ok: false, code: 'text_blocked' };
  return { ok: true, text };
}

export function validateName(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, name: null };
  if (typeof raw !== 'string') return { ok: false, code: 'invalid_input' };
  const name = raw.trim();
  if (!name) return { ok: true, name: null };
  if ([...name].length > MAX_NAME_CHARS) return { ok: false, code: 'name_too_long' };
  const hit = KEYWORDS.find(k => name.includes(k));
  if (hit) return { ok: false, code: 'text_blocked' };
  return { ok: true, name };
}

export function rateLimitVerdict(recentCards, nowMs) {
  let hourly = 0, daily = 0;
  for (const card of recentCards) {
    const t = Date.parse(card.created_at ?? card.createdAt);
    if (!Number.isFinite(t)) continue;
    if (nowMs - t < 3600_000) hourly++;
    if (nowMs - t < 86_400_000) daily++;
  }
  if (hourly >= HOURLY_LIMIT) return { ok: false, code: 'rate_limited_hour' };
  if (daily >= DAILY_LIMIT) return { ok: false, code: 'rate_limited_day' };
  return { ok: true };
}

export function clientIp(request) {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0].trim();
    if (first && first.length <= 64) return first;
  }
  const real = request.headers.get('x-real-ip');
  if (real && real.length <= 64) return real.trim();
  return 'unknown';
}

export async function hashIp(ip) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}