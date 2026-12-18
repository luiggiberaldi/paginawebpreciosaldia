import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import fs from "fs";
import path from "path";

export type PackageTierId = "bodega" | "comercial" | "pro";

export interface PackagePricing {
  id: PackageTierId;
  label: string;
  cajasLabel: string;
  maxCajas: number;
  price: number;
  renewal: number;
  description: string;
  features: string[];
}

export interface GlobalPricingConfig {
  price: number; // Alias de packages.bodega.price (retrocompatibilidad)
  comparePrice: number;
  packages: Record<PackageTierId, PackagePricing>;
}

const DB_FILE_PATH = path.join(process.cwd(), "db", "price_config.json");

const KEY_PRICE = "GLOBAL_LICENSE_PRICE";
const KEY_COMPARE = "GLOBAL_COMPARE_PRICE";
const KEY_PACKAGES = "GLOBAL_PACKAGES_PRICING_V2";

const DEFAULT_COMPARE_PRICE = 149;

export const DEFAULT_PACKAGES: Record<PackageTierId, PackagePricing> = {
  bodega: {
    id: "bodega",
    label: "Plan Bodega",
    cajasLabel: "1 caja",
    maxCajas: 1,
    price: 100,
    renewal: 35,
    description:
      "Ideal para bodegas y negocios de un solo mostrador que quieren dejar el cuaderno.",
    features: [
      "Caja completa sin internet (USD, Bs BCV y COP)",
      "Vueltos exactos en 1 toque, pagos mixtos y fiados",
      "1.266 fotos venezolanas listas sin internet",
      "Venta por bulto, paquete, unidad o peso",
      "Roles con PIN/carnet y respaldos en tu PC",
    ],
  },
  comercial: {
    id: "comercial",
    label: "Plan Comercial",
    cajasLabel: "Hasta 3 cajas",
    maxCajas: 3,
    price: 200,
    renewal: 60,
    description:
      "Para abastos, minimarkets y charcuterías con varios empleados vendiendo al mismo tiempo.",
    features: [
      "Todo lo del Plan Bodega",
      "Varias cajas conectadas al mismo router (PC o Android)",
      "Caja Compartida (gaveta única) o gavetas separadas",
      "Conteo Ciego para evitar robos y faltantes",
      "Nómina simple (adelantos, pagos y descuentos)",
      "Respaldo diario automático en internet (1er año incluido)",
    ],
  },
  pro: {
    id: "pro",
    label: "Plan Dueño Total",
    cajasLabel: "Hasta 5 cajas",
    maxCajas: 5,
    price: 350,
    renewal: 90,
    description:
      "Control total desde tu celular con alertas, foto de facturas y reportes listos para tu contador.",
    features: [
      "Todo lo del Plan Comercial",
      "Hasta 5 cajas conectadas al mismo router (PC o Android)",
      "Modo Supervisor remoto en tu celular con alertas en vivo",
      "Carga de facturas por foto (IA) en segundos",
      "Libro de Ventas en Excel/CSV listo para tu contador",
    ],
  },
};

function cloneDefaults(): GlobalPricingConfig {
  return {
    price: DEFAULT_PACKAGES.bodega.price,
    comparePrice: DEFAULT_COMPARE_PRICE,
    packages: {
      bodega: { ...DEFAULT_PACKAGES.bodega, features: [...DEFAULT_PACKAGES.bodega.features] },
      comercial: { ...DEFAULT_PACKAGES.comercial, features: [...DEFAULT_PACKAGES.comercial.features] },
      pro: { ...DEFAULT_PACKAGES.pro, features: [...DEFAULT_PACKAGES.pro.features] },
    },
  };
}

function toPositiveInt(raw: unknown, fallback: number, max = 50000): number {
  const n = typeof raw === "number" ? Math.round(raw) : parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n) || n < 1 || n > max) return fallback;
  return n;
}

function cleanText(raw: unknown, fallback: string, maxLen: number): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim().slice(0, maxLen);
  return trimmed.length > 0 ? trimmed : fallback;
}

