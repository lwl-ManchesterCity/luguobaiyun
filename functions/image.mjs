export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_DIMENSION = 8192;
export const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const JPEG = 'image/jpeg', PNG = 'image/png', WEBP = 'image/webp';

function parseJpeg(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const segments = [];
  let pos = 2, width = 0, height = 0;
  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) return null;
    const start = pos;
    while (pos < bytes.length && bytes[pos] === 0xff) pos++;
    if (pos >= bytes.length) return null;
    const marker = bytes[pos++];
    if (marker === 0xd9) { segments.push({ start, end: pos, marker }); break; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { segments.push({ start, end: pos, marker }); continue; }
    if (pos + 2 > bytes.length) return null;
    const len = (bytes[pos] << 8) | bytes[pos + 1];
    if (len < 2 || pos + len > bytes.length) return null;
    const end = pos + len;
    if (marker === 0xda) {
      segments.push({ start, end, marker });
      let scan = end;
      while (scan + 1 < bytes.length) {
        if (bytes[scan] === 0xff && bytes[scan + 1] !== 0x00 && bytes[scan + 1] !== 0xff
          && !(bytes[scan + 1] >= 0xd0 && bytes[scan + 1] <= 0xd7)) break;
        scan++;
      }
      segments.push({ start: end, end: scan, marker: 0x00 });
      pos = scan;
      continue;
    }
    segments.push({ start, end, marker });
    const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
    if (isSof && end - pos >= 7) {
      height = (bytes[pos + 3] << 8) | bytes[pos + 4];
      width = (bytes[pos + 5] << 8) | bytes[pos + 6];
    }
    pos = end;
  }
  if (!width || !height) return null;
  return { contentType: JPEG, width, height, segments };
}

function concat(arrays) {
  let size = 0;
  for (const a of arrays) size += a.length;
  const out = new Uint8Array(size);
  let offset = 0;
  for (const a of arrays) { out.set(a, offset); offset += a.length; }
  return out;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'bKGD', 'pHYs', 'sBIT']);

function parsePng(bytes) {
  if (bytes.length < 8 || !PNG_SIG.every((b, i) => bytes[i] === b)) return null;
  const chunks = [];
  let pos = 8, width = 0, height = 0;
  const decoder = new TextDecoder('ascii');
  while (pos + 12 <= bytes.length) {
    const len = ((bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]) >>> 0;
    const type = decoder.decode(bytes.subarray(pos + 4, pos + 8));
    const end = pos + 12 + len;
    if (end > bytes.length) return null;
    chunks.push({ type, start: pos, end });
    if (type === 'IHDR' && len >= 8) {
      width = ((bytes[pos + 8] << 24) | (bytes[pos + 9] << 16) | (bytes[pos + 10] << 8) | bytes[pos + 11]) >>> 0;
      height = ((bytes[pos + 12] << 24) | (bytes[pos + 13] << 16) | (bytes[pos + 14] << 8) | bytes[pos + 15]) >>> 0;
    }
    pos = end;
    if (type === 'IEND') break;
  }
  if (!width || !height) return null;
  return { contentType: PNG, width, height, chunks };
}

