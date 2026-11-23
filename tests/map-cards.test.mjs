import test from 'node:test';
import assert from 'node:assert/strict';
import { planCards } from '../web/js/map/hit-test.js';
import { latestByAnchor } from '../web/js/feed-preview.js';

const rect = (left, top, right, bottom) => ({ left, top, right, bottom });
const entries = [
  { id: 'a', dot: { x: 100, y: 200 }, card: rect(20, 120, 180, 190), label: rect(80, 210, 120, 230) },
  { id: 'b', dot: { x: 300, y: 400 }, card: rect(220, 320, 380, 390), label: rect(280, 410, 320, 430) },
];

test('planCards 优先放卡片', () => {
  const plan = planCards(entries);
  assert.deepEqual([...plan.cards].sort(), ['a', 'b']);
  assert.equal(plan.labels.size, 0);
  assert.equal(plan.hidden.size, 0);
});

test('卡片重叠时后者退成地点胶囊', () => {
  const overlapping = [
    ...entries,
    { id: 'c', dot: { x: 340, y: 520 }, card: rect(250, 360, 410, 430), label: rect(320, 530, 360, 550) },
  ];
  const plan = planCards(overlapping);
  assert.deepEqual([...plan.cards].sort(), ['a', 'b']);
  assert.deepEqual([...plan.labels], ['c']);
});

test('卡片允许盖住别人的圆点，胶囊仍让开圆点', () => {
  const nearDot = [
    { id: 'a', dot: { x: 300, y: 200 }, card: rect(220, 120, 380, 190), label: rect(270, 210, 330, 230) },
    { id: 'b', dot: { x: 305, y: 185 }, card: null, label: rect(280, 196, 330, 216) },
  ];
  const plan = planCards(nearDot);
  assert.deepEqual([...plan.cards], ['a']);
  assert.ok(plan.hidden.has('b'));
});

test('卡片与胶囊都放不下时只留圆点', () => {
  const stacked = [
    ...entries,
    { id: 'c', dot: { x: 100, y: 205 }, card: rect(20, 120, 180, 190), label: rect(80, 196, 120, 216) },
  ];
  const plan = planCards(stacked);
  assert.ok(plan.hidden.has('c'));
  assert.ok(!plan.cards.has('c'));
  assert.ok(!plan.labels.has('c'));
});

test('latestByAnchor 每个地点取第一条（feed 已按时间倒序）', () => {
  const feed = [
    { id: 'c2', anchorId: 'a', text: '新' },
    { id: 'c1', anchorId: 'a', text: '旧' },
    { id: 'c3', anchorId: 'b', text: '另一处' },
    { id: 'c4' },
  ];
  const latest = latestByAnchor(feed);
  assert.equal(latest.get('a').id, 'c2');
  assert.equal(latest.get('b').id, 'c3');
  assert.equal(latest.size, 2);
});