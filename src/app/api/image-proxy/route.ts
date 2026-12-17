import { NextResponse } from "next/server";
import {
  checkRateLimit,
  getCorsHeaders,
  isOriginForbidden,
  validatePublicImageUrl,
} from "@/lib/apiSecurity";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

export async function OPTIONS(req: Request) {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(req, "GET, OPTIONS", "Content-Type"),
  });
}

export async function GET(req: Request) {
  const corsHeaders = getCorsHeaders(req, "GET, OPTIONS", "Content-Type");

  if (isOriginForbidden(req)) {
    return NextResponse.json(
      { error: "Origen no autorizado." },
      { status: 403, headers: corsHeaders }
    );
  }

  const rl = checkRateLimit(req, "api-image-proxy", 30, 60 * 1000);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Demasiadas solicitudes de imagen. Intenta en un minuto." },
      { status: 429, headers: { ...corsHeaders, "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  try {
    const { searchParams } = new URL(req.url);
    const rawUrl = searchParams.get("url");

    if (!rawUrl) {
      return NextResponse.json(
        { error: "Falta el parámetro 'url' en la petición." },
        { status: 400, headers: corsHeaders }
      );
    }

    const safeUrl = validatePublicImageUrl(rawUrl);
    if (!safeUrl) {
      return NextResponse.json(
        { error: "Dirección de imagen inválida o no permitida." },
        { status: 400, headers: corsHeaders }
      );
    }

    const response = await fetch(safeUrl.toString(), {
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      },
    });

    // Verificar también la URL final si hubo redirecciones (evita SSRF por redirect)
    if (response.url && !validatePublicImageUrl(response.url)) {
      return NextResponse.json(
        { error: "Redirección de imagen no permitida." },
        { status: 400, headers: corsHeaders }
      );
    }

    if (!response.ok) {
      return NextResponse.json(
        { error: `No se pudo descargar la imagen (HTTP ${response.status}).` },
        { status: 502, headers: corsHeaders }
      );
    }

    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (!contentType.startsWith("image/")) {
      return NextResponse.json(
        { error: "El enlace no corresponde a una imagen válida." },
        { status: 415, headers: corsHeaders }
      );
    }

    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > MAX_IMAGE_BYTES) {
      return NextResponse.json(
        { error: "La imagen excede el tamaño máximo permitido (5 MB)." },
        { status: 413, headers: corsHeaders }
      );
    }

    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength > MAX_IMAGE_BYTES) {
      return NextResponse.json(
        { error: "La imagen excede el tamaño máximo permitido (5 MB)." },
        { status: 413, headers: corsHeaders }
      );
    }

    const buffer = Buffer.from(arrayBuffer);
    const mime = contentType.split(";")[0].trim();
    const dataUri = `data:${mime};base64,${buffer.toString("base64")}`;

    return NextResponse.json(
      { success: true, dataUri },
      { headers: { ...corsHeaders, "Cache-Control": "public, max-age=3600" } }
    );
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.name === "TimeoutError" ? "Tiempo de espera agotado al descargar la imagen." : "No se pudo procesar la imagen." },
      { status: 500, headers: corsHeaders }
    );
  }
}
