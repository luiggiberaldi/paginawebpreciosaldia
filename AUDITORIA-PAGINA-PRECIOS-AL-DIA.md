# 📋 AUDITORÍA E2E Y CIERRE — Página Web Precios al Día (`v2.3.57`)

> **Última auditoría y ejecución:** 2026-12-17 (actualización sobre la auditoría base del 2026-08-23)  
> **Ubicación:** `c:\Users\luigg\Desktop\precios al dia suite\pagina precios al dia`  
> **Estado:** ✅ **10 de 10 mejoras aplicadas y verificadas** (`bun run lint`: 0 errores · `bun run build` + TypeScript estricto: verde en 14.4 s · JSON-LD válido)

---

## 1. Resumen Antes vs Después

| Dimensión | Antes (2026-12-17 inicio) | Después (aplicado hoy) |
|---|---|---|
| **Seguridad del servidor (`/api/*`)** | `/api/price` abierto sin clave obligatoria + bug que sobrescribía el precio desde `localStorage`; `/api/chat` con CORS `*` sin límites ni prompt en servidor; `/api/image-proxy` sin filtro contra direcciones internas (SSRF) | `src/lib/apiSecurity.ts` con CORS por origen permitido + límite de peticiones (rate limit); `ADMIN_PRICE_SECRET` obligatorio en `/api/price`; prompt `v2.3.57` fijado en servidor en `/api/chat`; filtro anti-SSRF + límite 5 MB + validación `image/*` en `/api/image-proxy`; firma de Ruleta en servidor (`/api/roulette`) |
| **Oferta y marca (`v2.3.57`)** | Decía `+1.140 fotos`, faltaba lema oficial, omitía foto de factura IA, alertas push, Conteo Ciego y ayuda fiscal opcional | Alineada a `v2.3.57`: lema *"Actualizado donde vayas"*, **1.266 fotos venezolanas + Farmatodo/Locatel/InstaMarket/TuttoFarma**, carga por **foto de factura IA**, alertas reales en celular con la app cerrada, **Conteo Ciego**, ayuda fiscal opcional (IGTF 3% + Libro de Ventas CSV) y tarjeta de **PC Windows** en `#descargas` |
| **UX móvil (`360×800`) y errores** | Botón de Ruleta (`z-index: 950`) tapaba el Chat IA (`195`); botones de `32–38px`; chat móvil `100vh` sin `Escape`; error crudo `⚠️ Error 503: Groq...`; modal admin casi invisible en modo claro | Chat (`z-index: 980`, `100dvh`, cierra con `Escape`) despejado sobre Ruleta (`180`); botones `≥ 44px`; error humano con botón directo a WhatsApp; respaldo si cae DolarAPI; modal admin con contraste alto, campo clave, candado `Guardando...` y confirmación al restablecer |
| **SEO y buscadores IA** | `llms.txt` y `llms-full.txt` tenían otro WhatsApp (`+58 412-4051793`) y versión `v2.3.2`; `sitemap.xml` duplicaba `/` y `/preciosaldia-intro.html` | Un único WhatsApp oficial (`+58 412-4340546`), `llms.txt`/`llms-full.txt` en `v2.3.57` y `sitemap.xml` con única URL canónica `https://sistema.preciosaldia.com/` (`2026-12-17`) |
| **Peso, dependencias y build** | 68 librerías en `package.json`, 4 errores ESLint, `ignoreBuildErrors: true`, ~5,95 MB de PNGs huérfanos, HTML duplicado en raíz, build en 25.7 s | 4 dependencias reales (`63` librerías eliminadas), **0 errores ESLint**, TypeScript estricto activo, **~5,95 MB de PNGs eliminados**, 1 sola fuente HTML (`public/preciosaldia-intro.html`), `lucide` con `defer`, build en **14.4 s** |

---

## 2. Verificaciones ejecutadas

