// 烘焙白云山深色地形图：NASA SRTM 1 弧秒（N23E113）→ web/assets/terrain-baiyun.png
// 深绿高程配色 + 强阴影，配合高德 dark 底图做鸟瞰观感。
// 不要在这张图上再叠「上半幅远山雾」：2D 俯视没有远近，横向渐变就是一条浅色带，
// 叠到地图上会被读成「大片发白/横条」（旧版行均值 128→44，实测证据见 P2-D4）。
// 输出按 Web Mercator 对齐高德底图同一 BAIYUN_BOUNDS；DEM 按 GCJ-02 坐标取样，
// 与高德瓦片的整体偏移一致，无需再做坐标转换。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { deflateSync, gunzipSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BAIYUN_BOUNDS } from '../web/js/geo.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/skadi/N23/N23E113.hgt.gz';
const OUT = join(root, 'web/assets/terrain-baiyun.png');
const TILE = { lat: 23, lng: 113, size: 3601 };
const OUT_WIDTH = 1600;

const mercatorY = lat => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const inverseMercator = y => (Math.atan(Math.sinh(y)) * 180) / Math.PI;

async function loadDem() {
  const candidates = [process.env.SRTM_HGT, '/tmp/N23E113.hgt.gz', '/tmp/N23E113.hgt']
    .filter(Boolean);
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    const raw = readFileSync(path);
    const buf = path.endsWith('.gz') ? gunzipSync(raw) : raw;
    if (buf.length !== TILE.size * TILE.size * 2) throw new Error(`DEM 尺寸不符: ${path}`);
    return buf;
  }
  console.log(`下载 SRTM: ${DEM_URL}`);
  const response = await fetch(DEM_URL);
  if (!response.ok) throw new Error(`SRTM 下载失败: ${response.status}`);
  const buf = gunzipSync(Buffer.from(await response.arrayBuffer()));
  if (buf.length !== TILE.size * TILE.size * 2) throw new Error('SRTM 尺寸不符');
  return buf;
}

function sampleDem(dem, lng, lat) {
  const col = (lng - TILE.lng) * (TILE.size - 1);
  const row = (TILE.lat + 1 - lat) * (TILE.size - 1);
  const c0 = Math.max(0, Math.min(TILE.size - 2, Math.floor(col)));
  const r0 = Math.max(0, Math.min(TILE.size - 2, Math.floor(row)));
  const fx = Math.min(1, Math.max(0, col - c0));
  const fy = Math.min(1, Math.max(0, row - r0));
  const at = (r, c) => {
    const v = dem.readInt16BE((r * TILE.size + c) * 2);
    return v < -100 ? 0 : v;
  };
  const top = at(r0, c0) * (1 - fx) + at(r0, c0 + 1) * fx;
  const bottom = at(r0 + 1, c0) * (1 - fx) + at(r0 + 1, c0 + 1) * fx;
  return top * (1 - fy) + bottom * fy;
}

const PALETTE = [
  [0, 26, 40, 31],
  [45, 34, 52, 38],
  [100, 46, 68, 48],
  [180, 62, 88, 60],
  [260, 82, 110, 76],
  [380, 104, 130, 92],
];

function paletteColor(h) {
  if (h <= PALETTE[0][0]) return PALETTE[0].slice(1);
  for (let i = 1; i < PALETTE.length; i++) {
    const [h1, ...c1] = PALETTE[i];
    if (h <= h1) {
      const [h0, ...c0] = PALETTE[i - 1];
      const t = (h - h0) / (h1 - h0);
      return c0.map((v, k) => v + (c1[k] - v) * t);
    }
  }
  return PALETTE[PALETTE.length - 1].slice(1);
}

function hillshadeAt(sample, x, y, cols, rows, cellMeters) {
  const e = (xx, yy) => sample(Math.min(cols - 1, Math.max(0, xx)), Math.min(rows - 1, Math.max(0, yy)));
  const dzdx = ((e(x + 1, y - 1) + 2 * e(x + 1, y) + e(x + 1, y + 1))
    - (e(x - 1, y - 1) + 2 * e(x - 1, y) + e(x - 1, y + 1))) / (8 * cellMeters);
  const dzdy = ((e(x - 1, y + 1) + 2 * e(x, y + 1) + e(x + 1, y + 1))
    - (e(x - 1, y - 1) + 2 * e(x, y - 1) + e(x + 1, y - 1))) / (8 * cellMeters);
  const slope = Math.atan(Math.hypot(dzdx, dzdy));
  const aspect = Math.atan2(dzdx, -dzdy);
  const azimuth = (315 * Math.PI) / 180;
  const altitude = (32 * Math.PI) / 180;
  return Math.sin(altitude) * Math.cos(slope)
    + Math.cos(altitude) * Math.sin(slope) * Math.cos(azimuth - aspect);
}

