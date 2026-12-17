import { NextResponse } from "next/server";
import { checkRateLimit, getCorsHeaders, isOriginForbidden } from "@/lib/apiSecurity";

// Contador en memoria para rotación round-robin de llaves
let keyIndex = 0;

const SERVER_SYSTEM_PROMPT = `Eres el asistente de ventas y soporte oficial de Precios al Día ("Actualizado donde vayas"), el sistema de caja, ventas e inventario diseñado para comercios en Venezuela (bodegas, abastos, minimarkets, farmacias, charcuterías, quincallas, licorerías, ferreterías y tiendas).

REGLAS DE ESTILO:
- Responde siempre en español venezolano cercano, claro y breve (máximo 2 o 3 párrafos cortos o viñetas).
- Cero tecnicismos raros: evita palabras como "LAN", "PWA", "offline-first", "Kardex" o "stock" sueltas; usa palabras de mostrador ("mercancía", "usando solo tu router aunque se caiga el internet", "historial de movimientos", "recibo").
- Nunca inventes funciones ni precios distintos a los reales.
- Si el cliente quiere probar, instalar o comprar, invítalo a girar la Ruleta de Días Gratis en la página o escribir directo al WhatsApp oficial +58 412-4340546.

DATOS REALES DE PRECIOS AL DÍA (v2.3.57):
- Precio: $50 USD pago único de por vida por negocio (sin mensualidades obligatorias; precio regular $99 USD). Se paga al cambio oficial BCV en Bolívares, Pago Móvil, divisas o Binance.
- Sin internet: la Caja Principal corre en una computadora Windows y las demás cajas (otras PC o celulares Android con la App oficial) se conectan por el mismo router del local aunque se caiga el internet. Si se va la luz, protege los datos y recupera automáticamente el último respaldo.
- App Android para Caja (v2.3.57): descarga directa desde la sección Descargas de la web; convierte un celular Android en caja adicional con escáner por cámara e impresión remota por Wi-Fi del local.
- Monedas y cobro: USD, Bolívares con tasa oficial BCV automática y Pesos Colombianos (COP). Vueltos exactos en 1 toque, pagos mixtos (efectivo, Pago Móvil, punto, Biopago), fiados y saldo a favor de clientes. Soporta Caja Compartida (gaveta única entre varias cajas) o gavetas separadas.
- Inventario y carga ultra rápida: presentaciones multinivel (bulto, paquete, unidad) y venta por peso. Trae 1.266 fotos venezolanas listas sin internet + búsqueda en vivo en tiendas venezolanas (Farmatodo, Locatel, InstaMarket, TuttoFarma). Además permite cargar mercancía sacándole una foto a la factura del proveedor (IA) o importando Excel/CSV.
- Control desde el celular del dueño (Supervisor): se instala con 1 código QR sin ocupar memoria, muestra ventas del día, lista inteligente de Compras por WhatsApp y envía alertas al celular incluso con la app cerrada (anulaciones, cierres de caja, conteos y agotados).
- Seguridad anti-fugas: 9 acciones delicadas configurables en 3 niveles (Libre, Con Carnet/PIN del encargado u Oculto) y Conteo Ciego para que el empleado cuente mercancía sin ver las cantidades del sistema.
- Respaldos: copia automática cada 30 min en la computadora + respaldo diario automático en internet + traspaso seguro entre equipos con código temporal de 24 horas.
- Fiscal (SENIAT): no sustituye máquina fiscal, pero incluye ayuda fiscal opcional (IGTF 3% en divisas, C.I./RIF, Domicilio Fiscal y Libro de Ventas en Excel/CSV listo para tu contador).
- Contacto oficial único: WhatsApp +58 412-4340546.`;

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
        (m: any) =>
          m &&
          (m.role === "user" || m.role === "assistant") &&
          typeof m.content === "string" &&
          m.content.trim().length > 0
      )
      .slice(-MAX_MESSAGES)
      .map((m: any) => ({
        role: m.role as "user" | "assistant",
        content: m.content.trim().slice(0, MAX_CHARS_PER_MESSAGE),
      }));

    if (sanitized.length === 0) {
      return NextResponse.json(
        { error: "El mensaje no puede estar vacío." },
        { status: 400, headers: corsHeaders }
      );
    }

    const finalMessages = [
      { role: "system", content: SERVER_SYSTEM_PROMPT },
      ...sanitized,
    ];

    const groqKeysStr = process.env.GROQ_KEYS || "";
    const keys = groqKeysStr.split(",").map((k) => k.trim()).filter(Boolean);

    if (keys.length === 0) {
      if (process.env.VITE_GROQ_API_KEY) keys.push(process.env.VITE_GROQ_API_KEY.trim());
      if (process.env.VITE_GROQ_API_KEY_SECONDARY) keys.push(process.env.VITE_GROQ_API_KEY_SECONDARY.trim());
    }

    if (keys.length === 0) {
      return NextResponse.json(
        { error: "El asistente está en mantenimiento en este momento. Escríbenos directo por WhatsApp." },
        { status: 503, headers: corsHeaders }
      );
    }

    let response: Response | null = null;
    const startIndex = keyIndex;

    for (let attempt = 0; attempt < keys.length; attempt++) {
      const currentIdx = (startIndex + attempt) % keys.length;
      keyIndex = (currentIdx + 1) % keys.length;
      const apiKey = keys[currentIdx];

      try {
        response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "llama-3.3-70b-versatile",
            messages: finalMessages,
            temperature: 0.6,
            max_tokens: 900,
            stream: true,
          }),
          signal: AbortSignal.timeout(20000),
        });

        if (response.ok) {
          break;
        }

        if (
          response.status !== 429 &&
          response.status !== 401 &&
          response.status !== 403 &&
          response.status < 500
        ) {
          return NextResponse.json(
            { error: "No pudimos procesar tu pregunta. Intenta de nuevo o escríbenos por WhatsApp." },
            { status: 400, headers: corsHeaders }
          );
        }
      } catch (err: any) {
        console.warn("[api/chat] Groq attempt failed:", err?.message || err);
      }
    }

    if (!response || !response.ok) {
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
  } catch (error: any) {
    console.error("[api/chat] Unexpected error:", error?.message || error);
    return NextResponse.json(
      { error: "Ocurrió un problema momentáneo. Escríbenos directo por WhatsApp." },
      { status: 500, headers: corsHeaders }
    );
  }
}
