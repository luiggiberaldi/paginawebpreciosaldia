import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const supplied = process.argv[2];
if (!supplied || process.argv.length !== 3) throw new Error('Provide one new staging directory. This command never deploys.');
const target = path.resolve(supplied);
const relativeTarget = path.relative(root, target);
if (!relativeTarget || !relativeTarget.startsWith('..' + path.sep)) throw new Error('Staging must be separate from the source directory.');
if (await fs.stat(target).catch(() => null)) throw new Error('Staging target already exists; refusing to overwrite.');
const bytesByPath = new Map();
async function add(relative) {
  const absolute = path.join(root, relative);
  const stat = await fs.lstat(absolute);
  if (stat.isSymbolicLink()) throw new Error('Symbolic links are not allowed in the upload manifest.');
  if (stat.isDirectory()) { for (const item of (await fs.readdir(absolute)).sort()) await add(path.join(relative, item)); return; }
  if (!stat.isFile()) throw new Error('Only regular files are allowed in the upload manifest.');
  const normalized = relative.replaceAll('\\', '/');
  if (/(^|\/)(\.env[^/]*|\.vercel|\.git|node_modules|data|tests|supabase|evidence|reference)(\/|$)/.test(normalized)) throw new Error('Private/unapproved file in upload scope');
  const content = await fs.readFile(absolute);
  if (/\.(js|mjs|json|html|txt)$/.test(relative) && /\bgsk_[A-Za-z0-9]{16,}|-----BEGIN (?:RSA )?PRIVATE KEY-----|\b(?:ghp_|github_pat_)[A-Za-z0-9_]{20,}/.test(content.toString('utf8'))) throw new Error('Potential credential literal found in upload scope.');
  bytesByPath.set(normalized, content);
}
for (const entry of ['api', 'server', 'public', 'site', 'scripts/build.mjs', 'vercel.json', '.vercelignore']) await add(entry);
// API builders may install packages independently from the static build's
// installCommand. The upload has no runtime dependencies, so QA-only packages
// must stay in the source/lockfile, not be installed in production functions.
const sourcePackage = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
if (Object.keys(sourcePackage.dependencies || {}).length) throw new Error('New runtime dependencies require a reviewed production lockfile.');
const runtimePackage = {
  name: sourcePackage.name, version: sourcePackage.version, private: true,
  type: 'module', engines: sourcePackage.engines,
  scripts: { build: 'node scripts/build.mjs', start: 'node server/index.mjs' },
  dependencies: {}
};
const runtimeLock = { name: runtimePackage.name, version: runtimePackage.version, lockfileVersion: 3, requires: true, packages: { '': { name: runtimePackage.name, version: runtimePackage.version, engines: runtimePackage.engines } } };
bytesByPath.set('package.json', Buffer.from(JSON.stringify(runtimePackage, null, 2) + '\n'));
bytesByPath.set('package-lock.json', Buffer.from(JSON.stringify(runtimeLock, null, 2) + '\n'));
await fs.mkdir(target, { recursive: true });
const entries = [];
for (const [file, content] of [...bytesByPath.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const destination = path.join(target, file);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, content, { flag: 'wx' });
  entries.push({ file, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') });
}
const manifest = {
  schemaVersion: 1, fileCount: entries.length, entries,
  runtimeDependencies: 0, developmentDependenciesIncluded: false,
  originalDevLockRetainedInSource: true, secretsCopied: false,
  deployed: false, verification: 'Sources prepared; hosted services and promotion are separate gates.'
};
await fs.writeFile(path.join(target, 'deployment-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ staging: target, ...manifest }, null, 2));