function crc32Table() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
}
const CRC_TABLE = crc32Table();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 1;
    for (let x = 0; x < stride; x++) {
      const value = rgba[y * stride + x];
      const left = x >= 4 ? rgba[y * stride + x - 4] : 0;
      raw[rowStart + 1 + x] = (value - left) & 0xff;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function main() {
  const dem = await loadDem();
  const { minLng, minLat, maxLng, maxLat } = BAIYUN_BOUNDS;
  const lngSpan = ((maxLng - minLng) * Math.PI) / 180;
  const mercSpan = mercatorY(maxLat) - mercatorY(minLat);
  const cols = Math.round((maxLng - minLng) * (TILE.size - 1));
  const rows = Math.round((cols * mercSpan) / lngSpan);
  const midLat = (minLat + maxLat) / 2;
  const cellMeters = (111320 * Math.cos((midLat * Math.PI) / 180) * (maxLng - minLng)) / cols;

  const elevations = new Float32Array(cols * rows);
  const topMerc = mercatorY(maxLat);
  for (let y = 0; y < rows; y++) {
    const lat = inverseMercator(topMerc - (mercSpan * (y + 0.5)) / rows);
    for (let x = 0; x < cols; x++) {
      const lng = minLng + ((x + 0.5) / cols) * (maxLng - minLng);
      elevations[y * cols + x] = sampleDem(dem, lng, lat);
    }
  }

  const native = new Float32Array(cols * rows * 4);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const h = elevations[y * cols + x];
      const shade = Math.min(1, Math.max(0, hillshadeAt((xx, yy) => elevations[yy * cols + xx], x, y, cols, rows, cellMeters)));
      // 压低太阳高度角 + 拉大明暗比，让 30m DEM 的圆山也能看出山脊/沟谷。
      const k = 0.14 + 1.72 * shade;
      const color = paletteColor(h);
      const edge = Math.min(x, y, cols - 1 - x, rows - 1 - y);
      // 鸟瞰下四边会露出图片矩形硬边；外圈 90px 渐隐到暗场（2D 默认视野在范围外，看不到）
      const feather = Math.min(1, edge / 90);
      const alpha = (238 + 17 * Math.min(1, Math.max(0, (h - 10) / 100))) * feather;
      const i = (y * cols + x) * 4;
      native[i] = Math.min(255, color[0] * k);
      native[i + 1] = Math.min(255, color[1] * k);
      native[i + 2] = Math.min(255, color[2] * k);
      native[i + 3] = Math.round(alpha);
    }
  }

  const outHeight = Math.round((OUT_WIDTH * rows) / cols);
  const rgba = Buffer.alloc(OUT_WIDTH * outHeight * 4);
  for (let y = 0; y < outHeight; y++) {
    const sy = Math.min(rows - 1.001, Math.max(0, ((y + 0.5) / outHeight) * rows - 0.5));
    const y0 = Math.floor(sy);
    const fy = sy - y0;
    for (let x = 0; x < OUT_WIDTH; x++) {
      const sx = Math.min(cols - 1.001, Math.max(0, ((x + 0.5) / OUT_WIDTH) * cols - 0.5));
      const x0 = Math.floor(sx);
      const fx = sx - x0;
      const o = (y * OUT_WIDTH + x) * 4;
      for (let c = 0; c < 4; c++) {
        const p00 = native[(y0 * cols + x0) * 4 + c];
        const p10 = native[(y0 * cols + x0 + 1) * 4 + c];
        const p01 = native[((y0 + 1) * cols + x0) * 4 + c];
        const p11 = native[((y0 + 1) * cols + x0 + 1) * 4 + c];
        const top = p00 + (p10 - p00) * fx;
        const bottom = p01 + (p11 - p01) * fx;
        rgba[o + c] = Math.round(top + (bottom - top) * fy);
      }
    }
  }

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, encodePng(OUT_WIDTH, outHeight, rgba));
  let min = Infinity;
  let max = -Infinity;
  for (const h of elevations) {
    min = Math.min(min, h);
    max = Math.max(max, h);
  }
  console.log(`已输出 ${OUT} ${OUT_WIDTH}x${outHeight}（DEM ${cols}x${rows}，高程 ${min.toFixed(0)}–${max.toFixed(0)} m）`);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});