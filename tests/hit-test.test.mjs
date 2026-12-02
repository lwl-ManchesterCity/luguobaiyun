import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HIT_RADIUS_PX, LABEL_CLEARANCE_PX, LABEL_PLACEMENTS, dotBox, labelPriority, nearestCenter, nearestId, placeLabels, planLabels, rectsOverlap, resolvePointer,
} from '../web/js/map/hit-test.js';
import { createAmapMap, buildAmapScriptUrl, applySecurityConfig, poiBounds, terrainOpacityForZoom } from '../web/js/map/amap-map.js';
import { createMaplibreMap } from '../web/js/map/maplibre-map.js';
import { createStubMap } from '../web/js/map/stub-map.js';
import { BAIYUN_BOUNDS, clampZoom } from '../web/js/geo.js';

const poi = (id, x, y) => ({ id, kind: 'poi', x, y });
const free = (id, x, y) => ({ id, kind: 'free', x, y });

test('D9 重叠：两圆心相距 15px，点下方圆心必须命中下方', () => {
  const upper = free('a_upper', 100, 100);
  const lower = poi('a_lower', 100, 115);
  assert.equal(nearestId([upper, lower], { x: 100, y: 115 }), 'a_lower');
  assert.equal(nearestId([upper, lower], { x: 100, y: 100 }), 'a_upper');
});

test('D9 重叠：点偏心靠下方仍取最近圆心', () => {
  const candidates = [free('a_upper', 100, 100), poi('a_lower', 100, 115)];
  assert.equal(nearestId(candidates, { x: 104, y: 112 }), 'a_lower');
  assert.equal(nearestId(candidates, { x: 104, y: 103 }), 'a_upper');
});

test('热区：半径内命中、半径外返回 null', () => {
  const candidates = [poi('a', 200, 200)];
  assert.deepEqual(nearestCenter(candidates, { x: 200 + HIT_RADIUS_PX, y: 200 }), { id: 'a', distance: HIT_RADIUS_PX });
  assert.equal(nearestId(candidates, { x: 200 + HIT_RADIUS_PX + 0.5, y: 200 }), null);
  assert.equal(nearestId([], { x: 1, y: 1 }), null);
});

test('热区外：resolvePointer 返回落点，不误开线程', () => {
  const candidates = [poi('a', 100, 100)];
  assert.deepEqual(resolvePointer({ candidates, point: { x: 140, y: 100 } }), { type: 'pick' });
  const hit = resolvePointer({ candidates, point: { x: 102, y: 100 } });
  assert.equal(hit.type, 'anchor');
  assert.equal(hit.anchorId, 'a');
});

test('标签命中：标签矩形内即使超出热区也算点这个钉', () => {
  const label = { left: 70, right: 130, top: 110, bottom: 132 };
  const candidates = [{ ...poi('a', 100, 100), label }];
  assert.equal(nearestId(candidates, { x: 100, y: 130 }), 'a');
  assert.equal(nearestId(candidates, { x: 72, y: 120 }), 'a');
  assert.equal(nearestId(candidates, { x: 100, y: 140 }), null);
});

test('标签命中：标签在两钉之间仍按最近圆心取，不抢邻钉圆心', () => {
  const lower = { ...poi('a_lower', 100, 115), label: { left: 70, right: 130, top: 125, bottom: 147 } };
  const upper = free('a_upper', 100, 100);
  assert.equal(nearestId([lower, upper], { x: 100, y: 100 }), 'a_upper');
  assert.equal(nearestId([lower, upper], { x: 100, y: 140 }), 'a_lower');
});

test('落钉模式：即使正落在圆心也按坐标落点', () => {
  const candidates = [poi('a', 100, 100)];
  assert.deepEqual(resolvePointer({ candidates, point: { x: 100, y: 100 }, picking: true }), { type: 'pick' });
});

test('同距：POI 优先于自由钉，结果稳定', () => {
  const candidates = [free('b_free', 90, 100), poi('a_poi', 110, 100)];
  assert.equal(nearestId(candidates, { x: 100, y: 100 }), 'a_poi');
  assert.equal(nearestId([...candidates].reverse(), { x: 100, y: 100 }), 'a_poi');
});

