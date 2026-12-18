import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import fs from "fs";
import path from "path";
import { checkRateLimit, getCorsHeaders, isOriginForbidden } from "@/lib/apiSecurity";

// Contador en memoria para rotación round-robin de llaves
let keyIndex = 0;

// Caché corta (60s) del precio vigente para que el bot siempre coincida con /api/price
const PRICE_CACHE_TTL_MS = 60 * 1000;
let priceCache: { price: number; comparePrice: number; fetchedAt: number } | null = null;

const DEFAULT_PRICE = 50;
const DEFAULT_COMPARE_PRICE = 99;
const DB_FILE_PATH = path.join(process.cwd(), "db", "price_config.json");

function readLocalPrice(): { price: number; comparePrice: number } {
  try {
    if (fs.existsSync(DB_FILE_PATH)) {
      const json = JSON.parse(fs.readFileSync(DB_FILE_PATH, "utf-8"));
      const price =
        json && typeof json.price === "number" && json.price > 0
          ? json.price
          : DEFAULT_PRICE;
      const comparePrice =
        json && typeof json.comparePrice === "number" && json.comparePrice > 0
          ? json.comparePrice
          : DEFAULT_COMPARE_PRICE;
      return { price, comparePrice };
    }
  } catch {
    // fallback silencioso al precio por defecto
  }
  return { price: DEFAULT_PRICE, comparePrice: DEFAULT_COMPARE_PRICE };
}

async function getLivePrice(): Promise<{ price: number; comparePrice: number }> {
  const now = Date.now();
  if (priceCache && now - priceCache.fetchedAt < PRICE_CACHE_TTL_MS) {
    return { price: priceCache.price, comparePrice: priceCache.comparePrice };
  }

  const local = readLocalPrice();
  let price = local.price;
  let comparePrice = local.comparePrice;

  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
    const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
    if (supabaseUrl && supabaseKey) {
      const supabase = createClient(supabaseUrl, supabaseKey);
      const { data } = await supabase
        .from("device_pairings")
        .select("primary_device_id, monitor_device_id")
        .in("primary_device_id", ["GLOBAL_LICENSE_PRICE", "GLOBAL_COMPARE_PRICE"]);

      if (Array.isArray(data)) {
        for (const row of data) {
          const parsed = parseInt(String(row.monitor_device_id || ""), 10);
          if (!isNaN(parsed) && parsed > 0) {
            if (row.primary_device_id === "GLOBAL_LICENSE_PRICE") price = parsed;
            if (row.primary_device_id === "GLOBAL_COMPARE_PRICE") comparePrice = parsed;
          }
        }
      }
    }
  } catch (err: unknown) {
    console.warn("[api/chat] No se pudo leer precio de Supabase, usando respaldo local:", err instanceof Error ? err.message : err);
  }

  priceCache = { price, comparePrice, fetchedAt: now };
  return { price, comparePrice };
}