function parseWebp(bytes) {
  const decoder = new TextDecoder('ascii');
  if (bytes.length < 12 || decoder.decode(bytes.subarray(0, 4)) !== 'RIFF'
    || decoder.decode(bytes.subarray(8, 12)) !== 'WEBP') return null;
  const chunks = [];
  let pos = 12, width = 0, height = 0;
  while (pos + 8 <= bytes.length) {
    const type = decoder.decode(bytes.subarray(pos, pos + 4));
    const size = (bytes[pos + 4] | (bytes[pos + 5] << 8) | (bytes[pos + 6] << 16) | (bytes[pos + 7] << 24)) >>> 0;
    const dataStart = pos + 8;
    const end = dataStart + size + (size % 2);
    if (dataStart + size > bytes.length) return null;
    chunks.push({ type, start: pos, end: Math.min(end, bytes.length), dataStart, size });
    if (type === 'VP8X' && size >= 10) {
      width = 1 + (bytes[dataStart + 4] | (bytes[dataStart + 5] << 8) | (bytes[dataStart + 6] << 16));
      height = 1 + (bytes[dataStart + 7] | (bytes[dataStart + 8] << 8) | (bytes[dataStart + 9] << 16));
    } else if (type === 'VP8 ' && size >= 10) {
      for (let i = dataStart; i + 7 < dataStart + size && i + 7 < bytes.length; i++) {
        if (bytes[i] === 0x9d && bytes[i + 1] === 0x01 && bytes[i + 2] === 0x2a) {
          width = (bytes[i + 3] | (bytes[i + 4] << 8)) & 0x3fff;
          height = (bytes[i + 5] | (bytes[i + 6] << 8)) & 0x3fff;
          break;
        }
      }
    } else if (type === 'VP8L' && size >= 5 && bytes[dataStart] === 0x2f) {
      const b = bytes[dataStart + 1] | (bytes[dataStart + 2] << 8) | (bytes[dataStart + 3] << 16) | (bytes[dataStart + 4] << 24);
      width = (b & 0x3fff) + 1;
      height = ((b >> 14) & 0x3fff) + 1;
    }
    pos = end;
  }
  if (!width || !height) return null;
  return { contentType: WEBP, width, height, chunks };
}

export function detectImage(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return null;
  const parsed = parseJpeg(bytes) ?? parsePng(bytes) ?? parseWebp(bytes);
  if (!parsed) return null;
  if (parsed.width > MAX_DIMENSION || parsed.height > MAX_DIMENSION) return null;
  return { contentType: parsed.contentType, width: parsed.width, height: parsed.height, parsed };
}

export function stripMetadata(bytes, detected) {
  const parsed = detected.parsed;
  if (parsed.contentType === JPEG) {
    // 保留 APP0(JFIF)/APP14(Adobe 色彩变换)，其余 APPn 与 COM 可能携带 EXIF/XMP/IPTC
    const kept = parsed.segments.filter(s => {
      if (s.marker === 0x00) return true;
      if (s.marker >= 0xe0 && s.marker <= 0xef) return s.marker === 0xe0 || s.marker === 0xee;
      return s.marker !== 0xfe;
    });
    return concat([new Uint8Array([0xff, 0xd8]), ...kept.map(s => bytes.subarray(s.start, s.end))]);
  }
  if (parsed.contentType === PNG) {
    const kept = parsed.chunks.filter(c => PNG_KEEP.has(c.type));
    return concat([new Uint8Array(PNG_SIG), ...kept.map(c => bytes.subarray(c.start, c.end))]);
  }
  const kept = parsed.chunks.filter(c => c.type !== 'EXIF' && c.type !== 'XMP ');
  const parts = kept.map(c => {
    const part = bytes.slice(c.start, c.end);
    if (c.type === 'VP8X' && c.size >= 10) part[8] &= ~(0x08 | 0x04);
    return part;
  });
  const body = concat(parts);
  const out = new Uint8Array(12 + body.length);
  out.set(bytes.subarray(0, 12), 0);
  const size = 4 + body.length;
  out[4] = size & 0xff; out[5] = (size >> 8) & 0xff; out[6] = (size >> 16) & 0xff; out[7] = (size >>> 24) & 0xff;
  out.set(body, 12);
  return out;
}

export function hasExif(bytes) {
  const decoder = new TextDecoder('ascii');
  const text = decoder.decode(bytes);
  if (text.includes('Exif\0') || text.includes('http://ns.adobe.com/xap/')) return true;
  const detected = detectImage(bytes);
  if (!detected) return false;
  if (detected.contentType === PNG) return detected.parsed.chunks.some(c => c.type === 'eXIf');
  if (detected.contentType === WEBP) return detected.parsed.chunks.some(c => c.type === 'EXIF' || c.type === 'XMP ');
  return detected.parsed.segments.some(s => s.marker >= 0xe1 && s.marker <= 0xed && s.marker !== 0xee);
}

export function extensionFor(contentType) {
  return contentType === JPEG ? 'jpg' : contentType === PNG ? 'png' : 'webp';
}