function cleanFeatures(raw: unknown, fallback: string[]): string[] {
  let list: string[] = [];
  if (Array.isArray(raw)) {
    list = raw.map((item) => String(item ?? "").trim()).filter(Boolean);
  } else if (typeof raw === "string") {
    list = raw.split(/\r?\n/).map((line) => line.replace(/^[-•*]\s*/, "").trim()).filter(Boolean);
  }
  if (list.length === 0) return [...fallback];
  return list.slice(0, 10).map((s) => s.slice(0, 140));
}

function formatCajasLabel(maxCajas: number, rawLabel?: unknown): string {
  if (typeof rawLabel === "string" && rawLabel.trim().length > 0) {
    return rawLabel.trim().slice(0, 40);
  }
  return maxCajas === 1 ? "1 caja" : `Hasta ${maxCajas} cajas`;
}

type RawPackageInput = Partial<PackagePricing> & Record<string, unknown>;

function normalizeSinglePackage(
  id: PackageTierId,
  raw: RawPackageInput | undefined,
  fallbackPriceOverride?: unknown
): PackagePricing {
  const def = DEFAULT_PACKAGES[id];
  const maxCajas = toPositiveInt(raw?.maxCajas, def.maxCajas, 100);
  return {
    id,
    label: cleanText(raw?.label, def.label, 50),
    maxCajas,
    cajasLabel: formatCajasLabel(maxCajas, raw?.cajasLabel),
    price: toPositiveInt(raw?.price ?? fallbackPriceOverride, def.price, 50000),
    renewal: toPositiveInt(raw?.renewal, def.renewal, 10000),
    description: cleanText(raw?.description, def.description, 220),
    features: cleanFeatures(raw?.features, def.features),
  };
}

export function normalizePricingConfig(partial?: {
  price?: unknown;
  comparePrice?: unknown;
  packages?: Partial<Record<PackageTierId, RawPackageInput>>;
}): GlobalPricingConfig {
  const base = cloneDefaults();
  if (!partial) return base;

  const bodega = normalizeSinglePackage("bodega", partial.packages?.bodega, partial.price);
  const comercial = normalizeSinglePackage("comercial", partial.packages?.comercial);
  const pro = normalizeSinglePackage("pro", partial.packages?.pro);

  return {
    price: bodega.price,
    comparePrice: toPositiveInt(partial.comparePrice, DEFAULT_COMPARE_PRICE, 50000),
    packages: { bodega, comercial, pro },
  };
}

function readLocalConfig(): GlobalPricingConfig {
  try {
    if (fs.existsSync(DB_FILE_PATH)) {
      const json = JSON.parse(fs.readFileSync(DB_FILE_PATH, "utf-8"));
      return normalizePricingConfig(json);
    }
  } catch {
    // fallback silencioso a valores por defecto
  }
  return cloneDefaults();
}

