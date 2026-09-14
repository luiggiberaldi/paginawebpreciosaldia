import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createApp } from '../server/app.mjs';
import { createLocalPriceRepository } from '../server/priceRepository.mjs';
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const testToken = 'synthetic-admin-credential-for-local-tests-only';
export const testCapability = 'synthetic_capability_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789';
export const change = (price = 70, revision = 1, operationId = randomUUID()) => ({ price, comparePrice: 150, expectedRevision: revision, operationId });
export function qaRequire(name) {
  const req = createRequire(import.meta.url);
  try { return req(name); } catch (e) { if (!process.env.WEB2_QA_MODULES) throw e; return req(path.join(process.env.WEB2_QA_MODULES, name)); }
}
export async function evidence(name, value) {
  const dir = process.env.WEB2_EVIDENCE_DIR;
  if (!dir) return;
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, name), JSON.stringify(value, null, 2));
}
export async function fixture(options = {}) {
  const parent = process.env.WEB2_FIXTURE_DIR ? path.resolve(process.env.WEB2_FIXTURE_DIR) : path.join(root, 'tests');
  await fs.mkdir(parent, { recursive: true });
  const dir = await fs.mkdtemp(path.join(parent, 'local-fixture-'));
  const file = path.join(dir, 'price-config.json');
  await fs.writeFile(file, JSON.stringify({ current: { price: 50, comparePrice: 99, revision: 1, updatedAt: new Date().toISOString() }, operations: {} }));
  const repo = createLocalPriceRepository({ file });
  const app = createApp({ env: {}, adminToken: testToken, publicDir: path.join(root, 'public'), dataDir: dir, priceRepository: repo, fetchImpl: async () => { throw new Error('External requests are disabled in this fixture'); }, ...options });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  return { app, base, dir, file, repo,
    async json(url, init) { const response = await fetch(base + url, init); return { status: response.status, headers: response.headers, body: await response.json() }; },
    async update(body, token = testToken, headers = {}) { return this.json('/api/admin/price', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body) }); },
    async close() {
      app.closeAllConnections(); await new Promise(resolve => app.close(resolve));
      // Retain synthetic data as evidence. Test finalization never deletes user files
      // or retries a cleanup denied by the host file-protection service.
      await evidence('fixture-retention-policy.json', { syntheticFixturesRetained: true, deletionAttempted: false, directoryRoot: parent, note: 'Fixture directories are excluded from source archives and deployment uploads.' });
    }
  };
}
