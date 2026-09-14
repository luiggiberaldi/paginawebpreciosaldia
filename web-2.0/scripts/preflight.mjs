import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const report = { checkedAt: new Date().toISOString(), productionReady: false, valuesPrinted: false, checks: [], operationalGates: [
  'Apply the reviewed isolated SQL migration and seed only after explicit approval of the database project and current price.',
  'Verify catalog NEXT_PUBLIC credentials as a complete pair; do not substitute the different VITE project.',
  'Protect legacy POST /api/price and legacy image proxy on all aliases and immutable deployment URLs, independently of the new code and across rollback.',
  'Validate real multi-connection PostgreSQL concurrency and hosted Vercel routes, headers, SSE, trusted IP and cache behavior.',
  'Authorize staged deployment and limited live provider smoke tests separately; --skip-domain still carries real credentials.',
  'Re-inspect the exact current production deployment/aliases, source tracking and rollback eligibility before promotion.',
  'Obtain final explicit promotion approval; keep PRICE_WRITES_ENABLED false through seed/cutover until the price consistency freeze is lifted.'
] };
function check(name, passed) { report.checks.push({ name, passed: !!passed }); }
check('Admin credential is configured separately', typeof env.PRICE_ADMIN_TOKEN === 'string' && env.PRICE_ADMIN_TOKEN.length >= 32);
check('Repository private capability is configured', /^[A-Za-z0-9_-]{43,128}$/.test(env.PRICE_STORE_WRITE_CAPABILITY || ''));
check('Repository API public key exists', !!env.PRICE_STORE_ANON_KEY && !env.PRICE_STORE_ANON_KEY.startsWith('sb_secret_'));
let url; try { url = new URL(env.PRICE_STORE_URL); } catch { /* Missing configuration is expected before activation. */ }
check('Explicit repository endpoint uses HTTPS', url?.protocol === 'https:' && !url.username && !url.password && !url.search);
check('Groq server configuration exists', !!env.GROQ_KEYS);
const catalog = env.SUPABASE_CATALOG_URL || env.NEXT_PUBLIC_SUPABASE_URL;
const catalogKey = env.SUPABASE_CATALOG_URL || env.SUPABASE_CATALOG_KEY ? env.SUPABASE_CATALOG_KEY : env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
check('Catalog URL/key pair is complete', !!catalog && !!catalogKey);
check('Approved image host allowlist configured', !!env.IMAGE_ALLOWED_HOSTS);
try { const build = JSON.parse(await fs.readFile(path.join(root, 'server/build-info.json'), 'utf8')); check('Final artifact built for production', build.target === 'production'); } catch { check('Build information available', false); }
report.configurationPresent = report.checks.every(c => c.passed);
// Configuration presence is not proof of permissions, connectivity, safety or authorization to publish.
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.configurationPresent ? 0 : 2;