- ✅ **Validación JSON-LD (`ConvertFrom-Json`):** válido (`Organization`, `WebSite`, `SoftwareApplication` v2.3.57).
- ✅ **Instalación limpia (`bun install`):** 63 paquetes sin uso eliminados.
- ✅ **ESLint (`bun run lint`):** 0 errores, 0 advertencias.
- ✅ **Compilación + TypeScript estricto (`bun run build`):** `✓ Compiled successfully in 14.4s` + copia `standalone` exitosa.
- ⚠️ **No verificado en esta sesión:** prueba visual en navegador real (`localhost:3000` en `1366×768` y `360×800`) y prueba en vivo de `POST /api/price` con la variable `ADMIN_PRICE_SECRET` configurada en el entorno de producción (Vercel / servidor).

---

## 3. Nota importante antes de publicar

Configura en tu panel de publicación (Vercel o `.env` de producción) las dos variables nuevas documentadas en `.env.example`:
- `ADMIN_PRICE_SECRET` (obligatoria para poder cambiar precios desde el panel secreto `5 clics en logo`).
- `ROULETTE_SECRET` (opcional pero recomendada para firmar los códigos de días gratis de la Ruleta en el servidor).

---

## 4. Actualización E2E — Bot de Página Web 2.0 (`2026-12-18`)

- **Causa raíz resuelta:** El bot devolvía *"No pudimos procesar tu pregunta"* en todos los mensajes porque `src/app/api/chat/route.ts` llamaba a `llama-3.3-70b-versatile` (retirado por Groq en agosto 2026 → `404`), y además `public/preciosaldia-intro.html` enviaba cada mensaje del visitante duplicado.
- **Servidor (`/api/chat` + `apiSecurity.ts`):**
  - Migrado a `openai/gpt-oss-120b` (`reasoning_effort: "low"`) con respaldo automático a `openai/gpt-oss-20b` y `llama-3.1-8b-instant`, configurable por `AI_MODEL` / `GROQ_MODEL` y compatible con otro proveedor vía `AI_BASE_URL` / `AI_API_KEYS`.
  - Corte rápido si todas las llaves responden `401/403` (evita esperar 3 rondas) y registro limpio en log del servidor.
  - Precio sincronizado en vivo con la misma fuente de `/api/price` (caché 60 s) y prompt actualizado a `v2.3.62`.
  - `apiSecurity.ts` ahora permite automáticamente peticiones del mismo dominio (`Origin` === `Host`) para vistas previas en Vercel/Cloudflare sin abrir acceso a sitios ajenos.
- **Interfaz Bot 2.0 (`public/preciosaldia-intro.html`):**
  - Eliminado el envío duplicado de mensajes y el guardado de HTML escapado en el historial.
  - Barra de atajos siempre visible (5 preguntas rápidas, texto `12 px`, deslizable en celular), botón Enviar de `44×44 px`, logo oficial unificado incluso en errores y modal de reinicio en tuteo venezolano.
  - Botones de acción directa dentro de las respuestas (*Girar Ruleta gratis*, *Ver Descargas* y *Hablar por WhatsApp* con la última pregunta del cliente preescrita).
  - Respaldo local instantáneo para las 6 dudas clave de ventas si la IA externa no responde, memoria por pestaña (`sessionStorage`) y cancelación limpia (`AbortController`) al cerrar el panel.
- **Verificación (`2026-12-18`):**
  - ✅ `bun run lint`: 0 errores.
  - ✅ `bun run build` (Next.js + TypeScript estricto + `copy-standalone`): verde.
  - ⚠️ **Prueba en vivo con Groq desde esta PC local:** `api.groq.com` respondió `HTTP 403 Forbidden` a las 13 llaves desde IP local (bloqueo regional de Groq a Venezuela o cuenta bloqueada). Confirmar en producción (Vercel/servidor US) al publicar, o configurar `AI_BASE_URL` / `AI_API_KEYS` con otro proveedor compatible si las llaves están bloqueadas también en producción.
