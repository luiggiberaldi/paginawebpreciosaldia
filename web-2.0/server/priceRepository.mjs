import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppError } from './errors.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const boundedInteger = value => Number.isSafeInteger(value) && value >= 1 && value <= 100000;
const validRevision = value => Number.isSafeInteger(value) && value >= 1 && value <= 2147483647;
export function validatePriceMutation(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError(400, 'Introduce una configuración de precios válida.', 'invalid_price');
  const { price, comparePrice, expectedRevision, operationId } = input;
  if (!boundedInteger(price) || !boundedInteger(comparePrice) || comparePrice < price) throw new AppError(400, 'Usa precios enteros entre 1 y 100000; la referencia no puede ser menor al precio.', 'invalid_price');
  if (!validRevision(expectedRevision)) throw new AppError(400, 'Consulta la versión actual del precio antes de guardar.', 'invalid_revision');
  if (typeof operationId !== 'string' || !UUID.test(operationId)) throw new AppError(400, 'La operación de guardado necesita un identificador válido.', 'invalid_operation');
  return { price, comparePrice, expectedRevision, operationId: operationId.toLowerCase() };
}
export function normalizePrice(row, source = 'repository') {
  if (!row || !boundedInteger(row.price) || !boundedInteger(row.comparePrice) || row.comparePrice < row.price || !validRevision(row.revision)) throw new AppError(503, 'El repositorio devolvió una configuración inválida.', 'invalid_repository_response');
  return { price: row.price, comparePrice: row.comparePrice, revision: row.revision, updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : null, persisted: true, source };
}
function unavailable() { return new AppError(503, 'El almacenamiento persistente de precios aún no está configurado.', 'price_store_unavailable'); }

// Only explicit local mode may use this adapter. Production never falls back to a file.
export function createLocalPriceRepository({ file, initialValue = null } = {}) {
  if (!file) throw new TypeError('A dedicated local file is required');
  let queue = Promise.resolve();
  const load = async () => {
    try {
      const state = JSON.parse(await fs.readFile(file, 'utf8'));
      normalizePrice(state.current, 'local-file');
      if (!state.operations || typeof state.operations !== 'object' || Array.isArray(state.operations)) throw new Error('invalid operations');
      return state;
    } catch (error) {
      if (error.code === 'ENOENT' && initialValue) return { current: normalizePrice(initialValue, 'local-file'), operations: {} };
      throw new AppError(503, 'No se pudo leer el precio local. Inicializa el almacén o revisa su estado.', 'price_store_unavailable');
    }
  };
  async function store(state) {
    const temporary = path.join(path.dirname(file), `.price-${randomUUID()}.tmp`);
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      const handle = await fs.open(temporary, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(state)); await handle.sync(); } finally { await handle.close(); }
      await fs.rename(temporary, file);
    } catch {
      await fs.unlink(temporary).catch(() => {});
      throw new AppError(503, 'No se recibió confirmación de almacenamiento. Consulta la operación antes de reintentar.', 'write_unconfirmed');
    }
  }
  return {
    kind: 'local-file',
    async get() { return normalizePrice((await load()).current, 'local-file'); },
    async update(input) {
      const change = validatePriceMutation(input);
      const job = queue.then(async () => {
        const state = await load();
        const existing = state.operations[change.operationId];
        if (existing) {
          if (existing.price !== change.price || existing.comparePrice !== change.comparePrice || existing.expectedRevision !== change.expectedRevision) throw new AppError(409, 'El identificador ya pertenece a otro cambio. Consulta el precio actual.', 'operation_mismatch');
          return { ...existing.receipt, replayed: true };
        }
        if (state.current.revision !== change.expectedRevision) throw new AppError(409, 'Otro cambio actualizó el precio. Revisa la versión más reciente.', 'revision_conflict');
        const current = normalizePrice({ ...change, revision: state.current.revision + 1, updatedAt: new Date().toISOString() }, 'local-file');
        const receipt = { ...current, success: true, operationId: change.operationId, replayed: false };
        state.current = current;
        state.operations[change.operationId] = { ...change, receipt };
        await store(state);
        return receipt;
      });
      queue = job.catch(() => {});
      return job;
    }
  };
}