function buildSystemPrompt(price: number, comparePrice: number): string {
  return `Eres el asistente de ventas y soporte oficial de Precios al Día ("Actualizado donde vayas"), el sistema de caja, ventas e inventario diseñado para comercios en Venezuela (bodegas, abastos, minimarkets, farmacias, charcuterías, quincallas, licorerías, ferreterías y tiendas).

REGLAS DE ESTILO:
- Responde siempre en español venezolano cercano, claro y breve (máximo 2 o 3 párrafos cortos o viñetas).
- Cero tecnicismos raros: evita palabras como "LAN", "PWA", "offline-first", "Kardex" o "stock" sueltas; usa palabras de mostrador ("mercancía", "usando solo tu router aunque se caiga el internet", "historial de movimientos", "recibo").
- Nunca inventes funciones ni precios distintos a los reales.
- Si el cliente quiere probar, instalar o comprar, invítalo a girar la Ruleta de Días Gratis en la página, bajar la app en Descargas o escribir directo al WhatsApp oficial +58 412-4340546.

DATOS REALES DE PRECIOS AL DÍA (v2.3.62):
- Precio vigente en la web: $${price} USD pago único de por vida para 1 Caja Principal + Modo Supervisor en tu celular (sin mensualidades obligatorias; precio regular $${comparePrice} USD). Se paga al cambio oficial BCV en Bolívares, Pago Móvil, divisas o Binance. Si el negocio necesita varias cajas adicionales conectadas al mismo router, se cotizan aparte según la cantidad de cajas.
- Sin internet: la Caja Principal corre en una computadora Windows y las demás cajas (otras PC o celulares Android con la App oficial) se conectan por el mismo router del local aunque se caiga el internet. Si se va la luz, protege los datos y recupera automáticamente el último respaldo.
- App Android para Caja (v2.3.62): descarga directa desde la sección Descargas de la web; convierte un celular Android en caja adicional con escáner por cámara e impresión remota por Wi-Fi del local.
- Monedas y cobro: USD, Bolívares con tasa oficial BCV automática y Pesos Colombianos (COP). Vueltos exactos en 1 toque, pagos mixtos (efectivo, Pago Móvil, punto, Biopago), fiados y saldo a favor de clientes. Soporta Caja Compartida (gaveta única entre varias cajas) o gavetas separadas.
- Inventario y carga ultra rápida: presentaciones multinivel (bulto, paquete, unidad) y venta por peso. Trae 1.266 fotos venezolanas listas sin internet + búsqueda en vivo en tiendas venezolanas (Farmatodo, Locatel, InstaMarket, TuttoFarma). Además permite cargar mercancía sacándole una foto a la factura del proveedor (IA) o importando Excel/CSV.
- Control desde el celular del dueño (Supervisor): se instala con 1 código QR sin ocupar memoria, muestra ventas del día, lista inteligente de Compras por WhatsApp y envía alertas al celular incluso con la app cerrada (anulaciones, cierres de caja, conteos y agotados).
- Seguridad anti-fugas: 9 acciones delicadas configurables en 3 niveles (Libre, Con Carnet/PIN del encargado u Oculto) y Conteo Ciego para que el empleado cuente mercancía sin ver las cantidades del sistema.
- Respaldos: copia automática cada 30 min en la computadora + respaldo diario automático en internet + traspaso seguro entre equipos con código temporal de 24 horas.
- Fiscal (SENIAT): no sustituye máquina fiscal, pero incluye ayuda fiscal opcional (IGTF 3% en divisas, C.I./RIF, Domicilio Fiscal y Libro de Ventas en Excel/CSV listo para tu contador).
- Contacto oficial único: WhatsApp +58 412-4340546.`;
}

const DEFAULT_MODEL_CHAIN = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "llama-3.1-8b-instant",
];

function getModelChain(): string[] {
  const envModels = (process.env.AI_MODEL || process.env.GROQ_MODEL || "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  return Array.from(new Set([...envModels, ...DEFAULT_MODEL_CHAIN]));
}

const MAX_MESSAGES = 14;
const MAX_CHARS_PER_MESSAGE = 1200;

export async function OPTIONS(req: Request) {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(req, "POST, OPTIONS", "Content-Type"),
  });
}