test('非法坐标不参与命中', () => {
  assert.equal(nearestId([{ id: 'x', kind: 'poi', x: NaN, y: 0 }], { x: 0, y: 0 }), null);
});

test('dotBox 用与点击一致的热区半径', () => {
  assert.deepEqual(dotBox({ x: 10, y: 20 }), { left: 10 - HIT_RADIUS_PX, right: 10 + HIT_RADIUS_PX, top: 20 - HIT_RADIUS_PX, bottom: 20 + HIT_RADIUS_PX });
  assert.equal(rectsOverlap(dotBox({ x: 0, y: 0 }), dotBox({ x: 15, y: 0 })), true);
  assert.equal(rectsOverlap(dotBox({ x: 0, y: 0 }), dotBox({ x: 45, y: 0 })), false);
});

test('标签避让用可见圆点半径，不把触控热区当禁区', () => {
  assert.ok(LABEL_CLEARANCE_PX < HIT_RADIUS_PX);
  const entry = { id: 'a', label: { left: 80, right: 120, top: 112, bottom: 128 }, dot: { x: 100, y: 100 } };
  const other = { id: 'b', label: { left: 300, right: 340, top: 300, bottom: 316 }, dot: { x: 100, y: 100 } };
  assert.deepEqual(planLabels([entry, other]), []);
  assert.deepEqual(planLabels([entry, other], { radius: HIT_RADIUS_PX }), ['a']);
});

test('标签避让：压住别人圆点热区就隐藏，只压自己不算', () => {
  const label = { left: 100, right: 160, top: 100, bottom: 120 };
  const own = { id: 'a', label, dot: { x: 130, y: 88 } };
  const neighbour = { id: 'b', label: { left: 300, right: 340, top: 100, bottom: 120 }, dot: { x: 130, y: 112 } };
  assert.deepEqual(planLabels([own, neighbour]), ['a']);
  const far = { id: 'b', label: { left: 300, right: 340, top: 100, bottom: 120 }, dot: { x: 400, y: 400 } };
  assert.deepEqual(planLabels([own, far]), []);
});

test('标签避让：没有标签矩形的 entry 直接隐藏，不抛异常', () => {
  const rect = { left: 10, right: 50, top: 10, bottom: 26 };
  const entries = [
    { id: 'a', label: null, dot: { x: 0, y: 0 } },
    { id: 'b', label: rect, dot: { x: 100, y: 100 } },
  ];
  assert.deepEqual(planLabels(entries), ['a']);
});

test('标签避让：优先级高的先占位，后来的让路', () => {
  const a = { id: 'a', cardCount: 3, kind: 'poi' };
  const b = { id: 'b', cardCount: 5, kind: 'free' };
  const c = { id: 'c', cardCount: 0, kind: 'poi' };
  assert.deepEqual([b, a, c].sort(labelPriority).map(x => x.id), ['b', 'a', 'c']);
  const rect = { left: 0, right: 40, top: 0, bottom: 16 };
  const entries = [
    { id: 'b', label: rect, dot: { x: 100, y: 100 } },
    { id: 'a', label: { ...rect }, dot: { x: 100, y: 300 } },
  ];
  assert.deepEqual(planLabels(entries), ['a']);
});

test('缩放夹取：stub 与 amap 共用同一档', () => {
  assert.equal(clampZoom(13), 13);
  assert.equal(clampZoom(5), 12);
  assert.equal(clampZoom(30), 19);
});

test('amap fitBounds：按 POI 集合取包围盒，无 POI 退回白云山范围', () => {  const bounds = poiBounds([
    { kind: 'poi', lng: 113.29, lat: 23.17 },
    { kind: 'poi', lng: 113.31, lat: 23.19 },
    { kind: 'free', lng: 113.10, lat: 23.50 },
  ]);
  assert.deepEqual(bounds, { minLng: 113.29, minLat: 23.17, maxLng: 113.31, maxLat: 23.19 });
  assert.deepEqual(poiBounds([{ kind: 'free', lng: 113.1, lat: 23.5 }]), {
    minLng: BAIYUN_BOUNDS.minLng, minLat: BAIYUN_BOUNDS.minLat,
    maxLng: BAIYUN_BOUNDS.maxLng, maxLat: BAIYUN_BOUNDS.maxLat,
  });
});

