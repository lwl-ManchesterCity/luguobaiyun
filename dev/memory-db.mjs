// 本地内存适配器：只实现部署 SDK 示例中已验证的查询面（select/eq/order/limit/insert/insertIfAbsent/update）
import { randomUUID } from 'node:crypto';

export class LocalError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

export function createMemoryDb(tables = { anchors: [], cards: [] }) {
  return { from(table) {
    if (!(table in tables)) throw new LocalError('invalid_table', 400);
    const filters = [], order = [];
    let mode = 'read', values, conflict, columns, count = 1000;
    const query = {
      select(value) { columns = value; return query; },
      eq(key, value) { filters.push([key, value]); return query; },
      order(key, options = {}) { order.push([key, options.ascending !== false]); return query; },
      limit(value) { count = value; return query; },
      insert(value) { mode = 'insert'; values = value; return query; },
      insertIfAbsent(value, options) { mode = 'insert'; values = value; conflict = options.onConflict.split(','); return query; },
      update(value) { mode = 'update'; values = value; return query; },
      then(fulfilled, rejected) {
        return Promise.resolve().then(() => {
          let result;
          if (mode === 'insert') {
            if (conflict && tables[table].some(row => conflict.every(key => row[key] === values[key]))) result = [];
            else { const row = { ...values }; tables[table].push(row); result = [row]; }
          } else {
            result = tables[table].filter(row => filters.every(([key, value]) => row[key] === value));
            if (mode === 'update') result.forEach(row => Object.assign(row, values));
          }
          for (const [key, asc] of [...order].reverse()) {
            result = [...result].sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (asc ? 1 : -1));
          }
          result = result.slice(0, count).map(row => columns
            ? Object.fromEntries(columns.split(',').map(key => [key.trim(), row[key]]))
            : { ...row });
          return { data: result, error: null };
        }).then(fulfilled, rejected);
      },
    };
    return query;
  } };
}

export function createMemoryStorage() {
  const objects = new Map();
  return {
    objects,
    async upload(path, bytes, options = {}) {
      if (objects.has(path) && !options.upsert) throw new LocalError('object_exists', 409);
      objects.set(path, { bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), type: options.contentType });
      return { ok: true };
    },
    async download(path) {
      const object = objects.get(path);
      if (!object) throw new LocalError('storage_object_not_found', 404);
      return new Response(object.bytes, { headers: { 'content-type': object.type, 'content-length': String(object.bytes.length) } });
    },
    async remove(paths) {
      for (const path of paths) objects.delete(path);
      return { ok: true };
    },
    async createSignedUploadUrl(path) { return { signedUrl: `/storage/v1/object/upload/sign/local/${path}` }; },
    async createSignedUrl(path) { return { signedUrl: `/storage/v1/object/sign/local/${path}` }; },
  };
}

export function createMemoryRuntime({ seed = null, adminToken = 'dev-fixture-token-not-real' } = {}) {
  const tables = { anchors: [], cards: [] };
  const db = createMemoryDb(tables);
  const storage = createMemoryStorage();
  const secrets = new Map();
  if (adminToken) secrets.set('ADMIN_TOKEN', adminToken);
  if (seed) {
    for (const anchor of seed.anchors ?? []) tables.anchors.push({ ...anchor });
    for (const card of seed.cards ?? []) tables.cards.push({ ...card });
  }
  return {
    db, storage, tables,
    secrets: { get: name => secrets.get(name) },
    BackendError: LocalError,
    newId: randomUUID,
  };
}