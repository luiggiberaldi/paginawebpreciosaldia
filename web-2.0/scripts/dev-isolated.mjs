import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createApp } from '../server/app.mjs';
import { createLocalPriceRepository } from '../server/priceRepository.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const parent = path.join(root, 'data');
await fs.mkdir(parent, { recursive: true });
const dir = await fs.mkdtemp(path.join(parent, 'local-preview-'));
const file = path.join(dir, 'price-config.json');
await fs.writeFile(file, JSON.stringify({ current: { price: 50, comparePrice: 99, revision: 1, updatedAt: new Date().toISOString() }, operations: {} }));
const token = randomBytes(32).toString('base64url');
// This is an explicit local-only test server. Never loads or inherits application credentials.
const server = createApp({ env: {}, adminToken: token, priceRepository: createLocalPriceRepository({ file }), fetchImpl: async url => {
  if (url === 'https://ve.dolarapi.com/v1/dolares/oficial') throw new Error('Live rate requests are disabled in isolated preview');
  throw new Error('External provider calls are disabled in isolated preview');
} });
server.requestTimeout = 20000;
server.headersTimeout = 15000;
const port = Number(process.env.WEB2_LOCAL_PORT || 43121);
server.on('error', error => { console.error(`No se pudo abrir el puerto local: ${error.code || 'error'}`); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => {
  console.log('PRUEBA LOCAL AISLADA: precios iniciales 50/99 de ejemplo, no conectados a produccion.');
  console.log(`Pagina: http://127.0.0.1:${port}/`);
  console.log('Abre Administrar precios en el pie de pagina o usa Ctrl+Shift+P.');
  console.log(`Credencial LOCAL de esta sesion (no es de produccion): ${token}`);
  console.log('Los cambios se conservan al recargar durante esta sesion. Ctrl+C cierra el servidor y conserva la evidencia local; no borra archivos.');
  console.log(`Datos sinteticos de esta prueba: ${dir}`);
});
let closing = false;
async function close() { if (closing) return; closing = true; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => close().then(() => process.exit(0)));
