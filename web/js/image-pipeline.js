const MAX_BYTES = 5 * 1024 * 1024;
const MAX_EDGE = 2560;

export async function reencodeImage(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw Object.assign(new Error('invalid_image'), { code: 'invalid_image' });
  }
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  // canvas 重编码即剥除全部 EXIF（含 GPS）；服务端还会二次剥除校验
  const type = file.type;
  for (const quality of [0.85, 0.6, 0.4]) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, type, quality));
    if (!blob) throw Object.assign(new Error('invalid_image'), { code: 'invalid_image' });
    if (blob.size <= MAX_BYTES) return blob;
    if (type === 'image/png') break;
  }
  throw Object.assign(new Error('image_too_large'), { code: 'image_too_large' });
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(Object.assign(new Error('invalid_image'), { code: 'invalid_image' }));
    reader.readAsDataURL(blob);
  });
}