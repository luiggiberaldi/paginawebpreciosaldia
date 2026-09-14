import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { AppError } from './errors.mjs';
import { createLocalPriceRepository, createSupabasePriceRepository, createSupabaseRateLimiter, validatePriceMutation } from './priceRepository.mjs';
import { PRIMARY_HOST, hostedEnvironment, requestHost, permittedOrigins, catalogOriginAllowed, clientIdentity } from './requestSecurity.mjs';
const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.xml': 'application/xml; charset=utf-8', '.woff2': 'font/woff2' };
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);
const IMAGE_LIMIT = 3 * 1024 * 1024;
export function isPublicAddress(address) {
  if (net.isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || b === 2)) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) || (a === 203 && b === 0 && c === 113));
  }
  if (net.isIP(address) === 6) {
    const a = address.toLowerCase();
    return /^[23][0-9a-f]{3}:/.test(a) && !a.startsWith('2001:db8:') && !a.startsWith('2001:0:') && !a.startsWith('2002:');
  }
  return false;
}
export async function validateImageUrl(raw, allowedHosts, lookup = dns.lookup) {
  let url; try { url = new URL(raw); } catch { throw new AppError(400, 'URL de imagen inválida.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port && url.port !== '443' || url.hash || net.isIP(url.hostname.replaceAll('[', '').replaceAll(']', '')) || !allowedHosts.has(url.hostname.toLowerCase())) throw new AppError(403, 'El origen de esa imagen no está autorizado.');
  const answers = await lookup(url.hostname, { all: true, verbatim: true }).catch(() => { throw new AppError(502, 'No se pudo resolver el origen de la imagen.'); });
  if (!answers.length || answers.some(a => !isPublicAddress(a.address))) throw new AppError(403, 'El destino de imagen no es una dirección pública permitida.');
  return { url, address: answers.find(a => a.family === 4) || answers[0] };
}
async function pinnedImageFetch(destination) {
  return new Promise((resolve, reject) => {
    let settled = false; let timer;
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); if (error) reject(error); else resolve(value); };
    const { url, address } = destination;
    const request = https.request(url, { method: 'GET', servername: url.hostname, headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif', 'User-Agent': 'PreciosAlDia-Web2/2.0' }, lookup(_hostname, options, callback) { if (options?.all) callback(null, [address]); else callback(null, address.address, address.family); } }, response => {
      if (response.statusCode >= 300 && response.statusCode < 400) { response.destroy(); finish(new AppError(502, 'El origen redirige; no se siguen redirecciones de imágenes.')); return; }
      if (response.statusCode !== 200) { response.destroy(); finish(new AppError(502, 'El servidor de imágenes no devolvió una imagen disponible.')); return; }
      const type = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!IMAGE_TYPES.has(type)) { response.destroy(); finish(new AppError(415, 'El recurso no es una imagen raster permitida.')); return; }
      if (Number(response.headers['content-length']) > IMAGE_LIMIT) { response.destroy(); finish(new AppError(413, 'La imagen supera el tamaño máximo.')); return; }
      const buffers = []; let bytes = 0;
      response.on('data', chunk => { bytes += chunk.length; if (bytes > IMAGE_LIMIT) { response.destroy(); finish(new AppError(413, 'La imagen supera el tamaño máximo.')); } else buffers.push(chunk); });
      response.on('error', () => finish(new AppError(502, 'La descarga de imagen se interrumpió.')));
      response.on('end', () => finish(null, { type, body: Buffer.concat(buffers) }));
    });
    timer = setTimeout(() => { request.destroy(); finish(new AppError(504, 'Tiempo de espera de imagen agotado.')); }, 10000);
    request.on('error', () => finish(new AppError(502, 'No se pudo descargar la imagen.'))); request.end();
  });
}
async function readBody(req, limit = 32768) {
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') throw new AppError(415, 'El cuerpo comprimido no está admitido.');
  if (Number(req.headers['content-length']) > limit) throw new AppError(413, 'La solicitud es demasiado grande.');
  // Explicitly bound both standard Node streams and provider-parsed request helpers.
  if (req.readableEnded && req.body !== undefined) {
    const text = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(text) > limit) throw new AppError(413, 'La solicitud es demasiado grande.');
    try { return JSON.parse(text); } catch { throw new AppError(400, 'El cuerpo debe ser JSON válido.'); }
  }
  const raw = await new Promise((resolve, reject) => {
    let bytes = 0; const chunks = []; let settled = false;
    const cleanup = () => { clearTimeout(timer); req.off('data', onData); req.off('end', onEnd); req.off('error', onError); req.off('aborted', onAbort); };
    const finish = (error, value) => { if (settled) return; settled = true; cleanup(); if (error) { req.resume(); reject(error); } else resolve(value); };
    const onData = chunk => { bytes += chunk.length; if (bytes > limit) finish(new AppError(413, 'La solicitud es demasiado grande.')); else chunks.push(Buffer.from(chunk)); };
    const onEnd = () => finish(null, Buffer.concat(chunks));
    const onError = () => finish(new AppError(400, 'No se pudo leer la solicitud.'));
    const onAbort = () => finish(new AppError(400, 'La solicitud fue interrumpida.'));
    const timer = setTimeout(() => finish(new AppError(408, 'Tiempo de lectura de solicitud agotado.')), 15000);
    req.on('data', onData); req.once('end', onEnd); req.once('error', onError); req.once('aborted', onAbort);
  });
  try { return JSON.parse(raw.toString('utf8')); } catch { throw new AppError(400, 'El cuerpo debe ser JSON válido.'); }
}
async function boundedJson(response, max = 512000) {
  if (!response.ok) throw new AppError(502, 'El servicio externo no está disponible.');
  const reader = response.body?.getReader(); if (!reader) throw new AppError(502, 'Respuesta externa vacía.');
  let count = 0; const chunks = [];
  try { for (;;) { const { value, done } = await reader.read(); if (done) break; count += value.byteLength; if (count > max) throw new AppError(502, 'Respuesta externa demasiado grande.'); chunks.push(Buffer.from(value)); } return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch (error) { await reader.cancel().catch(() => {}); throw error instanceof AppError ? error : new AppError(502, 'Respuesta externa inválida.'); }
}
export function createHandler(options = {}) {
  const env = options.env || process.env;
  const hosted = hostedEnvironment(env);
  const publicDir = path.resolve(options.publicDir || path.join(project, 'public'));
  const dataDir = path.resolve(options.dataDir || path.join(project, 'data'));
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const priceRepository = options.priceRepository || (!hosted && env.PRICE_STORE_MODE === 'local'
    ? createLocalPriceRepository({ file: path.join(dataDir, 'price-config.json') })
    : createSupabasePriceRepository({ env, fetchImpl }));
  const sharedLimiter = options.sharedLimiter || (hosted ? createSupabaseRateLimiter({ env, fetchImpl }) : null);
  const token = options.adminToken ?? env.PRICE_ADMIN_TOKEN ?? '';
  const tokenHash = createHash('sha256').update(token).digest();
  const imageHosts = new Set(String(env.IMAGE_ALLOWED_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
  const keys = String(env.GROQ_KEYS || [env.VITE_GROQ_API_KEY, env.VITE_GROQ_API_KEY_SECONDARY].filter(Boolean).join(',')).split(',').map(s => s.trim()).filter(Boolean);
  const analyticsId = /^G-[A-Z0-9]+$/.test(env.GA4_MEASUREMENT_ID || '') ? env.GA4_MEASUREMENT_ID : null;
  const rateLimit = options.rateLimit ?? 100; const chatLimit = options.chatLimit ?? 20;
  const limits = new Map(); let keyIndex = 0; let rateCache = null;
  let knowledge = 'Eres el asistente de Precios al Día. Responde en español sobre las funciones documentadas. No inventes capacidades, testimonios ni garantías técnicas. Si no sabes, recomienda consultar al asesor.';
  try { const c = JSON.parse(fs.readFileSync(path.join(project, 'server/knowledge.json'), 'utf8')); if (typeof c.chatKnowledge === 'string') knowledge += '\n\nReferencia documentada del producto:\n' + c.chatKnowledge; } catch { /* Missing optional reference never invents a response. */ }
  const safeLog = event => { try { options.onEvent?.(event); } catch { /* Logging cannot turn a committed write into failure. */ } };
  async function limited(ip, scope, max, res) {
    if (sharedLimiter) {
      const result = await sharedLimiter.consume(scope, ip);
      if (!result.allowed) res.setHeader('Retry-After', String(Math.max(1, result.retryAfter)));
      return !result.allowed;
    }
    const now = Date.now(); if (limits.size >= 2000) { for (const [key, item] of limits) { if (item.until <= now) limits.delete(key); } if (limits.size >= 2000) limits.delete(limits.keys().next().value); }
    const key = `${scope}:${ip}`; let item = limits.get(key); if (!item || item.until <= now) { item = { count: 0, until: now + 300000 }; limits.set(key, item); } item.count++; if (item.count > max) res.setHeader('Retry-After', '300'); return item.count > max;
  }
  async function currentPrice() { return priceRepository.get(); }
  function headers(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin'); res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    const analytics = analyticsId ? ' https://www.googletagmanager.com' : '';
    res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self'${analytics}; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'${analyticsId ? ' https://www.google-analytics.com https://region1.google-analytics.com https://www.googletagmanager.com' : ''}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`);
    res.setHeader('Cache-Control', 'no-cache'); res.setHeader('Vary', 'Origin');
    if (requestHost(req) !== PRIMARY_HOST || env.VERCEL_ENV !== 'production') res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const origin = req.headers.origin;
    const route = new URL(req.url, 'http://127.0.0.1').pathname;
    const readCatalog = ['/api/search-image', '/api/image-proxy'].includes(route) && ['GET', 'OPTIONS'].includes(req.method);
    const allowed = readCatalog ? catalogOriginAllowed(req, env) : permittedOrigins(req, env);
    if (origin && allowed) res.setHeader('Access-Control-Allow-Origin', origin);
    return allowed;
  }
  function json(res, status, data) { if (res.writableEnded || res.destroyed) return; res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(data)); }
  function authorized(req) { if (!token || token.length < 32) throw new AppError(503, 'La administración no está configurada. Define una credencial segura en el servidor.', 'admin_unconfigured'); const candidate = String(req.headers.authorization || '').replace(/^Bearer /, ''); const digest = createHash('sha256').update(candidate).digest(); if (!String(req.headers.authorization || '').startsWith('Bearer ') || !timingSafeEqual(digest, tokenHash)) throw new AppError(401, 'Credencial de administración inválida.', 'unauthorized'); }
  async function externalJson(url, config = {}, max = 512000) { const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 10000); try { return await boundedJson(await fetchImpl(url, { ...config, signal: controller.signal, redirect: 'error' }), max); } catch (error) { throw error instanceof AppError ? error : new AppError(502, 'No se pudo completar la consulta externa.'); } finally { clearTimeout(timer); } }
  async function api(req, res, url, originAllowed) {
    const route = url.pathname;
    const methods = ['/api/chat', '/api/admin/price'].includes(route) ? ['POST', 'OPTIONS'] : ['GET', 'OPTIONS'];
    const known = new Set(['/api', '/api/price', '/api/admin/price', '/api/readiness', '/api/chat', '/api/search-image', '/api/image-proxy', '/api/rates', '/api/config']);
    if (!known.has(route)) return json(res, 404, { error: 'Ruta no encontrada.' });
    if (!originAllowed) return json(res, 403, { error: 'Origen no autorizado.' });
    if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Methods', methods.join(', ')); res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization'); res.setHeader('Access-Control-Max-Age', '600'); res.statusCode = 204; res.end(); return; }
    if (!methods.includes(req.method)) { res.setHeader('Allow', methods.join(', ')); return json(res, 405, { error: 'Método no permitido.' }); }
    if (route === '/api') return json(res, 200, { message: 'Hello, world!' });
    if (route === '/api/config') return json(res, 200, { analyticsId: env.VERCEL_ENV === 'production' && requestHost(req) === PRIMARY_HOST ? analyticsId : null });
    const ip = clientIdentity(req, env);
    if (await limited(ip, 'api', rateLimit, res)) return json(res, 429, { error: 'Demasiadas solicitudes. Intenta de nuevo más tarde.' });
    if (route === '/api/readiness') {
      await currentPrice();
      return json(res, 200, { ready: true, priceStore: priceRepository.kind === 'repository' ? 'persistent' : 'local-test-only' });
    }
    if (route === '/api/price') return json(res, 200, await currentPrice());
    if (route === '/api/admin/price') {
      if (hosted && env.VERCEL_ENV !== 'production' && env.PREVIEW_PRICE_WRITES !== 'isolated-only') throw new AppError(503, 'Las escrituras están deshabilitadas en esta vista previa.', 'preview_writes_disabled');
      if (hosted && (env.PRICE_WRITES_ENABLED !== 'true' || env.VERCEL_ENV === 'production' && requestHost(req) !== PRIMARY_HOST)) throw new AppError(503, 'La edición permanece congelada hasta completar la activación autorizada.', 'price_writes_frozen');
      if (await limited(ip, 'admin', 12, res)) return json(res, 429, { error: 'Demasiados intentos de administración.' });
      authorized(req);
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new AppError(415, 'Usa Content-Type application/json.');
      const change = validatePriceMutation(await readBody(req, 4096));
      const receipt = await priceRepository.update(change);
      if (receipt.persisted !== true || receipt.success !== true || receipt.operationId !== change.operationId || receipt.price !== change.price || receipt.comparePrice !== change.comparePrice || receipt.revision !== change.expectedRevision + 1) throw new AppError(503, 'El almacenamiento no confirmó la operación solicitada.', 'write_unconfirmed');
      safeLog({ action: 'price-update', ok: true, revision: receipt.revision, operationId: receipt.operationId });
      return json(res, 200, receipt);
    }
    if (route === '/api/rates') {
      if (rateCache && Date.now() - rateCache.at < 300000) return json(res, 200, { ...rateCache.data, cached: true, stale: false });
      try { const data = await externalJson('https://ve.dolarapi.com/v1/dolares/oficial', {}, 16384); if (!Number.isFinite(data.promedio) || data.promedio <= 0) throw new AppError(502, 'La referencia de tasa recibida es inválida.'); const value = { promedio: data.promedio, fechaActualizacion: typeof data.fechaActualizacion === 'string' ? data.fechaActualizacion : null, source: 'dolarapi-bcv' }; rateCache = { at: Date.now(), data: value }; return json(res, 200, { ...value, cached: false, stale: false }); }
      catch (error) { if (rateCache && Date.now() - rateCache.at < 86400000) return json(res, 200, { ...rateCache.data, cached: true, stale: true }); throw error; }
    }
    if (route === '/api/image-proxy') {
      const raw = url.searchParams.get('url'); if (!raw) throw new AppError(400, 'Falta el parámetro url.'); if (raw.length > 2048) throw new AppError(400, 'URL demasiado larga.');
      if (!imageHosts.size) throw new AppError(503, 'El catálogo de orígenes de imagen aún no está configurado.');
      const destination = await validateImageUrl(raw, imageHosts, options.lookup || dns.lookup);
      const image = await (options.imageFetcher || pinnedImageFetch)(destination);
      if (!IMAGE_TYPES.has(image.type) || !Buffer.isBuffer(image.body)) throw new AppError(415, 'Formato de imagen no permitido.'); if (image.body.length > IMAGE_LIMIT) throw new AppError(413, 'La imagen supera el tamaño máximo.');
      return json(res, 200, { success: true, dataUri: `data:${image.type};base64,${image.body.toString('base64')}` });
    }
    if (route === '/api/search-image') {
      const q = (url.searchParams.get('q') || '').trim(); if (q.length < 3 || q.length > 120) throw new AppError(400, 'La búsqueda debe tener entre 3 y 120 caracteres.');
      const explicitCatalog = !!env.SUPABASE_CATALOG_URL || !!env.SUPABASE_CATALOG_KEY;
      const base = explicitCatalog ? env.SUPABASE_CATALOG_URL : env.NEXT_PUBLIC_SUPABASE_URL;
      const key = explicitCatalog ? env.SUPABASE_CATALOG_KEY : env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      if (!base || !key) throw new AppError(503, 'El catálogo de imágenes aún no está configurado.');
      let endpoint; try { endpoint = new URL('/rest/v1/product_images_catalog', base); if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) throw new Error(); } catch { throw new AppError(503, 'La configuración del catálogo no es válida.'); }
      const config = { headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/json' } };
      const slug = q.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const exact = new URL(endpoint); exact.searchParams.set('select', 'name,image_url'); exact.searchParams.set('id', `eq.${slug}`); exact.searchParams.set('limit', '1');
      let records = await externalJson(exact.href, config); if (!Array.isArray(records)) throw new AppError(502, 'Formato del catálogo no válido.');
      if (!records.length) {
        const words = q.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter(w => w.length > 2).slice(0, 10) || [];
        if (words.length) { const partial = new URL(endpoint); partial.searchParams.set('select', 'name,image_url'); partial.searchParams.set('tags', `ov.{${words.join(',')}}`); partial.searchParams.set('limit', '100'); records = await externalJson(partial.href, config); if (!Array.isArray(records)) throw new AppError(502, 'Formato del catálogo no válido.'); records = records.map(r => ({ ...r, score: words.reduce((n, w) => n + (String(r.name).toLowerCase().includes(w) ? 10 : 0), 0) })).filter(r => r.score > 0).sort((a, b) => b.score - a.score); }
      }
      const matches = records.slice(0, 5).filter(r => typeof r.name === 'string' && typeof r.image_url === 'string' && /^https:\/\//.test(r.image_url)).map(r => ({ title: r.name, dataUri: r.image_url }));
      if (!matches.length) throw new AppError(404, 'No se encontraron imágenes en el catálogo.'); return json(res, 200, { success: true, matches });
    }
    if (route === '/api/chat') {
      if (await limited(ip, 'chat', chatLimit, res)) return json(res, 429, { error: 'Has alcanzado el límite de consultas. Espera unos minutos o contacta al asesor.' });
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new AppError(415, 'Usa Content-Type application/json.');
      const body = await readBody(req, 32768);
      if (!body || !Array.isArray(body.messages) || !body.messages.length || body.messages.length > 21) throw new AppError(400, 'Envía entre 1 y 20 mensajes válidos.');
      const messages = body.messages.filter(m => m?.role !== 'system'); let length = 0;
      if (!messages.length || messages.length > 20 || messages.some(m => !m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || !m.content.trim() || m.content.length > 4000) || messages.at(-1).role !== 'user') throw new AppError(400, 'El historial de conversación no es válido.');
      messages.forEach(m => { length += m.content.length; }); if (length > 20000) throw new AppError(413, 'El historial de conversación es demasiado largo.');
      if (!keys.length) throw new AppError(503, 'El asistente necesita configuración del servidor. Mientras tanto, puedes hablar con un asesor por WhatsApp.');
      const current = await currentPrice();
      const prompt = `${knowledge}\n\nINSTRUCCIONES DE LA WEB 2.0: El precio autoritativo actual es ${current.price} USD y la referencia es ${current.comparePrice} USD. Este dato sustituye cualquier precio histórico del contexto. No afirmes estadísticas, disponibilidad de cupos, valoraciones ni activaciones sin fuente. Las funciones offline requieren equipo preparado y energía; tasas, nube y supervisor remoto requieren conexión. El asistente puede equivocarse. No solicites PIN, credenciales ni datos de pago. No afirmes que procesas pagos o activas licencias. Remite al asesor cuando corresponda.`;
      const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), 35000); const disconnect = () => { if (!res.writableEnded) controller.abort(); }; res.on('close', disconnect);
      let upstream;
      try {
        const start = keyIndex;
        for (let attempt = 0; attempt < keys.length && !controller.signal.aborted; attempt++) {
          const i = (start + attempt) % keys.length; keyIndex = (i + 1) % keys.length;
          try { upstream = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${keys[i]}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'llama-3.3-70b-versatile', messages: [{ role: 'system', content: prompt }, ...messages.map(m => ({ role: m.role, content: m.content }))], temperature: 0.7, max_tokens: 2048, stream: true }), signal: controller.signal, redirect: 'error' });
            if (upstream.ok) break; await upstream.body?.cancel().catch(() => {}); if (![401, 403, 429].includes(upstream.status) && upstream.status < 500) break;
          } catch { upstream = null; }
        }
        if (!upstream?.ok || !upstream.body) throw new AppError(controller.signal.aborted ? 504 : 503, 'El asistente no está disponible en este momento. Intenta nuevamente o habla con el asesor.');
        res.statusCode = 200; res.setHeader('Content-Type', 'text/event-stream; charset=utf-8'); res.setHeader('Cache-Control', 'no-cache, no-transform'); res.setHeader('X-Accel-Buffering', 'no'); res.flushHeaders();
        const reader = upstream.body.getReader(); let bytes = 0;
        for (;;) { const { value, done } = await reader.read(); if (done) break; if (controller.signal.aborted || res.destroyed) { await reader.cancel().catch(() => {}); break; } bytes += value.byteLength; if (bytes > 512000) { await reader.cancel().catch(() => {}); throw new AppError(502, 'Respuesta demasiado grande.'); } if (!res.write(Buffer.from(value))) await new Promise(resolve => { const done = () => { res.off('drain', done); res.off('close', done); resolve(); }; res.once('drain', done); res.once('close', done); }); }
        if (!res.destroyed) res.end();
      } catch (error) {
        if (!res.headersSent) throw error instanceof AppError ? error : new AppError(503, 'No se pudo completar la respuesta del asistente.');
        if (!res.destroyed && !res.writableEnded) res.end('data: {"error":"Respuesta interrumpida"}\n\n');
      } finally { clearTimeout(timeout); res.off('close', disconnect); }
    }
  }
  async function handle(req, res) {
    try {
      const originAllowed = headers(req, res);
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) { await api(req, res, url, originAllowed); return; }
      if (!['GET', 'HEAD'].includes(req.method)) { res.setHeader('Allow', 'GET, HEAD'); return json(res, 405, { error: 'Método no permitido.' }); }
      let decoded; try { decoded = decodeURIComponent(url.pathname); } catch { throw new AppError(400, 'Ruta inválida.'); }
      if (decoded.includes('\\') || decoded.includes('\0') || decoded.split('/').some(part => part.startsWith('.'))) throw new AppError(403, 'Ruta no permitida.');
      const relative = decoded === '/' || decoded === '/preciosaldia-intro.html' ? 'index.html' : decoded.replace(/^\/+/, '');
      const target = path.resolve(publicDir, relative);
      if (!target.startsWith(publicDir + path.sep)) throw new AppError(403, 'Ruta no permitida.');
      const real = await fsp.realpath(target).catch(() => null); if (!real || !real.startsWith(publicDir + path.sep)) throw new AppError(404, 'Archivo no encontrado.');
      const stat = await fsp.stat(real); if (!stat.isFile()) throw new AppError(404, 'Archivo no encontrado.');
      const type = MIME[path.extname(real).toLowerCase()]; if (!type) throw new AppError(404, 'Archivo no encontrado.');
      res.statusCode = 200; res.setHeader('Content-Type', type); res.setHeader('Content-Length', stat.size);
      if (req.method === 'HEAD') { res.end(); return; }
      const stream = fs.createReadStream(real); stream.on('error', () => res.destroy()); stream.pipe(res);
    } catch (error) {
      safeLog({ action: 'request', ok: false, status: error.status || 500 });
      if (!res.headersSent) json(res, error.status || 500, { error: error instanceof AppError ? error.message : 'No se pudo completar la solicitud.', ...(error instanceof AppError && error.code ? { code: error.code } : {}) }); else if (!res.writableEnded) res.end();
    }
  }
  return handle;
}
export function createApp(options = {}) { return http.createServer(createHandler(options)); }
