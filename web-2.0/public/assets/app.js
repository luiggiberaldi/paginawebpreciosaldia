(() => {
  'use strict';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const store = { get(key) { try { return localStorage.getItem(key); } catch { return null; } }, set(key, value) { try { localStorage.setItem(key, value); } catch { /* Preference persistence is optional. */ } } };
  let price = null, rate = null, content = null;
  let priceReady = false, savingPrice = false, pendingPriceChange = null, priceReviewRequired = false, priceFormDirty = false;
  let priceLoadSequence = 0, priceFormRevision = null;
  const pendingPriceKey = 'pda-web2-pending-price-operation';
  try {
    const pending = JSON.parse(sessionStorage.getItem(pendingPriceKey) || 'null');
    if (pending && Number.isInteger(pending.price) && pending.price >= 1 && pending.price <= 100000 && Number.isInteger(pending.comparePrice) && pending.comparePrice >= pending.price && pending.comparePrice <= 100000 && Number.isInteger(pending.expectedRevision) && pending.expectedRevision >= 1 && pending.expectedRevision < 2147483647 && typeof pending.operationId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pending.operationId)) pendingPriceChange = { price: pending.price, comparePrice: pending.comparePrice, expectedRevision: pending.expectedRevision, operationId: pending.operationId.toLowerCase() };
    else sessionStorage.removeItem(pendingPriceKey);
  } catch { /* Recovery preference failure does not expose or persist credentials. */ }
  function rememberPriceChange(change) { pendingPriceChange = change; try { if (change) sessionStorage.setItem(pendingPriceKey, JSON.stringify(change)); else sessionStorage.removeItem(pendingPriceKey); } catch { /* Keep the same operation in memory if session storage is unavailable. */ } }
  let activeStep = 0, activeScreen = 0, toastTimer;
  const formatUsd = value => Number(value).toLocaleString('es-VE', { maximumFractionDigits: 2 });
  const formatBs = value => Number(value).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function toast(message) { const el = $('#toast'); clearTimeout(toastTimer); el.textContent = message; el.hidden = false; toastTimer = setTimeout(() => { el.hidden = true; }, 4500); }
  async function requestJson(url, options = {}, timeout = 15000) {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout);
    try { const response = await fetch(url, { ...options, signal: controller.signal, credentials: 'same-origin', cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { const error = new Error(data.error || `La solicitud no se completó (${response.status}).`); error.status = response.status; error.code = data.code; throw error; }
      return data;
    } finally { clearTimeout(timer); }
  }
  const themeButton = $('#theme-toggle');
  function applyTheme(theme, persist = false) {
    document.documentElement.dataset.theme = theme;
    const dark = theme === 'dark'; themeButton.setAttribute('aria-label', dark ? 'Activar tema claro' : 'Activar tema oscuro'); themeButton.setAttribute('aria-pressed', String(dark));
    $('meta[name="theme-color"]').content = dark ? '#101e1c' : '#faf9f5';
    if (persist) store.set('pda-web2-theme', theme);
  }
  applyTheme(store.get('pda-web2-theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  themeButton.addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true));
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', event => { if (!store.get('pda-web2-theme')) applyTheme(event.matches ? 'dark' : 'light'); });
  const menuButton = $('#menu-toggle'), mobileMenu = $('#mobile-nav');
  function closeMobileMenu() { mobileMenu.hidden = true; menuButton.setAttribute('aria-expanded', 'false'); menuButton.setAttribute('aria-label', 'Abrir menú de navegación'); }
  menuButton.addEventListener('click', () => { const open = mobileMenu.hidden; mobileMenu.hidden = !open; menuButton.setAttribute('aria-expanded', String(open)); menuButton.setAttribute('aria-label', open ? 'Cerrar menú de navegación' : 'Abrir menú de navegación'); });
  $$('#mobile-nav a').forEach(link => link.addEventListener('click', closeMobileMenu));
  window.matchMedia('(min-width: 981px)').addEventListener('change', e => { if (e.matches) closeMobileMenu(); });
  const helpButton = $('#help-toggle'), helpMenu = $('#help-menu');
  function closeHelp() { helpMenu.hidden = true; helpButton.setAttribute('aria-expanded', 'false'); }
  helpButton.addEventListener('click', () => { const open = helpMenu.hidden; helpMenu.hidden = !open; helpButton.setAttribute('aria-expanded', String(open)); if (open) $('a,button', helpMenu)?.focus(); });
  document.addEventListener('click', event => { if (!event.target.closest('.help-dock')) closeHelp(); });
  const dialogOpeners = new WeakMap();
  function openDialog(dialog, focusSelector) {
    if (dialog.open) return;
    dialogOpeners.set(dialog, document.activeElement); closeHelp(); closeMobileMenu(); dialog.showModal();
    if (focusSelector) requestAnimationFrame(() => $(focusSelector, dialog)?.focus());
  }
  function closeDialog(dialog) { if (dialog.open) dialog.close(); }
  $$('dialog').forEach(dialog => {
    $$('[data-close]', dialog).forEach(button => button.addEventListener('click', () => closeDialog(dialog)));
    dialog.addEventListener('click', event => { if (event.target !== dialog) return; const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDialog(dialog); });
    dialog.addEventListener('close', () => { if (dialog.id === 'admin-dialog') $('#admin-token').value = ''; const opener = dialogOpeners.get(dialog); if (opener?.isConnected && !opener.closest('[hidden]')) opener.focus(); });
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) { const helpWasOpen = !helpMenu.hidden; const menuWasOpen = !mobileMenu.hidden; closeHelp(); closeMobileMenu(); if (helpWasOpen) helpButton.focus(); else if (menuWasOpen) menuButton.focus(); } });
  const lightbox = $('#lightbox');
  document.addEventListener('click', event => {
    const target = event.target.closest('[data-zoom]'); if (!target) return;
    const image = $('#lightbox-image'); image.src = target.dataset.zoom; image.alt = target.dataset.caption || 'Captura de Precios al Día';
    $('#lightbox-caption').textContent = image.alt; openDialog(lightbox, '[data-close]');
  });
  const guideTabs = $$('[data-step]'), guidePanels = $$('.guide-panel');
  function selectStep(index, focusTab = false) {
    activeStep = Math.max(0, Math.min(guideTabs.length - 1, index));
    guideTabs.forEach((tab, i) => { tab.setAttribute('aria-selected', String(i === activeStep)); tab.tabIndex = i === activeStep ? 0 : -1; });
    guidePanels.forEach((panel, i) => { panel.hidden = i !== activeStep; });
    $('#guide-prev').disabled = activeStep === 0;
    const next = $('#guide-next'); next.firstChild.textContent = activeStep === guideTabs.length - 1 ? 'Ver precio y licencia ' : 'Siguiente ';
    $('#guide-progress').value = activeStep + 1; $('#guide-counter').textContent = `Paso ${activeStep + 1} de ${guideTabs.length}`;
    if (focusTab) { guideTabs[activeStep].focus(); guideTabs[activeStep].scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }); }
  }
  guideTabs.forEach(tab => tab.addEventListener('click', () => selectStep(Number(tab.dataset.step))));
  $('.tutorial-tabs').addEventListener('keydown', event => {
    if (!event.target.matches('[role="tab"]')) return; let index;
    if (['ArrowRight', 'ArrowDown'].includes(event.key)) index = (activeStep + 1) % guideTabs.length;
    if (['ArrowLeft', 'ArrowUp'].includes(event.key)) index = (activeStep + guideTabs.length - 1) % guideTabs.length;
    if (event.key === 'Home') index = 0; if (event.key === 'End') index = guideTabs.length - 1;
    if (index !== undefined) { event.preventDefault(); selectStep(index, true); }
  });
  $('#guide-prev').addEventListener('click', () => selectStep(activeStep - 1));
  $('#guide-next').addEventListener('click', () => { if (activeStep === guideTabs.length - 1) { $('#precios').scrollIntoView({ behavior: reducedMotion() ? 'instant' : 'smooth' }); const heading = $('#price-title'); heading.tabIndex = -1; heading.focus({ preventScroll: true }); } else selectStep(activeStep + 1); });
  let touchStart = null;
  $('.tutorial-panels').addEventListener('touchstart', event => { const t = event.changedTouches[0]; touchStart = { x: t.clientX, y: t.clientY }; }, { passive: true });
  $('.tutorial-panels').addEventListener('touchend', event => { if (!touchStart) return; const t = event.changedTouches[0], dx = t.clientX - touchStart.x, dy = t.clientY - touchStart.y; if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.5) selectStep(activeStep + (dx < 0 ? 1 : -1)); touchStart = null; }, { passive: true });
  async function ensureContent() { if (!content) content = await requestJson('content.json'); return content; }
  let galleryEpoch = 0;
  async function selectScreen(index, focus = false) {
    const epoch = ++galleryEpoch;
    try {
      const data = await ensureContent(); if (epoch !== galleryEpoch) return;
      activeScreen = index; const item = data.showcase[index]; if (!item) return;
      const tabs = $$('[data-screen]'); tabs.forEach((tab, i) => { tab.setAttribute('aria-selected', String(i === index)); tab.tabIndex = i === index ? 0 : -1; });
      const frame = $('#screen-panel'); frame.setAttribute('aria-labelledby', `screen-tab-${index}`);
      $('#screen-title').textContent = item.title; $('#screen-description').textContent = item.description; $('#screen-count').textContent = `${String(index + 1).padStart(2, '0')} / 05`;
      const button = $('#screen-image [data-zoom]'), image = $('img', button); const name = item.image.split('/').pop().replace('.png', '');
      button.dataset.zoom = item.image; button.dataset.caption = item.title; button.setAttribute('aria-label', `Ampliar: ${item.title}`);
      image.width = item.width; image.height = item.height; image.src = `assets/${name}-1280.webp`; image.srcset = `assets/${name}-640.webp 640w, assets/${name}-1280.webp ${Math.min(1280, item.width)}w`; image.alt = item.title;
      if (focus) { tabs[index].focus(); tabs[index].scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }); }
    } catch { toast('No se pudo cargar esta pantalla. Puedes consultar la guía completa.'); }
  }
  $$('[data-screen]').forEach(tab => tab.addEventListener('click', () => selectScreen(Number(tab.dataset.screen))));
  $('.gallery-tabs').addEventListener('keydown', event => { let index; const count = $$('[data-screen]').length;
    if (event.key === 'ArrowRight') index = (activeScreen + 1) % count; if (event.key === 'ArrowLeft') index = (activeScreen + count - 1) % count; if (event.key === 'Home') index = 0; if (event.key === 'End') index = count - 1;
    if (index !== undefined) { event.preventDefault(); selectScreen(index, true); }
  });
  $$('.faq-list details').forEach(detail => detail.addEventListener('toggle', () => { if (detail.open) $$('.faq-list details').forEach(other => { if (other !== detail) other.open = false; }); }));
  function applyPrice(data, sourceMessage = '') {
    if (!Number.isInteger(data.price) || data.price < 1 || !Number.isInteger(data.comparePrice) || data.comparePrice < data.price || !Number.isInteger(data.revision) || data.revision < 1 || data.persisted !== true) throw new Error('No se recibió un precio persistido válido.');
    if (price && data.revision < price.revision) return;
    price = { price: data.price, comparePrice: data.comparePrice, revision: data.revision }; priceReady = true; window.CURRENT_PRICE = price.price;
    $$('[data-price-dollar]').forEach(el => { el.textContent = `$${formatUsd(price.price)}`; });
    $$('[data-price-usd]').forEach(el => { el.textContent = `$${formatUsd(price.price)} USD`; });
    $$('[data-price-amount]').forEach(el => { el.textContent = formatUsd(price.price); });
    $$('[data-price-compare]').forEach(el => { el.textContent = `$${formatUsd(price.comparePrice)} USD`; });
    if (sourceMessage) $('#price-status').textContent = sourceMessage;
    if ($('#price-revision')) $('#price-revision').textContent = `Versión del precio: ${price.revision}`;
    $('#price-retry').hidden = true;
    updatePriceControls(); applyRate();
  }
  function unavailablePrice(message) {
    priceReady = false; window.CURRENT_PRICE = null;
    $$('[data-price-dollar],[data-price-usd],[data-price-compare]').forEach(el => { el.textContent = 'Consultar'; });
    $$('[data-price-amount]').forEach(el => { el.textContent = '—'; });
    $('#bs-price').textContent = 'Confirma el precio con el asesor';
    $('#price-status').textContent = message; $('#price-retry').hidden = false; updatePriceControls();
  }
  async function refreshPrice() {
    const sequence = ++priceLoadSequence;
    try { const data = await requestJson('/api/price'); if (sequence !== priceLoadSequence) return priceReady; applyPrice(data, 'Precio confirmado por el almacenamiento del servidor.'); return true; }
    catch { if (sequence === priceLoadSequence) unavailablePrice('No se pudo confirmar el precio actual. Consulta al asesor o vuelve a intentar.'); return false; }
  }
  function updatePricePreview() {
    const current = Number($('#current-price').value), compare = Number($('#compare-price').value);
    const valid = Number.isInteger(current) && current >= 1 && current <= 100000 && Number.isInteger(compare) && compare >= current && compare <= 100000;
    $('#price-preview-current').textContent = priceReady && price ? `$${formatUsd(price.price)} USD` : 'Por confirmar';
    $('#price-preview-next').textContent = valid ? `$${formatUsd(current)} USD` : '—';
    $('#price-preview-bs').textContent = valid && rate ? `Equivalente orientativo: Bs ${formatBs(current * rate.promedio)}. Precio de referencia: $${formatUsd(compare)} USD.` : 'Equivalente en bolívares disponible cuando se confirme la tasa.';
    const difference = valid && priceReady && price ? current - price.price : null;
    $('#price-preview-note').textContent = pendingPriceChange ? 'Operación pendiente: un reintento conserva el mismo identificador para no guardar dos veces.' : valid ? (difference === 0 && compare === price?.comparePrice ? 'El formulario coincide con el precio actual. No hay cambios por publicar.' : `${difference === null ? '' : difference === 0 ? 'Sin cambio del precio de licencia. ' : `${difference > 0 ? 'Aumento' : 'Reducción'} de $${formatUsd(Math.abs(difference))} USD. `}Solo se publica al pulsar Guardar precios y recibir confirmación.`) : 'Revisa los importes: usa números enteros positivos y una referencia no inferior al precio.';
  }
  function updatePriceControls() {
    $('#price-save').disabled = savingPrice || priceReviewRequired || (!priceReady && !pendingPriceChange);
    $('#price-reset').disabled = savingPrice || !!pendingPriceChange;
    $('#price-refresh').disabled = savingPrice;
    $('#current-price').readOnly = savingPrice || !!pendingPriceChange;
    $('#compare-price').readOnly = savingPrice || !!pendingPriceChange;
    $('#price-save').textContent = savingPrice ? 'Guardando…' : pendingPriceChange ? 'Confirmar operación pendiente' : 'Guardar precios';
    updatePricePreview();
  }
  function applyRate() {
    if (!priceReady || !price || !rate || !Number.isFinite(rate.promedio) || rate.promedio <= 0) return;
    $('#bs-price').textContent = `Bs ${formatBs(price.price * rate.promedio)}`;
    let date = ''; if (rate.fechaActualizacion && !Number.isNaN(Date.parse(rate.fechaActualizacion))) date = new Date(rate.fechaActualizacion).toLocaleDateString('es-VE');
    $('#rate-note').textContent = `Referencia BCV: ${formatBs(rate.promedio)} Bs/USD${date ? ` · ${date}` : ''}${rate.stale ? ' · Última referencia disponible, verifica antes de pagar.' : ' · Confirma la tasa al pagar.'}`;
    $('#rate-retry').hidden = !rate.stale;
    updatePricePreview();
  }
  async function loadRate() {
    $('#rate-retry').hidden = true;
    try { const data = await requestJson('/api/rates'); if (!Number.isFinite(data.promedio) || data.promedio <= 0) throw new Error('Invalid rate'); rate = data; applyRate(); }
    catch { $('#rate-note').textContent = 'La referencia no está disponible. Confirma la tasa BCV con el asesor.'; $('#rate-retry').hidden = false; if (!rate) $('#bs-price').textContent = 'Al cambio oficial BCV'; }
  }
  $('#rate-retry').addEventListener('click', loadRate);
  $('#price-retry').addEventListener('click', refreshPrice);
  refreshPrice(); loadRate();
  const admin = $('#admin-dialog');
  function fillPriceForm() {
    const value = pendingPriceChange || price;
    $('#current-price').value = value?.price ?? ''; $('#compare-price').value = value?.comparePrice ?? '';
    priceFormDirty = false; priceFormRevision = pendingPriceChange?.expectedRevision ?? price?.revision ?? null;
    updatePriceControls();
  }
  async function openAdmin() {
    fillPriceForm(); $('#admin-status').textContent = pendingPriceChange ? 'Hay una operación pendiente de confirmación. Reintenta el mismo cambio con tu credencial; no se creará otro guardado.' : '';
    openDialog(admin, '#admin-token');
    if (!pendingPriceChange && !savingPrice) { const ok = await refreshPrice(); if (ok && admin.open && !priceFormDirty) fillPriceForm(); }
  }
  $('#admin-open').addEventListener('click', openAdmin);
  ['#current-price', '#compare-price'].forEach(selector => $(selector).addEventListener('input', () => { priceFormDirty = true; updatePricePreview(); }));
  $('#price-refresh').addEventListener('click', async () => { const ok = await refreshPrice(); if (ok) { priceReviewRequired = false; fillPriceForm(); $('#admin-status').textContent = pendingPriceChange ? 'Precio consultado. La operación pendiente conserva su identificador hasta confirmar el resultado.' : 'Precio actualizado en el formulario. Revisa antes de guardar.'; } });
  $('#price-reset').addEventListener('click', () => { if (pendingPriceChange) return; $('#current-price').value = 50; $('#compare-price').value = 99; priceFormDirty = true; updatePricePreview(); $('#admin-status').textContent = 'Valores originales 50 / 99 cargados solo en el formulario. Aún no se han guardado.'; });
  $('#price-form').addEventListener('submit', async event => {
    event.preventDefault(); if (savingPrice || priceReviewRequired || (!priceReady && !pendingPriceChange)) return;
    const form = event.currentTarget; if (!form.reportValidity()) return;
    const current = Number($('#current-price').value), compare = Number($('#compare-price').value); const token = $('#admin-token').value.trim();
    if (![current, compare].every(v => Number.isInteger(v) && v > 0 && v <= 100000) || compare < current) { $('#admin-status').textContent = 'Introduce precios enteros positivos. El precio de referencia no puede ser menor que el de licencia.'; $('#compare-price').focus(); return; }
    if (!pendingPriceChange && current === price.price && compare === price.comparePrice) { $('#admin-status').textContent = 'No hay cambios nuevos por guardar.'; return; }
    if (!pendingPriceChange && !Number.isInteger(priceFormRevision)) { $('#admin-status').textContent = 'Actualiza el formulario para consultar la versión del precio.'; return; }
    const resumingPending = !!pendingPriceChange;
    const change = pendingPriceChange || { price: current, comparePrice: compare, expectedRevision: priceFormRevision, operationId: crypto.randomUUID() };
    rememberPriceChange(change); savingPrice = true; updatePriceControls(); $('#admin-status').textContent = 'Guardando y esperando confirmación persistente…';
    try {
      const data = await requestJson('/api/admin/price', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(change) });
      if (data.success !== true || data.persisted !== true || data.operationId !== change.operationId || data.price !== change.price || data.comparePrice !== change.comparePrice || data.revision !== change.expectedRevision + 1) throw new Error('El servidor no confirmó esta operación. Reintenta sin cambiar sus datos.');
      priceLoadSequence++; rememberPriceChange(null); priceFormDirty = false; applyPrice(data, 'Precio guardado y confirmado por el almacenamiento persistente.'); $('#admin-status').textContent = data.replayed ? 'La operación ya estaba guardada; se confirmó sin duplicarla.' : 'Precios guardados correctamente. La configuración de la web antigua no se modificó.';
      fillPriceForm(); $('#admin-token').value = ''; toast('Guardado confirmado.');
    } catch (error) {
      if (error.status === 409 && ['revision_conflict', 'operation_mismatch'].includes(error.code)) {
        rememberPriceChange(null); priceReviewRequired = true; await refreshPrice();
        $('#admin-status').textContent = 'Otro cambio modificó el precio o el identificador no coincide. Tus importes siguen en el formulario: pulsa Actualizar formulario y revísalos antes de volver a guardar.';
      } else if (!resumingPending && [400, 401, 403, 405, 413, 415, 429].includes(error.status)) {
        rememberPriceChange(null);
        $('#admin-status').textContent = `${error.message} La solicitud fue rechazada; puedes corregirla sin cambiar el precio publicado.`;
      } else {
        $('#admin-status').textContent = `${error.name === 'AbortError' ? 'No se recibió confirmación a tiempo.' : error.message} El cambio pendiente conserva su identificador; reintenta para confirmar sin duplicarlo.`;
      }
    } finally { savingPrice = false; updatePriceControls(); }
  });
  let logoClicks = 0, logoTimer;
  $('#brand-home').addEventListener('click', event => { logoClicks++; clearTimeout(logoTimer); logoTimer = setTimeout(() => { logoClicks = 0; }, 2500); if (logoClicks === 5) { event.preventDefault(); logoClicks = 0; openAdmin(); } });
  const chatDialog = $('#chat-dialog'); let history = [], processing = false, chatAbort, chatEpoch = 0;
  function openChat() { openDialog(chatDialog, '#chat-input'); }
  $$('[data-open-chat]').forEach(button => button.addEventListener('click', openChat));
  document.addEventListener('keydown', event => { if (event.ctrlKey && event.shiftKey && event.code === 'KeyP') { event.preventDefault(); openAdmin(); } if (event.ctrlKey && event.shiftKey && event.code === 'KeyK') { event.preventDefault(); openChat(); } });
  function appendMarkdown(target, text) {
    target.replaceChildren(); const expression = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
    let cursor = 0, match;
    while ((match = expression.exec(text))) { target.append(document.createTextNode(text.slice(cursor, match.index))); let node;
      if (match[1]) { node = document.createElement('strong'); node.textContent = match[1]; }
      else if (match[2]) { node = document.createElement('code'); node.textContent = match[2]; }
      else { node = document.createElement('a'); try { const url = new URL(match[4]); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(); node.href = url.href; node.rel = 'noopener noreferrer'; node.target = '_blank'; } catch { node = document.createElement('span'); } node.textContent = match[3]; }
      target.append(node); cursor = expression.lastIndex;
    }
    target.append(document.createTextNode(text.slice(cursor)));
  }
  function message(role, text, error = false) { const el = document.createElement('div'); el.className = `chat-message ${role}${error ? ' error' : ''}`; appendMarkdown(el, text); $('#chat-messages').append(el); el.scrollIntoView({ block: 'nearest' }); return el; }
  async function sendChat(text) {
    text = String(text).trim(); if (!text || processing) return; if (text.length > 2000) { $('#chat-status').textContent = 'La pregunta puede tener como máximo 2.000 caracteres.'; return; }
    processing = true; const epoch = ++chatEpoch; const button = $('#chat-send'); button.disabled = true; $('#chat-input').disabled = true; $('#chat-suggestions').hidden = true;
    message('user', text); $('#chat-input').value = ''; $('#chat-input').style.height = 'auto'; $('#chat-status').textContent = 'Consultando al asistente…';
    const assistant = message('assistant', ''); assistant.hidden = true; let output = ''; let buffer = ''; let finished = false;
    chatAbort = new AbortController(); const timer = setTimeout(() => chatAbort?.abort(), 45000);
    const messages = [...history.slice(-10), { role: 'user', content: text }];
    function processLine(line) { if (!line.startsWith('data:')) return; const data = line.slice(5).trim(); if (data === '[DONE]') { finished = true; return; } if (!data) return;
      let event; try { event = JSON.parse(data); } catch { return; }
      if (event.error) throw new Error('El servicio interrumpió la respuesta. Intenta nuevamente.');
      const chunk = event.choices?.[0]?.delta?.content; if (typeof chunk === 'string') { output += chunk; if (output.length > 24000) throw new Error('La respuesta superó el límite permitido.'); if (epoch !== chatEpoch) return; assistant.hidden = false; appendMarkdown(assistant, output); $('#chat-messages').scrollTop = $('#chat-messages').scrollHeight; }
    }
    try {
      const response = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages }), signal: chatAbort.signal, credentials: 'same-origin' });
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || `El asistente no está disponible (${response.status}). Puedes contactar al asesor.`); }
      if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) throw new Error('El servicio no devolvió una respuesta compatible.');
      const reader = response.body.getReader(); const decoder = new TextDecoder();
      while (!finished) { const { value, done } = await reader.read(); if (done) { buffer += decoder.decode(); break; } buffer += decoder.decode(value, { stream: true }); if (buffer.length > 64000) throw new Error('Respuesta del servicio inválida.'); let newline; while ((newline = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, newline).replace(/\r$/, ''); buffer = buffer.slice(newline + 1); processLine(line); } }
      if (buffer.trim()) processLine(buffer.trim()); if (finished) await reader.cancel().catch(() => {});
      if (!finished) throw new Error('La conexión se cerró antes de completar la respuesta.');
      if (!output.trim()) throw new Error('El asistente no devolvió una respuesta. Intenta de nuevo o habla con el asesor.');
      if (epoch === chatEpoch) { history = [...messages, { role: 'assistant', content: output }].slice(-20); $('#chat-status').textContent = 'Respuesta recibida. Puedes seguir preguntando.'; }
    } catch (error) {
      if (epoch === chatEpoch) { assistant.hidden = false; assistant.classList.add('error'); appendMarkdown(assistant, output ? `${output}\n\nLa respuesta se interrumpió; no está completa.` : error.name === 'AbortError' ? 'La consulta tardó más de lo esperado. Puedes reintentar o hablar con un asesor.' : error.message); $('#chat-status').textContent = 'No se completó la consulta. No se ha inventado una respuesta.'; }
    } finally { clearTimeout(timer); if (epoch === chatEpoch) { processing = false; button.disabled = false; $('#chat-input').disabled = false; if (chatDialog.open) $('#chat-input').focus(); } }
  }
  $('#chat-form').addEventListener('submit', e => { e.preventDefault(); sendChat($('#chat-input').value); });
  $('#chat-input').addEventListener('input', event => { event.target.style.height = 'auto'; event.target.style.height = `${Math.min(event.target.scrollHeight, 100)}px`; });
  $('#chat-input').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendChat(event.target.value); } });
  $$('[data-prompt]').forEach(button => button.addEventListener('click', () => sendChat(button.dataset.prompt)));
  $('#chat-clear').addEventListener('click', () => openDialog($('#clear-dialog'), '[data-close]'));
  $('#clear-confirm').addEventListener('click', () => { chatEpoch++; chatAbort?.abort(); history = []; processing = false; $('#chat-send').disabled = false; $('#chat-input').disabled = false; $('#chat-input').value = ''; $('#chat-messages').replaceChildren(); message('assistant', 'Conversación borrada. ¿En qué puedo ayudarte?'); $('#chat-suggestions').hidden = false; $('#chat-status').textContent = 'La conversación de esta sesión se ha borrado.'; closeDialog($('#clear-dialog')); $('#chat-input').focus(); });
  let analyticsId = null, analyticsLoaded = false;
  async function enableAnalytics() {
    if (store.get('pda-web2-analytics') !== 'yes' || analyticsLoaded) return;
    try { const config = await requestJson('/api/config'); if (!/^G-[A-Z0-9]+$/.test(config.analyticsId || '')) return; analyticsId = config.analyticsId; analyticsLoaded = true;
      window.dataLayer = window.dataLayer || []; window.gtag = function () { window.dataLayer.push(arguments); }; window.gtag('js', new Date()); window.gtag('config', analyticsId, { anonymize_ip: true });
      const script = document.createElement('script'); script.async = true; script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(analyticsId)}`; document.head.append(script);
    } catch { /* Optional analytics must never affect the website. */ }
  }
  $$('[data-track]').forEach(link => link.addEventListener('click', () => { if (store.get('pda-web2-analytics') === 'yes' && typeof window.gtag === 'function') window.gtag('event', link.dataset.track, { event_category: 'engagement', ...(priceReady && price ? { value: price.price } : {}) }); }));
  $('#privacy-open').addEventListener('click', () => { $('#analytics-consent').checked = store.get('pda-web2-analytics') === 'yes'; openDialog($('#privacy-dialog'), '#analytics-consent'); });
  $('#privacy-save').addEventListener('click', () => { const yes = $('#analytics-consent').checked; store.set('pda-web2-analytics', yes ? 'yes' : 'no'); if (analyticsId) window[`ga-disable-${analyticsId}`] = !yes; if (yes) enableAnalytics(); closeDialog($('#privacy-dialog')); toast('Preferencia de privacidad guardada.'); });
  enableAnalytics();
  if ('IntersectionObserver' in window) {
    const navLinks = $$('.desktop-nav a'); const observer = new IntersectionObserver(entries => { for (const entry of entries) if (entry.isIntersecting) navLinks.forEach(link => { if (link.hash === `#${entry.target.id}`) link.setAttribute('aria-current', 'location'); else link.removeAttribute('aria-current'); }); }, { rootMargin: '-15% 0px -65% 0px' });
    navLinks.forEach(link => { const section = $(link.hash); if (section) observer.observe(section); });
  }
})();
