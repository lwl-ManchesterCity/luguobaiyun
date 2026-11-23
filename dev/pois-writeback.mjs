// 作者点选补坐标的本地写回：只改指定 POI 的 lng/lat/coordinateSource，其余字段原样保留
import { readFile, writeFile } from 'node:fs/promises';

export async function applyAuthorPick(poisPath, { anchorId, lng, lat }) {
  const data = JSON.parse(await readFile(poisPath, 'utf8'));
  const poi = (data.pois ?? []).find(entry => entry.id === anchorId);
  if (!poi) return null;
  poi.lng = lng;
  poi.lat = lat;
  poi.coordinateSource = 'author-pick';
  await writeFile(poisPath, JSON.stringify(data, null, 2) + '\n');
  return poi;
}