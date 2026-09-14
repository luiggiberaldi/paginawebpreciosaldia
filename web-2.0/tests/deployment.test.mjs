import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { inspectDeploymentConfiguration, COMMERCIAL_HOST } from '../scripts/deployment-config.mjs';
import { renderPriceSeed, APPROVED_PRICE_PROJECT } from '../scripts/render-price-seed.mjs';
import { root, evidence, qaRequire } from './helpers.mjs';
const results = [];
const env = {
  PRICE_STORE_URL: `https://${APPROVED_PRICE_PROJECT}.supabase.co`,
  PRICE_STORE_ANON_KEY: 'sb_publishable_synthetic_example_key',
  PRICE_STORE_WRITE_CAPABILITY: 'synthetic_capability_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789',
  PRICE_ADMIN_TOKEN: 'different_synthetic_admin_token_01234567890123456789',
  GROQ_KEYS: 'synthetic-provider-key',
  NEXT_PUBLIC_SUPABASE_URL: `https://${APPROVED_PRICE_PROJECT}.supabase.co`,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_synthetic_catalog_key',
  IMAGE_ALLOWED_HOSTS: 'images.example',
  PRICE_WRITES_ENABLED: 'true'
};
const build = { target: 'production', primaryHost: COMMERCIAL_HOST };
async function scenario(name, fn) {
  await test(name, async () => { try { await fn(); results.push({ name, passed: true }); } catch (e) { results.push({ name, passed: false, error: e.message }); throw e; } });
  await evidence('deployment-tests.json', { results, passed: results.filter(r => r.passed).length, failed: results.filter(r => !r.passed).length, remoteChanges: false });
}
await scenario('Preflight distinguishes configuration presence from production readiness', () => {
  const r = inspectDeploymentConfiguration(env, build, { purpose: 'promotion' });
  assert.equal(r.configurationReady, true); assert.equal(r.productionReady, false);
  const text = JSON.stringify(r); assert(!text.includes(env.PRICE_ADMIN_TOKEN)); assert(!text.includes(env.PRICE_STORE_WRITE_CAPABILITY));
});
await scenario('Promotion requires the price editor enabled in that deployment snapshot', () => {
  const staged = inspectDeploymentConfiguration({ ...env, PRICE_WRITES_ENABLED: 'false' }, build);
  const promotion = inspectDeploymentConfiguration({ ...env, PRICE_WRITES_ENABLED: 'false' }, build, { purpose: 'promotion' });
  assert.equal(staged.configurationReady, true); assert.equal(promotion.configurationReady, false);
});
await scenario('Preflight rejects partial catalog aliases, privileged keys and credential reuse', () => {
  for (const patch of [
    { SUPABASE_CATALOG_KEY: 'sb_publishable_fixture' },
    { SUPABASE_CATALOG_URL: 'https://catalog.example' },
    { PRICE_STORE_ANON_KEY: 'sb_secret_privileged' },
    { PRICE_ADMIN_TOKEN: env.PRICE_STORE_WRITE_CAPABILITY },
    { PRICE_STORE_URL: 'https://user:pass@pricing.example' },
    { IMAGE_ALLOWED_HOSTS: '*.example' },
    { ALLOWED_ORIGINS: 'https://client.example/path' }
  ]) assert.equal(inspectDeploymentConfiguration({ ...env, ...patch }, build).configurationReady, false);
});
await scenario('Contradictory anon JWT project hint is rejected without claiming signature verification', () => {
  const jwt = Buffer.from('{}').toString('base64url') + '.' + Buffer.from(JSON.stringify({ role: 'anon', ref: 'different-project' })).toString('base64url') + '.signature';
  assert.equal(inspectDeploymentConfiguration({ ...env, PRICE_STORE_ANON_KEY: jwt }, build).configurationReady, false);
});
await scenario('Platform header sources include the homepage and every nested path', async () => {
  const config = JSON.parse(await fs.readFile(path.join(root, 'vercel.json'), 'utf8'));
  const security = config.headers.find(rule => rule.headers.some(h => h.key === 'Content-Security-Policy'));
  const robots = config.headers.find(rule => rule.headers.some(h => h.key === 'X-Robots-Tag'));
  assert.equal(security.source, '/(.*)');
  assert.equal(robots.source, '/(.*)');
  for (const route of ['/', '/index.html', '/api/admin/price', '/assets/site.css']) {
    assert(new RegExp('^' + security.source + '$').test(route));
    assert(new RegExp('^' + robots.source + '$').test(route));
  }
  assert(robots.missing.some(condition => condition.type === 'host' && condition.value === COMMERCIAL_HOST));
});
await scenario('Runtime-only package excludes test dependencies, fixtures, SQL and secrets', async () => {
  const dir = await fs.mkdtemp(path.join(process.env.WEB2_EVIDENCE_DIR || path.dirname(root), 'package-test-'));
  const dest = path.join(dir, 'candidate');
  const run = spawnSync(process.execPath, [path.join(root, 'scripts/package-release.mjs'), dest], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const manifest = JSON.parse(run.stdout), pkg = JSON.parse(await fs.readFile(path.join(dest, 'package.json'), 'utf8'));
  assert.equal(manifest.developmentDependenciesIncluded, false); assert.equal(pkg.devDependencies, undefined); assert.deepEqual(pkg.dependencies, {});
  assert(!manifest.entries.some(e => /^(tests|supabase|data|\.env|node_modules)/.test(e.file)));
  assert(manifest.entries.some(e => e.file === 'api/admin/price.js'));
  for (const e of manifest.entries) assert.equal(createHash('sha256').update(await fs.readFile(path.join(dest, e.file))).digest('hex'), e.sha256);
  const original = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')); assert(original.devDependencies['@electric-sql/pglite']);
  const second = spawnSync(process.execPath, [path.join(root, 'scripts/package-release.mjs'), dest], { encoding: 'utf8' }); assert.notEqual(second.status, 0);
});
const options = { projectRef: APPROVED_PRICE_PROJECT, price: 61, comparePrice: 111, capabilitySha256: createHash('sha256').update(env.PRICE_STORE_WRITE_CAPABILITY).digest('hex'), observedAt: '2026-09-13T12:00:00.000Z', now: new Date('2026-09-13T12:01:00.000Z') };
await scenario('Seed renderer requires a fresh observed price, approved project and only a hash', () => {
  const sql = renderPriceSeed(options);
  assert(sql.includes('VALUES (\'main\', 61, 111, 1)')); assert(!sql.includes(env.PRICE_STORE_WRITE_CAPABILITY));
  for (const patch of [{ projectRef: 'kcananrtcmckovdstvao' }, { price: 0 }, { comparePrice: 1 }, { capabilitySha256: "a';--" }, { observedAt: '2026-09-13T11:00:00.000Z' }]) assert.throws(() => renderPriceSeed({ ...options, ...patch }));
});
await scenario('Rendered seed is transaction-safe, idempotent and refuses overwriting newer prices', async () => {
  const { PGlite } = qaRequire('@electric-sql/pglite'); const db = new PGlite();
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
    await db.exec(await fs.readFile(path.join(root, 'supabase/migrations/001_web2_price_store.sql'), 'utf8'));
    const sql = renderPriceSeed(options); await db.exec(sql); await db.exec(sql);
    const before = (await db.query('select public.web2_get_price() as p')).rows[0].p;
    assert.equal(before.price, 61); assert.equal(before.revision, 1);
    await db.exec('update pda_web2_private.price_config set price=62,revision=2');
    await assert.rejects(db.exec(sql), /refusing overwrite/);
    await db.exec('ROLLBACK');
    assert.equal((await db.query('select public.web2_get_price() as p')).rows[0].p.price, 62);
  } finally { await db.close(); }
});