test('地形层淡出：默认 14 级全显，15.5 级后渐隐，17 级交给底图', () => {
  assert.equal(terrainOpacityForZoom(12), 1);
  assert.equal(terrainOpacityForZoom(14), 1);
  assert.equal(terrainOpacityForZoom(15.5), 1);
  assert.ok(Math.abs(terrainOpacityForZoom(16.25) - 0.5) < 1e-9);
  assert.equal(terrainOpacityForZoom(17), 0);
  assert.equal(terrainOpacityForZoom(18), 0);
  // 非法输入按全显处理，避免 NaN 把图层整个弄透明
  assert.equal(terrainOpacityForZoom(NaN), 1);
});

test('适配器契约：stub / amap / maplibre 暴露同一组方法', () => {
  const stub = Object.keys(createStubMap()).sort();
  const amap = Object.keys(createAmapMap({ amapJsKey: 'k' })).sort();
  const maplibre = Object.keys(createMaplibreMap({})).sort();
  assert.deepEqual(amap, stub);
  assert.deepEqual(maplibre, stub);
  assert.ok(stub.includes('init') && stub.includes('setAnchors') && stub.includes('onError'));
});

test('amap 适配器：无 Key 时 init 直接失败，不触网', async () => {
  const adapter = createAmapMap({ amapJsKey: '' });
  await assert.rejects(() => adapter.init(null), /amap_key_required/);
});

test('amap 加载：脚本地址带 v2.0 与 key，securityJsCode 注入作用域', () => {
  assert.equal(buildAmapScriptUrl('abc 123'), 'https://webapi.amap.com/maps?v=2.0&key=abc%20123');
  const scope = { _AMapSecurityConfig: { other: 1 } };
  assert.equal(applySecurityConfig(scope, 'sc'), true);
  assert.deepEqual(scope._AMapSecurityConfig, { other: 1, securityJsCode: 'sc' });
  assert.equal(applySecurityConfig({}, ''), false);
});

test('多候选位：下方被占就换上方，不直接隐藏', () => {
  const box = (left, top) => ({ left, right: left + 40, top, bottom: top + 16 });
  const a = { id: 'a', dot: { x: 100, y: 100 }, boxes: { below: box(80, 110) } };
  const b = {
    id: 'b', dot: { x: 100, y: 90 },
    boxes: { below: box(80, 100), above: box(80, 64), right: box(120, 82), left: box(40, 82) },
  };
  const { placements, hidden } = placeLabels([a, b]);
  assert.deepEqual(hidden, []);
  assert.equal(placements.get('a'), 'below');
  assert.equal(placements.get('b'), 'above');
});

test('多候选位：四个位置都被占才隐藏', () => {
  const box = { left: 80, right: 120, top: 110, bottom: 126 };
  const a = { id: 'a', dot: { x: 100, y: 100 }, boxes: { below: box } };
  const b = { id: 'b', dot: { x: 100, y: 100 }, boxes: { below: box, above: box, right: box, left: box } };
  const { placements, hidden } = placeLabels([a, b]);
  assert.deepEqual(hidden, ['b']);
  assert.equal(placements.has('b'), false);
});

test('多候选位：boxes 为 null 的候选位直接跳过', () => {
  const box = { left: 80, right: 120, top: 110, bottom: 126 };
  const entry = { id: 'a', dot: { x: 100, y: 100 }, boxes: { below: null, above: box, right: null, left: null } };
  const { placements, hidden } = placeLabels([entry]);
  assert.deepEqual(hidden, []);
  assert.equal(placements.get('a'), 'above');
  assert.deepEqual(LABEL_PLACEMENTS, ['below', 'above', 'right', 'left']);
});

test('多候选位：仍要让开别人的可见圆点', () => {
  const box = { left: 80, right: 120, top: 110, bottom: 126 };
  const a = { id: 'a', dot: { x: 130, y: 118 }, boxes: { below: { left: 300, right: 340, top: 300, bottom: 316 } } };
  const b = { id: 'b', dot: { x: 100, y: 100 }, boxes: { below: { ...box, left: 90, right: 130 }, above: null, right: null, left: null } };
  const { hidden } = placeLabels([a, b]);
  assert.deepEqual(hidden, ['b']);
});
