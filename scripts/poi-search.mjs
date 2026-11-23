// 高德 Web 服务 POI 搜索取坐标（GCJ-02，零转换）。Key 未到位时返回 key_required，不触网。
// 单关键词的契约保持不变（place/text, city=广州, citylimit, GCJ-02 原样透传）；
// 批量取坐标走 resolvePoiCoordinate：候选关键词 → 包围盒择优 → around 兜底，避免 pois[0] 直接落库。
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BAIYUN_BOUNDS, inBounds, distanceMeters } from '../web/js/geo.js';

export const AMAP_POI_ENDPOINT = 'https://restapi.amap.com/v3/place/text';
export const AMAP_AROUND_ENDPOINT = 'https://restapi.amap.com/v3/place/around';

const BAIYUN_CENTER = {
  lng: (BAIYUN_BOUNDS.minLng + BAIYUN_BOUNDS.maxLng) / 2,
  lat: (BAIYUN_BOUNDS.minLat + BAIYUN_BOUNDS.maxLat) / 2,
};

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

const parseMatches = pois => (Array.isArray(pois) ? pois : []).map(poi => {
  const [lng, lat] = String(poi.location ?? '').split(',').map(Number);
  return { name: poi.name ?? '', address: poi.address ?? '', lng, lat };
}).filter(match => Number.isFinite(match.lng) && Number.isFinite(match.lat));

async function fetchJson(url, fetchImpl) {
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return { status: 'http_error', httpStatus: response.status, matches: [] };
    const data = await response.json();
    if (data.status !== '1') return { status: 'api_error', infocode: data.infocode, info: data.info, matches: [] };
    return { status: 'ok', matches: parseMatches(data.pois) };
  } catch {
    return { status: 'network_error', matches: [] };
  }
}

export async function searchPoiMatches({ name, key, city = '广州', fetchImpl = fetch }) {
  if (!key) return { status: 'key_required', matches: [] };
  const url = new URL(AMAP_POI_ENDPOINT);
  url.searchParams.set('key', key);
  url.searchParams.set('keywords', name);
  url.searchParams.set('city', city);
  url.searchParams.set('citylimit', 'true');
  url.searchParams.set('offset', '5');
  url.searchParams.set('page', '1');
  url.searchParams.set('extensions', 'base');
  return fetchJson(url, fetchImpl);
}

export async function searchAround({ keyword, key, location = BAIYUN_CENTER, radius = 4000, fetchImpl = fetch }) {
  if (!key) return { status: 'key_required', matches: [] };
  const url = new URL(AMAP_AROUND_ENDPOINT);
  url.searchParams.set('key', key);
  url.searchParams.set('keywords', keyword);
  url.searchParams.set('location', `${location.lng},${location.lat}`);
  url.searchParams.set('radius', String(radius));
  url.searchParams.set('offset', '10');
  url.searchParams.set('page', '1');
  url.searchParams.set('extensions', 'base');
  return fetchJson(url, fetchImpl);
}

const stripBaiyun = value => String(value ?? '').replace(/^白云山/, '').trim();

export function keywordCandidates(poi) {
  const seen = new Set();
  const list = [];
  for (const value of [poi?.searchName, poi?.name, stripBaiyun(poi?.searchName), stripBaiyun(poi?.name)]) {
    const keyword = String(value ?? '').trim();
    if (!keyword || seen.has(keyword)) continue;
    seen.add(keyword);
    list.push(keyword);
  }
  return list;
}

const NAME_EXCLUDED_SUFFIXES = ['店', '公交站', '地铁站'];

// 名称相关性护栏：命中名必须含查询核心词；「7-ELEVEn(云萝植物园店)」这类分支门店
// 与「…公交站/地铁站」类站点即使盒内、离中心更近也不得参与择优。
export function nameRelevant(name, core) {
  if (!core) return false;
  const value = String(name ?? '');
  if (!value.includes(core)) return false;
  const trimmed = value.replace(/[)）]+$/, '').trim();
  return !NAME_EXCLUDED_SUFFIXES.some(suffix => trimmed.endsWith(suffix));
}

// 盒外命中宁可不用（同名异地风险）；无名称相关命中返回 null，绝不退化为纯距离择优。
export function pickBestMatch(matches = [], core = '') {
  const inside = matches.filter(match => nameRelevant(match.name, core) && inBounds(match.lng, match.lat));
  if (!inside.length) return null;
  const toCenter = match => distanceMeters(BAIYUN_CENTER.lng, BAIYUN_CENTER.lat, match.lng, match.lat);
  return inside.reduce((best, match) => (toCenter(match) < toCenter(best) ? match : best));
}

export async function resolvePoiCoordinate({ poi, key, fetchImpl = fetch, delayMs = 350, pause = ms => new Promise(done => setTimeout(done, ms)) }) {
  if (!key) return { status: 'key_required', attempts: 0 };
  let lastFailure = null;
  let attempts = 0;
  for (const keyword of keywordCandidates(poi)) {
    attempts += 1;
    let result = await searchPoiMatches({ name: keyword, key, fetchImpl });
    if (['api_error', 'http_error', 'network_error'].includes(result.status)) {
      await pause(1200);
      attempts += 1;
      result = await searchPoiMatches({ name: keyword, key, fetchImpl });
    }
    if (result.status === 'ok') {
      const match = pickBestMatch(result.matches, stripBaiyun(keyword) || stripBaiyun(poi?.name));
      if (match) return { status: 'ok', via: `text:${keyword}`, attempts, ...match };
      if (result.matches.length) lastFailure = { status: 'out_of_area', via: `text:${keyword}`, attempts };
    } else if (result.status !== 'not_found') {
      lastFailure = { status: result.status, infocode: result.infocode ?? null, info: result.info ?? null, via: `text:${keyword}`, attempts };
    }
    await pause(delayMs);
  }
  const core = stripBaiyun(poi?.searchName ?? poi?.name);
  if (core) {
    attempts += 1;
    const around = await searchAround({ keyword: core, key, fetchImpl });
    if (around.status === 'ok') {
      const match = pickBestMatch(around.matches, core || stripBaiyun(poi?.name));
      if (match) return { status: 'ok', via: `around:${core}`, attempts, ...match };
      if (around.matches.length) lastFailure = { status: 'out_of_area', via: `around:${core}`, attempts };
    } else if (around.status !== 'not_found') {
      lastFailure = { status: around.status, infocode: around.infocode ?? null, info: around.info ?? null, via: `around:${core}`, attempts };
    }
  }
  return lastFailure ?? { status: 'not_found', attempts };
}

export function summarizeResult(id, result) {
  return {
    id, status: result.status, via: result.via ?? null, amapName: result.name ?? null,
    attempts: result.attempts ?? 0, infocode: result.infocode ?? null, info: result.info ?? null,
  };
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
    const result = await resolvePoiCoordinate({ poi, key });
    results.push(summarizeResult(poi.id, result));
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