function config(env) {
  const raw = env.PRICE_STORE_URL;
  const key = env.PRICE_STORE_ANON_KEY;
  if (!raw || !key) throw unavailable();
  let url; try { url = new URL(raw); } catch { throw unavailable(); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port && url.port !== '443' || url.search || url.hash || !['', '/'].includes(url.pathname)) throw unavailable();
  // An unverified role hint is only used to reject obvious privilege mistakes.
  if (key.startsWith('sb_secret_')) throw new AppError(503, 'El repositorio requiere una clave pública de API y una capacidad privada separada.', 'price_store_config');
  try {
    const claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'));
    if (claims.role === 'service_role') throw new AppError(503, 'No uses una clave de servicio como clave pública del repositorio.', 'price_store_config');
  } catch (error) { if (error instanceof AppError) throw error; }
  return { url, key };
}
export function createStoreTransport({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  return async (name, payload) => {
    const { url, key } = config(env);
    const endpoint = new URL(`/rest/v1/rpc/${name}`, url);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(endpoint.href, { method: 'POST', redirect: 'error', cache: 'no-store', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(payload), signal: controller.signal });
      if (Number(response.headers.get('content-length')) > 65536) throw new AppError(503, 'Respuesta de repositorio no válida.', 'price_store_unavailable');
      const reader = response.body?.getReader(); if (!reader) throw unavailable();
      let size = 0; const pieces = [];
      try {
        for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.byteLength; if (size > 65536) { await reader.cancel(); throw unavailable(); } pieces.push(Buffer.from(value)); }
      } finally { reader.releaseLock(); }
      let data; try { data = JSON.parse(Buffer.concat(pieces).toString('utf8')); } catch { throw unavailable(); }
      if (!response.ok) {
        if (data.code === '40001') throw new AppError(409, 'Otro cambio actualizó el precio. Revisa la versión más reciente.', 'revision_conflict');
        if (data.code === 'P0001' && data.message === 'operation_mismatch') throw new AppError(409, 'El identificador ya pertenece a otro cambio.', 'operation_mismatch');
        if (data.code === '22023') throw new AppError(400, 'Datos de operación inválidos.', 'invalid_price');
        // Provider error bodies are never forwarded; credential errors are server configuration faults.
        if (data.code === '42501') throw new AppError(503, 'El servidor no tiene acceso autorizado al almacenamiento.', 'price_store_access');
        if (data.code === 'P0002') throw new AppError(503, 'El precio de producción aún no está inicializado.', 'price_store_uninitialized');
        throw unavailable();
      }
      return data;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(503, 'No se recibió confirmación del repositorio. Consulta el estado antes de reintentar.', 'write_unconfirmed');
    } finally { clearTimeout(timeout); }
  };
}
function capability(env) {
  const value = env.PRICE_STORE_WRITE_CAPABILITY || '';
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(value)) throw new AppError(503, 'La capacidad privada del almacén no está configurada.', 'price_store_access');
  return value;
}
export function createSupabasePriceRepository({ env = process.env, fetchImpl = globalThis.fetch, rpc } = {}) {
  const call = rpc || createStoreTransport({ env, fetchImpl });
  return {
    kind: 'repository',
    async get() { return normalizePrice(await call('web2_get_price', {})); },
    async update(input) {
      const change = validatePriceMutation(input);
      const row = await call('web2_update_price', { p_capability: capability(env), p_price: change.price, p_compare_price: change.comparePrice, p_expected_revision: change.expectedRevision, p_operation_id: change.operationId });
      if (row?.persisted !== true || row?.success !== true || String(row.operationId).toLowerCase() !== change.operationId || row.price !== change.price || row.comparePrice !== change.comparePrice || row.revision !== change.expectedRevision + 1) throw new AppError(503, 'El servidor no devolvió una confirmación de la operación solicitada.', 'write_unconfirmed');
      return { ...normalizePrice(row), success: true, operationId: change.operationId, replayed: row.replayed === true };
    }
  };
}
export function createSupabaseRateLimiter({ env = process.env, fetchImpl = globalThis.fetch, rpc } = {}) {
  const call = rpc || createStoreTransport({ env, fetchImpl });
  return {
    async consume(scope, subjectHash) {
      const result = await call('web2_consume_rate', { p_capability: capability(env), p_scope: scope, p_subject_hash: subjectHash });
      if (!result || typeof result.allowed !== 'boolean' || !Number.isInteger(result.retryAfter) || result.retryAfter < 0 || result.retryAfter > 300 || !Number.isInteger(result.remaining) || result.remaining < 0) throw unavailable();
      return result;
    }
  };
}
