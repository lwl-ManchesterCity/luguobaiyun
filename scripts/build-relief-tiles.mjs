// 烘焙白云山地形浮雕瓦片：SRTM 1″（N23E113）→ web/data/relief/{z}/{x}/{y}.png
// 目的：替换运行时 hillshade（30m DEM 实时插值，山体发灰、发糊），
// 把「高程染色 + 单向光影 + 山脊/沟谷增强」一次性烤进瓦片，放大后山体轮廓更清楚。
// 输出为半透明 RGBA，压在 land/water 之上、道路与地名之下；瓦片按 Web Mercator 对齐。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { deflateSync, gunzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gcj02ToWgs84 } from '../web/js/datum.js';

// 与 web/js/map/maplibre-map.js 的 BAIYUN_VIEW_BOUNDS_GCJ 保持一致（GCJ-02）。
const BAIYUN_VIEW_BOUNDS_GCJ = { minLng: 113.279962, minLat: 23.158307, maxLng: 113.307416, maxLat: 23.19688 };

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/skadi/N23/N23E113.hgt.gz';
const OUT_DIR = join(root, 'web/data/relief');
const TILE = { lat: 23, lng: 113, size: 3601 };
const ZOOMS = [13, 14, 15, 16];
const PAD_DEG = 0.008;

const mercY = lat => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const invMercY = y => (Math.atan(Math.sinh(y)) * 180) / Math.PI;

async function loadDem() {
  const candidates = [process.env.SRTM_HGT, '/tmp/N23E113.hgt.gz', '/tmp/N23E113.hgt'].filter(Boolean);
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    const raw = readFileSync(path);
    const buf = path.endsWith('.gz') ? gunzipSync(raw) : raw;
    if (buf.length !== TILE.size * TILE.size * 2) throw new Error(`DEM 尺寸不符: ${path}`);
    console.log(`使用本地 DEM: ${path}`);
    return buf;
  }
  console.log(`下载 SRTM: ${DEM_URL}`);
  const res = await fetch(DEM_URL);
  if (!res.ok) throw new Error(`SRTM 下载失败: ${res.status}`);
  const gz = Buffer.from(await res.arrayBuffer());
  writeFileSync('/tmp/N23E113.hgt.gz', gz);
  const buf = gunzipSync(gz);
  if (buf.length !== TILE.size * TILE.size * 2) throw new Error('SRTM 尺寸不符');
  return buf;
}

// HGT 的网格与经纬度一一对应：第 0 行是 24°N，第 0 列是 113°E。
function sampleNative(dem, lng, lat) {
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
  [0, 17, 43, 31],
  [60, 21, 51, 37],
  [120, 26, 60, 43],
  [200, 33, 71, 50],
  [280, 42, 83, 58],
  [382, 54, 96, 67],
];

