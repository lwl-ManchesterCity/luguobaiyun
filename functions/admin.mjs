// 重置演示数据的纯判定：哪些自由钉该删、各锚点应回到多少张。
// 带示例种子的自由钉（如「山径橘猫」）必须留下，否则种子卡会挂在已删锚点上变成孤儿卡。
export function resetPlan({ freeAnchors = [], sampleCards = [] } = {}) {
  const counts = {};
  for (const card of sampleCards) {
    const anchorId = card.anchor_id ?? card.anchorId;
    if (!anchorId) continue;
    counts[anchorId] = (counts[anchorId] ?? 0) + 1;
  }
  const dropped = [];
  const kept = [];
  for (const anchor of freeAnchors) {
    if (counts[anchor.id]) kept.push(anchor.id);
    else dropped.push(anchor.id);
  }
  return { dropped, kept, counts };
}
