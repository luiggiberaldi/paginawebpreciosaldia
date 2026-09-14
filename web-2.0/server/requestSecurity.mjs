import net from 'node:net';
import { createHmac } from 'node:crypto';
import { AppError } from './errors.mjs';

export const PRIMARY_HOST = 'preciosaldiaweb.vercel.app';
export const PRIMARY_ORIGIN = `https://${PRIMARY_HOST}`;
export function hostedEnvironment(env) { return env.VERCEL === '1' || env.NODE_ENV === 'production'; }
export function requestHost(req) {
  const raw = String(req.headers.host || '').toLowerCase();
  if (!raw || /[\s/@\\]/.test(raw)) return '';
  try { return new URL(`https://${raw}`).hostname; } catch { return ''; }
}
export function permittedOrigins(req, env) {
  const host = requestHost(req);
  const origin = req.headers.origin;
  if (typeof origin === 'undefined') return true;
  if (typeof origin !== 'string' || origin === 'null') return false;
  const own = new Set();
  if (!hostedEnvironment(env)) { own.add(`http://${req.headers.host}`); own.add(`https://${req.headers.host}`); }
  else {
    own.add(PRIMARY_ORIGIN);
    for (const candidate of [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL]) {
      if (typeof candidate === 'string' && /^[a-z0-9.-]+\.vercel\.app$/.test(candidate)) own.add(`https://${candidate}`);
    }
  }
  // Cross-origin additions are restricted to read-only catalog routes elsewhere.
  return own.has(origin) && !!host;
}
export function catalogOriginAllowed(req, env) {
  if (permittedOrigins(req, env)) return true;
  const origin = req.headers.origin;
  return typeof origin === 'string' && String(env.ALLOWED_ORIGINS || '').split(',').map(v => v.trim()).filter(v => /^https:\/\//.test(v)).includes(origin);
}
export function clientIdentity(req, env) {
  let ip;
  if (env.VERCEL === '1') {
    // Trust only Vercel ingress's documented overwrite of x-forwarded-for.
    // A custom proxy needs a separately verified trusted-proxy arrangement.
    const raw = req.headers['x-forwarded-for'];
    if (typeof raw !== 'string' || raw.includes(',') || !net.isIP(raw.trim())) throw new AppError(503, 'No se pudo verificar el origen de la solicitud.', 'client_identity_unavailable');
    ip = raw.trim();
  } else {
    ip = req.socket?.remoteAddress || '';
    if (!net.isIP(ip)) throw new AppError(503, 'No se pudo verificar el origen de la solicitud.', 'client_identity_unavailable');
  }
  if (ip.startsWith('::ffff:') && net.isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  if (!hostedEnvironment(env)) return ip;
  const secret = env.PRICE_STORE_WRITE_CAPABILITY || '';
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(secret)) throw new AppError(503, 'La protección de solicitudes no está configurada.', 'rate_store_unavailable');
  const derived = createHmac('sha256', secret).update('web2-rate-subject-v1').digest();
  return createHmac('sha256', derived).update(ip).digest('hex');
}