function tint(h) {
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

// 315° 光照 + 32° 高度角：广州正午偏西，山脊向西北受光、东南背光，与参考图一致。
function hillshadeAt(grid, cols, rows, x, y, cellX, cellY) {
  const e = (xx, yy) => grid[Math.min(rows - 1, Math.max(0, yy)) * cols + Math.min(cols - 1, Math.max(0, xx))];
  const dzdx = ((e(x + 1, y - 1) + 2 * e(x + 1, y) + e(x + 1, y + 1))
    - (e(x - 1, y - 1) + 2 * e(x - 1, y) + e(x - 1, y + 1))) / (8 * cellX);
  const dzdy = ((e(x - 1, y + 1) + 2 * e(x, y + 1) + e(x + 1, y + 1))
    - (e(x - 1, y - 1) + 2 * e(x, y - 1) + e(x + 1, y - 1))) / (8 * cellY);
  const slope = Math.atan(Math.hypot(dzdx, dzdy));
  const aspect = Math.atan2(dzdx, -dzdy);
  const azimuth = (315 * Math.PI) / 180;
  const altitude = (36 * Math.PI) / 180;
  return Math.sin(altitude) * Math.cos(slope)
    + Math.cos(altitude) * Math.sin(slope) * Math.cos(azimuth - aspect);
}

function bicubic(a, b, c, d, t) {
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}

function sampleField(field, cols, rows, gx, gy) {
  const x = Math.min(cols - 1.001, Math.max(0, gx));
  const y = Math.min(rows - 1.001, Math.max(0, gy));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = x - x0;
  const ty = y - y0;
  const row = yy => {
    const r = Math.min(rows - 1, Math.max(0, yy)) * cols;
    return bicubic(
      field[r + Math.max(0, x0 - 1)],
      field[r + x0],
      field[r + Math.min(cols - 1, x0 + 1)],
      field[r + Math.min(cols - 1, x0 + 2)],
      tx,
    );
  };
  return bicubic(
    row(Math.max(0, y0 - 1)),
    row(y0),
    row(Math.min(rows - 1, y0 + 1)),
    row(Math.min(rows - 1, y0 + 2)),
    ty,
  );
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
const crc32 = buf => {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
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
    const start = y * (stride + 1);
    raw[start] = 1; // Sub 过滤：地形是连续色带，Sub 压缩率最好
    for (let x = 0; x < stride; x++) {
      const value = rgba[y * stride + x];
      const left = x >= 4 ? rgba[y * stride + x - 4] : 0;
      raw[start + 1 + x] = (value - left) & 0xff;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function tileRange(bounds, z) {
  const n = 2 ** z;
  const x0 = Math.floor(((bounds.minLng + 180) / 360) * n);
  const x1 = Math.floor(((bounds.maxLng + 180) / 360) * n);
  const y0 = Math.floor(((1 - mercY(bounds.maxLat) / Math.PI) / 2) * n);
  const y1 = Math.floor(((1 - mercY(bounds.minLat) / Math.PI) / 2) * n);
  return { x0, x1, y0, y1 };
}

async function main() {
  const dem = await loadDem();
  const sw = gcj02ToWgs84(BAIYUN_VIEW_BOUNDS_GCJ.minLng, BAIYUN_VIEW_BOUNDS_GCJ.minLat);
  const ne = gcj02ToWgs84(BAIYUN_VIEW_BOUNDS_GCJ.maxLng, BAIYUN_VIEW_BOUNDS_GCJ.maxLat);
  const bounds = {
    minLng: Math.min(sw.lng, ne.lng) - PAD_DEG,
    maxLng: Math.max(sw.lng, ne.lng) + PAD_DEG,
    minLat: Math.min(sw.lat, ne.lat) - PAD_DEG,
    maxLat: Math.max(sw.lat, ne.lat) + PAD_DEG,
  };

  // 原生 1″ 网格（约 30m）：先把高程与光影算在这层，再双三次插值到瓦片像素。
  const step = 1 / (TILE.size - 1);
  const cols = Math.ceil((bounds.maxLng - bounds.minLng) / step) + 1;
  const rows = Math.ceil((bounds.maxLat - bounds.minLat) / step) + 1;
  const elev = new Float32Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    const lat = bounds.maxLat - y * step;
    for (let x = 0; x < cols; x++) elev[y * cols + x] = sampleNative(dem, bounds.minLng + x * step, lat);
  }
  const midLat = (bounds.minLat + bounds.maxLat) / 2;
  const cellX = 30.87 * Math.cos((midLat * Math.PI) / 180);
  const cellY = 30.87;
  const shade = new Float32Array(cols * rows);
  let minH = Infinity;
  let maxH = -Infinity;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const hs = hillshadeAt(elev, cols, rows, x, y, cellX, cellY);
      shade[y * cols + x] = Math.min(1, Math.max(0, hs));
      const h = elev[y * cols + x];
      minH = Math.min(minH, h);
      maxH = Math.max(maxH, h);
    }
  }

  let tiles = 0;
  let bytes = 0;
  const summary = [];
  for (const z of ZOOMS) {
    const n = 2 ** z;
    const { x0, x1, y0, y1 } = tileRange(bounds, z);
    const dir = join(OUT_DIR, String(z));
    mkdirSync(dir, { recursive: true });
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const rgba = Buffer.alloc(256 * 256 * 4);
        for (let py = 0; py < 256; py++) {
          const worldY = (ty + (py + 0.5) / 256) / n;
          const lat = invMercY((1 - 2 * worldY) * Math.PI);
          const gy = (bounds.maxLat - lat) / step;
          for (let px = 0; px < 256; px++) {
            const lng = ((tx + (px + 0.5) / 256) / n) * 360 - 180;
            const gx = (lng - bounds.minLng) / step;
            const h = sampleField(elev, cols, rows, gx, gy);
            const s = sampleField(shade, cols, rows, gx, gy);
            const [r, g, b] = tint(h);
            // 明暗比拉开：背光 0.52、受光 1.34；alpha 随高程微增，低处更透，水/道路仍可见。
            const k = 0.40 + 1.35 * s;
            const edge = Math.min(
              (lng - bounds.minLng),
              (bounds.maxLng - lng),
              (lat - bounds.minLat),
              (bounds.maxLat - lat),
            ) / 0.012;
            const feather = Math.min(1, Math.max(0, edge));
            const alpha = (0.68 + 0.14 * Math.min(1, Math.max(0, h / 320))) * (feather * feather * (3 - 2 * feather));
            const i = (py * 256 + px) * 4;
            rgba[i] = Math.min(255, r * k);
            rgba[i + 1] = Math.min(255, g * k);
            rgba[i + 2] = Math.min(255, b * k);
            rgba[i + 3] = Math.round(alpha * 255);
          }
        }
        const png = encodePng(256, 256, rgba);
        mkdirSync(join(dir, String(tx)), { recursive: true });
        writeFileSync(join(dir, String(tx), `${ty}.png`), png);
        tiles += 1;
        bytes += png.length;
      }
    }
    summary.push(`z${z}: ${(x1 - x0 + 1)}x${(y1 - y0 + 1)}`);
  }
  writeFileSync(join(OUT_DIR, 'bounds.json'), JSON.stringify({
    bounds: [bounds.minLng, bounds.minLat, bounds.maxLng, bounds.maxLat],
    zooms: [ZOOMS[0], ZOOMS.at(-1)],
    elevation: [Math.round(minH), Math.round(maxH)],
  }, null, 2) + '\n');
  console.log(`已输出 ${tiles} 张瓦片到 ${OUT_DIR}（${(bytes / 1024 / 1024).toFixed(1)} MB，高程 ${minH.toFixed(0)}–${maxH.toFixed(0)} m）`);
  console.log(summary.join('  '));
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
