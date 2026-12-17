import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import fs from "fs";
import path from "path";
import {
  checkRateLimit,
  getCorsHeaders,
  isOriginForbidden,
  safeEqualSecret,
} from "@/lib/apiSecurity";

const DB_FILE_PATH = path.join(process.cwd(), "db", "price_config.json");
const CONFIG_KEY = "GLOBAL_LICENSE_PRICE";
const CONFIG_COMPARE_KEY = "GLOBAL_COMPARE_PRICE";
const DEFAULT_PRICE = 50;
const DEFAULT_COMPARE_PRICE = 99;

interface PriceConfig {
  price: number;
  comparePrice: number;
}

function readConfig(): PriceConfig {
  try {
    if (fs.existsSync(DB_FILE_PATH)) {
      const content = fs.readFileSync(DB_FILE_PATH, "utf-8");
      const json = JSON.parse(content);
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
  } catch (err) {
    console.warn("Error reading price file:", err);
  }
  return { price: DEFAULT_PRICE, comparePrice: DEFAULT_COMPARE_PRICE };
}

function saveConfig(price: number, comparePrice: number): boolean {
  try {
    const dir = path.dirname(DB_FILE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(
      DB_FILE_PATH,
      JSON.stringify({ price, comparePrice, updatedAt: new Date().toISOString() }, null, 2),
      "utf-8"
    );
    return true;
  } catch (err) {
    console.warn("Error writing price file:", err);
    return false;
  }
}

function getSupabase() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
  if (!supabaseUrl || !supabaseKey) {
    return null;
  }
  return createClient(supabaseUrl, supabaseKey);
}

async function fetchPriceFromSupabase(supabase: any, key: string): Promise<number | null> {
  const { data, error } = await supabase
    .from("device_pairings")
    .select("monitor_device_id")
    .eq("primary_device_id", key)
    .maybeSingle();

  if (!error && data && data.monitor_device_id) {
    const parsed = parseInt(data.monitor_device_id, 10);
    if (!isNaN(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return null;
}

async function upsertPriceToSupabase(supabase: any, key: string, value: number): Promise<boolean> {
  const { error } = await supabase
    .from("device_pairings")
    .upsert(
      {
        primary_device_id: key,
        monitor_device_id: value.toString(),
        pairing_token: "PRICE_" + value,
      },
      { onConflict: "primary_device_id" }
    );
  return !error;
}

export async function GET(req: Request) {
  const headers = {
    ...getCorsHeaders(req, "GET, POST, OPTIONS", "Content-Type, x-admin-secret"),
    "Cache-Control": "no-store, max-age=0, s-maxage=0",
  };

  const config = readConfig();

  try {
    const supabase = getSupabase();
    if (supabase) {
      const remotePrice = await fetchPriceFromSupabase(supabase, CONFIG_KEY);
      const remoteComparePrice = await fetchPriceFromSupabase(supabase, CONFIG_COMPARE_KEY);

      if (remotePrice !== null) config.price = remotePrice;
      if (remoteComparePrice !== null) config.comparePrice = remoteComparePrice;

      if (remotePrice !== null || remoteComparePrice !== null) {
        saveConfig(config.price, config.comparePrice);
        return NextResponse.json(
          { price: config.price, comparePrice: config.comparePrice, source: "supabase" },
          { headers }
        );
      }
    }
  } catch (err) {
    console.warn("Supabase fetch price warning:", err);
  }

  return NextResponse.json(
    { price: config.price, comparePrice: config.comparePrice, source: "file" },
    { headers }
  );
}

export async function POST(req: Request) {
  const headers = getCorsHeaders(req, "GET, POST, OPTIONS", "Content-Type, x-admin-secret");

  if (isOriginForbidden(req)) {
    return NextResponse.json({ error: "Origen no autorizado." }, { status: 403, headers });
  }

  const rl = checkRateLimit(req, "api-price-post", 10, 15 * 60 * 1000);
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

    const newPrice = parseInt(body.price, 10);
    if (isNaN(newPrice) || newPrice < 1 || newPrice > 10000) {
      return NextResponse.json({ error: "Precio inválido (debe ser entre 1 y 10.000 USD)." }, { status: 400, headers });
    }

    const config = readConfig();
    let newComparePrice = config.comparePrice;
    if (body.comparePrice !== undefined && body.comparePrice !== null && body.comparePrice !== "") {
      const parsed = parseInt(body.comparePrice, 10);
      if (isNaN(parsed) || parsed < 1 || parsed > 20000) {
        return NextResponse.json({ error: "Precio tachado inválido." }, { status: 400, headers });
      }
      newComparePrice = parsed;
    }

    const savedInFile = saveConfig(newPrice, newComparePrice);

    let savedInSupabase = false;
    try {
      const supabase = getSupabase();
      if (supabase) {
        const okPrice = await upsertPriceToSupabase(supabase, CONFIG_KEY, newPrice);
        const okCompare = await upsertPriceToSupabase(supabase, CONFIG_COMPARE_KEY, newComparePrice);
        savedInSupabase = okPrice && okCompare;
      }
    } catch (e: any) {
      console.warn("Supabase error during POST:", e.message);
    }

    return NextResponse.json(
      {
        success: true,
        price: newPrice,
        comparePrice: newComparePrice,
        savedInFile,
        savedInSupabase,
      },
      { headers }
    );
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Error interno del servidor." }, { status: 500, headers });
  }
}

export async function OPTIONS(req: Request) {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(req, "GET, POST, OPTIONS", "Content-Type, x-admin-secret"),
  });
}
