import { NextResponse } from "next/server";
import {
  checkRateLimit,
  getCorsHeaders,
  isOriginForbidden,
  safeEqualSecret,
} from "@/lib/apiSecurity";
import {
  getLivePricingConfig,
  invalidatePricingCache,
  normalizePricingConfig,
  saveLocalPricingConfig,
  savePricingToSupabase,
} from "@/lib/pricingConfig";

export async function GET(req: Request) {
  const headers = {
    ...getCorsHeaders(req, "GET, POST, OPTIONS", "Content-Type, x-admin-secret"),
    "Cache-Control": "no-store, max-age=0, s-maxage=0",
  };

  const { config, source, supabaseError } = await getLivePricingConfig({ bypassCache: true });

  return NextResponse.json(
    {
      price: config.price,
      comparePrice: config.comparePrice,
      packages: config.packages,
      source,
      supabaseOk: source === "supabase",
      ...(supabaseError ? { supabaseWarning: "No se pudo leer Supabase; usando valores locales." } : {}),
    },
    { headers }
  );
}

export async function POST(req: Request) {
  const headers = getCorsHeaders(req, "GET, POST, OPTIONS", "Content-Type, x-admin-secret");

  if (isOriginForbidden(req)) {
    return NextResponse.json({ error: "Origen no autorizado." }, { status: 403, headers });
  }

  const rl = checkRateLimit(req, "api-price-post", 15, 15 * 60 * 1000);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Demasiados intentos. Espera unos minutos antes de volver a intentar." },
      { status: 429, headers: { ...headers, "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  try {
    const adminSecret = (process.env.ADMIN_PRICE_SECRET || "").trim();
    if (!adminSecret) {
      return NextResponse.json(
        { error: "Clave de administrador (ADMIN_PRICE_SECRET) no configurada en el servidor." },
        { status: 503, headers }
      );
    }

    const body = await req.json();
    const provided = (
      req.headers.get("x-admin-secret") ||
      (typeof body.adminKey === "string" ? body.adminKey : "")
    ).trim();

    if (!provided || !safeEqualSecret(provided, adminSecret)) {
      return NextResponse.json(
        { error: "Clave de administrador incorrecta." },
        { status: 401, headers }
      );
    }

    const { config: current } = await getLivePricingConfig({ bypassCache: true });

    const nextConfig = normalizePricingConfig({
      price: body.packages?.bodega?.price ?? body.price ?? current.price,
      comparePrice: body.comparePrice ?? current.comparePrice,
      packages: {
        bodega: { ...current.packages.bodega, ...(body.packages?.bodega || {}) },
        comercial: { ...current.packages.comercial, ...(body.packages?.comercial || {}) },
        pro: { ...current.packages.pro, ...(body.packages?.pro || {}) },
      },
    });

    // Primero guardar en Supabase (única fuente global persistente en Vercel)
    const sbResult = await savePricingToSupabase(nextConfig);

    if (!sbResult.ok) {
      return NextResponse.json(
        {
          success: false,
          savedInSupabase: false,
          error:
            "No se pudo guardar el precio global para todos en Supabase (" +
            (sbResult.error || "permiso denegado") +
            "). Configura SUPABASE_SERVICE_ROLE_KEY en Vercel para que el cambio quede fijo para todos los visitantes.",
        },
        { status: 503, headers }
      );
    }

    const savedInFile = saveLocalPricingConfig(nextConfig);
    invalidatePricingCache();

    return NextResponse.json(
      {
        success: true,
        price: nextConfig.price,
        comparePrice: nextConfig.comparePrice,
        packages: nextConfig.packages,
        savedInFile,
        savedInSupabase: true,
      },
      { headers }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Error interno del servidor." },
      { status: 500, headers }
    );
  }
}

export async function OPTIONS(req: Request) {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(req, "GET, POST, OPTIONS", "Content-Type, x-admin-secret"),
  });
}
