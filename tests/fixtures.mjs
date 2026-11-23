// 合成测试图：真实结构 + 携带 GPS 的 EXIF，用于断言服务端剥除
function u16le(n) { return [n & 0xff, (n >> 8) & 0xff]; }
function u32le(n) { return [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]; }
function u16be(n) { return [(n >> 8) & 0xff, n & 0xff]; }

export const GPS_TIFF = (() => {
  const bytes = [];
  bytes.push(0x49, 0x49, 0x2a, 0x00, ...u32le(8));
  bytes.push(...u16le(0), ...u32le(14));
  bytes.push(...u16le(2));
  bytes.push(...u16le(0x0001), ...u16le(2), ...u32le(2), 0x4e, 0x00, 0x00, 0x00);
  bytes.push(...u16le(0x0002), ...u16le(5), ...u32le(3), ...u32le(40));
  for (const [num, den] of [[23, 1], [11, 1], [30, 1]]) bytes.push(...u32le(num), ...u32le(den));
  return new Uint8Array(bytes);
})();

function jpegSegment(marker, payload) {
  return new Uint8Array([0xff, marker, ...u16be(payload.length + 2), ...payload]);
}

export function jpegWithGpsExif({ width = 100, height = 80 } = {}) {
  const exifPayload = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...GPS_TIFF]);
  const sof = new Uint8Array([8, ...u16be(height), ...u16be(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  const sos = new Uint8Array([3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 0x3f, 0]);
  const parts = [
    new Uint8Array([0xff, 0xd8]),
    jpegSegment(0xe1, exifPayload),
    jpegSegment(0xfe, new TextEncoder().encode('synthetic comment')),
    jpegSegment(0xc0, sof),
    jpegSegment(0xda, sos),
    new Uint8Array([0x12, 0x34, 0xff, 0x00, 0x56, 0x78]),
    new Uint8Array([0xff, 0xd9]),
  ];
  let size = 0;
  for (const p of parts) size += p.length;
  const out = new Uint8Array(size);
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + data.length);
  out.set(u32be(data.length), 0);
  out.set(typeBytes, 4);
  out.set(data, 8);
  out.set(u32be(crc32(out.subarray(4, 8 + data.length))), 8 + data.length);
  return out;
}

function u32be(n) { return [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]; }

export function pngWithGpsExif({ width = 100, height = 80 } = {}) {
  const ihdr = new Uint8Array([...u32be(width), ...u32be(height), 8, 2, 0, 0, 0]);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('eXIf', GPS_TIFF),
    pngChunk('tEXt', new TextEncoder().encode('Comment\0GPS:23.18,113.30 device-test')),
    pngChunk('IDAT', new Uint8Array([0x78, 0x9c, 0x62, 0x00, 0x01, 0x00, 0x00, 0xff, 0xff, 0x03, 0x00, 0x00, 0x06, 0x00, 0x05])),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  let size = 0;
  for (const p of parts) size += p.length;
  const out = new Uint8Array(size);
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}

function webpChunk(type, payload) {
  const padded = payload.length % 2 ? new Uint8Array([...payload, 0]) : payload;
  const out = new Uint8Array(8 + padded.length);
  out.set(new TextEncoder().encode(type), 0);
  out.set(u32le(payload.length), 4);
  out.set(padded, 8);
  return out;
}

export function webpWithGpsExif({ width = 100, height = 80 } = {}) {
  const vp8x = new Uint8Array([0x08 | 0x04, 0, 0, 0, ...u32le(width - 1).slice(0, 3), ...u32le(height - 1).slice(0, 3)]);
  const bits = (width - 1) | ((height - 1) << 14);
  const vp8l = new Uint8Array([0x2f, ...u32le(bits)]);
  const exif = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...GPS_TIFF]);
  const chunks = [
    webpChunk('VP8X', vp8x),
    webpChunk('EXIF', exif),
    webpChunk('XMP ', new TextEncoder().encode('<x:xmpmeta>gps:23.18,113.30</x:xmpmeta>')),
    webpChunk('VP8L', vp8l),
  ];
  let bodySize = 4;
  for (const c of chunks) bodySize += c.length;
  const out = new Uint8Array(8 + bodySize);
  out.set(new TextEncoder().encode('RIFF'), 0);
  out.set(u32le(bodySize), 4);
  out.set(new TextEncoder().encode('WEBP'), 8);
  let offset = 12;
  for (const c of chunks) { out.set(c, offset); offset += c.length; }
  return out;
}

export function toBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}