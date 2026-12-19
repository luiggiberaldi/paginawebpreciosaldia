import crypto from "crypto";
import { NextResponse } from "next/server";
import { checkRateLimit, getCorsHeaders, isOriginForbidden } from "@/lib/apiSecurity";

interface RoulettePrize {
  id: "d7" | "d7_inst" | "d10" | "d7_carga" | "d14" | "d10_off15";
  days: number;
  codeTag: string;
  label: string;
  weight: number;
}

const PRIZE_POOL: RoulettePrize[] = [
  { id: "d7", days: 7, codeTag: "7D", label: "7 días gratis", weight: 26 },
  { id: "d7_inst", days: 7, codeTag: "7DI", label: "7 días gratis + Instalación asistida gratis", weight: 26 },
  { id: "d10", days: 10, codeTag: "10D", label: "10 días gratis", weight: 16 },
  { id: "d7_carga", days: 7, codeTag: "7DC", label: "7 días gratis + Carga inicial de hasta 100 productos", weight: 14 },
  { id: "d14", days: 14, codeTag: "14D", label: "14 días gratis", weight: 10 },
  { id: "d10_off15", days: 10, codeTag: "10DOFF", label: "10 días gratis + $15 de descuento en tu paquete", weight: 8 },
];

function getRouletteSecret(): string {
  return (
    process.env.ROULETTE_SECRET ||
    process.env.ADMIN_PRICE_SECRET ||
    "PAD-RLT-SERVER-2026-VE"
  ).trim();
}

function pickWeightedPrize(): RoulettePrize {
  const total = PRIZE_POOL.reduce((acc, p) => acc + p.weight, 0);
  const roll = crypto.randomInt(0, total);
  let cursor = 0;
  for (const prize of PRIZE_POOL) {
    cursor += prize.weight;
    if (roll < cursor) return prize;
  }
  return PRIZE_POOL[0];
}

function signCode(codeTag: string, nonce: string): string {
  const base = `PAD-${codeTag}-${nonce}`;
  const sig = crypto
    .createHmac("sha256", getRouletteSecret())
    .update(base)
    .digest("hex")
    .slice(0, 4)
    .toUpperCase();
  return `${base}${sig}`;
}

export async function OPTIONS(req: Request) {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(req, "POST, OPTIONS", "Content-Type"),
  });
}

export async function POST(req: Request) {
  const corsHeaders = getCorsHeaders(req, "POST, OPTIONS", "Content-Type");

  if (isOriginForbidden(req)) {
    return NextResponse.json({ error: "Origen no autorizado." }, { status: 403, headers: corsHeaders });
  }

  const rl = checkRateLimit(req, "api-roulette-spin", 5, 24 * 60 * 60 * 1000);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Ya giraste la ruleta recientemente. Reclama tu premio por WhatsApp." },
      { status: 429, headers: { ...corsHeaders, "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  const prize = pickWeightedPrize();
  const nonce = crypto.randomBytes(2).toString("hex").toUpperCase();
  const code = signCode(prize.codeTag, nonce);

  return NextResponse.json(
    {
      success: true,
      prizeId: prize.id,
      days: prize.days,
      label: prize.label,
      code,
    },
    { headers: { ...corsHeaders, "Cache-Control": "no-store" } }
  );
}
