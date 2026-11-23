import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateText, validateName, rateLimitVerdict, clientIp, hashIp, constantTimeEqual,
  MAX_TEXT_CHARS, HOURLY_LIMIT, DAILY_LIMIT,
} from '../functions/guardrails.mjs';

test('文本：500 字通过，501 字拒收（按码点计数）', () => {
  assert.equal(validateText('山'.repeat(MAX_TEXT_CHARS)).ok, true);
  assert.equal(validateText('山'.repeat(MAX_TEXT_CHARS + 1)).code, 'text_too_long');
  assert.equal(validateText('🐈'.repeat(500)).ok, true);
  assert.equal(validateText('🐈'.repeat(501)).code, 'text_too_long');
});

test('文本：空白归一为空，非字符串拒收', () => {
  assert.equal(validateText('   ').text, null);
  assert.equal(validateText(undefined).text, null);
  assert.equal(validateText(123).ok, false);
});

test('文本：关键词命中拒发', () => {
  assert.equal(validateText('山顶风景很好').ok, true);
  assert.equal(validateText('需要代开发票联系我').code, 'text_blocked');
  assert.equal(validateText('出售冰毒').code, 'text_blocked');
});

test('自由钉命名：≤12 字，关键词同样过滤', () => {
  assert.equal(validateName('山径橘猫').name, '山径橘猫');
  assert.equal(validateName('一二三四五六七八九十十一十二十三').code, 'name_too_long');
  assert.equal(validateName('赌博窝点').code, 'text_blocked');
  assert.equal(validateName('').name, null);
});

const card = minutesAgo => ({ created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() });

test('限频：每小时 ≤5 卡', () => {
  const four = Array.from({ length: 4 }, () => card(10));
  assert.equal(rateLimitVerdict(four, Date.now()).ok, true);
  const five = Array.from({ length: HOURLY_LIMIT }, () => card(10));
  assert.equal(rateLimitVerdict(five, Date.now()).code, 'rate_limited_hour');
});

test('限频：每小时窗口外的卡不计入', () => {
  const old = Array.from({ length: HOURLY_LIMIT }, () => card(70));
  assert.equal(rateLimitVerdict(old, Date.now()).ok, true);
});

test('限频：每天 ≤20 卡', () => {
  const nineteen = Array.from({ length: 19 }, (_, i) => card(120 + i * 30));
  assert.equal(rateLimitVerdict(nineteen, Date.now()).ok, true);
  const twenty = Array.from({ length: DAILY_LIMIT }, (_, i) => card(120 + i * 30));
  assert.equal(rateLimitVerdict(twenty, Date.now()).code, 'rate_limited_day');
  const expired = Array.from({ length: DAILY_LIMIT }, () => card(25 * 60));
  assert.equal(rateLimitVerdict(expired, Date.now()).ok, true);
});

test('ipHash：稳定 SHA-256，不同 IP 不同哈希', async () => {
  const a = await hashIp('1.2.3.4');
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(a, await hashIp('1.2.3.4'));
  assert.notEqual(a, await hashIp('1.2.3.5'));
});

test('clientIp：取 x-forwarded-for 首段，缺失回退 unknown', () => {
  const req = headers => new Request('http://localhost/', { headers });
  assert.equal(clientIp(req({ 'x-forwarded-for': '9.9.9.9, 10.0.0.1' })), '9.9.9.9');
  assert.equal(clientIp(req({ 'x-real-ip': '8.8.8.8' })), '8.8.8.8');
  assert.equal(clientIp(req({})), 'unknown');
});

test('constantTimeEqual：长度不同/内容不同均 false', () => {
  assert.equal(constantTimeEqual('abc', 'abc'), true);
  assert.equal(constantTimeEqual('abc', 'abd'), false);
  assert.equal(constantTimeEqual('abc', 'ab'), false);
  assert.equal(constantTimeEqual('', ''), true);
});