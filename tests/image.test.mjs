import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectImage, stripMetadata, hasExif, MAX_DIMENSION } from '../functions/image.mjs';
import { jpegWithGpsExif, pngWithGpsExif, webpWithGpsExif, GPS_TIFF } from './fixtures.mjs';

function containsSequence(haystack, needle) {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

const EXIF_HEADER = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]);

test('JPEG：识别魔数与尺寸', () => {
  const detected = detectImage(jpegWithGpsExif({ width: 100, height: 80 }));
  assert.equal(detected.contentType, 'image/jpeg');
  assert.equal(detected.width, 100);
  assert.equal(detected.height, 80);
});

test('JPEG：带 GPS EXIF 的图剥除后无 EXIF/GPS 字节', () => {
  const original = jpegWithGpsExif();
  assert.ok(hasExif(original));
  assert.ok(containsSequence(original, GPS_TIFF));
  const stripped = stripMetadata(original, detectImage(original));
  assert.equal(stripped[0], 0xff);
  assert.equal(stripped[1], 0xd8);
  assert.ok(!containsSequence(stripped, EXIF_HEADER));
  assert.ok(!containsSequence(stripped, GPS_TIFF));
  assert.ok(!hasExif(stripped));
  const redetected = detectImage(stripped);
  assert.equal(redetected.width, 100);
  assert.equal(redetected.height, 80);
});

test('PNG：eXIf 与 tEXt 剥除，关键块与 CRC 保留', () => {
  const original = pngWithGpsExif();
  assert.ok(hasExif(original));
  const stripped = stripMetadata(original, detectImage(original));
  assert.ok(!containsSequence(stripped, GPS_TIFF));
  assert.ok(!containsSequence(stripped, new TextEncoder().encode('eXIf')));
  assert.ok(!containsSequence(stripped, new TextEncoder().encode('GPS:23.18')));
  assert.ok(!hasExif(stripped));
  const detected = detectImage(stripped);
  assert.equal(detected.contentType, 'image/png');
  assert.equal(detected.width, 100);
  assert.ok(detected.parsed.chunks.some(c => c.type === 'IDAT'));
});

test('WebP：EXIF/XMP 块剥除，VP8X 标志位清零，RIFF 长度一致', () => {
  const original = webpWithGpsExif();
  assert.ok(hasExif(original));
  const stripped = stripMetadata(original, detectImage(original));
  assert.ok(!containsSequence(stripped, GPS_TIFF));
  assert.ok(!containsSequence(stripped, new TextEncoder().encode('EXIF')));
  assert.ok(!containsSequence(stripped, new TextEncoder().encode('xmpmeta')));
  assert.ok(!hasExif(stripped));
  const riffSize = stripped[4] | (stripped[5] << 8) | (stripped[6] << 16) | (stripped[7] << 24);
  assert.equal(riffSize, stripped.length - 8);
  const detected = detectImage(stripped);
  assert.equal(detected.width, 100);
  assert.equal(detected.height, 80);
  const vp8x = detected.parsed.chunks.find(c => c.type === 'VP8X');
  assert.equal(stripped[vp8x.dataStart] & (0x08 | 0x04), 0);
});

test('非法类型拒收：GIF/文本/空字节', () => {
  assert.equal(detectImage(new TextEncoder().encode('GIF89a..........')), null);
  assert.equal(detectImage(new TextEncoder().encode('这不是图片')), null);
  assert.equal(detectImage(new Uint8Array(0)), null);
});

test('超大尺寸拒收', () => {
  const huge = jpegWithGpsExif({ width: MAX_DIMENSION + 1, height: 80 });
  assert.equal(detectImage(huge), null);
});