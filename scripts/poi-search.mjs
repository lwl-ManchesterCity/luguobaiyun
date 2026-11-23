// 高德 Web 服务 POI 搜索取坐标（GCJ-02，零转换）。Key 未到位时返回 key_required，不触网。
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const AMAP_POI_ENDPOINT = 'https://restapi.amap.com/v3/place/text';

export async function searchPoi({ name, key, city = '广州', fetchImpl = fetch }) {
  if (!key) return { status: 'key_required', name, lng: null, lat: null };
  const url = new URL(AMAP_POI_ENDPOINT);
  url.searchParams.set('key', key);
  url.searchParams.set('keywords', name);
  url.searchParams.set('city', city);
  url.searchParams.set('citylimit', 'true');
  url.searchParams.set('offset', '5');
  url.searchParams.set('page', '1');
  url.searchParams.set('extensions', 'base');
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) return { status: 'http_error', name, lng: null, lat: null, httpStatus: response.status };
  const data = await response.json();
  if (data.status !== '1') return { status: 'api_error', name, lng: null, lat: null, infocode: data.infocode };
  if (!Array.isArray(data.pois) || data.pois.length === 0) return { status: 'not_found', name, lng: null, lat: null };
  const poi = data.pois[0];
  const [lng, lat] = String(poi.location).split(',').map(Number);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return { status: 'bad_location', name, lng: null, lat: null };
  return { status: 'ok', name: poi.name, lng, lat, address: poi.address ?? '', source: 'amap-poi' };
}

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

async function main() {
  const key = process.env.AMAP_WEB_KEY ?? '';
  const allowStub = process.argv.includes('--write-stub');
  const poisPath = resolve(root, 'data/pois.json');
  const data = JSON.parse(await readFile(poisPath, 'utf8'));
  const results = [];
  for (const poi of data.pois) {
    if (poi.coordinateSource === 'amap-poi' && poi.lng !== null) {
      results.push({ id: poi.id, status: 'cached' });
      continue;
    }
    const result = await searchPoi({ name: poi.searchName ?? poi.name, key });
    results.push({ id: poi.id, status: result.status });
    if (result.status === 'ok') {
      poi.lng = result.lng;
      poi.lat = result.lat;
      poi.coordinateSource = 'amap-poi';
      poi.amapPoiName = result.name;
    }
  }
  if (results.some(r => r.status === 'ok') || allowStub) {
    await writeFile(poisPath, JSON.stringify(data, null, 2) + '\n');
  }
  console.log(JSON.stringify({ keyPresent: Boolean(key), results }, null, 2));
  if (!key) console.log('AMAP_WEB_KEY 未设置：stub 模式，未触网。坐标待作者提供 Key 后重跑。');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exit(1); });
}