export function saveLocalPricingConfig(config: GlobalPricingConfig): boolean {
  try {
    const dir = path.dirname(DB_FILE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(
      DB_FILE_PATH,
      JSON.stringify({ ...config, updatedAt: new Date().toISOString() }, null, 2),
      "utf-8"
    );
    return true;
  } catch {
    return false;
  }
}

export function getSupabaseServerClient(): {
  client: SupabaseClient | null;
  usingServiceRole: boolean;
} {
  const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const anonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();

  if (!supabaseUrl || (!serviceRoleKey && !anonKey)) {
    return { client: null, usingServiceRole: false };
  }
  return {
    client: createClient(supabaseUrl, serviceRoleKey || anonKey),
    usingServiceRole: Boolean(serviceRoleKey),
  };
}

const CACHE_TTL_MS = 30 * 1000;
let memoryCache: {
  config: GlobalPricingConfig;
  source: "supabase" | "file" | "default";
  fetchedAt: number;
} | null = null;

export function invalidatePricingCache() {
  memoryCache = null;
}

export async function getLivePricingConfig(options?: { bypassCache?: boolean }): Promise<{
  config: GlobalPricingConfig;
  source: "supabase" | "file" | "default";
  supabaseError?: string;
}> {
  const now = Date.now();
  if (!options?.bypassCache && memoryCache && now - memoryCache.fetchedAt < CACHE_TTL_MS) {
    return { config: memoryCache.config, source: memoryCache.source };
  }

  const localExists = fs.existsSync(DB_FILE_PATH);
  let config = readLocalConfig();
  let source: "supabase" | "file" | "default" = localExists ? "file" : "default";
  let supabaseError: string | undefined;

  try {
    const { client } = getSupabaseServerClient();
    if (client) {
      const { data, error } = await client
        .from("device_pairings")
        .select("primary_device_id, monitor_device_id")
        .in("primary_device_id", [KEY_PRICE, KEY_COMPARE, KEY_PACKAGES, "GLOBAL_PACKAGES_PRICING_V1"]);

      if (error) {
        supabaseError = error.message;
      } else if (Array.isArray(data) && data.length > 0) {
        let remotePrice: number | undefined;
        let remoteCompare: number | undefined;
        let remotePackagesV2: Partial<Record<PackageTierId, Record<string, unknown>>> | undefined;
        let remotePackagesV1: Partial<Record<PackageTierId, Record<string, unknown>>> | undefined;

        for (const row of data) {
          const id = String(row.primary_device_id || "");
          const val = String(row.monitor_device_id || "");
          if (id === KEY_PRICE) {
            const p = parseInt(val, 10);
            if (!isNaN(p) && p > 0) remotePrice = p;
          } else if (id === KEY_COMPARE) {
            const c = parseInt(val, 10);
            if (!isNaN(c) && c > 0) remoteCompare = c;
          } else if (id === KEY_PACKAGES) {
            try {
              const parsed = JSON.parse(val);
              if (parsed && typeof parsed === "object") remotePackagesV2 = parsed;
            } catch {
              // ignorar JSON malformado
            }
          } else if (id === "GLOBAL_PACKAGES_PRICING_V1") {
            try {
              const parsed = JSON.parse(val);
              if (parsed && typeof parsed === "object") remotePackagesV1 = parsed;
            } catch {
              // ignorar JSON malformado
            }
          }
        }

        const remotePackages = remotePackagesV2 ?? remotePackagesV1;
        if (remotePackages || remotePrice !== undefined || remoteCompare !== undefined) {
          config = normalizePricingConfig({
            price: remotePrice ?? config.price,
            comparePrice: remoteCompare ?? config.comparePrice,
            packages: (remotePackages ?? config.packages) as Partial<Record<PackageTierId, RawPackageInput>>,
          });
          source = "supabase";
          saveLocalPricingConfig(config);
        }
      }
    }
  } catch (err: unknown) {
    supabaseError = err instanceof Error ? err.message : String(err);
  }

  memoryCache = { config, source, fetchedAt: now };
  return { config, source, supabaseError };
}

export async function savePricingToSupabase(config: GlobalPricingConfig): Promise<{
  ok: boolean;
  error?: string;
  usingServiceRole: boolean;
}> {
  const { client, usingServiceRole } = getSupabaseServerClient();
  if (!client) {
    return {
      ok: false,
      error: "Faltan variables de Supabase en el servidor (NEXT_PUBLIC_SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY).",
      usingServiceRole,
    };
  }

  const rows = [
    {
      primary_device_id: KEY_PRICE,
      monitor_device_id: String(config.price),
      pairing_token: "PRICE_" + config.price,
    },
    {
      primary_device_id: KEY_COMPARE,
      monitor_device_id: String(config.comparePrice),
      pairing_token: "COMPARE_" + config.comparePrice,
    },
    {
      primary_device_id: KEY_PACKAGES,
      monitor_device_id: JSON.stringify(config.packages),
      pairing_token: "PACKAGES_V2",
    },
  ];

  const { error } = await client
    .from("device_pairings")
    .upsert(rows, { onConflict: "primary_device_id" });

  if (error) {
    return { ok: false, error: error.message, usingServiceRole };
  }

  memoryCache = { config, source: "supabase", fetchedAt: Date.now() };
  return { ok: true, usingServiceRole };
}
