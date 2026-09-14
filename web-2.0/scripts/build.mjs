import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const primary = 'https://preciosaldiaweb.vercel.app';
const target = process.env.WEB2_BUILD_ENV || process.env.VERCEL_ENV || 'preview';
if (!['preview', 'production', 'development'].includes(target)) throw new Error('WEB2_BUILD_ENV must be preview, production or development');
const production = target === 'production';
const stylesheet = await fs.readFile(path.join(root, 'public/assets/site.css'));
const javascript = await fs.readFile(path.join(root, 'public/assets/app.js'));
const digest = buffer => createHash('sha256').update(buffer).digest('hex').slice(0, 12);
const cssVersion = digest(stylesheet), jsVersion = digest(javascript);

function adaptMain(html) {
  html = html.replace(/(<(?:strong|span|s|b)\b[^>]*\bdata-price-(?:dollar|usd|compare)[^>]*>)[^<]*/g, '$1Consultar');
  html = html.replace(/(<strong\b[^>]*\bdata-price-amount[^>]*>)[^<]*/g, '$1—');
  html = html.replace('Precio de referencia del contenido original.', 'Consulta el precio vigente en el servidor o con el asesor.');
  html = html.replace('<form id="price-form">', '<form id="price-form"><p id="price-revision" class="muted">Precio pendiente de consulta.</p>');
  html = html.replace('Se utiliza únicamente durante la petición. No se guarda en el navegador.', 'Credencial de administración de al menos 32 caracteres. Se usa solo durante la petición; no se guarda en el navegador.');
  html = html.replace('<input id="admin-token" type="password"', '<input id="admin-token" minlength="32" type="password"');
  html = html.replace('<p id="admin-status"', '<section class="price-edit-preview" aria-label="Vista previa del cambio de precio"><div><span>Precio vigente</span><strong id="price-preview-current">Por confirmar</strong></div><div><span>Nuevo precio</span><strong id="price-preview-next">—</strong></div><p id="price-preview-bs">Equivalente en bolívares sujeto a la tasa disponible.</p><p id="price-preview-note" role="status" aria-live="polite">Los cambios no se publican hasta guardar.</p></section><p id="admin-status"');
  html = html.replace('<button class="button primary" type="submit" id="price-save">Guardar precios</button>', '<button class="button secondary" type="button" id="price-refresh">Actualizar formulario</button><button class="button primary" type="submit" id="price-save" disabled>Guardar precios</button>');
  html = html.replace('<small id="price-status"', '<button class="text-button" type="button" id="price-retry">Consultar precio actual</button><small id="price-status"');
  html = html.replace('No modifica los precios de la web anterior.', 'No modifica los precios de la web anterior. Cada cambio confirma su versión y conserva el identificador para reintentos seguros.');
  html = html.replace(/<span data-price-usd>[^<]*<\/span>/g, '<span data-price-usd>precio por confirmar</span>');
  return html;
}
for (const name of ['index.html', 'guia-completa.html']) {
  let html = await fs.readFile(path.join(root, 'site', name), 'utf8');
  if (name === 'index.html') html = adaptMain(html);
  const canonical = name === 'index.html' ? primary + '/' : primary + '/' + name;
  html = html.replace(/<meta name="robots" content="[^"]*">/, `<meta name="robots" content="${production ? 'index,follow' : 'noindex,nofollow'}"><link rel="canonical" href="${canonical}">`);
  html = html.replace('</head>', `<meta property="og:url" content="${canonical}"><meta property="og:image" content="${primary}/logo-pagina.webp"></head>`);
  html = html.replaceAll('assets/site.css', `assets/site.css?v=${cssVersion}`).replaceAll('assets/app.js', `assets/app.js?v=${jsVersion}`);
  // Historical price numbers are reference text in the static guide, not current sale truth.
  if (name === 'guia-completa.html') html = html.replace('### Planes, Precios y Oferta de Lanzamiento', '### Planes y condiciones (referencia original, consulta el precio vigente en la portada)');
  await fs.writeFile(path.join(root, 'public', name), html);
}
await fs.writeFile(path.join(root, 'public/robots.txt'), production ? `User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${primary}/sitemap.xml\n` : 'User-agent: *\nDisallow: /\n');
await fs.writeFile(path.join(root, 'public/sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${primary}/</loc></url><url><loc>${primary}/guia-completa.html</loc></url></urlset>\n`);
const source = JSON.parse(await fs.readFile(path.join(root, 'public/content.json'), 'utf8'));
const knowledgeFile = path.join(root, 'server/knowledge.json');
let knowledge = source.chatKnowledge;
if (typeof knowledge !== 'string') { try { knowledge = JSON.parse(await fs.readFile(knowledgeFile, 'utf8')).chatKnowledge; } catch { throw new Error('Missing source knowledge; do not create an incomplete server prompt'); } }
await fs.writeFile(knowledgeFile, JSON.stringify({ chatKnowledge: knowledge }, null, 2));
// Gallery does not need the assistant's full historical reference in the public JSON payload.
await fs.writeFile(path.join(root, 'public/content.json'), JSON.stringify({ showcase: source.showcase }, null, 2));
const llms = `# Precios al Día — web comercial\n\nSitio comercial: ${primary}/\nAplicación externa: https://preciosaldiaoficial.vercel.app/\nGuía: ${primary}/guia-completa.html\n\nPunto de venta e inventario para bodegas en Venezuela. Incluye catálogo visual, cobro en divisas y bolívares, vuelto mixto, fiados, Cashea, roles con PIN, respaldos y consulta de reportes. El precio vigente se consulta en ${primary}/api/price; este documento no fija importes.\n\nLa oferta descrita es de licencia vitalicia para una caja principal con Modo Supervisor. La aplicación externa ofrece una prueba de tres días; compra y activación se coordinan con el asesor. No se procesa un pago desde la portada comercial. Soporte, actualizaciones y garantía de 14 días corresponden a las condiciones comunicadas por el responsable comercial.\n\nOperación sin conexión: requiere un equipo previamente preparado y energía. Sincronización, tasa actualizada, asistente IA y supervisor remoto necesitan conexión. No se promete infalibilidad ni se presentan cifras de clientes o valoraciones no verificadas.\n\nContacto: https://wa.me/584124051793\nDesarrollador: Synaptica, https://www.instagram.com/synaptica.oficial/\n`;
await fs.writeFile(path.join(root, 'public/llms.txt'), llms);
await fs.writeFile(path.join(root, 'public/llms-full.txt'), llms + '\n## Recorrido\n\n1. Acceso por perfil/PIN.\n2. Consulta del panel de ventas, tasa y stock.\n3. Selección de productos, cliente y medios de pago.\n4. Gestión de precios, costos, fotografías y existencias.\n5. Cierre y comprobantes.\n6. Vuelto mixto y saldo a favor.\n\nLa guía conserva las instrucciones originales de cada paso. Las capacidades de la aplicación requieren validación operativa en su propio proyecto; esta web no modifica el POS.\n');
await fs.writeFile(path.join(root, 'server/build-info.json'), JSON.stringify({ target, primaryHost: new URL(primary).hostname, assetVersions: { css: cssVersion, js: jsVersion }, source: 'committed site templates plus local assets; no database or secret read during build' }, null, 2));
console.log(JSON.stringify({ build: 'ok', target, primaryHost: new URL(primary).hostname, node: process.version, assetVersions: { css: cssVersion, js: jsVersion }, productionConfigured: false }));
