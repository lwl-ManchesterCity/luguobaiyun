// 点击命中与标签避让的共用判定：纯函数，不碰 DOM，stub 与 amap 同一套标准。

// 触控热区半径：与 CSS 里 .dot::after 的可点范围（14px 圆点 + inset -13px ≈ 40px）一致。
export const HIT_RADIUS_PX = 20;
// 标签避让只让开「看得见的圆点」：用触控半径会把不可见的 20px 环也算成禁区，
// 320px 下 15 个钉只剩 4 个标签（实测），地图会被读成一片点。故占位用可见半径 + 呼吸位。
export const LABEL_CLEARANCE_PX = 10;

const rank = candidate => (candidate.kind === 'poi' ? 0 : 1);

const inRect = (rect, point) => rect
  && point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;

// 候选 = 圆心距点击点 ≤ 热区半径的 marker，取距离最小者；同距时 POI 优先、再按 id 稳定排序。
// 点在自己标签文字上也算这个钉：标签避让时已让开别人「看得见的圆点」，不会出现两钉争一处。
export function nearestCenter(candidates, point, radius = HIT_RADIUS_PX) {
  let best = null;
  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y)) continue;
    const onLabel = inRect(candidate.label, point);
    const distance = onLabel ? 0 : Math.hypot(candidate.x - point.x, candidate.y - point.y);
    if (distance > radius) continue;
    if (!best) { best = { candidate, distance }; continue; }
    if (distance < best.distance) { best = { candidate, distance }; continue; }
    if (distance === best.distance) {
      const byKind = rank(candidate) - rank(best.candidate);
      const byId = String(candidate.id).localeCompare(String(best.candidate.id));
      if (byKind < 0 || (byKind === 0 && byId < 0)) best = { candidate, distance };
    }
  }
  return best ? { id: best.candidate.id, distance: best.distance } : null;
}

export const nearestId = (candidates, point, radius = HIT_RADIUS_PX) => nearestCenter(candidates, point, radius)?.id ?? null;

// 落钉模式一律按坐标落点，不参与圆心命中（标签盖住处也要能落钉）。
export function resolvePointer({ candidates, point, radius = HIT_RADIUS_PX, picking = false }) {
  if (picking) return { type: 'pick' };
  const hit = nearestCenter(candidates, point, radius);
  return hit ? { type: 'anchor', anchorId: hit.id, distance: hit.distance } : { type: 'pick' };
}

export const dotBox = (center, radius = HIT_RADIUS_PX) => ({
  left: center.x - radius, right: center.x + radius,
  top: center.y - radius, bottom: center.y + radius,
});

export const rectsOverlap = (a, b, pad = 0) => a.left < b.right - pad && a.right > b.left + pad
  && a.top < b.bottom - pad && a.bottom > b.top + pad;

// 标签贪心避让：entries 已按优先级排序，labels 与已放标签或「别的可见圆点」冲突就隐藏标签。
export function planLabels(entries, { radius = LABEL_CLEARANCE_PX, pad = 2, dotPad = 0 } = {}) {
  const dots = entries.map(entry => ({ id: entry.id, box: dotBox(entry.dot, radius) }));
  const placed = [];
  const hidden = [];
  for (const entry of entries) {
    if (!entry.label) { hidden.push(entry.id); continue; }
    const clash = placed.some(rect => rectsOverlap(entry.label, rect, -pad))
      || dots.some(dot => dot.id !== entry.id && rectsOverlap(entry.label, dot.box, dotPad));
    if (clash) hidden.push(entry.id);
    else placed.push(entry.label);
  }
  return hidden;
}

// 标签优先级：卡数多者先占位，同卡数 POI 优先于自由钉。
export function labelPriority(a, b) {
  return (b.cardCount - a.cardCount)
    || ((a.kind === 'poi' ? 0 : 1) - (b.kind === 'poi' ? 0 : 1));
}

// 标签候选位：下方放不下就试上方/右侧/左侧，减少「有钉没名」。
export const LABEL_PLACEMENTS = ['below', 'above', 'right', 'left'];

// 多候选位标签布局：entries 已按优先级排序，boxes 为各候选位矩形（null 表示超出视口）。
// 返回每个 entry 选中的位置与最终被隐藏的 id；规则与 planLabels 一致（互避 + 让开别人圆点）。
export function placeLabels(entries, { radius = LABEL_CLEARANCE_PX, pad = 2, dotPad = 0 } = {}) {
  const dots = entries.map(entry => ({ id: entry.id, box: dotBox(entry.dot, radius) }));
  const placed = [];
  const placements = new Map();
  const hidden = [];
  for (const entry of entries) {
    const boxes = entry.boxes ?? {};
    let chosen = null;
    for (const key of LABEL_PLACEMENTS) {
      const box = boxes[key];
      if (!box) continue;
      const clash = placed.some(rect => rectsOverlap(box, rect, -pad))
        || dots.some(dot => dot.id !== entry.id && rectsOverlap(box, dot.box, dotPad));
      if (!clash) { chosen = key; break; }
    }
    if (chosen) { placements.set(entry.id, chosen); placed.push(boxes[chosen]); }
    else hidden.push(entry.id);
  }
  return { placements, hidden };
}

// 卡片避让：两遍贪心——先满布局卡片（卡片间只互避，允许盖住别的圆点），
// 再给没放上卡片的点放地点胶囊（胶囊仍让开所有可见圆点），都放不下只留圆点。
// entries 已按优先级排序；card/label 为 null 表示该形态不可用（缩放不够/出视口）。
export function planCards(entries, { radius = LABEL_CLEARANCE_PX, pad = 2, dotPad = 0 } = {}) {
  const dots = entries.map(entry => ({ id: entry.id, box: dotBox(entry.dot, radius) }));
  const cards = new Set();
  const labels = new Set();
  const hidden = new Set();
  const placedCards = [];
  const left = [];
  for (const entry of entries) {
    const fitsCard = entry.card && !placedCards.some(rect => rectsOverlap(entry.card, rect, -pad));
    if (fitsCard) {
      cards.add(entry.id);
      placedCards.push(entry.card);
    } else {
      left.push(entry);
    }
  }
  const placed = [...placedCards];
  for (const entry of left) {
    const fitsLabel = entry.label
      && !placed.some(rect => rectsOverlap(entry.label, rect, -pad))
      && !dots.some(dot => dot.id !== entry.id && rectsOverlap(entry.label, dot.box, dotPad));
    if (fitsLabel) {
      labels.add(entry.id);
      placed.push(entry.label);
    } else {
      hidden.add(entry.id);
    }
  }
  return { cards, labels, hidden };
}
