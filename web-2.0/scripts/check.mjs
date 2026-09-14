import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const entries = [];
async function walk(dir) { for (const item of await fs.readdir(dir, { withFileTypes: true })) { if (item.isDirectory()) { if (!item.name.startsWith('local-fixture-') && item.name !== 'node_modules') await walk(path.join(dir, item.name)); } else if (/\.(mjs|js|cjs)$/.test(item.name)) entries.push(path.join(dir, item.name)); } }
for (const dir of ['server', 'api', 'scripts', 'tests']) await walk(path.join(root, dir));
entries.push(path.join(root, 'public/assets/app.js'));
for (const file of entries) {
  const run = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8', windowsHide: true });
  results.push({ file: path.relative(root, file).replaceAll('\\', '/'), exit: run.status, error: run.status ? String(run.stderr || run.error || '').slice(0, 2000) : null });
}
const checks = [];
const check = (name, pass) => { checks.push({ name, passed: !!pass }); if (!pass) process.exitCode = 1; };
const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'));
const config = JSON.parse(await fs.readFile(path.join(root, 'vercel.json'), 'utf8'));
check('Syntax checks pass', results.every(r => r.exit === 0));
check('Production runtime has zero package dependencies', Object.keys(pkg.dependencies || {}).length === 0);
check('Node 22 release override is explicit', pkg.engines.node === '22.x');
check('Lockfile matches pinned devDependencies', JSON.stringify(Object.entries(pkg.devDependencies).sort()) === JSON.stringify(Object.entries(lock.packages[''].devDependencies).sort()));
check('No file links in lockfile', Object.values(lock.packages).every(item => !item.link && !String(item.resolved || '').startsWith('file:')));
check('Framework preset is release-scoped Other', config.framework === null);
check('Build is self-contained', config.buildCommand === 'node scripts/build.mjs' && config.installCommand === '' && config.outputDirectory === 'public');
const adapters = ['index', 'price', 'admin/price', 'readiness', 'chat', 'search-image', 'image-proxy', 'rates', 'config'];
for (const name of adapters) {
  const text = await fs.readFile(path.join(root, 'api', name + '.js'), 'utf8');
  check(`Explicit handler for ${name}`, text.includes('server/entry.mjs') && text.includes('export default handler'));
}
check('No wildcard API rewrite to HTML', config.rewrites.every(rule => !rule.source.includes('api')));
check('Non-primary hosts carry noindex header rule', config.headers.some(rule => rule.missing?.some(item => item.type === 'host' && item.value === 'preciosaldiaweb.vercel.app') && rule.headers.some(item => item.key === 'X-Robots-Tag')));
const html = await fs.readFile(path.join(root, 'public/index.html'), 'utf8');
const guide = await fs.readFile(path.join(root, 'public/guia-completa.html'), 'utf8');
const content = JSON.parse(await fs.readFile(path.join(root, 'public/content.json'), 'utf8'));
check('Price editor, preview, refresh and retry are present', ['admin-dialog', 'price-form', 'price-preview-current', 'price-preview-next', 'price-preview-bs', 'price-preview-note', 'price-save', 'price-refresh', 'price-retry'].every(id => html.includes(`id="${id}"`)));
check('Current price not hardcoded as fallback', /data-price-amount>—<\/strong>/.test(html));
check('Gallery has five screens and no public prompt payload', content.showcase.length === 5 && content.chatKnowledge === undefined);
check('Main and guide have correct canonical', html.includes('rel="canonical" href="https://preciosaldiaweb.vercel.app/"') && guide.includes('rel="canonical" href="https://preciosaldiaweb.vercel.app/guia-completa.html"'));
const build = JSON.parse(await fs.readFile(path.join(root, 'server/build-info.json'), 'utf8'));
const robots = await fs.readFile(path.join(root, 'public/robots.txt'), 'utf8');
check('Indexing matches build target', build.target === 'production' ? !html.includes('content="noindex') && !guide.includes('content="noindex') && robots.includes('Allow: /') && !/^Disallow: \/$/m.test(robots) : html.includes('content="noindex') && guide.includes('content="noindex') && robots.includes('Disallow: /'));
const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(x => x[1]);
check('Main has no duplicate ids', new Set(ids).size === ids.length);
const localRefs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m=>m[1]).filter(ref => !/^(https?:|data:|#)/.test(ref));
for (const ref of new Set(localRefs)) { try { await fs.access(path.join(root, 'public', ref.split('?')[0].split('#')[0])); } catch { check(`Referenced local asset exists: ${ref}`, false); } }
check('No private key or provider secret literal in shipped scripts', !/\bgsk_[A-Za-z0-9]{16,}|-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(html + await fs.readFile(path.join(root, 'public/assets/app.js'), 'utf8')));
const summary = { at: new Date().toISOString(), runtime: process.version, buildTarget: build.target, syntax: results, checks, passed: results.every(r=>r.exit===0) && checks.every(c=>c.passed), mode: 'Local syntax, manifest and generated artifact checks; not a Vercel hosted deployment or a semantic TypeScript check' };
if (process.env.WEB2_EVIDENCE_DIR) { await fs.mkdir(process.env.WEB2_EVIDENCE_DIR, { recursive: true }); await fs.writeFile(path.join(process.env.WEB2_EVIDENCE_DIR, `release-check-${build.target}.json`), JSON.stringify(summary, null, 2)); }
console.log(JSON.stringify(summary, null, 2));
if (!summary.passed) process.exitCode = 1;