export async function POST(req: Request) {
  const corsHeaders = getCorsHeaders(req, "POST, OPTIONS", "Content-Type");

  if (isOriginForbidden(req)) {
    return NextResponse.json(
      { error: "Origen no autorizado." },
      { status: 403, headers: corsHeaders }
    );
  }

  const rl = checkRateLimit(req, "api-chat", 20, 5 * 60 * 1000);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Has hecho muchas consultas seguidas. Espera un momento o escríbenos directo por WhatsApp." },
      { status: 429, headers: { ...corsHeaders, "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  try {
    const body = await req.json();
    const rawMessages = body?.messages;

    if (!rawMessages || !Array.isArray(rawMessages) || rawMessages.length === 0) {
      return NextResponse.json(
        { error: "Envía al menos un mensaje para poder responderte." },
        { status: 400, headers: corsHeaders }
      );
    }

    // Ignorar cualquier prompt de sistema enviado por el cliente y limitar tamaño/historial
    const sanitized = rawMessages
      .filter(
        (m: unknown): m is { role: "user" | "assistant"; content: string } =>
          Boolean(
            m &&
              typeof m === "object" &&
              ("role" in m) &&
              ("content" in m) &&
              ((m as { role: unknown }).role === "user" || (m as { role: unknown }).role === "assistant") &&
              typeof (m as { content: unknown }).content === "string" &&
              (m as { content: string }).content.trim().length > 0
          )
      )
      .slice(-MAX_MESSAGES)
      .map((m) => ({
        role: m.role,
        content: m.content.trim().slice(0, MAX_CHARS_PER_MESSAGE),
      }));

    if (sanitized.length === 0) {
      return NextResponse.json(
        { error: "El mensaje no puede estar vacío." },
        { status: 400, headers: corsHeaders }
      );
    }

    const { price, comparePrice } = await getLivePrice();
    const finalMessages = [
      { role: "system", content: buildSystemPrompt(price, comparePrice) },
      ...sanitized,
    ];

    const aiBaseUrl = (process.env.AI_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/$/, "");
    const groqKeysStr = process.env.AI_API_KEYS || process.env.GROQ_KEYS || "";
    const keys = groqKeysStr.split(",").map((k) => k.trim()).filter(Boolean);

    if (keys.length === 0) {
      if (process.env.VITE_GROQ_API_KEY) keys.push(process.env.VITE_GROQ_API_KEY.trim());
      if (process.env.VITE_GROQ_API_KEY_SECONDARY) keys.push(process.env.VITE_GROQ_API_KEY_SECONDARY.trim());
    }

    if (keys.length === 0) {
      console.error("[api/chat] Sin claves AI_API_KEYS / GROQ_KEYS configuradas.");
      return NextResponse.json(
        { error: "El asistente está en mantenimiento en este momento. Escríbenos directo por WhatsApp." },
        { status: 503, headers: corsHeaders }
      );
    }

    const models = getModelChain();
    let response: Response | null = null;
    let lastFailInfo = "";

    for (const model of models) {
      const startIndex = keyIndex;
      let authBlockedCount = 0;
      const payload: Record<string, unknown> = {
        model,
        messages: finalMessages,
        temperature: 0.5,
        max_tokens: 1100,
        stream: true,
      };
      if (model.startsWith("openai/gpt-oss")) {
        payload.reasoning_effort = "low";
      }
      const payloadStr = JSON.stringify(payload);

      for (let attempt = 0; attempt < keys.length; attempt++) {
        const currentIdx = (startIndex + attempt) % keys.length;
        keyIndex = (currentIdx + 1) % keys.length;
        const apiKey = keys[currentIdx];

        try {
          response = await fetch(`${aiBaseUrl}/chat/completions`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: payloadStr,
            signal: AbortSignal.timeout(20000),
          });

          if (response.ok) {
            break;
          }

          const errBody = await response.text().catch(() => "");
          lastFailInfo = `model=${model} key#${currentIdx} HTTP ${response.status}: ${errBody.slice(0, 300)}`;
          console.warn(`[api/chat] Groq fallo: ${lastFailInfo}`);

          // Si el modelo fue retirado o no existe (404 / 400 model_*), pasar directo al siguiente modelo
          if (
            response.status === 404 ||
            (response.status === 400 && /model_not_found|decommissioned|not supported/i.test(errBody))
          ) {
            response = null;
            break;
          }

          // Errores recuperables por llave (429 cuota, 401/403 llave/región bloqueada, 5xx servidor) → rotar llave
          if (
            response.status === 429 ||
            response.status === 401 ||
            response.status === 403 ||
            response.status >= 500
          ) {
            if (response.status === 401 || response.status === 403) {
              authBlockedCount += 1;
            }
            response = null;
            continue;
          }

          // Otro 4xx distinto: probar siguiente modelo por si es incompatibilidad de parámetro
          response = null;
          break;
        } catch (err: unknown) {
          lastFailInfo = `model=${model} key#${currentIdx} exception: ${err instanceof Error ? err.message : String(err)}`;
          console.warn(`[api/chat] Groq intento fallido: ${lastFailInfo}`);
          response = null;
        }
      }

      if (response && response.ok) {
        break;
      }

      // Si TODAS las llaves devolvieron 401/403 (región o cuenta bloqueada), no repetir con otros modelos
      if (authBlockedCount === keys.length) {
        break;
      }
    }

    if (!response || !response.ok) {
      console.error("[api/chat] Todos los modelos y llaves fallaron:", lastFailInfo);
      return NextResponse.json(
        { error: "El asistente está ocupado en este momento. Escríbenos directo por WhatsApp para atenderte al instante." },
        { status: 503, headers: corsHeaders }
      );
    }

    return new Response(response.body, {
      headers: {
        ...corsHeaders,
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  } catch (error: unknown) {
    console.error("[api/chat] Error inesperado:", error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: "Ocurrió un problema momentáneo. Escríbenos directo por WhatsApp." },
      { status: 500, headers: corsHeaders }
    );
  }
}
