export const COMMERCIAL_HOST = 'preciosaldiaweb.vercel.app';

function readOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || url.search || url.hash || !['', '/'].includes(url.pathname)) return null;
    return url;
  } catch { return null; }
}
function keyMetadata(key) {
  if (typeof key !== 'string' || !key) return { kind: 'missing' };
  if (key.startsWith('sb_secret_')) return { kind: 'privileged' };
  if (key.startsWith('sb_publishable_')) return { kind: 'publishable', pairVerified: false };
  try {
    if (key.split('.').length !== 3) return { kind: 'unknown' };
    const claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'));
    return { kind: claims.role === 'anon' ? 'anon-jwt' : 'privileged-or-unknown', projectRef: claims.ref, pairVerified: false };
  } catch { return { kind: 'unknown' }; }
}
export function inspectDeploymentConfiguration(env = {}, build = {}, { purpose = 'staged' } = {}) {
  if (!['staged', 'promotion'].includes(purpose)) throw new TypeError('Purpose must be staged or promotion');
  const checks = [];
  const add = (name, passed, action) => checks.push({ name, passed: !!passed, action });
  const store = readOrigin(env.PRICE_STORE_URL);
  const storeKey = keyMetadata(env.PRICE_STORE_ANON_KEY);
  const capability = env.PRICE_STORE_WRITE_CAPABILITY || '';
  const admin = env.PRICE_ADMIN_TOKEN || '';
  const providers = String(env.GROQ_KEYS || '').split(',').map(s => s.trim()).filter(Boolean);
  add('Explicit HTTPS price-store URL', !!store, 'Configure PRICE_STORE_URL for the approved database; no file: or inherited catalog fallback.');
  add('Low-privilege price-store API key', ['publishable', 'anon-jwt'].includes(storeKey.kind), 'Use that database project\'s anon/publishable key, never service_role or sb_secret_.');
  add('Price-store URL/key metadata do not contradict', !storeKey.projectRef || store && store.hostname.split('.')[0] === storeKey.projectRef, 'Keep URL and key from the same project. Decoding a JWT does not verify its signature or actual access.');
  add('Private write capability present', /^[A-Za-z0-9_-]{43,128}$/.test(capability), 'Provision a distinct random 32-byte capability; store only its SHA-256 in the database.');
  add('Human administrator credential present', typeof admin === 'string' && admin.length >= 32, 'Provision PRICE_ADMIN_TOKEN securely; do not save it in browser storage.');
  const distinct = !!admin && !!capability && admin !== capability && ![env.PRICE_STORE_ANON_KEY, env.SUPABASE_SERVICE_KEY, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, env.SUPABASE_CATALOG_KEY, ...providers].filter(Boolean).includes(admin) && ![env.PRICE_STORE_ANON_KEY, env.SUPABASE_SERVICE_KEY, ...providers].filter(Boolean).includes(capability);
  add('Administrative and provider credentials are independent', distinct, 'Do not reuse an API/service key as the human admin token or database capability.');
  add('Groq server keys configured', providers.length > 0, 'Keep GROQ_KEYS in the server environment; presence does not prove provider validity.');
  const aliases = !!env.SUPABASE_CATALOG_URL || !!env.SUPABASE_CATALOG_KEY;
  const catalogUrl = readOrigin(aliases ? env.SUPABASE_CATALOG_URL : env.NEXT_PUBLIC_SUPABASE_URL);
  const catalogKey = keyMetadata(aliases ? env.SUPABASE_CATALOG_KEY : env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  add('Catalog pair is complete and low privilege', catalogUrl && ['publishable', 'anon-jwt'].includes(catalogKey.kind), 'Define both catalog aliases or retain the complete NEXT_PUBLIC pair; never mix it with VITE.');
  add('Catalog URL/key metadata do not contradict', !catalogKey.projectRef || catalogUrl && catalogUrl.hostname.split('.')[0] === catalogKey.projectRef, 'Resolve any project mismatch before a live read test.');
  const imageHosts = String(env.IMAGE_ALLOWED_HOSTS || '').split(',').map(s => s.trim()).filter(Boolean);
  add('Exact image-host allowlist', imageHosts.length > 0 && imageHosts.every(s => /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(s) && s.includes('.') && !s.includes('*')), 'List verified catalog image hostnames, no wildcards, URLs or guessed hosts.');
  const extraOrigins = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  add('Additional catalog origins are exact HTTPS origins', extraOrigins.every(s => readOrigin(s)?.origin === s), 'Additional origins are optional; they permit only read-only catalog routes.');
  add('Writes explicitly selected before deployment', ['true', 'false'].includes(env.PRICE_WRITES_ENABLED), 'Set PRICE_WRITES_ENABLED in the candidate\'s environment snapshot, not only after promotion.');
  if (purpose === 'promotion') add('Price editing enabled in the exact final candidate', env.PRICE_WRITES_ENABLED === 'true', 'The price editor is mandatory. A candidate with false cannot gain it from an environment edit without redeployment. Non-primary Production URLs are still blocked by the hostname guard.');
  add('Production HTML prepared', build.target === 'production' && build.primaryHost === COMMERCIAL_HOST, 'Build the immutable candidate with WEB2_BUILD_ENV=production before staged testing.');
  return {
    purpose,
    configurationReady: checks.every(c => c.passed),
    productionReady: false,
    valuesPrinted: false,
    checks,
    externalGates: [
      'Approved target database, migration and one-time current-price seed have been applied and verified.',
      'Real database isolation, permissions, read/update/replay and multi-connection concurrency are verified with isolated data.',
      'Legacy unauthenticated write and unrestricted proxy remain protected on aliases and immutable URLs across rollback.',
      'A specific staged Production deployment is approved and tested: routes, security headers, SSE, trusted client identity and bounded provider checks.',
      'Final alias promotion and price-edit activation are separately approved; main, POS and other applications remain untouched.'
    ],
    note: 'This check does not connect to services, authenticate keys, migrate a database, deploy, or authorize promotion. Environment values belong to a deployment snapshot.'
  };
}
