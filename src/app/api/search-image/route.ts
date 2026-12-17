import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { checkRateLimit, getCorsHeaders, isOriginForbidden } from "@/lib/apiSecurity";

let supabase: ReturnType<typeof createClient> | null = null;

function getSupabase() {
  if (!supabase) {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
    const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
    if (!supabaseUrl || !supabaseKey) {
      throw new Error("Supabase environment variables NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY are missing.");
    }
    supabase = createClient(supabaseUrl, supabaseKey);
  }
  return supabase;
}

export async function OPTIONS(req: Request) {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(req, "GET, OPTIONS", "Content-Type"),
  });
}

function getSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)+/g, "");
}

export async function GET(req: Request) {
  const corsHeaders = getCorsHeaders(req, "GET, OPTIONS", "Content-Type");

  if (isOriginForbidden(req)) {
    return NextResponse.json(
      { error: "Origen no autorizado." },
      { status: 403, headers: corsHeaders }
    );
  }

  const rl = checkRateLimit(req, "api-search-image", 30, 60 * 1000);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Demasiadas búsquedas seguidas. Espera un momento." },
      { status: 429, headers: { ...corsHeaders, "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  try {
    const { searchParams } = new URL(req.url);
    const query = searchParams.get("q");

    if (!query || query.trim().length < 3 || query.trim().length > 100) {
      return NextResponse.json(
        { error: "Falta el parámetro 'q' de búsqueda (entre 3 y 100 caracteres)." },
        { status: 400, headers: corsHeaders }
      );
    }

    const trimmedQuery = query.trim();
    const slug = getSlug(trimmedQuery);

    const { data: exactMatch } = await getSupabase()
      .from("product_images_catalog")
      .select("name, image_url")
      .eq("id", slug)
      .maybeSingle();

    if (exactMatch) {
      return NextResponse.json(
        {
          success: true,
          matches: [{ title: (exactMatch as any).name, dataUri: (exactMatch as any).image_url }],
        },
        { headers: corsHeaders }
      );
    }

    const words = trimmedQuery.toLowerCase().split(/\s+/).filter((w) => w.length > 2).slice(0, 8);
    if (words.length > 0) {
      const { data: matches } = await getSupabase()
        .from("product_images_catalog")
        .select("id, name, image_url")
        .overlaps("tags", words)
        .limit(40);

      if (matches && matches.length > 0) {
        const ranked = (matches as any[])
          .map((item) => {
            let score = 0;
            const nameLower = String(item.name || "").toLowerCase();
            words.forEach((w) => {
              if (nameLower.includes(w)) score += 10;
            });
            return { ...item, score };
          })
          .filter((item) => item.score > 0)
          .sort((a, b) => b.score - a.score);

        if (ranked.length > 0) {
          const topMatches = ranked.slice(0, 5).map((item) => ({
            title: item.name,
            dataUri: item.image_url,
          }));

          return NextResponse.json(
            { success: true, matches: topMatches },
            { headers: corsHeaders }
          );
        }
      }
    }

    return NextResponse.json(
      { error: "No se encontraron imágenes en el catálogo para el producto especificado." },
      { status: 404, headers: corsHeaders }
    );
  } catch (error: any) {
    console.error("[CatalogSearch] Error:", error);
    return NextResponse.json(
      { error: "No se pudo consultar el catálogo en este momento." },
      { status: 500, headers: corsHeaders }
    );
  }
}
