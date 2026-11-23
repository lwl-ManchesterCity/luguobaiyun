// 地图卡片预览：每个地点只取最新一条卡（feed 按时间倒序返回）。
export function latestByAnchor(feed = []) {
  const latest = new Map();
  for (const card of feed) {
    if (!card?.anchorId || latest.has(card.anchorId)) continue;
    latest.set(card.anchorId, card);
  }
  return latest;
}